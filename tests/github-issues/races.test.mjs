// Real parallel races against the fake `gh` (T45, after the T06 round-3 verdict). Each
// test starts real adapter processes and holds one of them at a gate (a chosen `gh` call,
// see fixtures/bin/gh) while the other runs, so the interleaving is exact. The invariant
// after every command: exactly one ax:<state> label. A claim that loses to a state change
// exits non-zero and leaves no claim. No network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, issue, event } from './helpers.mjs';

const REPO = 'example-org/example-repo';
const claimEv = (id, at, holder) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`);
const stateEv = (id, at, to, actor) => event(id, at, { kind: 'state', to, actor }, `${to.replace(/-/g, ' ')} (by ${actor})`);
const parent = () => issue(1, { parent: null, state: 'in progress' });
const delay = (ms) => new Promise((r) => { setTimeout(r, ms); });

function world(five, gates) {
  return setup({
    issues: { 1: parent(), 5: five },
    gates: gates.map(([name, when, match]) => ({ name, when, match, arrived: false, open: false })),
  });
}

async function arrived(w, name) {
  const deadline = Date.now() + 10000;
  while (!w.read().gates.find((g) => g.name === name).arrived) {
    if (Date.now() > deadline) throw new Error(`gate ${name} never reached`);
    await delay(20);
  }
}
const open = (w, name) => w.write((s) => { s.gates.find((g) => g.name === name).open = true; });

function oneLabel(w) {
  const labels = w.read().issues['5'].labels.filter((l) => l.startsWith('ax:'));
  assert.equal(labels.length, 1, `exactly one state label, got ${labels.join(', ')}`);
  return labels[0];
}
const claimedBy = (w) => w.run(['get', '5']).json.claimed_by;
const json = (r) => JSON.parse(r.stdout);

// The other writer in the claim races: a coordinator's `set-state blocked`, or the
// owner's `close dropped`.
const RIVALS = [
  { name: 'set-state blocked', argv: ['set-state', '5', 'blocked', 'coordinator', '--reason', 'a question'], label: 'ax:blocked' },
  { name: 'close dropped', argv: ['close', '5', 'dropped', 'owner'], label: 'ax:dropped' },
];

for (const rival of RIVALS) {
  test(`claim vs ${rival.name}: the state comment lands between the claim's read and its comment`, async (t) => {
    const w = world(issue(5), [['claim-post', 'before', 'issue comment 5']]);
    t.after(w.cleanup);
    const claim = w.runAsync(['claim', '5', 't/A']);
    await arrived(w, 'claim-post');
    const r = w.run(rival.argv);
    assert.equal(r.status, 0, r.stderr);
    open(w, 'claim-post');
    const c = await claim;
    assert.equal(c.status, 1, c.stdout);
    // Withdrawn either by the label repair (the rival's label was already in) or by the
    // final state re-read; both leave no claim.
    assert.match(c.stderr, /claim: ticket 5 (left approved while claiming .*|is "(blocked|dropped)" after the repair); the claim was withdrawn/);
    assert.equal(oneLabel(w), rival.label);
    assert.equal(claimedBy(w), undefined, 'no claim is left');
  });

  test(`claim vs ${rival.name}: the rival's label edit is in flight when the claim reads`, async (t) => {
    const w = world(issue(5), [['rival-edit', 'before', `--add-label ${rival.label}`]]);
    t.after(w.cleanup);
    const other = w.runAsync(rival.argv);
    await arrived(w, 'rival-edit');
    const claim = w.runAsync(['claim', '5', 't/A']);
    await delay(400);
    open(w, 'rival-edit');
    const [o, c] = await Promise.all([other, claim]);
    assert.equal(o.status, 0, o.stderr);
    assert.equal(c.status, 1, c.stdout);
    assert.match(c.stderr, /not ready/);
    assert.equal(oneLabel(w), rival.label);
    assert.equal(claimedBy(w), undefined);
  });

  test(`claim vs ${rival.name}: the rival read approved, the claim lands first`, async (t) => {
    const w = world(issue(5), [['rival-post', 'before', 'issue comment 5']]);
    t.after(w.cleanup);
    const other = w.runAsync(rival.argv);
    await arrived(w, 'rival-post');
    const c = w.run(['claim', '5', 't/A']);
    assert.equal(c.status, 0, c.stderr);
    oneLabel(w);
    open(w, 'rival-post');
    const o = await other;
    // The rival's comment landed after the claim it never read: it is withdrawn and the
    // rival retries on the claimed ticket, so it acts after the claim.
    assert.equal(o.status, 0, o.stderr);
    assert.equal(oneLabel(w), rival.label);
  });

  test(`claim vs ${rival.name}: the claim's label edit is in flight when the rival reads`, async (t) => {
    const w = world(issue(5), [['claim-edit', 'before', '--add-label ax:in-progress']]);
    t.after(w.cleanup);
    const claim = w.runAsync(['claim', '5', 't/A']);
    await arrived(w, 'claim-edit');
    const other = w.runAsync(rival.argv);
    await delay(400);
    open(w, 'claim-edit');
    const [c, o] = await Promise.all([claim, other]);
    assert.equal(c.status, 0, c.stderr);
    assert.equal(o.status, 0, o.stderr);
    assert.equal(oneLabel(w), rival.label, 'the rival waited for the claim, then acted on it');
  });

  test(`claim vs ${rival.name}: the claim is held after posting, before its re-read`, async (t) => {
    const w = world(issue(5), [['claim-posted', 'after', 'issue comment 5']]);
    t.after(w.cleanup);
    const claim = w.runAsync(['claim', '5', 't/A']);
    await arrived(w, 'claim-posted');
    const other = w.runAsync(rival.argv);
    await delay(400);
    open(w, 'claim-posted');
    const [c, o] = await Promise.all([claim, other]);
    assert.equal(o.status, 0, o.stderr);
    oneLabel(w);
    if (c.status === 0) assert.equal(claimedBy(w), rival.label === 'ax:dropped' ? undefined : 't/A');
    else assert.equal(claimedBy(w), undefined, 'a failed claim leaves no claim');
  });
}

