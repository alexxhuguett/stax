// The one-label invariant of the GitHub adapter: a ticket issue has exactly one ax:<state>
// label. A race can still leave two; every write re-reads after its label edit and `get`
// reads before reporting, and both repair two labels to the state of the last state
// comment in GitHub's order, saying what they repaired. Also the races the verifier found
// in round 2: a claim (renewal or takeover) must not hide a write in flight.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, issue, event, BOT } from './helpers.mjs';
import { renderEvent } from '../../adapters/github-issues/model.mjs';

const claimEv = (id, at, holder) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`);
const stateEv = (id, at, to, actor) => event(id, at, { kind: 'state', to, actor }, `${to} (by ${actor})`);
const parent = () => issue(1, { parent: null, state: 'in progress' });

function world(issues, extra = {}) {
  const byId = {};
  for (const i of issues) byId[String(i.number)] = i;
  return setup({ issues: byId, ...extra });
}

test('race 1: a renewal claim after a write in flight does not let a third write through', (t) => {
  const w = world([parent(), issue(7, { state: 'in progress', comments: [
    claimEv(1, '2026-11-10T08:30:00Z', 't/A'),
    stateEv(2, '2026-11-10T08:40:00Z', 'blocked', 'coordinator'), // label not moved yet
    claimEv(3, '2026-11-10T08:41:00Z', 't/A'), // the holder renews
  ] })]);
  t.after(w.cleanup);
  const r = w.run(['set-state', '7', 'verifying', 't/A']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /lock busy after retry: ticket 7: another write is in flight \(its state comment says "blocked"/);
  assert.deepEqual(w.read().issues['7'].labels, ['ax:in-progress']);
});

test('race 2: a takeover claim after a write in flight does not let the new holder write', (t) => {
  const w = world([parent(), issue(7, { state: 'in progress', comments: [
    claimEv(1, '2026-11-10T06:00:00Z', 't/old'),
    stateEv(2, '2026-11-10T06:30:00Z', 'verifying', 't/old'), // label not moved yet
    claimEv(3, '2026-11-10T08:00:00Z', 't/new'), // takeover after the lease expired
  ] })]);
  t.after(w.cleanup);
  for (const argv of [['log', '7', 'built', 't/new'], ['set-state', '7', 'paused', 't/new']]) {
    const r = w.run(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /lock busy after retry: ticket 7: another write is in flight/);
  }
  assert.deepEqual(w.read().issues['7'].labels, ['ax:in-progress']);
});

test('get repairs two state labels to the last state comment and reports it', (t) => {
  const w = world([parent(), issue(7, { state: 'in progress', comments: [
    claimEv(1, '2026-11-10T08:30:00Z', 't/A'),
    stateEv(2, '2026-11-10T08:40:00Z', 'blocked', 'coordinator'),
    claimEv(3, '2026-11-10T08:41:00Z', 't/A'),
    stateEv(4, '2026-11-10T08:42:00Z', 'verifying', 't/A'),
  ] })]);
  t.after(w.cleanup);
  w.write((s) => { s.issues['7'].labels = ['ax:verifying', 'ax:blocked']; });
  const r = w.run(['get', '7']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.state, 'verifying');
  assert.deepEqual(r.json.repaired, { from: ['ax:verifying', 'ax:blocked'], to: 'ax:verifying' });
  assert.match(r.stderr, /repaired ticket 7: state labels ax:verifying, ax:blocked -> ax:verifying \(the last state comment\)/);
  assert.deepEqual(w.read().issues['7'].labels, ['ax:verifying']);
  const again = w.run(['get', '7']);
  assert.equal(again.json.repaired, undefined, 'nothing to repair the second time');
});

test('get with two state labels and no state comment reports both and changes nothing', (t) => {
  const w = world([parent(), issue(7, { state: 'in progress' })]);
  t.after(w.cleanup);
  w.write((s) => { s.issues['7'].labels = ['ax:in-progress', 'ax:paused']; });
  const r = w.run(['get', '7']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /several state labels \(ax:in-progress, ax:paused\).*no state comment says which.*gh issue edit 7 --repo example-org\/example-repo --remove-label/);
  assert.deepEqual(w.read().issues['7'].labels, ['ax:in-progress', 'ax:paused']);
});

test('a fresh claim beaten by a state write ends with one label and no claim', (t) => {
  const blocked = renderEvent({ kind: 'state', to: 'blocked', actor: 'coordinator' }, 'blocked: a question (by coordinator)');
  const w = world([parent(), issue(5)], {
    inject_before_comment: [{ issue: 5, login: BOT, body: blocked }],
    inject_label_on_edit: [{ issue: 5, add: 'ax:blocked' }],
  });
  t.after(w.cleanup);
  const r = w.run(['claim', '5', 't/B']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /repaired ticket 5: state labels .*ax:blocked.* -> ax:blocked \(the last state comment\)/);
  assert.match(r.stderr, /claim: ticket 5 is "blocked" after the repair; the claim was withdrawn/);
  const s = w.read();
  assert.deepEqual(s.issues['5'].labels, ['ax:blocked']);
  const got = w.run(['get', '5']).json;
  assert.equal(got.claimed_by, undefined);
  assert.equal(got.state, 'blocked');
});

test('a write whose label edit meets another label repairs to its own state comment', (t) => {
  const w = world([parent(), issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] })], {
    inject_label_on_edit: [{ issue: 5, add: 'ax:paused' }],
  });
  t.after(w.cleanup);
  const r = w.run(['set-state', '5', 'verifying', 't/A']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { id: '5', state: 'verifying' });
  assert.match(r.stderr, /repaired ticket 5: state labels ax:paused, ax:verifying -> ax:verifying/);
  assert.deepEqual(w.read().issues['5'].labels, ['ax:verifying']);
});

test('find-ready repairs two state labels and lists the ticket only if it is still approved', (t) => {
  const five = issue(5, { comments: [stateEv(1, '2026-11-10T08:00:00Z', 'approved', 'coordinator')] });
  five.labels = ['ax:approved', 'ax:blocked'];
  const six = issue(6, { comments: [stateEv(2, '2026-11-10T08:00:00Z', 'approved', 'coordinator'), stateEv(3, '2026-11-10T08:10:00Z', 'paused', 'coordinator')] });
  six.labels = ['ax:approved', 'ax:paused'];
  const w = world([parent(), five, six]);
  t.after(w.cleanup);
  const r = w.run(['find-ready']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.map((x) => x.id), ['5']);
  assert.match(r.stderr, /repaired ticket 5: state labels ax:approved, ax:blocked -> ax:approved/);
  assert.match(r.stderr, /repaired ticket 6: state labels ax:approved, ax:paused -> ax:paused/);
  const s = w.read();
  assert.deepEqual(s.issues['5'].labels, ['ax:approved']);
  assert.deepEqual(s.issues['6'].labels, ['ax:paused']);
});

test('stale repairs two state labels, reports them and still judges the lease', (t) => {
  const seven = issue(7, { state: 'in progress', comments: [
    event(1, '2026-11-10T07:00:00Z', { kind: 'claim', holder: 't/A' }, 'claimed: t/A'),
    stateEv(2, '2026-11-10T07:10:00Z', 'verifying', 't/A'),
    stateEv(3, '2026-11-10T07:20:00Z', 'in-progress', 'coordinator'),
  ] });
  seven.labels = ['ax:in-progress', 'ax:verifying'];
  const w = world([parent(), seven]);
  t.after(w.cleanup);
  const r = w.run(['stale', '--at', '2026-11-10T10:00Z']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.stale.map((x) => x.id), ['7']);
  assert.deepEqual(r.json.repaired, [{ id: '7', from: ['ax:in-progress', 'ax:verifying'], to: 'ax:in-progress' }]);
  assert.match(r.stderr, /repaired ticket 7/);
  assert.deepEqual(w.read().issues['7'].labels, ['ax:in-progress']);
});
