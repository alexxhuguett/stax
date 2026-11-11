import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { handle, readRunState } from '../../hooks/session/session-start.mjs';
import { runHandle } from '../../hooks/session/run.mjs';
import { MAX_LINES } from '../../hooks/session/constants.mjs';
import { fixture, io, makeWorld, spawnHook } from './helpers.mjs';
import { assertRuntime } from '../lib/timing.mjs';

const lines = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));

test('with config: start-here pointer, run state and last run-log lines', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config('version: 1\ndocs:\n  path: docs\n');
  w.write(path.join(w.wt, 'docs', 'start-here.md'), '# Start here\n');
  w.write(path.join(w.run, 'run-log.md'), fixture('run-log-active.md'));
  const out = handle(w.startPayload(), w.deps()).stdout;
  assert.match(out, /^stax \(ax\): project example-app, tickets in plain-files\./);
  assert.match(out, /Start here: read docs\/start-here\.md before anything else\./);
  assert.match(out, /In flight: ACME-12 \(resumed\)/);
  assert.doesNotMatch(out, /ACME-13 \(/, 'a merged ticket is not in flight');
  assert.doesNotMatch(out, /The run is paused|^Paused:/m, 'the run was resumed');
  assert.match(out, /Last run-log lines:\n {2}2026-11-10T08:31Z started ACME-13 worker launched\n/);
  assert.match(out, / {2}2026-11-10T14:10Z resumed - ACME-12 continues from 3f2a9c1$/);
  assert.ok(lines(out).length <= MAX_LINES);
});

test('with config in the repo and a custom start-here note and run folder', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  const rf = path.join(w.base, 'elsewhere', 'runs');
  w.write(path.join(w.wt, '.stax', 'config.yml'), `version: 1\nproject: example-app\ndocs:\n  start_here: notes/start.md\nrun_folder: ${rf}\n`);
  w.write(path.join(w.run, 'run-log.md'), fixture('run-log-paused.md')); // the default folder is ignored
  const out = handle(w.startPayload(), w.deps()).stdout;
  assert.match(out, /the start-here note notes\/start\.md is missing; run \/ax:onboard/);
  assert.match(out, /Run state: no run log yet\./);
});

test('docs outside the repo: points to the note in that location', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config('version: 1\ndocs:\n  location: vault\n  path: Projects/example-app\n');
  const out = handle(w.startPayload(), w.deps()).stdout;
  assert.match(out, /read the start-here note Projects\/example-app\/start-here\.md in the vault docs location/);
});

test('without config: says how to run /ax:onboard', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  const out = handle(w.startPayload(), w.deps()).stdout;
  assert.match(out, /no project settings for "example-app"/);
  assert.match(out, /Run \/ax:onboard/);
  assert.ok(lines(out).length <= 3);
});

test('outside a git repo: says nothing', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  assert.equal(handle(w.startPayload(w.home), w.deps()).stdout, '');
});

test('with a paused run: names the paused tickets and /ax:resume', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config();
  w.write(path.join(w.wt, 'docs', 'start-here.md'), '# Start here\n');
  w.write(path.join(w.run, 'run-log.md'), fixture('run-log-paused.md'));
  const out = handle(w.startPayload(), w.deps()).stdout;
  assert.match(out, /The run is paused: \/ax:resume continues it\./);
  assert.match(out, /Paused: ACME-14 t\/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed/);
  assert.match(out, /In flight: ACME-12 \(verifying\)/);
  assert.doesNotMatch(out, /In flight:.*ACME-14/);
  assert.match(out, /Blocked: ACME-13/);
  assert.match(out, / {2}2026-11-10T13:30Z paused - owner leaving/);
});

test('run-log parsing: per-ticket pause and resume, stop, unknown events', () => {
  const s = readRunState([
    '# comment',
    '2026-11-10T08:31Z started A-1 worker launched',
    '2026-11-10T08:31Z started A-2 worker launched',
    '2026-11-10T08:32Z paused A-1 checkpoint',
    '2026-11-10T08:33Z stopped - owner said stop',
    '  A-2 t/A-2-x 1234567 half done',
    'not a run-log line',
    '2026-11-10T08:34Z something-new A-3 kept',
    '',
  ].join('\n'));
  assert.deepEqual([...s.inFlight.keys()], []);
  assert.deepEqual([...s.paused.keys()], ['A-1']);
  assert.equal(s.runPaused, false);
  assert.equal(s.lastLines.at(-1), '2026-11-10T08:34Z something-new A-3 kept');
  const r = readRunState('2026-11-10T08:32Z paused A-1 checkpoint\n2026-11-10T08:40Z resumed A-1 back\n');
  assert.deepEqual([...r.inFlight], [['A-1', 'resumed']]);
  assert.equal(r.paused.size, 0);
});

test('output is at most 20 lines of at most 200 characters, however big the run log', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config();
  const log = [];
  for (let i = 1; i <= 60; i++) log.push(`2026-11-10T08:${String(i % 60).padStart(2, '0')}Z started ACME-${i} worker launched ${'x'.repeat(300)}`);
  log.push('2026-11-10T09:00Z paused - owner leaving');
  for (let i = 1; i <= 30; i++) log.push(`  ACME-${i} t/ACME-${i}-x 1234567 ${'y'.repeat(300)}`);
  for (let i = 31; i <= 40; i++) log.push(`2026-11-10T09:10Z blocked ACME-${i} waiting`);
  w.write(path.join(w.run, 'run-log.md'), `${log.join('\n')}\n`);
  const out = handle(w.startPayload(), w.deps()).stdout;
  const ls = lines(out);
  assert.ok(ls.length <= MAX_LINES, `${ls.length} lines`);
  for (const l of ls) assert.ok(l.length <= 200, `line of ${l.length} characters`);
  assert.match(out, /\+\d+ more/);
});

test('crash: invalid JSON on stdin exits 0, no output, a note on stderr', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  const r = spawnHook('session-start', '{not json', { CLAUDE_CONFIG_DIR: w.configDir });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /ax session-start: skipped, the hook failed \(convenience hooks fail open\): .*not valid JSON/);
});

test('crash: a deps function that throws exits 0 with a note on stderr', async (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config();
  const deps = w.deps({ readFile: () => { throw Object.assign(new Error('disk on fire'), { code: 'EIO' }); } });
  const o = io();
  const code = await runHandle('session-start', handle, JSON.stringify(w.startPayload()), deps, o);
  assert.equal(code, 0);
  assert.equal(o.out.stdout, '');
  assert.match(o.out.stderr, /fail open.*disk on fire/);
});

test('malformed payload (not an object, no cwd) fails open', async () => {
  for (const raw of ['[]', '"x"', 'null', '{}', '{"cwd":"relative/path"}', '{"cwd":42}']) {
    const o = io();
    const code = await runHandle('session-start', handle, raw, {}, o);
    assert.equal(code, 0, raw);
    assert.equal(o.out.stdout, '', raw);
    assert.match(o.out.stderr, /fail open/, raw);
  }
});

test('malformed project settings fail open', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config('version: 1\ndocs: [a]\n');
  const r = spawnHook('session-start', w.startPayload(), { CLAUDE_CONFIG_DIR: w.configDir });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /fail open/);
});

test('spawned like Claude Code: context on stdout, well under a second', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config();
  w.write(path.join(w.run, 'run-log.md'), fixture('run-log-paused.md'));
  const r = spawnHook('session-start', w.startPayload(), { CLAUDE_CONFIG_DIR: w.configDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /The run is paused/);
  assert.ok(lines(r.stdout).length <= MAX_LINES);
  assertRuntime(r, 1000, { what: 'a whole process run' });
});
