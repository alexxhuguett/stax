// Tests for retro.mjs. Run: node --test skills/retro/scripts/retro.test.mjs
// It sits next to the script because this skill's ticket owns only skills/retro/;
// moving it to tests/retro/ (so that scripts/check.mjs runs it) is a follow-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkArgs, dfyProblem, parseLog, scan, USAGE } from './retro.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'retro.mjs');
const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'retro-test-'));

test('one valid input is accepted: --since with a real date', () => {
  const r = run(['args', '--today', '2026-11-11'], '--since 2026-11-04\n');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'args: ok since 2026-11-04 (given)\n');
  assert.equal(r.stderr, '');
});

test('no argument means the last 7 days', () => {
  const r = run(['args', '--today', '2026-11-11'], '');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'args: ok since 2026-11-04 (default, last 7 days)\n');
});

test('one invalid input prints the usage on one line and nothing on stdout', () => {
  const r = run(['args', '--today', '2026-11-11'], 'last week\n');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].endsWith(USAGE), lines[0]);
});

test('the accepted grammar, case by case', () => {
  const today = '2026-11-11';
  for (const ok of ['', ' ', '\n', '--since 2026-11-11', ' --since 2024-02-29 \n', '--since 2026-01-01']) {
    assert.ok(checkArgs(ok, today).since, JSON.stringify(ok));
  }
  for (const bad of ['--since', '--since 2026-11-12', '--since 2026-02-30', '--since 2026-13-01', '--since  2026-11-04',
    '--since=2026-11-04', '--since 2026-11-04 extra', '--SINCE 2026-11-04', '2026-11-04', '--since 26-11-04',
    '--since 2026-11-4', '--since\t2026-11-04', '--since 2026-11-04T00:00Z', '-s 2026-11-04', '--since ２０２６-11-04']) {
    assert.ok(checkArgs(bad, today).reason, JSON.stringify(bad));
  }
});

test('decided-for-you lines follow the run-log contract', () => {
  const ts = '2026-11-10T14:20Z decision ACME-14 ';
  assert.equal(dfyProblem(`${ts}decided-for-you: extra-round; -; follow-up -; done-when 1 fails on empty query`), null);
  assert.equal(dfyProblem(`${ts}decided-for-you: merged-with-follow-up; fail-safe; follow-up ACME-17; ok`), null);
  assert.equal(dfyProblem(`${ts}decided-for-you: blocked; fail-open; follow-up -; done-when 2 lets a path through`), null);
  assert.match(dfyProblem(`${ts}decided-for-you: extra-round; fail-open; follow-up -; x`), /extra-round needs why "-"/);
  assert.match(dfyProblem(`${ts}decided-for-you: merged-with-follow-up; fail-open; follow-up ACME-17; x`), /needs "fail-safe"/);
  assert.match(dfyProblem(`${ts}decided-for-you: merged-with-follow-up; fail-safe; follow-up -; x`), /needs a follow-up/);
  assert.match(dfyProblem(`${ts}decided-for-you: merged; fail-safe; follow-up ACME-17; x`), /does not match/);
  assert.match(dfyProblem('2026-11-10T14:20Z decision - decided-for-you: blocked; fail-open; follow-up -; x'), /ticket id/);
});

const LOG = [
  '# Run log',
  '2026-11-10T08:30Z run-start ACME-10 /ax:build ACME-10, limit 4',
  '2026-11-01T09:00Z signal ACME-11 old signal before the window',
  '2026-11-10T09:40Z blocked ACME-13 needs a decision: CSV or XLSX export?',
  '2026-11-10T10:00Z signal ACME-12 hand-typed timestamp',
  '2026-11-10T12:10Z failed ACME-14 round 1 on 9d81c22: done-when 1 fails on empty query',
  '2026-11-10T12:40Z verified ACME-14 FAIL round 2 on 1a2b3c4',
  '2026-11-10T13:10Z decision ACME-14 decided-for-you: extra-round; fail-open; follow-up -; done-when 1',
  '2026-11-10T13:30Z paused - owner leaving',
  '  ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done',
  '2026-11-10T11:00Z signal ACME-12 this line is out of order',
  '2026-11-10T11:05Z decision-needed - near-miss event name',
  'not an event line',
  'garbage',
  '',
].join('\n');

test('the log parser keeps event lines and reports what breaks the contract', () => {
  const { events, problems } = parseLog(LOG);
  assert.equal(events.length, 10);
  const rules = problems.map((p) => `L${p.line} ${p.rule}`);
  assert.deepEqual(rules, [
    'L3 timestamp 2026-11-01T09:00Z is earlier than line 2 (2026-11-10T08:30Z)',
    'L8 extra-round needs why "-", got "fail-open"',
    'L11 2 timestamps (lines 11-12) are earlier than line 9 (2026-11-10T13:30Z)',
    'L12 unknown event "decision-needed"',
    'L13 timestamp "not" is not YYYY-MM-DDTHH:MMZ',
    'L14 not an event line (timestamp event ticket detail)',
  ]);
});

