// Tests for skills/build/scripts/plan.mjs (run by scripts/check.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkArgs, slots as rawSlots, readFolder, readJson, runState, decide, conflictRounds, readHeartbeats, withRuntimeHeartbeats, maxJobsFromConfig } from '../../skills/build/scripts/plan.mjs';

const slots = (list, o) => rawSlots(readJson(JSON.stringify(list), 'test'), o);

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../skills/build/scripts/plan.mjs');
const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });

test('one valid input is accepted and echoed', () => {
  const r = run(['args'], 'ACME-10\n');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'args: ok ACME-10\n');
  assert.equal(r.stderr, '');
});

test('one invalid input prints the usage on one line and nothing on stdout', () => {
  const r = run(['args'], 'ACME-10 ACME-11\n');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /exactly one id, got 2.*usage: \/ax:build <parent ticket id>/);
});

test('the accepted grammar, case by case', () => {
  for (const ok of ['ACME-10', 'V1', '34', 'a_b', ' V1 ', 'V1\n']) assert.ok(checkArgs(ok).id, ok);
  for (const bad of ['', '\n', '   ', 'V1 V2', 'V1,V2', 'V1\tV2', '"V1"', 'V1;rm', 'V1\n\n', 'ÄCME-1', '../V1', 'V1.md', 'V1\nV2']) {
    assert.ok(checkArgs(bad).reason, JSON.stringify(bad));
  }
});

test('arguments on the command line instead of stdin are refused', () => {
  const r = run(['args', 'V1']);
  assert.equal(r.status, 2);
});

const T = (o) => ({ wave: 1, owns: [], blocked_by: [], parent: 'P', state: 'approved', ...o });
const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);

test('a claimed ticket keeps its slot without a heartbeat; it is only flagged', () => {
  const tickets = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T11:55Z', owns: ['a/'] }),
    T({ id: 'B', state: 'in progress', claimed_by: 't/B-b', heartbeat_at: '2026-11-11T11:30Z', owns: ['b/'] }),
    T({ id: 'C', state: 'in progress', owns: ['c/'] }),
    T({ id: 'D', owns: ['b/x'] }),
    T({ id: 'E', owns: ['e/'] }),
    T({ id: 'F', owns: ['f/'] }),
  ];
  const r = slots(tickets, { parent: 'P', limit: 4, nowMs: NOW });
  assert.deepEqual(r.running, ['A']);
  assert.deepEqual(r.claimed_not_running.map((n) => [n.id, n.why]), [['B', 'no heartbeat for 30 min'], ['C', 'no heartbeat recorded']]);
  assert.deepEqual(r.slot_holders, ['A', 'B', 'C']);
  assert.equal(r.free_slots, 1);
  assert.deepEqual(r.start, ['E']);
  assert.deepEqual(r.skipped.map((s) => s.id), ['D', 'F']);
});

test('a quiet live worker at 11 minutes still holds its slot', () => {
  const tickets = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T11:49Z', owns: ['a/'] }),
    T({ id: 'B', owns: ['b/'] }),
  ];
  const r = slots(tickets, { parent: 'P', limit: 1, nowMs: NOW });
  assert.deepEqual(r.running, []);
  assert.deepEqual(r.claimed_not_running.map((n) => [n.id, n.why]), [['A', 'no heartbeat for 11 min']]);
  assert.equal(r.free_slots, 0);
  assert.deepEqual(r.start, []);
  assert.match(r.skipped[0].reason, /no free slot \(1 of 1 in use\)/);
});

test('a paused ticket holds a slot; verifying and blocked ones do not', () => {
  const tickets = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'paused', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T09:00Z', owns: ['a/'] }),
    T({ id: 'V', state: 'verifying', claimed_by: 't/V-v', heartbeat_at: '2026-11-11T09:00Z', owns: ['v/'] }),
    T({ id: 'K', state: 'blocked', claimed_by: 't/K-k', heartbeat_at: '2026-11-11T09:00Z', owns: ['k/'] }),
    T({ id: 'B', owns: ['b/'] }),
  ];
  const r = slots(tickets, { parent: 'P', limit: 2, nowMs: NOW });
  assert.deepEqual(r.slot_holders, ['A']);
  assert.equal(r.free_slots, 1);
  assert.deepEqual(r.start, ['B']);
});

