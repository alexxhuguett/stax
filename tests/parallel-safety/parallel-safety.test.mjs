// Tests for scripts/parallel-safety.mjs: overlaps, surfaces, readiness, slots.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPlan, normalizeTicket, pathsOverlap } from '../../scripts/parallel-safety.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const SCRIPT = path.join(ROOT, 'scripts/parallel-safety.mjs');
const PLAIN = path.join(here, 'fixtures/plain');

const run = (args, input) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', input, cwd: ROOT });
const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

/** A child ticket with sensible defaults. */
const t = (id, o = {}) => normalizeTicket({ id, state: 'approved', wave: 1, parent: 'P', owns: [], blocked_by: [], ...o }, id);
const parent = (o = {}) => normalizeTicket({ id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [], ...o }, 'P');
const plan = (tickets, limit = 4) => checkPlan([parent(), ...tickets], limit);

// ---- Paths ----

test('path overlap: same file, folder above file, siblings', () => {
  assert.equal(pathsOverlap('src/a.ts', 'src/a.ts'), true);
  assert.equal(pathsOverlap('src/', 'src/a/b.ts'), true);
  assert.equal(pathsOverlap('src/a/b.ts', 'src/'), true);
  assert.equal(pathsOverlap('src/a', 'src/a/b.ts'), true, 'a path without "/" above another is still above it');
  assert.equal(pathsOverlap('./src/a.ts', 'src/a.ts'), true);
  assert.equal(pathsOverlap('src/a.ts', 'src/ab.ts'), false);
  assert.equal(pathsOverlap('src/a/', 'src/ab/'), false);
  assert.equal(pathsOverlap('docs/x.md', 'src/x.md'), false);
});

test('bad owns entries fail loudly', () => {
  assert.throws(() => t('A', { owns: ['/etc/passwd'] }), /absolute/);
  assert.throws(() => t('A', { owns: ['src/../x'] }), /contains "\.\."/);
  assert.throws(() => t('A', { owns: ['./'] }), /whole repo/);
  assert.throws(() => t('A', { owns: [''] }), /empty/);
});

// ---- Plan overlaps ----

test('overlapping files in one wave are reported, exit 1', () => {
  const r = plan([t('A', { owns: ['src/a.ts', 'src/b.ts'] }), t('B', { owns: ['src/b.ts'] })]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.overlaps, [{ wave: 1, tickets: ['A', 'B'], paths: [['src/b.ts', 'src/b.ts']] }]);
});

test('a folder overlapping a file in one wave is reported', () => {
  const r = plan([t('A', { owns: ['src/orders/'] }), t('B', { owns: ['src/orders/list.ts'] })]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.overlaps[0].paths, [['src/orders/', 'src/orders/list.ts']]);
});

test('the same surface in one wave is a conflict even without shared files', () => {
  const r = plan([t('A', { owns: ['src/a/'], surface: 'checkout' }), t('B', { owns: ['src/b/'], surface: 'checkout' })]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.overlaps, []);
  assert.deepEqual(r.surface_conflicts, [{ wave: 1, tickets: ['A', 'B'], surface: 'checkout' }]);
});

test('overlaps across waves, or between tickets in sequence, are not plan conflicts', () => {
  const r = plan([
    t('A', { owns: ['src/a/'], wave: 1 }),
    t('B', { owns: ['src/a/x.ts'], wave: 2 }),
    t('C', { owns: ['src/c/'], surface: 'home' }),
    t('D', { owns: ['src/d/'] }),
    t('E', { owns: ['src/c/e.ts'], surface: 'home', blocked_by: ['D'] }),
    t('F', { owns: ['src/c/e.ts'], blocked_by: ['E'] }),
  ]);
  // E waits on D only, so C and E could run together: a conflict.
  assert.deepEqual(r.overlaps.map((o) => o.tickets), [['C', 'E'], ['C', 'F']]);
  assert.deepEqual(r.surface_conflicts.map((o) => o.tickets), [['C', 'E']]);
  // F waits on E (directly): in sequence, listed but not a conflict.
  assert.deepEqual(r.sequenced.map((o) => o.tickets), [['E', 'F']]);
  const r2 = plan([
    t('C', { owns: ['src/c/'], surface: 'home' }),
    t('E', { owns: ['src/c/e.ts'], surface: 'home', blocked_by: ['X'] }),
    t('X', { owns: ['src/x/'], blocked_by: ['C'] }),
  ]);
  assert.equal(r2.ok, true, 'E waits on C through X');
  assert.deepEqual(r2.sequenced.map((o) => o.tickets), [['C', 'E']]);
});

test('dropped and parent tickets are ignored in overlap checks', () => {
  const r = checkPlan([
    parent({ owns: ['src/'] }),
    t('A', { owns: ['src/a.ts'] }),
    t('B', { owns: ['src/a.ts'], state: 'dropped' }),
  ], 4);
  assert.equal(r.ok, true);
});

