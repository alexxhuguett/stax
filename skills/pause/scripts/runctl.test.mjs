// Tests for runctl.mjs. Run: node --test skills/pause/scripts/runctl.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkArgs, formatLog, parseLog, runState, inflight, main, stamp } from './runctl.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runctl.mjs');
const NOW = Date.UTC(2026, 10, 10, 13, 30, 42);

function run(args, input = '') {
  return spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
}

function tmpLog(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runctl-'));
  const file = path.join(dir, 'run-log.md');
  fs.writeFileSync(file, text);
  return file;
}

test('args: pause and resume accept only no argument', () => {
  assert.deepEqual(checkArgs('pause', ''), { ok: 'ok' });
  assert.deepEqual(checkArgs('pause', '\n'), { ok: 'ok' });
  assert.deepEqual(checkArgs('resume', '  \n'), { ok: 'ok' });
  for (const bad of ['now', 'ACME-12', '--force', '\t', 'x y']) {
    assert.ok(checkArgs('pause', bad).reason, `pause ${JSON.stringify(bad)}`);
    assert.ok(checkArgs('resume', bad).reason, `resume ${JSON.stringify(bad)}`);
  }
});

test('args: stop accepts nothing or exactly one ticket id', () => {
  assert.deepEqual(checkArgs('stop', ''), { ok: 'all' });
  assert.deepEqual(checkArgs('stop', 'ACME-12\n'), { ok: 'ACME-12' });
  for (const bad of ['ACME-12 ACME-13', '"ACME-12"', 'ACME-12;ls', 'ACME 12', '\u00a0ACME-12', 'ACME-12\n\n']) {
    assert.ok(checkArgs('stop', bad).reason, `stop ${JSON.stringify(bad)}`);
  }
});

test('args command line: one valid and one invalid input per command', () => {
  let r = run(['args', 'pause'], '\n');
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'args: ok');
  r = run(['args', 'pause'], 'ACME-12\n');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^pause: it takes no arguments, got "ACME-12"\. usage: \/ax:pause, with no arguments\n$/);
  r = run(['args', 'resume'], 'later\n');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: \/ax:resume/);
  r = run(['args', 'stop'], 'ACME-12\n');
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'args: ok ACME-12');
  r = run(['args', 'stop'], '\n');
  assert.equal(r.stdout.trim(), 'args: ok all');
  r = run(['args', 'stop'], 'ACME-12 ACME-13\n');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /expected at most one ticket id, got 2\. usage: \/ax:stop/);
  assert.equal(r.stdout, '');
});

test('log: stamps from the clock and formats continuation lines', () => {
  assert.equal(stamp(NOW), '2026-11-10T13:30Z');
  const lines = formatLog({ event: 'paused', ticket: '-', detail: 'owner leaving; queue: merge ACME-12', items: ['ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed'] }, NOW);
  assert.deepEqual(lines, [
    '2026-11-10T13:30Z paused - owner leaving; queue: merge ACME-12',
    '  ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed',
  ]);
  assert.throws(() => formatLog({ event: 'pausd', ticket: '-' }, NOW), /not a run-log event/);
  assert.throws(() => formatLog({ event: 'resumed', ticket: '-', items: ['ACME-1 t/x none y'] }, NOW), /only for paused and stopped/);
  assert.throws(() => formatLog({ event: 'paused', ticket: '-', items: ['ACME-1 t/x 5C0D2E7 y'] }, NOW), /lowercase hex/);
  assert.throws(() => formatLog({ event: 'paused', ticket: '-', detail: 'a\nb' }, NOW), /one line/);
});

