// The invariant after every command (T45 fix round 1), success or failure: the ticket
// has exactly one ax:<state> label, no orphaned claim comment, and no write stuck in
// flight (a later write is not "lock busy"). The scripted cases are the interleavings of
// the T45 round-1 verdict (A, C, I), each process held at an exact gh call by the fake
// gh's per-process gates; the last test runs claim and a rival freely in parallel many
// times. No network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, issue, event } from './helpers.mjs';

const delay = (ms) => new Promise((r) => { setTimeout(r, ms); });
const stateEv = (id, at, to, actor) => event(id, at, { kind: 'state', to, actor }, `${to} (by ${actor})`);
const approvedTicket = () => issue(5, { comments: [stateEv(1, '2026-11-10T08:00:00Z', 'approved', 'coordinator')] });

function world(gates = []) {
  return setup({
    issues: { 1: issue(1, { parent: null, state: 'in progress' }), 5: approvedTicket() },
    gates: gates.map((g) => ({ when: 'before', ...g, arrived: false, open: false })),
  });
}

async function reached(w, name, proc) {
  const deadline = Date.now() + 15000;
  for (;;) {
    if (w.read().gates.find((g) => g.name === name).arrived) return true;
    if (proc && proc.done) return false;
    if (Date.now() > deadline) throw new Error(`gate ${name} never reached`);
    await delay(20);
  }
}
const open = (w, name) => w.write((s) => { s.gates.find((g) => g.name === name).open = true; });
function track(p) {
  const out = p.then((r) => { out.done = true; return r; });
  out.done = false;
  return out;
}

// The rival is another coordinator (`set-state blocked`) or the owner (`close dropped`).
const RIVALS = {
  set: { argv: ['set-state', '5', 'blocked', 'coordinator', '--reason', 'a question'], label: 'ax:blocked' },
  close: { argv: ['close', '5', 'dropped', 'owner'], label: 'ax:dropped' },
};

function assertInvariant(w, claimStatus) {
  const s = w.read().issues['5'];
  const labels = s.labels.filter((l) => l.startsWith('ax:'));
  assert.equal(labels.length, 1, `exactly one state label, got ${labels.join(', ')}`);
  const got = w.run(['get', '5']);
  assert.equal(got.status, 0, got.stderr);
  if (claimStatus !== 0) {
    assert.notEqual(got.json.claimed_by, 't/A', 'a failed claim leaves no claim');
    assert.ok(s.comments.every((c) => !c.body.includes('holder=t/A')), 'a failed claim leaves no claim comment');
  }
  const later = w.run(['log', '5', 'decision', 'owner', '--detail', 'checked after the race']);
  assert.equal(later.status, 0, `no write is stuck in flight: ${later.stderr}`);
  return got.json;
}

for (const [kind, rival] of Object.entries(RIVALS)) {
  test(`A-${kind}: each sees the other's comment; the claim wins and the rival retries after it`, async (t) => {
    const w = world([
      { name: 'w-post', actor: 'W', on: 'comment' },
      { name: 'w-delete', actor: 'W', on: 'delete' },
      { name: 'c-final', actor: 'C', on: 'comments', nth: 3 },
    ]);
    t.after(w.cleanup);
    const pw = track(w.runAsync(rival.argv, { actor: 'W' }));
    await reached(w, 'w-post');
    const pc = track(w.runAsync(['claim', '5', 't/A'], { actor: 'C' }));
    await reached(w, 'c-final', pc);
    open(w, 'w-post');
    await reached(w, 'w-delete', pw);
    open(w, 'c-final');
    const c = await pc;
    open(w, 'w-delete');
    const r = await pw;
    assert.equal(c.status, 0, c.stderr);
    assert.equal(r.status, 0, r.stderr);
    const got = assertInvariant(w, c.status);
    assert.equal(`ax:${got.state.replace(/ /g, '-')}`, rival.label, 'the rival acted after the claim');
  });

  test(`C-${kind}: the rival reads in progress and posts before the claim's final re-read`, async (t) => {
    const w = world([
      { name: 'c-final', actor: 'C', on: 'comments', nth: 3 },
      { name: 'w-posted', actor: 'W', on: 'comments', nth: 2 },
    ]);
    t.after(w.cleanup);
    const pc = track(w.runAsync(['claim', '5', 't/A'], { actor: 'C' }));
    await reached(w, 'c-final', pc);
    const pw = track(w.runAsync(rival.argv, { actor: 'W' }));
    await reached(w, 'w-posted', pw);
    open(w, 'c-final');
    const c = await pc;
    open(w, 'w-posted');
    const r = await pw;
    assert.equal(c.status, 0, c.stderr);
    assert.equal(r.status, 0, r.stderr);
    assertInvariant(w, c.status);
  });

  test(`I-${kind}: the claim's re-read sees the rival's comment after its claim`, async (t) => {
    const w = world([
      { name: 'w-post', actor: 'W', on: 'comment' },
      { name: 'w-delete', actor: 'W', on: 'delete' },
      { name: 'c-reread', actor: 'C', on: 'comments', nth: 2 },
    ]);
    t.after(w.cleanup);
    const pw = track(w.runAsync(rival.argv, { actor: 'W' }));
    await reached(w, 'w-post');
    const pc = track(w.runAsync(['claim', '5', 't/A'], { actor: 'C' }));
    await reached(w, 'c-reread', pc);
    open(w, 'w-post');
    await reached(w, 'w-delete', pw);
    open(w, 'c-reread');
    const c = await pc;
    open(w, 'w-delete');
    const r = await pw;
    assert.equal(r.status, 0, r.stderr);
    assertInvariant(w, c.status);
  });

  test(`free parallel claim vs ${kind}: the invariant holds in every run`, async (t) => {
    for (let i = 0; i < 10; i++) {
      const w = world();
      try {
        const skew = (i * 37) % 300;
        const first = i % 2 === 0;
        const [c, r] = await Promise.all([
          delay(first ? 0 : skew).then(() => w.runAsync(['claim', '5', 't/A'])),
          delay(first ? skew : 0).then(() => w.runAsync(rival.argv)),
        ]);
        assertInvariant(w, c.status);
        assert.ok(c.status === 0 || r.status === 0, `run ${i}: at least one write lands (${c.stderr} | ${r.stderr})`);
      } finally {
        w.cleanup();
      }
    }
  });
}