test('only the parent\'s children start, a blocker must be merged, and a parent id is checked', () => {
  const tickets = [
    { id: 'P', state: 'approved', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'merged' }),
    T({ id: 'B', blocked_by: ['A'], owns: ['b/'] }),
    T({ id: 'C', blocked_by: ['B'], owns: ['c/'] }),
    { ...T({ id: 'X', owns: ['x/'] }), parent: 'Q' },
    { id: 'Q', state: 'approved', wave: 0, owns: [], blocked_by: [] },
  ];
  const r = slots(tickets, { parent: 'P', limit: 4, nowMs: NOW });
  assert.deepEqual(r.start, ['B']);
  assert.throws(() => slots(tickets, { parent: 'B', limit: 4, nowMs: NOW }), /child ticket/);
  assert.throws(() => slots(tickets, { parent: 'Z', limit: 4, nowMs: NOW }), /not a ticket/);
});

test('reads a plain-files folder with heartbeats', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-plan-'));
  try {
    fs.writeFileSync(path.join(dir, 'P.md'), '---\nid: P\ntitle: Parent\nstate: approved\nwave: 0\nowns: []\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\n---\n# P: Parent\n');
    fs.writeFileSync(path.join(dir, 'A.md'), '---\nid: A\ntitle: A\nstate: in progress\nwave: 1\nparent: P\nowns: []\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\nclaimed_by: t/A-a\nclaimed_at: "2026-11-11T11:00Z"\nheartbeat_at: "2026-11-11T11:58Z"\nlease_until: "2026-11-11T12:58Z"\n---\n# A: A\n');
    assert.equal(readFolder(dir).find((t) => t.id === 'A').heartbeat_at, '2026-11-11T11:58Z');
    const r = run(['slots', '--parent', 'P', '--tickets', dir, '--now', '2026-11-11T12:00Z', '--json']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).running, ['A']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// "Recount, then launch": each launch reads a fresh count that includes the launch before it.
const recount = (list, forId, run = null) => {
  const tickets = readJson(JSON.stringify(list), 'test');
  return decide(rawSlots(tickets, { parent: 'P', limit: 2, nowMs: NOW }), tickets, { run, forId });
};
const ACTIVE = { state: 'active', line: 1 };

test('two relaunches in one pass at the limit start at most one', () => {
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T11:58Z', owns: ['a/'] }),
    T({ id: 'F', state: 'verifying', claimed_by: 't/F-f', heartbeat_at: '2026-11-11T11:00Z', owns: ['f/'] }),
    T({ id: 'K', state: 'blocked', claimed_by: 't/K-k', heartbeat_at: '2026-11-11T11:00Z', owns: ['k/'] }),
  ];
  const first = recount(list, 'F', ACTIVE);
  assert.equal(first.launch.ok, true, first.launch.why);
  // The fix round moves F to "in progress" right before its launch.
  list.find((t) => t.id === 'F').state = 'in progress';
  const second = recount(list, 'K', ACTIVE);
  assert.equal(second.launch.ok, false);
  assert.match(second.launch.why, /no free slot \(2 of 2 in use\)/);
  // A new ticket after both is refused the same way.
  list.push(T({ id: 'N', owns: ['n/'] }));
  assert.equal(recount(list, 'N', ACTIVE).launch.ok, false);
});

test('a restart keeps its own slot; a paused ticket waits for /ax:resume', () => {
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T11:00Z', owns: ['a/'] }),
    T({ id: 'Z', state: 'paused', claimed_by: 't/Z-z', heartbeat_at: '2026-11-11T09:00Z', owns: ['z/'] }),
  ];
  assert.equal(recount(list, 'A', ACTIVE).launch.ok, true);
  const z = recount(list, 'Z', ACTIVE);
  assert.equal(z.launch.ok, false);
  assert.match(z.launch.why, /only through \/ax:resume/);
  assert.deepEqual(z.paused, ['Z']);
});