test('a clean plan passes', () => {
  const r = plan([t('A', { owns: ['src/a/'] }), t('B', { owns: ['src/b/'], surface: 'b' }), t('C', { owns: ['tests/c/'], surface: 'c' })]);
  assert.equal(r.ok, true);
  assert.deepEqual([r.overlaps, r.surface_conflicts, r.running_conflicts], [[], [], []]);
  assert.deepEqual(r.may_start, ['A', 'B', 'C']);
});

// ---- May start now ----

test('free slots come from tickets in progress, not from merges', () => {
  const r = plan([
    t('A', { state: 'in progress', owns: ['a/'] }),
    t('B', { state: 'in progress', owns: ['b/'] }),
    t('M1', { state: 'merged', owns: ['m1/'] }),
    t('M2', { state: 'merged', owns: ['m2/'] }),
    t('M3', { state: 'merged', owns: ['m3/'] }),
    t('V', { state: 'verifying', owns: ['v/'] }),
    t('TP', { state: 'taste pending', owns: ['tp/'] }),
    t('R1', { owns: ['r1/'] }),
    t('R2', { owns: ['r2/'] }),
    t('R3', { owns: ['r3/'] }),
  ], 3);
  assert.deepEqual(r.running, ['A', 'B'], 'the parent ticket in progress holds no slot');
  assert.equal(r.free_slots, 1, 'three merges free nothing beyond what is not running');
  assert.deepEqual(r.may_start, ['R1']);
  assert.deepEqual(r.not_startable.map((x) => x.id), ['R2', 'R3']);
  assert.match(r.not_startable[0].reason, /parallel limit reached \(3 of 3 slots in use\)/);
});

test('the limit reached: nothing may start', () => {
  const r = plan([t('A', { state: 'in progress', owns: ['a/'] }), t('B', { state: 'in progress', owns: ['b/'] }), t('C', { owns: ['c/'] })], 2);
  assert.equal(r.free_slots, 0);
  assert.deepEqual(r.may_start, []);
  assert.deepEqual(r.not_startable, [{ id: 'C', reason: 'parallel limit reached (2 of 2 slots in use)' }]);
  assert.equal(r.ok, true, 'a full limit is not a plan error');
});

test('a paused ticket holds its slot and its files', () => {
  const r = plan([t('A', { state: 'paused', owns: ['src/a/'] }), t('B', { owns: ['src/a/b.ts'] }), t('C', { owns: ['c/'] })], 2);
  assert.deepEqual(r.running, ['A']);
  assert.equal(r.free_slots, 1);
  assert.deepEqual(r.may_start, ['C']);
  assert.deepEqual(r.not_startable, [{ id: 'B', reason: 'owns src/a/b.ts, overlapping src/a/ held by A' }]);
});

test('a blocked ticket cannot start', () => {
  const r = plan([
    t('A', { state: 'in progress', owns: ['a/'] }),
    t('B', { owns: ['b/'], blocked_by: ['A'] }),
    t('C', { state: 'blocked', owns: ['c/'] }),
    t('D', { owns: ['d/'], blocked_by: ['C'] }),
  ]);
  assert.deepEqual(r.may_start, []);
  assert.deepEqual(r.waiting, [
    { id: 'B', reason: 'blocker A is in progress' },
    { id: 'D', reason: 'blocker C is blocked' },
  ]);
  assert.equal(r.free_slots, 3, 'a blocked ticket holds no slot');
});

test('readiness: taste pending counts as merged except on the same surface; dropped never counts', () => {
  const r = plan([
    t('T', { state: 'taste pending', owns: ['t/'], surface: 'home' }),
    t('A', { owns: ['a/'], blocked_by: ['T'] }),
    t('B', { owns: ['b/'], blocked_by: ['T'], surface: 'home' }),
    t('X', { state: 'dropped', owns: ['x/'] }),
    t('C', { owns: ['c/'], blocked_by: ['X'] }),
  ]);
  assert.deepEqual(r.may_start, ['A']);
  assert.deepEqual(r.waiting, [
    { id: 'B', reason: 'blocker T is taste pending on the same surface "home"' },
    { id: 'C', reason: 'blocker X was dropped, needs replanning' },
  ]);
});

test('ready tickets that collide with running work or each other wait', () => {
  const r = plan([
    t('A', { state: 'verifying', owns: ['src/a/'], surface: 'home' }),
    t('K', { state: 'blocked', owns: ['src/k/'], claimed_by: 't/K-x' }),
    t('B', { owns: ['src/b/'], surface: 'home', wave: 2 }),
    t('C', { owns: ['src/k/c.ts'], wave: 2 }),
    t('D', { owns: ['src/d/'], wave: 2 }),
    t('E', { owns: ['src/d/e.ts'], wave: 2, blocked_by: [] }),
  ]);
  assert.deepEqual(r.may_start, ['D']);
  assert.deepEqual(r.not_startable, [
    { id: 'B', reason: 'surface "home" is in use by A' },
    { id: 'C', reason: 'owns src/k/c.ts, overlapping src/k/ held by K' },
    { id: 'E', reason: 'owns src/d/e.ts, overlapping src/d/ held by D' },
  ]);
  assert.equal(r.ok, false, 'D and E overlap in wave 2');
});