test('scan sorts the window into sections, with evidence and start-here', () => {
  const dir = tmp();
  const ev = path.join(dir, 'evidence', 'ACME-14');
  const sha = 'a'.repeat(40);
  fs.mkdirSync(path.join(ev, sha), { recursive: true });
  fs.writeFileSync(path.join(ev, sha, 'verdict.md'), `---\nticket: ACME-14\ncommit: "${sha}"\nround: 1\ndate: "2026-11-10T12:10Z"\nverdict: fail\nitems_fail: 1\ntampering: clean\n---\n`);
  fs.mkdirSync(path.join(ev, '9d81c22'));
  fs.writeFileSync(path.join(ev, '9d81c22', 'verdict.md'), '---\nticket: ACME-14\ndate: "2026-11-10T13:00Z"\nverdict: pass\n---\n');
  const sh = path.join(dir, 'start-here.md');
  fs.writeFileSync(sh, `${'line\n'.repeat(81)}`);
  const out = scan({ logText: LOG, logName: 'run-log.md', since: '2026-11-05', evidenceDir: path.join(dir, 'evidence'), startHere: sh }).join('\n');
  assert.match(out, /^retro scan: run-log\.md since 2026-11-05: 9 of 10 event lines/);
  assert.match(out, /## Signals \(2\)\nL5 .*hand-typed timestamp\nL11 /);
  assert.doesNotMatch(out, /old signal before the window/);
  assert.match(out, /## Asks and decisions \(2\)\nL4 .*blocked ACME-13.*\nL12 .*decision-needed/);
  assert.match(out, /## Decided for you \(1\)\nL8 /);
  assert.match(out, /ACME-14: 2 failed rounds \(L6 L7\)/);
  assert.match(out, /evidence\/ACME-14\/a{40}: ACME-14 round 1 fail, items_fail 1, tampering clean/);
  assert.match(out, /total: 2 verdicts, 1 fail \(50%\)/);
  assert.match(out, /start-here\.md: 81 lines, limit 80: OVER/);
  assert.match(out, /evidence\/ACME-14\/9d81c22: folder is not a full 40-character SHA/);
  assert.doesNotMatch(out, /L3 timestamp/);
});

test('scan stops with exit 2 when there is no run log', () => {
  const r = run(['scan', '--log', path.join(tmp(), 'run-log.md'), '--since', '2026-11-04']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^retro: no run log at .*; there is nothing to read yet\n$/);
});

test('scan reads only: the log and the evidence are unchanged', () => {
  const dir = tmp();
  const log = path.join(dir, 'run-log.md');
  fs.writeFileSync(log, LOG);
  const before = fs.statSync(log).mtimeMs;
  const r = run(['scan', '--log', log, '--since', '2026-11-05']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(log, 'utf8'), LOG);
  assert.equal(fs.statSync(log).mtimeMs, before);
  assert.deepEqual(fs.readdirSync(dir), ['run-log.md']);
});

test('paths follow the project settings', () => {
  const dir = tmp();
  const main = path.join(dir, 'example-app');
  const cfg = path.join(dir, 'cfg');
  fs.mkdirSync(path.join(main, '.stax'), { recursive: true });
  let r = run(['paths', '--main', main, '--cfg', cfg, '--home', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `RUN=${path.join(cfg, 'stax/runs/example-app')}\nDOCS_LOCATION=repo\nSTART_HERE=${path.join(main, 'docs/start-here.md')}\nDECISIONS=${path.join(main, 'docs/decisions.md')}\n`);
  fs.writeFileSync(path.join(main, '.stax/config.yml'), 'run_folder: "~/runs/x"\ndocs:\n  path: notes\n');
  r = run(['paths', '--main', main, '--cfg', cfg, '--home', dir]);
  assert.match(r.stdout, new RegExp(`^RUN=${path.join(dir, 'runs/x')}\n`));
  assert.match(r.stdout, /START_HERE=.*\/notes\/start-here\.md\n/);
  fs.writeFileSync(path.join(main, '.stax/config.yml'), 'run_folder: runs/x\n');
  r = run(['paths', '--main', main, '--cfg', cfg, '--home', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^retro: setting run_folder is "runs\/x": expected an absolute path/);
});

test('paths outside a repository stop with exit 2', () => {
  const dir = tmp();
  const r = spawnSync(process.execPath, [SCRIPT, 'paths', '--cfg', dir], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^retro: not in a git repository/);
});

test('unknown commands and options are usage errors', () => {
  assert.equal(run(['frobnicate']).status, 2);
  assert.equal(run(['scan', '--log']).status, 2);
  assert.equal(run(['args', '--today', '2026-02-30'], '').status, 2);
});
