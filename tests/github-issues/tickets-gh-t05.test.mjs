// tickets-gh.mjs and the T05 contract rules (verbs.md, tickets.md Claiming): holder-only
// lease renewal, the decision milestone, no_claim, the no-claim takeover and "lock busy",
// against the fake `gh` in fixtures/bin. No test touches the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, issue, event, BOT } from './helpers.mjs';
import { renderEvent } from '../../adapters/github-issues/model.mjs';

const claimEv = (id, at, holder) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`);
const parent = () => issue(1, { parent: null, state: 'in progress' });

function world(issues, extra = {}) {
  const byId = {};
  for (const i of issues) byId[String(i.number)] = i;
  return setup({ issues: byId, ...extra });
}

test('log: decision is accepted, and only the holder renews the lease', (t) => {
  const w = world([parent(), issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] })]);
  t.after(w.cleanup);
  const d = w.run(['log', '5', 'decision', 'coordinator', '--detail', 'merge over the round-2 FAIL']);
  assert.equal(d.status, 0, d.stderr);
  assert.equal(d.json.line, '- 2026-11-10T09:00:00Z decision: merge over the round-2 FAIL (by coordinator)');
  assert.equal(w.run(['get', '5']).json.lease_until, '2026-11-10T09:30:00Z', 'a coordinator line never renews');
  assert.equal(w.run(['log', '5', 'built', 't/A']).status, 0);
  assert.equal(w.run(['get', '5']).json.lease_until, '2026-11-10T10:00:01Z', 'the holder renews');
  assert.match(w.run(['log', '5', 'Decision', 'coordinator']).stderr, /unknown milestone "Decision"/);
});

test('stale reports in progress children with no claim under no_claim', (t) => {
  const w = world([
    parent(),
    issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:00:00Z', 't/A')] }),
    issue(6, { state: 'in progress' }),
    issue(7, { state: 'in progress', comments: [claimEv(2, '2026-11-10T09:30:00Z', 't/B')] }),
  ]);
  t.after(w.cleanup);
  const r = w.run(['stale', '--at', '2026-11-10T10:00Z']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, {
    at: '2026-11-10T10:00:00Z',
    stale: [{ id: '5', claimed_by: 't/A', heartbeat_at: '2026-11-10T08:00:00Z', lease_until: '2026-11-10T09:00:00Z' }],
    no_claim: ['6'],
  });
  assert.deepEqual(w.read().issues['6'].comments, [], 'stale writes nothing');
});

test('claim on an in progress ticket with no claim is a takeover', (t) => {
  const w = world([parent(), issue(6, { state: 'in progress' })]);
  t.after(w.cleanup);
  const r = w.run(['claim', '6', 't/A']);
  assert.equal(r.status, 0, r.stderr);
  const got = w.run(['get', '6']).json;
  assert.equal(got.claimed_by, 't/A');
  assert.ok(got.milestones.at(-1).endsWith('claimed: t/A, takeover, no previous claim'), got.milestones.at(-1));
});

test('a write that another write beat is withdrawn and retried on the new state', (t) => {
  const paused = renderEvent({ kind: 'state', to: 'paused', actor: 'coordinator' }, 'paused (by coordinator)');
  const w = world([parent(), issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] })], {
    inject_before_comment: [{ issue: 5, login: BOT, body: paused }],
  });
  t.after(w.cleanup);
  // The injected comment says paused but its writer has not moved the label yet, so the
  // retry first waits for that write, then gives up: lock busy, our comment withdrawn.
  const r = w.run(['set-state', '5', 'verifying', 't/A']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /set state: lock busy after retry: ticket 5: .*nothing was changed/);
  const s = w.read();
  assert.deepEqual(s.issues['5'].comments.map((c) => c.body.split('\n')[1]), ['claimed: t/A', 'paused (by coordinator)']);
  assert.deepEqual(s.issues['5'].labels, ['ax:in-progress']);
  assert.ok(s.calls.some((c) => c[0] === 'api' && c.includes('DELETE')), 'our comment was deleted');
});

test('a retry after a beaten write succeeds once the other write is done', (t) => {
  const note = renderEvent({ kind: 'milestone', name: 'built', actor: 't/A' }, 'built (by t/A)');
  const w = world([parent(), issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] })], {
    inject_before_comment: [{ issue: 5, login: BOT, body: note }],
  });
  t.after(w.cleanup);
  const r = w.run(['set-state', '5', 'verifying', 't/A']);
  assert.equal(r.status, 0, r.stderr);
  const lines = w.run(['get', '5']).json.milestones.map((l) => l.replace(/^- \S+ /, ''));
  assert.deepEqual(lines, ['claimed: t/A', 'built (by t/A)', 'verifying (by t/A)'], 'one verifying line: the beaten one was withdrawn');
});

test('every writing verb reports lock busy after retry and changes nothing', async (t) => {
  // Another writer keeps getting in first: every comment on these issues is preceded by
  // a new milestone from someone else, so no write ever lands cleanly.
  const other = renderEvent({ kind: 'milestone', name: 'decision', actor: 'owner' }, 'decision (by owner)');
  const claimed = (id) => [claimEv(id, '2026-11-10T08:30:00Z', 't/A')];
  const w = world([
    parent(),
    issue(5, { state: 'in progress', comments: claimed(1) }),
    issue(6, { state: 'in progress', comments: claimed(2) }),
    issue(7, { state: 'in progress', comments: claimed(3) }),
    issue(8, { state: 'verifying', comments: claimed(4) }),
  ], { inject_every_comment: [5, 6, 7, 8].map((n) => ({ issue: n, login: BOT, body: other })) });
  t.after(w.cleanup);
  const runs = await Promise.all([
    w.runAsync(['set-state', '5', 'verifying', 't/A']),
    w.runAsync(['log', '6', 'built', 't/A']),
    w.runAsync(['link-pr', '7', 't/ACME-12-x', 't/A']),
    w.runAsync(['close', '8', 'merged', 'coordinator']),
  ]);
  const verbs = ['set state', 'log milestone', 'link PR', 'close'];
  runs.forEach((r, i) => {
    assert.equal(r.status, 1, `${verbs[i]}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`${verbs[i]}: lock busy after retry: ticket \\d: another write .* landed first; nothing was changed`));
  });
  const s = w.read();
  for (const n of ['5', '6', '7', '8']) {
    assert.ok(s.issues[n].comments.every((c) => c.body.includes('kind=claim') || c.body.includes('decision (by owner)')), `issue ${n} keeps no write of ours`);
  }
  assert.deepEqual(s.issues['8'].labels, ['ax:verifying']);
  assert.equal(s.issues['8'].state, 'OPEN');
});

