import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdapterError, STATES, stateLabel, labelState, stateFromIssue, renderBody, parseBody,
  renderEvent, parseEvent, replay, transitionError, isReady, blockerCounts, linkedNumbers,
} from '../../adapters/github-issues/model.mjs';
import { meta, event, BRIEF, BOT, REPO } from './helpers.mjs';

const isAdapterError = (re) => (err) => err instanceof AdapterError && re.test(err.message);

test('every state has one label and maps back', () => {
  for (const s of STATES) assert.equal(labelState(stateLabel(s)), s);
  assert.equal(stateLabel('taste pending'), 'ax:taste-pending');
  assert.equal(labelState('bug'), null);
  assert.equal(labelState('ax:nope'), null);
});

test('state comes from exactly one ax: label', () => {
  assert.equal(stateFromIssue({ labels: [{ name: 'bug' }, { name: 'ax:verifying' }], state: 'OPEN' }, '7'), 'verifying');
  assert.throws(() => stateFromIssue({ labels: [], state: 'OPEN' }, '7'), isAdapterError(/no ax: state label/));
  assert.throws(() => stateFromIssue({ labels: [{ name: 'ax:approved' }, { name: 'ax:blocked' }], state: 'OPEN' }, '7'), isAdapterError(/several state labels/));
  assert.throws(() => stateFromIssue({ labels: [{ name: 'ax:wip' }], state: 'OPEN' }, '7'), isAdapterError(/unknown state label/));
});

test('open and closed must agree with the state label', () => {
  assert.equal(stateFromIssue({ labels: [{ name: 'ax:merged' }], state: 'CLOSED' }, '7'), 'merged');
  assert.throws(() => stateFromIssue({ labels: [{ name: 'ax:approved' }], state: 'CLOSED' }, '7'), isAdapterError(/closed but its state label/));
  assert.throws(() => stateFromIssue({ labels: [{ name: 'ax:dropped' }], state: 'OPEN' }, '7'), isAdapterError(/still open/));
});

test('the metadata block round-trips through the stax YAML subset', () => {
  const m = meta({ owns: ['src/a/', 'tests/a b/'], surface: 'orders "page"', taste: true });
  const body = renderBody(m, BRIEF);
  assert.ok(body.startsWith('<!-- ax:meta\nwave: 1\n'));
  const parsed = parseBody(body, '7');
  assert.deepEqual(parsed.meta, m);
  assert.equal(parsed.brief, BRIEF);
  assert.deepEqual(parseBody(renderBody(meta({ owns: [] }), BRIEF), '7').meta.owns, []);
});

test('a bad metadata block fails loudly', () => {
  assert.throws(() => parseBody('## Goal\n', '7'), isAdapterError(/does not start with/));
  assert.throws(() => parseBody('<!-- ax:meta\nwave: 1\n', '7'), isAdapterError(/not closed/));
  assert.throws(() => parseBody('<!-- ax:meta\nwave: [1]\n-->\n', '7'), isAdapterError(/metadata block, line 2/));
  const extra = renderBody(meta(), BRIEF).replace('size: M', 'size: M\nowner: x');
  assert.throws(() => parseBody(extra, '7'), isAdapterError(/unknown key "owner"/));
  assert.throws(() => renderBody(meta({ size: 'XL' }), BRIEF), isAdapterError(/size must be/));
  assert.throws(() => renderBody(meta({ surface: 'a --> b' }), BRIEF), isAdapterError(/must not contain/));
});

test('event comments: marker line, then the readable milestone', () => {
  const body = renderEvent({ kind: 'claim', holder: 't/ACME-12-x' }, 'claimed: t/ACME-12-x');
  assert.equal(body, '<!-- ax:event kind=claim holder=t/ACME-12-x -->\nclaimed: t/ACME-12-x');
  assert.deepEqual(parseEvent(body), { fields: { kind: 'claim', holder: 't/ACME-12-x' }, text: 'claimed: t/ACME-12-x' });
  assert.equal(parseEvent('Looks good to me'), null);
  assert.equal(parseEvent('<!-- ax:event kind=bogus -->\nx'), null);
  assert.throws(() => renderEvent({ kind: 'claim', holder: 'has space' }, 'x'), AdapterError);
});

