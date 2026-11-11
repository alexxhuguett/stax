// Tests for ship.mjs. Run: node --test skills/ship/scripts/ship.test.mjs
// It sits next to the script because this skill's ticket owns only skills/ship/;
// moving it to tests/ship/ (so that scripts/check.mjs runs it) is a follow-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkArgs, gates, readJson, changelog, toMs } from './ship.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ship.mjs');
const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
const g = (list, o) => gates(readJson(JSON.stringify(list), 'test'), o);
const t = (id, state, body = '') => ({ id, state, body: `# ${id}\n\n## Goal\nx\n${body.includes('## Milestone log') ? body : `${body}\n## Milestone log\n- 2026-11-10 approved\n`}` });

test('one valid input: no arguments is accepted', () => {
  for (const input of ['', '\n', '   \n']) {
    const r = run(['args'], input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'args: ok\n');
    assert.equal(r.stderr, '');
  }
});

test('one invalid input: any argument prints the usage on one line and stops', () => {
  const r = run(['args'], 'v1.0.0\n');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ship: it takes no arguments, got "v1\.0\.0"\. usage: \/ax:ship /);
  for (const bad of ['--force', 'main', '\t', 'yes', 'x\ny']) assert.ok(checkArgs(bad).reason, bad);
  assert.equal(run(['args', 'extra']).status, 2);
});

test('a taste-pending ticket blocks, whatever its parent', () => {
  const r = g([t('A-1', 'merged'), t('A-2', 'taste pending')]);
  assert.equal(r.clear, false);
  assert.deepEqual(r.taste, ['A-2']);
});

test('a follow-up marked in its own brief blocks until merged', () => {
  const list = [t('A-1', 'merged'), t('A-3', 'verifying', '**Blocks Ship:** not tagged before this lands.\n')];
  assert.deepEqual(g(list).open.map((b) => b.id), ['A-3']);
  list[1].state = 'merged';
  assert.equal(g(list).clear, true);
  list[1].state = 'dropped';
  assert.equal(g(list).clear, false, 'only merged clears a Ship blocker');
});

test('a milestone line names the follow-up, not the ticket it is in', () => {
  const list = [
    t('A-1', 'merged', '## Milestone log\n- 2026-11-11T13:40Z merged: 0fafd43 on dev; follow-up A-9 blocks Ship (by coordinator)\n'),
    t('A-9', 'in progress', '## Milestone log\n- 2026-11-11 approved: follow-up of A-1; blocks Ship\n'),
  ];
  const r = g(list);
  assert.deepEqual(r.open.map((b) => b.id), ['A-9']);
  assert.match(r.open[0].from, /A-1/);
});

test('run-log lines: follow-up ids, else the ticket field; comments skipped', () => {
  const log = [
    '# A-5 blocks Ship (a comment, ignored)',
    '2026-11-11T11:50Z decision A-1 decided-for-you: merged-with-follow-up; fail-open; follow-up A-7; x blocks Ship',
    '2026-11-11T15:06Z approved A-8 recount slots (blocks Ship)',
    '  A-6 continuation blocks Ship',
  ].join('\n');
  const list = ['A-1', 'A-5', 'A-6', 'A-7', 'A-8'].map((id) => t(id, id === 'A-1' ? 'merged' : 'approved'));
  assert.deepEqual(g(list, { runLog: log }).open.map((b) => b.id), ['A-7', 'A-8']);
});

test('a blocker that names no ticket, or an unknown one, is an input error', () => {
  assert.throws(() => g([t('A-1', 'merged')], { runLog: '2026-11-11T10:00Z decision - this blocks Ship' }), /names no ticket/);
  assert.throws(() => g([t('A-1', 'merged', '## Milestone log\n- 2026-11-11 merged: follow-up B-2 blocks Ship\n')]), /no ticket "B-2"/);
});

test('gates exit codes from the command line, plain-files folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-gates-'));
  const write = (id, state, body) => fs.writeFileSync(path.join(dir, `${id}.md`), `---\nid: ${id}\ntitle: x\nstate: ${state}\n---\n${t(id, state, body).body}`);
  write('A-1', 'merged', '');
  assert.equal(run(['gates', '--tickets', dir]).status, 0);
  write('A-2', 'taste pending', '');
  const r = run(['gates', '--tickets', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^gates: blocked\ntaste pending: A-2/);
  assert.equal(run(['gates']).status, 2);
  assert.equal(run(['gates', '--tickets', path.join(dir, 'missing')]).status, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('shipping lists tickets merged since the last tag', () => {
  const list = [
    t('A-1', 'merged', '## Milestone log\n- 2026-11-09T10:00Z merged: abc on dev (by coordinator)\n'),
    t('A-2', 'merged', '## Milestone log\n- 2026-11-11T10:00Z merged: def on dev (by coordinator)\n'),
    t('A-3', 'merged', '## Milestone log\n- 2026-11-10 merged\n'),
  ];
  assert.deepEqual(g(list, { sinceMs: toMs('2026-11-10T12:00:00+01:00') }).shipping, ['A-2', 'A-3']);
});

test('changelog: newest released entry, untagged, not empty', () => {
  const head = '# Changelog\n\n## [Unreleased]\n\n';
  assert.deepEqual(changelog(`${head}## [0.2.0] - 2026-11-11\n### Added\n- x\n\n## [0.1.0]\n- y\n`, ['v0.1.0']), { version: '0.2.0', tag: 'v0.2.0', line: 5 });
  assert.match(changelog(`${head}### Added\n- x\n`).reason, /no released entry/);
  assert.match(changelog(`${head}## [0.1.0]\n- y\n`, ['v0.1.0']).reason, /already tagged v0\.1\.0/);
  assert.match(changelog(`${head}## [0.1.0]\n\n## [0.0.1]\n- y\n`).reason, /is empty/);
  assert.match(changelog(`${head}## [1.2]\n- y\n`).reason, /not a version/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-cl-'));
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), `${head}## [0.1.0] - 2026-11-11\n- y\n`);
  fs.writeFileSync(path.join(dir, 'tags.txt'), 'v0.0.9\n');
  const r = run(['changelog', '--file', path.join(dir, 'CHANGELOG.md'), '--tags', path.join(dir, 'tags.txt')]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^version: 0\.1\.0 tag: v0\.1\.0 /);
  fs.rmSync(dir, { recursive: true, force: true });
});
