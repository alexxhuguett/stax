// T45 round 3: the verifier's interleavings N1, N2, N4 and N5, each with real processes
// held at exact gh calls (per-process gates in the fake gh), plus free parallel runs. The
// rule under test: every label write re-reads the latest transition right before writing
// and writes only that state, and a claim told it lost never becomes the claim later.
// After every command: one ax:<state> label, no orphaned claim, no write stuck in flight.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, issue, event } from './helpers.mjs';

const delay = (ms) => new Promise((r) => { setTimeout(r, ms); });
const stateEv = (id, at, to, actor) => event(id, at, { kind: 'state', to, actor }, `${to} (by ${actor})`);
const claimEv = (id, at, holder) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`);
const approvedTicket = () => issue(5, { comments: [stateEv(1, '2026-11-10T08:00:00Z', 'approved', 'coordinator')] });

function world(five, gates = []) {
  return setup({
    issues: { 1: issue(1, { parent: null, state: 'in progress' }), 5: five },
    gates: gates.map((g) => ({ when: 'before', ...g, arrived: false, open: false })),
  });
}
async function reached(w, name) {
  const deadline = Date.now() + 15000;
  while (!w.read().gates.find((g) => g.name === name).arrived) {
    if (Date.now() > deadline) throw new Error(`gate ${name} never reached`);
    await delay(20);
  }
}
const open = (w, name) => w.write((s) => { s.gates.find((g) => g.name === name).open = true; });

const RIVALS = {
  set: { argv: ['set-state', '5', 'blocked', 'coordinator', '--reason', 'a question'], label: 'ax:blocked' },
  close: { argv: ['close', '5', 'dropped', 'owner'], label: 'ax:dropped' },
};

function assertInvariant(w, failedHolders) {
  const s = w.read().issues['5'];
  const labels = s.labels.filter((l) => l.startsWith('ax:'));
  assert.equal(labels.length, 1, `exactly one state label, got ${labels.join(', ') || 'none'}`);
  const got = w.run(['get', '5']);
  assert.equal(got.status, 0, got.stderr);
  for (const h of failedHolders) assert.notEqual(got.json.claimed_by, h, `${h} was told it lost and is not the holder`);
  const later = w.run(['log', '5', 'decision', 'owner', '--detail', 'checked after the race']);
  assert.equal(later.status, 0, `no write is stuck in flight: ${later.stderr}`);
  return { label: labels[0], got: got.json };
}

for (const [kind, rival] of Object.entries(RIVALS)) {
  test(`N1-${kind}: the rival runs in full after the claim's label edit; its label stays`, async (t) => {
    const w = world(approvedTicket(), [{ name: 'c-edited', actor: 'C', on: 'edit', when: 'after' }]);
    t.after(w.cleanup);
    const pc = w.runAsync(['claim', '5', 't/A'], { actor: 'C' });
    await reached(w, 'c-edited');
    const r = w.run(rival.argv);
    assert.equal(r.status, 0, r.stderr);
    open(w, 'c-edited');
    const c = await pc;
    const { label } = assertInvariant(w, c.status === 0 ? [] : ['t/A']);
    assert.equal(label, rival.label, 'the rival\'s newer state is never overwritten');
    const ready = w.run(['find-ready']);
    assert.equal(ready.status, 0, ready.stderr);
    assert.deepEqual(ready.json, [], 'a blocked or dropped ticket is never listed as ready');
  });

  test(`N5-${kind}: the rival's label lands while the claim settles; its label stays`, async (t) => {
    const w = world(approvedTicket(), [
      { name: 'c-edited', actor: 'C', on: 'edit', when: 'after' },
      { name: 'w-edited', actor: 'W', on: 'edit', when: 'after' },
    ]);
    t.after(w.cleanup);
    const pc = w.runAsync(['claim', '5', 't/A'], { actor: 'C' });
    await reached(w, 'c-edited');
    const pw = w.runAsync(rival.argv, { actor: 'W' });
    await reached(w, 'w-edited');
    open(w, 'c-edited');
    const c = await pc;
    open(w, 'w-edited');
    const r = await pw;
    assert.equal(r.status, 0, r.stderr);
    const { label } = assertInvariant(w, c.status === 0 ? [] : ['t/A']);
    assert.equal(label, rival.label);
  });

  test(`N2-${kind}: when the winning claim withdraws, the loser's comment never becomes the claim`, async (t) => {
    const w = world(approvedTicket(), [
      { name: 'a-post', actor: 'A', on: 'comment' },
      { name: 'a-reread', actor: 'A', on: 'comments', nth: 2 },
      { name: 'b-post', actor: 'B', on: 'comment' },
      { name: 'w-edit', actor: 'W', on: 'edit' },
    ]);
    t.after(w.cleanup);
    const pa = w.runAsync(['claim', '5', 't/A'], { actor: 'A' });
    const pb = w.runAsync(['claim', '5', 't/B'], { actor: 'B' });
    await reached(w, 'a-post');
    await reached(w, 'b-post');
    const pw = w.runAsync(rival.argv, { actor: 'W' });
    await reached(w, 'w-edit'); // the rival's state comment is in, before both claims
    open(w, 'a-post');
    await reached(w, 'a-reread'); // A's claim comment is in
    open(w, 'b-post');
    const b = await pb;
    assert.equal(b.status, 1);
    assert.match(b.stderr, /lost the claim to t\/A/);
    open(w, 'a-reread');
    const a = await pa;
    assert.equal(a.status, 1);
    assert.match(a.stderr, /the claim was withdrawn/);
    open(w, 'w-edit');
    const r = await pw;
    assert.equal(r.status, 0, r.stderr);
    const { label, got } = assertInvariant(w, ['t/A', 't/B']);
    assert.equal(label, rival.label);
    assert.equal(got.claimed_by, undefined);
    assert.ok(w.read().issues['5'].comments.some((c) => c.body.includes('holder=t/B') && c.body.includes('outcome=lost')), 'the loser\'s comment is kept, marked lost');
  });
}