const claimEv = (id, at, holder, login) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`, login);

test('replay: the first claim wins and a later one is ignored', () => {
  const r = replay([
    claimEv(2, '2026-11-10T09:00:01Z', 't/B'),
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r.claim.holder, 't/A');
  assert.equal(r.claim.lease_until, '2026-11-10T10:00:00Z');
  assert.deepEqual(r.claims.map((c) => [c.holder, c.won]), [['t/A', true], ['t/B', false]]);
  assert.equal(r.milestones.length, 1);
});

test('replay: same-second claims are ordered by comment id', () => {
  const r = replay([claimEv(9, '2026-11-10T09:00:00Z', 't/B'), claimEv(8, '2026-11-10T09:00:00Z', 't/A')], { trusted: [BOT], id: '7' });
  assert.equal(r.claim.holder, 't/A');
});

test('replay: renew, heartbeat, takeover and release', () => {
  const r1 = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T09:30:00Z', { kind: 'heartbeat', holder: 't/B' }, 'heartbeat: t/B'),
    event(3, '2026-11-10T09:40:00Z', { kind: 'heartbeat', holder: 't/A' }, 'heartbeat: t/A'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r1.claim.lease_until, '2026-11-10T10:40:00Z', 'only the holder heartbeat counts');
  assert.equal(r1.claim.claimed_at, '2026-11-10T09:00:00Z');
  assert.equal(r1.milestones.length, 1, 'heartbeats are not milestones');

  const r2 = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    claimEv(2, '2026-11-10T09:59:59Z', 't/B'),
    claimEv(3, '2026-11-10T10:00:01Z', 't/C'),
    event(4, '2026-11-10T10:10:00Z', { kind: 'heartbeat', holder: 't/A' }, 'heartbeat: t/A'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r2.claim.holder, 't/C', 'a claim after lease_until takes over; one before it loses');
  assert.equal(r2.claim.lease_until, '2026-11-10T11:00:01Z');

  const r3 = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T12:00:00Z', { kind: 'heartbeat', holder: 't/A' }, 'heartbeat: t/A'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r3.claim.lease_until, '2026-11-10T13:00:00Z', 'a late heartbeat by the holder still renews');

  const r4 = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T09:10:00Z', { kind: 'state', to: 'approved', actor: 'coordinator' }, 'approved (by coordinator)'),
    claimEv(3, '2026-11-10T09:20:00Z', 't/B'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r4.claim.holder, 't/B', 'released claims leave the ticket free');
});

test('replay: milestones and resuming renew the lease; blocked reason and PR are kept', () => {
  const r = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T09:20:00Z', { kind: 'milestone', name: 'built', actor: 't/A' }, 'built: pushed 3f2a9c1 (by t/A)'),
    event(3, '2026-11-10T09:21:00Z', { kind: 'pr', link: 'https://github.com/example-org/example-repo/pull/34', actor: 't/A' }, 'pr: https://github.com/example-org/example-repo/pull/34 (by t/A)'),
    event(4, '2026-11-10T09:22:00Z', { kind: 'state', to: 'blocked', actor: 't/A' }, 'blocked: needs an API key (by t/A)'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r.claim.lease_until, '2026-11-10T10:20:00Z');
  assert.equal(r.blockedReason, 'needs an API key');
  assert.equal(r.pr, 'https://github.com/example-org/example-repo/pull/34');
  assert.deepEqual(r.milestones.map((m) => m.line), [
    '- 2026-11-10T09:00:00Z claimed: t/A',
    '- 2026-11-10T09:20:00Z built: pushed 3f2a9c1 (by t/A)',
    '- 2026-11-10T09:21:00Z pr: https://github.com/example-org/example-repo/pull/34 (by t/A)',
    '- 2026-11-10T09:22:00Z blocked: needs an API key (by t/A)',
  ]);
  const resumed = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T09:10:00Z', { kind: 'state', to: 'paused', actor: 'coordinator' }, 'paused (by coordinator)'),
    event(3, '2026-11-11T08:00:00Z', { kind: 'state', to: 'in-progress', actor: 'coordinator' }, 'in progress (by coordinator)'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(resumed.claim.lease_until, '2026-11-11T09:00:00Z');
});

test('replay ignores comments by untrusted logins', () => {
  const r = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/evil', 'someone-else'),
    claimEv(2, '2026-11-10T09:00:01Z', 't/A'),
  ], { trusted: [BOT], id: '7' });
  assert.equal(r.claim.holder, 't/A');
  assert.throws(() => replay([], { trusted: [], id: '7' }), AdapterError);
});

test('transitions follow the child and parent tables', () => {
  assert.equal(transitionError('in progress', 'verifying', true), null);
  assert.equal(transitionError('verifying', 'taste pending', true), null);
  assert.equal(transitionError('approved', 'dropped', true), null);
  assert.match(transitionError('merged', 'dropped', true), /not allowed/);
  assert.match(transitionError('proposed', 'verifying', true), /not allowed for a child/);
  assert.equal(transitionError('in progress', 'merged', false), null);
  assert.match(transitionError('in progress', 'verifying', false), /not allowed for a parent/);
  assert.match(transitionError('approved', 'nonsense', true), /unknown state/);
});

test('readiness: merged blockers, taste pending only on another surface', () => {
  const t = { state: 'approved', parent: '1', surface: 'orders page' };
  assert.equal(isReady(t, []), true);
  assert.equal(isReady(t, [{ state: 'merged' }]), true);
  assert.equal(isReady(t, [{ state: 'verifying' }]), false);
  assert.equal(isReady(t, [{ state: 'dropped' }]), false);
  assert.equal(blockerCounts(t, { state: 'taste pending', surface: 'login page' }), true);
  assert.equal(blockerCounts(t, { state: 'taste pending', surface: 'orders page' }), false);
  assert.equal(blockerCounts({ state: 'approved' }, { state: 'taste pending', surface: 'x' }), true);
  assert.equal(isReady({ state: 'approved', parent: null }, []), false, 'a parent is never ready');
  assert.equal(isReady({ state: 'proposed', parent: '1' }, []), false);
});

test('linked issues: array or connection, never truncated or cross-repo', () => {
  assert.deepEqual(linkedNumbers([{ number: 3 }], { repo: REPO, id: '7', what: 'blockedBy' }), ['3']);
  assert.deepEqual(linkedNumbers({ nodes: [{ number: 4, repository: { nameWithOwner: REPO } }], totalCount: 1 }, { repo: REPO, id: '7', what: 'blockedBy' }), ['4']);
  assert.deepEqual(linkedNumbers(null, { repo: REPO, id: '7', what: 'blockedBy' }), []);
  assert.throws(() => linkedNumbers({ nodes: [], totalCount: 60 }, { repo: REPO, id: '7', what: 'blockedBy' }), isAdapterError(/gh returned 0/));
  assert.throws(() => linkedNumbers([{ number: 5, repository: { nameWithOwner: 'example-org/other' } }], { repo: REPO, id: '7', what: 'blockedBy' }), isAdapterError(/must stay in/));
});