test('a relaunch with no claim waits while another ticket holds its files', () => {
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'K', state: 'blocked', owns: ['src/lib/'] }),
    T({ id: 'G', state: 'verifying', claimed_by: 't/G-g', owns: ['src/lib/date.ts'] }),
  ];
  const r = recount(list, 'K', ACTIVE);
  assert.equal(r.launch.ok, false);
  assert.match(r.launch.why, /owns overlap with G/);
});

test('the run state comes from the last run-level line', () => {
  const log = (...lines) => lines.map((l) => `${l}\n`).join('');
  assert.equal(runState('').state, 'none');
  assert.equal(runState(log('2026-11-11T10:00Z run-start P /ax:build P, limit 2')).state, 'active');
  assert.equal(runState(log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z paused - owner leaving', '  A t/A-a 1234567 tests')).state, 'paused');
  assert.equal(runState(log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z paused - x', '2026-11-11T12:00Z resumed - A continues')).state, 'active');
  assert.equal(runState(log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z stopped - stop')).state, 'stopped');
  // A ticket-level stop or pause is not a run-level line.
  assert.equal(runState(log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z stopped A stop A', '2026-11-11T11:01Z paused A x')).state, 'active');
  assert.equal(runState(log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z run-end P all done')).state, 'ended');
  assert.throws(() => runState('not a line\n'), /run log line 1/);
});

test('a pass after a paused line starts nothing (command line, plain files)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-plan-'));
  try {
    const tickets = path.join(dir, 'tickets');
    fs.mkdirSync(tickets);
    const head = (id, extra) => `---\nid: ${id}\ntitle: ${id}\n${extra}wave: 1\nowns:\n  - ${id.toLowerCase()}/\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\n---\n# ${id}: ${id}\n`;
    fs.writeFileSync(path.join(tickets, 'P.md'), '---\nid: P\ntitle: Parent\nstate: in progress\nwave: 0\nowns: []\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\n---\n# P: Parent\n');
    fs.writeFileSync(path.join(tickets, 'B.md'), head('B', 'state: approved\nparent: P\n'));
    const log = path.join(dir, 'run-log.md');
    fs.writeFileSync(log, '2026-11-11T10:00Z run-start P /ax:build P, limit 2\n');
    const args = ['slots', '--parent', 'P', '--tickets', tickets, '--limit', '2', '--now', '2026-11-11T12:00Z', '--run-log', log];
    let r = run([...args, '--for', 'B']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^start: B$/m);
    assert.match(r.stdout, /^launch: ok B: /m);
    fs.appendFileSync(log, '2026-11-11T11:00Z paused - owner leaving\n');
    r = run(args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^start: none$/m);
    assert.match(r.stdout, /^run: paused; start nothing$/m);
    r = run([...args, '--for', 'B']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^launch: wait B: run is paused \(run log line 2\); start nothing$/m);
    assert.equal(run(['run', '--run-log', log]).stdout, 'run: paused\n');
    // A missing run log never reads as an active run.
    assert.equal(run([...args.slice(0, -1), path.join(dir, 'nope.md')]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Merge-conflict rounds (merge-ticket "Conflicts", routes 2 and 4) relaunch through the same recount.
test('a merge-conflict round is due until its worker is relaunched, and recounts like any relaunch', () => {
  const log = [
    '2026-11-11T10:00Z run-start P /ax:build P, limit 2',
    '2026-11-11T11:00Z failed X merge conflict rebasing 1234567 onto 89abcde: src/x.ts',
    '2026-11-11T11:01Z failed Y merge check fails rebasing 1234567 onto 89abcde: npm test',
    '2026-11-11T11:02Z failed Z merge conflict rebasing 1234567 onto 89abcde: z.ts',
    '2026-11-11T11:03Z started Z worker launched, merge-conflict round',
    '2026-11-11T11:04Z failed W round 1: item 2',
  ].join('\n') + '\n';
  assert.deepEqual(conflictRounds(log), ['X', 'Y']);
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T11:58Z', owns: ['a/'] }),
    T({ id: 'F', state: 'in progress', claimed_by: 't/F-f', heartbeat_at: '2026-11-11T11:58Z', owns: ['f/'] }),
    T({ id: 'X', state: 'verifying', claimed_by: 't/X-x', heartbeat_at: '2026-11-11T11:00Z', owns: ['x/'] }),
  ];
  const tickets = readJson(JSON.stringify(list), 'test');
  // At the limit the conflict round waits; the ticket stays verifying.
  const full = decide(rawSlots(tickets, { parent: 'P', limit: 2, nowMs: NOW }), tickets, { run: runState(log), forId: 'X', runText: log });
  assert.deepEqual(full.conflict_rounds, ['X']);
  assert.equal(full.launch.ok, false);
  assert.match(full.launch.why, /no free slot \(2 of 2 in use\)/);
  // With a slot free it may relaunch.
  const one = decide(rawSlots(tickets, { parent: 'P', limit: 3, nowMs: NOW }), tickets, { run: runState(log), forId: 'X', runText: log });
  assert.equal(one.launch.ok, true);
  // After a pause it waits, slot or not.
  const paused = log + '2026-11-11T11:30Z paused - owner leaving\n';
  const p = decide(rawSlots(tickets, { parent: 'P', limit: 3, nowMs: NOW }), tickets, { run: runState(paused), forId: 'X', runText: paused });
  assert.equal(p.launch.ok, false);
  assert.match(p.launch.why, /run is paused/);
});

test('the conflict round shows on the command line and two of them at the limit start one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-plan-'));
  try {
    const tickets = path.join(dir, 'tickets');
    fs.mkdirSync(tickets);
    const t = (id, extra) => `---\nid: ${id}\ntitle: ${id}\n${extra}wave: 1\nparent: P\nowns:\n  - ${id.toLowerCase()}/\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\n---\n# ${id}: ${id}\n`;
    fs.writeFileSync(path.join(tickets, 'P.md'), '---\nid: P\ntitle: Parent\nstate: in progress\nwave: 0\nowns: []\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\n---\n# P: Parent\n');
    fs.writeFileSync(path.join(tickets, 'A.md'), t('A', 'state: in progress\nclaimed_by: t/A-a\nclaimed_at: "2026-11-11T11:00Z"\nheartbeat_at: "2026-11-11T11:58Z"\nlease_until: "2026-11-11T12:58Z"\n'));
    fs.writeFileSync(path.join(tickets, 'X.md'), t('X', 'state: verifying\n'));
    fs.writeFileSync(path.join(tickets, 'K.md'), t('K', 'state: verifying\n'));
    const log = path.join(dir, 'run-log.md');
    fs.writeFileSync(log, '2026-11-11T10:00Z run-start P x\n2026-11-11T11:00Z failed X merge conflict rebasing 1234567 onto 89abcde: x/a.ts\n2026-11-11T11:01Z failed K merge conflict rebasing 1234567 onto 89abcde: k/a.ts\n');
    const args = ['slots', '--parent', 'P', '--tickets', tickets, '--limit', '2', '--now', '2026-11-11T12:00Z', '--run-log', log];
    let r = run(args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^conflict rounds due: K, X$/m);
    r = run([...args, '--for', 'X']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    // The coordinator takes X's slot, then recounts for K.
    fs.writeFileSync(path.join(tickets, 'X.md'), t('X', 'state: in progress\nclaimed_by: t/X-x\nclaimed_at: "2026-11-11T12:00Z"\nheartbeat_at: "2026-11-11T12:00Z"\nlease_until: "2026-11-11T13:00Z"\n'));
    r = run([...args, '--for', 'K']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^launch: wait K: no free slot \(2 of 2 in use\)$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Batches (decision 2026-11-24, "Small related tickets are built and verified as a batch").
const batchCheck = (list, batch, run = ACTIVE, limit = 2) => {
  const tickets = readJson(JSON.stringify(list), 'test');
  return decide(rawSlots(tickets, { parent: 'P', limit, nowMs: NOW }), tickets, { run, batch });
};

test('a batch of three tickets on one branch holds one slot, and each counts as running', () => {
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-forms', heartbeat_at: '2026-11-11T11:58Z', owns: ['a/'] }),
    T({ id: 'B', state: 'in progress', claimed_by: 't/A-forms', owns: ['b/'] }),
    T({ id: 'C', state: 'in progress', claimed_by: 't/A-forms', owns: ['c/'] }),
    T({ id: 'N', owns: ['n/'] }),
  ];
  const r = slots(list, { parent: 'P', limit: 2, nowMs: NOW });
  assert.equal(r.slots_used, 1);
  assert.equal(r.free_slots, 1);
  assert.deepEqual(r.slot_holders, ['A', 'B', 'C']);
  assert.deepEqual(r.running, ['A', 'B', 'C']);
  assert.deepEqual(r.claimed_not_running, []);
  assert.deepEqual(r.start, ['N']);
  assert.equal(r.children_total, 4);
});

test('a batch launches on one free slot; a blocker inside the batch must come first', () => {
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', heartbeat_at: '2026-11-11T11:58Z', owns: ['a/'] }),
    T({ id: 'D', owns: ['d/'] }),
    T({ id: 'E', owns: ['e/'], blocked_by: ['D'] }),
    T({ id: 'F', owns: ['f/'] }),
  ];
  const ok = batchCheck(list, ['D', 'E', 'F']);
  assert.equal(ok.launch.ok, true, ok.launch.why);
  assert.match(ok.launch.why, /one slot for 3 tickets \(2 of 2 once launched\)/);
  const order = batchCheck(list, ['E', 'D']);
  assert.equal(order.launch.ok, false);
  assert.match(order.launch.why, /E is blocked by D, which comes later in the batch/);
  // No free slot once another holder starts.
  list.push(T({ id: 'G', state: 'in progress', claimed_by: 't/G-g', owns: ['g/'] }));
  const full = batchCheck(list, ['D', 'F']);
  assert.equal(full.launch.ok, false);
  assert.match(full.launch.why, /no free slot \(2 of 2 in use\)/);
});

test('a batch waits on overlap with outside work, a blocker outside it, or a paused run', () => {
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'H', state: 'verifying', claimed_by: 't/H-h', owns: ['src/lib/'] }),
    T({ id: 'D', owns: ['src/lib/date.ts'] }),
    T({ id: 'F', owns: ['f/'] }),
    T({ id: 'K', owns: ['k/'], blocked_by: ['H'] }),
    T({ id: 'M', state: 'merged', owns: ['m/'] }),
  ];
  assert.match(batchCheck(list, ['D', 'F']).launch.why, /D: owns overlap with H/);
  assert.match(batchCheck(list, ['F', 'K']).launch.why, /K: blocker H is verifying/);
  assert.match(batchCheck(list, ['F', 'M']).launch.why, /M is merged, not approved/);
  assert.match(batchCheck(list, ['F', 'X']).launch.why, /X is not a ticket here/);
  assert.match(batchCheck(list, ['F', 'K'], { state: 'paused', line: 3 }).launch.why, /run is paused/);
});

test('--batch on the command line: exit 0 or 1, and its usage rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-batch-'));
  const list = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'D', owns: ['d/'] }),
    T({ id: 'F', owns: ['f/'] }),
  ];
  const json = path.join(dir, 'tickets.json');
  fs.writeFileSync(json, JSON.stringify(list));
  const log = path.join(dir, 'run-log.md');
  fs.writeFileSync(log, '2026-11-11T09:00Z run-start P /ax:build P, limit 2\n');
  const ok = run(['slots', '--parent', 'P', '--from', json, '--run-log', log, '--now', '2026-11-11T12:00Z', '--batch', 'D,F']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /launch: ok D,F: one slot for 2 tickets/);
  assert.match(ok.stdout, /children: 2/);
  fs.appendFileSync(log, '2026-11-11T10:00Z paused - owner away\n');
  assert.equal(run(['slots', '--parent', 'P', '--from', json, '--run-log', log, '--batch', 'D,F']).status, 1);
  for (const bad of [['--batch', 'D'], ['--batch', 'D,D'], ['--batch', 'D, F'], ['--batch', 'D,F', '--for', 'D']]) {
    const r = run(['slots', '--parent', 'P', '--from', json, ...bad]);
    assert.equal(r.status, 2, bad.join(' '));
  }
});

test('a runtime heartbeat makes a claimed ticket running; the later of the two counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-plan-hb-'));
  const hb = path.join(dir, 'heartbeats.jsonl');
  fs.writeFileSync(hb, '{"t":"2026-11-11T11:20:00.000Z","ticket":"A","job":"build-a"}\n{"t":"2026-11-11T11:57:30.000Z","ticket":"A","job":"build-a"}\n{"t":"2026-11-11T11:00:00.000Z","ticket":"B","job":"build-b"}\n{"t":"2026-11-11T11:58:00.000Z","ticket":"C","job":"build-c"}\n');
  fs.mkdirSync(path.join(dir, 'jobs'));
  for (const [id, state] of [['build-a', 'running'], ['build-b', 'running'], ['build-c', 'cancelled']]) fs.writeFileSync(path.join(dir, 'jobs', `${id}.json`), JSON.stringify({ id, state }));
  const beats = readHeartbeats(hb);
  assert.equal(beats.has('C'), false, 'a fresh heartbeat of a job that is no longer running does not count');
  assert.equal(beats.get('A'), '2026-11-11T11:57:30Z');
  const tickets = readJson(JSON.stringify([
    { id: 'P', title: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    T({ id: 'A', state: 'in progress', claimed_by: 't/A-a', owns: ['a/'] }),
    T({ id: 'B', state: 'in progress', claimed_by: 't/B-b', heartbeat_at: '2026-11-11T11:55Z', owns: ['b/'] }),
  ]), 'test');
  const r = rawSlots(withRuntimeHeartbeats(tickets, beats), { parent: 'P', limit: 4, nowMs: NOW });
  assert.deepEqual(r.running, ['A', 'B'], 'B keeps its own, later heartbeat');
  assert.deepEqual(readHeartbeats(path.join(dir, 'none.jsonl')), new Map());
  fs.writeFileSync(hb, 'oops\n');
  assert.throws(() => readHeartbeats(hb), /heartbeats\.jsonl:1: not a JSON line/);
});

