// Tests for plan.mjs. Run: node --test skills/build/scripts/plan.test.mjs
// It sits next to the script because this skill's ticket owns only skills/build/;
// moving it to tests/build/ (so that scripts/check.mjs runs it) is a follow-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkArgs, slots as rawSlots, readFolder, readJson } from './plan.mjs';

const slots = (list, o) => rawSlots(readJson(JSON.stringify(list), 'test'), o);

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plan.mjs');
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
