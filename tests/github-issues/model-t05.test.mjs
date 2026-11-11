// The T05 contract rules in the GitHub adapter's pure model: only the lease holder's
// writes renew the lease, the exact milestone list, and the checks behind "lock busy"
// (a write still in flight, a write that landed between our read and our comment).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MILESTONES, replay, inFlight, interleaved } from '../../adapters/github-issues/model.mjs';
import { event, BOT } from './helpers.mjs';

const claimEv = (id, at, holder) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`);
const ms = (id, at, actor, name = 'built') => event(id, at, { kind: 'milestone', name, actor }, `${name} (by ${actor})`);
const st = (id, at, to, actor = 'coordinator') => event(id, at, { kind: 'state', to, actor }, `${to.replace(/-/g, ' ')} (by ${actor})`);
const opts = { trusted: [BOT], id: '7' };

test('the milestone list is exactly the contract list, decision included', () => {
  assert.deepEqual([...MILESTONES].sort(), [
    'approved', 'blocked', 'built', 'claimed', 'decision', 'dropped', 'in progress', 'merged',
    'paused', 'pr', 'proposed', 'resumed', 'taste pending', 'verdict', 'verifying',
  ]);
});

test('a milestone renews the lease only when its actor holds the claim of an in progress ticket', () => {
  const byOther = replay([claimEv(1, '2026-11-10T09:00:00Z', 't/A'), ms(2, '2026-11-10T09:50:00Z', 'coordinator', 'decision')], opts);
  assert.equal(byOther.claim.lease_until, '2026-11-10T10:00:00Z', 'a coordinator decision never renews');
  assert.equal(byOther.milestones.length, 2, 'it is still a milestone line');

  const byHolder = replay([claimEv(1, '2026-11-10T09:00:00Z', 't/A'), ms(2, '2026-11-10T09:50:00Z', 't/A')], opts);
  assert.equal(byHolder.claim.lease_until, '2026-11-10T10:50:00Z');

  const verifying = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    st(2, '2026-11-10T09:10:00Z', 'verifying', 't/A'),
    ms(3, '2026-11-10T09:50:00Z', 't/A'),
  ], opts);
  assert.equal(verifying.claim.lease_until, '2026-11-10T10:00:00Z', 'not in progress: no renewal');
  assert.equal(verifying.claim.holder, 't/A', 'verifying keeps the claim');

  const evidence = replay([
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T09:50:00Z', { kind: 'evidence', actor: 'coordinator' }, 'verdict: pass (by coordinator)'),
    event(3, '2026-11-10T09:55:00Z', { kind: 'pr', link: 'x', actor: 'coordinator' }, 'pr: x (by coordinator)'),
  ], opts);
  assert.equal(evidence.claim.lease_until, '2026-11-10T10:00:00Z');
});

test('a write is in flight while the last state comment and the label disagree', () => {
  const log = replay([claimEv(1, '2026-11-10T09:00:00Z', 't/A'), st(2, '2026-11-10T09:10:00Z', 'verifying', 't/A')], opts);
  assert.match(inFlight(log, 'in progress'), /state comment says "verifying" but the label is "in progress"/);
  assert.equal(inFlight(log, 'verifying'), null);
  assert.equal(inFlight(replay([claimEv(1, '2026-11-10T09:00:00Z', 't/A')], opts), 'paused'), null, 'a claim alone is never in flight');
  assert.equal(inFlight(replay([], opts), 'approved'), null);
});

test('interleaved: another write between our read and our comment', () => {
  const comments = [
    claimEv(1, '2026-11-10T09:00:00Z', 't/A'),
    event(2, '2026-11-10T09:01:00Z', { kind: 'heartbeat', holder: 't/A' }, 'heartbeat: t/A'),
    { id: 3, user: { login: 'a-human' }, created_at: '2026-11-10T09:02:00Z', body: 'a remark' },
    st(4, '2026-11-10T09:03:00Z', 'paused'),
    st(5, '2026-11-10T09:04:00Z', 'verifying', 't/A'),
  ];
  assert.equal(interleaved(comments, { trusted: [BOT], after: 1, mine: 5 }), 4);
  assert.equal(interleaved(comments, { trusted: [BOT], after: 4, mine: 5 }), null, 'nothing new between');
  assert.equal(interleaved(comments.filter((c) => c.id !== 4), { trusted: [BOT], after: 1, mine: 5 }), null, 'heartbeats and discussion do not count');
  assert.equal(interleaved(comments, { trusted: [BOT], after: null, mine: 5 }), 1, 'no earlier event: any event before ours counts');
});