test('the slot limit from settings is runtime.max_jobs, never parallel_limit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-plan-cfg-'));
  const cfg = path.join(dir, 'config.yml');
  fs.writeFileSync(cfg, 'version: 1\nparallel_limit: 9\nruntime:\n  max_jobs: 2\n');
  assert.equal(maxJobsFromConfig(cfg), 2);
  fs.writeFileSync(cfg, 'version: 1\nparallel_limit: 9\n');
  assert.equal(maxJobsFromConfig(cfg), 4, 'the runtime default');
});

test('a ticket resumed alone is reported, so the pass does not pause the run again', () => {
  const log = (...lines) => lines.map((l) => `${l}\n`).join('');
  const text = log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z stopped - stop', '2026-11-11T11:05Z resumed A continues from none');
  assert.deepEqual(runState(text), { state: 'stopped', line: 2, resumed: ['A'] });
  assert.deepEqual(runState(log('2026-11-11T10:00Z run-start P x', '2026-11-11T11:00Z paused - x', '2026-11-11T11:05Z resumed A go', '2026-11-11T11:06Z stopped - again')).resumed, []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-plan-'));
  fs.writeFileSync(path.join(dir, 'run-log.md'), text);
  const r = run(['run', '--run-log', path.join(dir, 'run-log.md')]);
  assert.equal(r.stdout, 'run: stopped\nresumed tickets: A\n');
});