test('two set-states: the second is held before its comment and loses', async (t) => {
  const w = world(issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] }), [['a-post', 'before', 'issue comment 5']]);
  t.after(w.cleanup);
  const a = w.runAsync(['set-state', '5', 'verifying', 't/A']);
  await arrived(w, 'a-post');
  assert.equal(w.run(['set-state', '5', 'paused', 'coordinator']).status, 0);
  open(w, 'a-post');
  const r = await a;
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"paused" -> "verifying" is not allowed/);
  assert.equal(oneLabel(w), 'ax:paused');
});

test('two set-states: one is held before its label edit, the other waits for it', async (t) => {
  const w = world(issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] }), [['a-edit', 'before', '--add-label ax:verifying']]);
  t.after(w.cleanup);
  const a = w.runAsync(['set-state', '5', 'verifying', 't/A']);
  await arrived(w, 'a-edit');
  const b = w.runAsync(['set-state', '5', 'paused', 'coordinator']);
  await delay(400);
  open(w, 'a-edit');
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.status, 0, ra.stderr);
  assert.equal(rb.status, 0, rb.stderr);
  assert.equal(oneLabel(w), 'ax:paused');
});

test('a heartbeat during a write waits for it, then sees the new state', async (t) => {
  const w = world(issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] }), [['a-edit', 'before', '--add-label ax:verifying']]);
  t.after(w.cleanup);
  const a = w.runAsync(['set-state', '5', 'verifying', 't/A']);
  await arrived(w, 'a-edit');
  const hb = w.runAsync(['heartbeat', '5', 't/A']);
  await delay(400);
  open(w, 'a-edit');
  const [ra, rh] = await Promise.all([a, hb]);
  assert.equal(ra.status, 0, ra.stderr);
  assert.equal(rh.status, 1);
  assert.match(rh.stderr, /heartbeat needs in progress/);
  assert.equal(oneLabel(w), 'ax:verifying');
});

test('a repair held before its edit never brings back an older label', async (t) => {
  const five = issue(5, { state: 'in progress', comments: [
    claimEv(1, '2026-11-10T08:30:00Z', 't/A'),
    stateEv(2, '2026-11-10T08:35:00Z', 'paused', 'coordinator'),
    stateEv(3, '2026-11-10T08:40:00Z', 'in-progress', 'coordinator'),
  ] });
  five.labels = ['ax:blocked', 'ax:paused'];
  const w = world(five, [['get-repair', 'before', `issue edit 5 --repo ${REPO} --add-label ax:in-progress`]]);
  t.after(w.cleanup);
  const get = w.runAsync(['get', '5']);
  await arrived(w, 'get-repair');
  const s = w.run(['set-state', '5', 'verifying', 't/A']);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(oneLabel(w), 'ax:verifying');
  open(w, 'get-repair');
  const g = await get;
  assert.equal(g.status, 0, g.stderr);
  assert.equal(json(g).state, 'verifying');
  assert.equal(oneLabel(w), 'ax:verifying');
});