test('N4-stale: a repair edit held while a write lands never leaves an older label or none', async (t) => {
  const five = issue(5, { state: 'in progress', comments: [
    claimEv(1, '2026-11-10T07:00:00Z', 't/A'),
    stateEv(2, '2026-11-10T07:10:00Z', 'in-progress', 't/A'),
  ] });
  five.labels = ['ax:blocked', 'ax:in-progress'];
  const w = world(five, [{ name: 's-edit', actor: 'S', on: 'edit' }]);
  t.after(w.cleanup);
  const ps = w.runAsync(['stale', '--at', '2026-11-10T09:00Z'], { actor: 'S' });
  await reached(w, 's-edit');
  const r = w.run(['set-state', '5', 'blocked', 'coordinator', '--reason', 'y']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(w.read().issues['5'].labels, ['ax:blocked']);
  open(w, 's-edit');
  const s = await ps;
  assert.equal(s.status, 0, s.stderr);
  const { label } = assertInvariant(w, []);
  assert.equal(label, 'ax:blocked', 'the held repair corrected itself to the newer state');
});

test('free parallel runs: two claims, and a claim against each rival', async () => {
  const pairs = [
    [['claim', '5', 't/A'], ['claim', '5', 't/B']],
    [['claim', '5', 't/A'], RIVALS.set.argv],
    [['claim', '5', 't/A'], RIVALS.close.argv],
  ];
  for (const [x, y] of pairs) {
    for (let i = 0; i < 6; i++) {
      const w = world(approvedTicket());
      try {
        const skew = (i * 53) % 250;
        const [a, b] = await Promise.all([
          delay(i % 2 ? skew : 0).then(() => w.runAsync(x)),
          delay(i % 2 ? 0 : skew).then(() => w.runAsync(y)),
        ]);
        const failed = [];
        if (a.status !== 0) failed.push('t/A');
        if (y[0] === 'claim' && b.status !== 0) failed.push('t/B');
        if (y[0] === 'claim') assert.ok(!(a.status === 0 && b.status === 0), 'two claims never both win');
        assertInvariant(w, failed);
      } finally {
        w.cleanup();
      }
    }
  }
});