test('ready tickets start in wave order, then natural id order', () => {
  const r = plan([t('T10', { owns: ['x10/'] }), t('T2', { owns: ['x2/'] }), t('T1', { owns: ['x1/'], wave: 2 })], 2);
  assert.deepEqual(r.may_start, ['T2', 'T10']);
});

test('running tickets that collide are reported', () => {
  const r = plan([t('A', { state: 'in progress', owns: ['src/'], wave: 1 }), t('B', { state: 'paused', owns: ['src/b.ts'], wave: 2 })]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.running_conflicts, [{ tickets: ['A', 'B'], paths: [['src/', 'src/b.ts']], surface: null }]);
});

test('bad plans fail loudly', () => {
  assert.throws(() => plan([t('A', { blocked_by: ['Z'] })]), /"Z", which is not a ticket/);
  assert.throws(() => plan([t('A'), t('A')]), /appears twice/);
  assert.throws(() => plan([t('A', { blocked_by: ['B'] }), t('B', { blocked_by: ['A'] })]), /cycle/);
  assert.throws(() => normalizeTicket({ id: 34, state: 'approved', wave: 1, owns: [], blocked_by: [] }, 'x'), /quote all-digit ids/);
  assert.throws(() => normalizeTicket({ id: 'A', state: 'ready', wave: 1, owns: [], blocked_by: [] }, 'x'), /"state" is "ready"/);
  assert.throws(() => normalizeTicket({ id: 'A', state: 'approved', wave: 1, owns: 'src/', blocked_by: [] }, 'x'), /"owns" must be a list/);
});

// ---- Command line ----

test('CLI: plain-files folder, text report', () => {
  const r = run(['--tickets', PLAIN, '--limit', '2']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /running 1 \(EX-2\), free slots 1/);
  assert.match(r.stdout, /may start now: EX-3\n/);
  assert.match(r.stdout, /EX-10: parallel limit reached/);
  assert.match(r.stdout, /EX-4: blocker EX-2 is in progress/);
  assert.match(r.stdout, /sequenced \(overlap ordered by blocked_by, not a conflict\): EX-2 and EX-4\n/);
  assert.match(r.stdout, /plan: OK/);
});

test('CLI: JSON from another adapter on stdin, overlaps exit 1', () => {
  const tickets = [
    { id: 'P', state: 'in progress', wave: 0, owns: [], blocked_by: [] },
    { id: 'A', state: 'approved', wave: 1, parent: 'P', owns: ['src/'], blocked_by: [] },
    { id: 'B', state: 'approved', wave: 1, parent: 'P', owns: ['src/x.ts'], blocked_by: [] },
  ];
  const r = run(['--from', '-', '--json'], JSON.stringify(tickets));
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.overlaps, [{ wave: 1, tickets: ['A', 'B'], paths: [['src/', 'src/x.ts']] }]);
  assert.deepEqual(out.may_start, ['A']);
});

test('CLI: the limit comes from project settings unless --limit is given', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-ps-'));
  made.push(dir);
  const cfg = path.join(dir, 'config.yml');
  fs.writeFileSync(cfg, 'version: 1\nparallel_limit: 1\n');
  assert.match(run(['--tickets', PLAIN, '--config', cfg]).stdout, /limit 1, running 1 \(EX-2\), free slots 0/);
  assert.match(run(['--tickets', PLAIN, '--config', cfg, '--limit', '3']).stdout, /limit 3,/);
  assert.match(run(['--tickets', PLAIN]).stdout, /limit 4,/, 'built-in default');
  fs.writeFileSync(cfg, 'parallel_limit: 0\n');
  const r = run(['--tickets', PLAIN, '--config', cfg]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /parallel_limit must be an integer >= 1/);
});

test('CLI: a malformed ticket file fails loudly naming the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-ps-'));
  made.push(dir);
  fs.writeFileSync(path.join(dir, 'A.md'), '---\nid: B\nstate: approved\nwave: 1\nparent: P\nowns: []\nblocked_by: []\n---\n');
  let r = run(['--tickets', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /A\.md: id "B" does not match the file name/);
  fs.writeFileSync(path.join(dir, 'A.md'), '---\nid: A\nowns: [src/]\n---\n');
  r = run(['--tickets', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /A\.md: line 3/);
});

test('CLI: --help, bad usage and missing input', () => {
  const h = run(['--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /usage: node scripts\/parallel-safety\.mjs/);
  assert.match(run(['--limit', '0']).stderr, /--limit must be an integer >= 1/);
  assert.match(run(['--bogus']).stderr, /unknown option "--bogus"/);
  assert.match(run(['--tickets', PLAIN, '--from', 'x.json']).stderr, /either --tickets or --from/);
  assert.match(run(['--tickets', path.join(here, 'nope')]).stderr, /does not exist/);
  assert.match(run(['--from', '-'], 'not json').stderr, /stdin: not valid JSON/);
});

// ---- The real plan ----

test('the real work/tickets plan has no overlap inside any wave', () => {
  const r = run(['--tickets', path.join(ROOT, 'work/tickets'), '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.overlaps, []);
  assert.deepEqual(out.surface_conflicts, []);
});