test('a claim is a complete transition: approved, claim, then the worker writes freely', (t) => {
  const w = world([parent(), issue(5, { state: 'blocked', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] })]);
  t.after(w.cleanup);
  // blocked -> approved leaves an "approved" state comment; the claim then moves the
  // label to in progress with a claim comment, not a state comment.
  const steps = [
    ['set-state', '5', 'approved', 'coordinator'],
    ['claim', '5', 't/B'],
    ['heartbeat', '5', 't/B'],
    ['log', '5', 'built', 't/B'],
    ['set-state', '5', 'verifying', 't/B'],
    ['set-state', '5', 'in progress', 'coordinator'],
    ['set-state', '5', 'approved', 'coordinator'], // release
    ['claim', '5', 't/C'], // re-claim
    ['heartbeat', '5', 't/C'],
    ['log', '5', 'built', 't/C'],
    ['link-pr', '5', 't/ACME-12-x', 't/C'],
    ['set-state', '5', 'verifying', 't/C'],
  ];
  for (const argv of steps) {
    const r = w.run(argv);
    assert.equal(r.status, 0, `${argv.join(' ')}: ${r.stderr}`);
  }
  const got = w.run(['get', '5']).json;
  assert.equal(got.state, 'verifying');
  assert.equal(got.claimed_by, 't/C');
  assert.ok(w.read().calls.every((c) => !c.includes('DELETE')), 'no write was withdrawn');
});

test('after a claim, a real write in flight still reports lock busy', (t) => {
  const paused = renderEvent({ kind: 'state', to: 'paused', actor: 'coordinator' }, 'paused (by coordinator)');
  const w = world([parent(), issue(5)]);
  t.after(w.cleanup);
  assert.equal(w.run(['claim', '5', 't/B']).status, 0);
  // Another writer has posted "paused" but not yet moved the label.
  w.write((s) => {
    s.issues['5'].comments.push({ id: 9000, user: { login: BOT }, created_at: '2026-11-10T09:30:00Z', body: paused });
  });
  const r = w.run(['log', '5', 'built', 't/B']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /log milestone: lock busy after retry: ticket 5: another write is in flight/);
});