test('log command line: appends to an existing run log only', () => {
  const file = tmpLog('2026-11-10T08:30Z run-start ACME-10 /ax:build ACME-10, limit 4');
  let r = run(['log', '--run-log', file, 'paused', '-', 'owner leaving', '--item', 'ACME-14 t/ACME-14-filters 5c0d2e7 WIP pushed']);
  assert.equal(r.status, 0, r.stderr);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.equal(lines[0], '2026-11-10T08:30Z run-start ACME-10 /ax:build ACME-10, limit 4');
  assert.match(lines[1], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z paused - owner leaving$/);
  assert.equal(lines[2], '  ACME-14 t/ACME-14-filters 5c0d2e7 WIP pushed');
  r = run(['log', '--run-log', path.join(path.dirname(file), 'missing.md'), 'paused', '-']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /does not exist/);
  r = run(['log', '--run-log', file, 'paused', '-', 'x', '--at', '2026-11-10T09:00Z']);
  assert.equal(r.status, 2, 'no option to type a timestamp');
});

test('state: last run-level line, parent and latest note', () => {
  const text = [
    '2026-11-10T08:30Z run-start ACME-10 /ax:build ACME-10, limit 4',
    '2026-11-10T09:00Z stopped ACME-15 stop ACME-15, back to ready',
    '  ACME-15 t/ACME-15-csv 1a2b3c4 export half done, WIP pushed',
    '2026-11-10T13:30Z paused - owner leaving; queue: merge ACME-12',
    '  ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed',
    '  ACME-13 t/ACME-13-export 9d81c22 verifying, verifier stopped without a verdict',
    '',
  ].join('\n');
  const s = runState(parseLog(text));
  assert.equal(s.state, 'paused');
  assert.equal(s.parent, 'ACME-10');
  assert.equal(s.note.items.length, 2);
  assert.deepEqual(s.note.items.map((i) => i.ticket), ['ACME-14', 'ACME-13']);
  const resumed = runState(parseLog(`${text}2026-11-10T14:10Z resumed - ACME-14 continues from 5c0d2e7\n`));
  assert.equal(resumed.state, 'active');
  assert.equal(runState(parseLog('')).state, 'none');
  assert.throws(() => parseLog('paused - no timestamp'), /line 1/);
});

test('inflight: running only from a fresh heartbeat', () => {
  const tickets = [
    { id: 'ACME-10', state: 'in progress', parent: null },
    { id: 'ACME-11', state: 'in progress', parent: 'ACME-10', claimed_by: 't/ACME-11-a', heartbeat_at: '2026-11-10T13:25Z' },
    { id: 'ACME-12', state: 'in progress', parent: 'ACME-10', claimed_by: 't/ACME-12-b', heartbeat_at: '2026-11-10T13:05Z' },
    { id: 'ACME-13', state: 'verifying', parent: 'ACME-10', claimed_by: 't/ACME-13-c', heartbeat_at: '2026-11-10T12:00Z' },
    { id: 'ACME-14', state: 'paused', parent: 'ACME-10', claimed_by: 't/ACME-14-d', heartbeat_at: '2026-11-10T12:00Z' },
    { id: 'ACME-15', state: 'approved', parent: 'ACME-10' },
    { id: 'ACME-16', state: 'blocked', parent: 'ACME-10' },
    { id: 'ACME-17', state: 'in progress', parent: 'ACME-10', claimed_by: 't/ACME-17-e' },
    { id: 'ACME-21', state: 'in progress', parent: 'ACME-20', claimed_by: 't/ACME-21-f', heartbeat_at: '2026-11-10T13:29Z' },
  ];
  const rows = inflight(tickets, { parent: 'ACME-10', nowMs: NOW });
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [
    ['ACME-11', 'running'],
    ['ACME-12', 'claimed-not-running'],
    ['ACME-13', 'verifying'],
    ['ACME-14', 'paused'],
    ['ACME-17', 'claimed-not-running'],
  ]);
  assert.throws(() => inflight([{ id: 'X', parent: 'P', state: 'in progress', heartbeat_at: 'soon' }], { nowMs: NOW }), /not a UTC timestamp/);
});

test('main: unknown subcommand is a usage error', () => {
  const errs = [];
  assert.equal(main(['frobnicate'], { err: (m) => errs.push(m), out: () => {} }), 2);
  assert.match(errs[0], /usage/);
});
