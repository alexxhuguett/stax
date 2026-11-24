// Settings lookup (config.md's order) plus the machine layer (runtime.md, "Settings").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine } from './fake-machine.mjs';
import { loadContext } from '../../scripts/runtime.mjs';
import { mergeSettings, machineProblems } from '../../scripts/lib/runtime/config.mjs';

/** A fake machine whose cwd is a ticket worktree of the repo "acme-app". */
function repoMachine() {
  const m = fakeMachine();
  const main = path.join(m.dir, 'acme-app');
  const wt = path.join(m.dir, 'acme-app-wt', 't-acme-7');
  fs.mkdirSync(path.join(main, '.stax'), { recursive: true });
  fs.mkdirSync(path.join(wt, '.stax'), { recursive: true });
  m.main = main;
  m.deps.cwd = wt;
  m.gitResults['rev-parse --show-toplevel'] = { status: 0, stdout: `${wt}\n`, stderr: '' };
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  fs.mkdirSync(path.join(m.configDir, 'stax', 'projects'), { recursive: true });
  m.write = (rel, text) => fs.writeFileSync(path.join(m.configDir, 'stax', rel), text);
  m.load = (opts = {}) => loadContext({ runtimeDir: m.rt, ...opts }, m.deps);
  return m;
}

test('settings: built-in defaults, then domain defaults, then the config-dir project file, key by key', () => {
  const m = repoMachine();
  assert.equal(m.load().s.max_jobs, 4);
  m.write('domain.yml', 'version: 1\ndomain: example\nidentity:\n  github: builder\ndefaults:\n  timezone: Europe/Amsterdam\n  runtime:\n    max_jobs: 7\n    max_reviews: 3\n');
  m.write('projects/acme-app.yml', 'version: 1\nruntime:\n  max_reviews: 1\n');
  const ctx = m.load();
  assert.equal(ctx.s.max_jobs, 7);
  assert.equal(ctx.s.max_reviews, 1);
  assert.equal(ctx.identity, 'builder'); // identity lives in domain.yml
  assert.equal(ctx.timezone, 'Europe/Amsterdam');
});

test('settings: the main checkout\'s repo file wins over the config-dir file, with a warning, from any worktree', () => {
  const m = repoMachine();
  m.write('projects/acme-app.yml', 'version: 1\nruntime:\n  max_jobs: 2\n');
  fs.writeFileSync(path.join(m.main, '.stax', 'config.yml'), 'version: 1\nruntime:\n  max_jobs: 5\n');
  fs.writeFileSync(path.join(m.deps.cwd, '.stax', 'config.yml'), 'version: 1\nruntime:\n  max_jobs: 9\n'); // a ticket branch's copy is not read
  const ctx = m.load();
  assert.equal(ctx.s.max_jobs, 5);
  assert.match(ctx.warnings.join(), /projects\/acme-app\.yml/);
  assert.match(ctx.rt, /rt$/);
});

test('settings: the run folder defaults to <config dir>/stax/runs/<repo>', () => {
  const m = repoMachine();
  const ctx = loadContext({}, m.deps);
  assert.equal(ctx.rt, path.join(m.configDir, 'stax', 'runs', 'acme-app', 'runtime'));
});

test('settings: --config replaces the project file lookup', () => {
  const m = repoMachine();
  fs.writeFileSync(path.join(m.main, '.stax', 'config.yml'), 'version: 1\nruntime:\n  max_jobs: 5\n');
  const other = path.join(m.dir, 'other.yml');
  fs.writeFileSync(other, 'version: 1\nruntime:\n  max_jobs: 6\n');
  assert.equal(m.load({ config: other }).s.max_jobs, 6);
});

test('settings: machine.yml overrides capacity, accounts, reserved and slots, and nothing else', () => {
  const m = repoMachine();
  fs.writeFileSync(path.join(m.main, '.stax', 'config.yml'), 'version: 1\nruntime:\n  max_jobs: 5\n  capacity:\n    max_load5: 60\n    min_disk_gb: 40\n  slots:\n    cpu: 3\n');
  m.write('machine.yml', `version: 1\nruntime:\n  capacity:\n    max_load5: 20\n  slots:\n    cpu: 1\n  accounts:\n    - name: home\n      config_dir: ${m.dir}/acct-home\n  reserved:\n    - home\n`);
  const s = m.load().s;
  assert.equal(s.capacity.max_load5, 20);
  assert.equal(s.capacity.min_disk_gb, 40);
  assert.equal(s.slots.cpu, 1);
  assert.deepEqual(s.accounts.map((a) => a.name), ['home']);
  assert.deepEqual(s.reserved, ['home']);
  assert.equal(s.max_jobs, 5);
  m.write('machine.yml', 'version: 1\nruntime:\n  max_jobs: 9\n');
  assert.throws(() => m.load(), /machine\.yml.*runtime\.max_jobs/s);
  m.write('machine.yml', 'version: 1\ntracker:\n  adapter: x\n');
  assert.throws(() => m.load(), /machine\.yml.*tracker/s);
  m.write('machine.yml', 'version: 1\nruntime:\n  capacity:\n    max_load5: -1\n');
  assert.throws(() => m.load(), /machine\.yml.*max_load5/s);
});

test('mergeSettings: mappings key by key, lists and values replace, no prototype keys', () => {
  assert.deepEqual(mergeSettings({ a: { b: 1, c: 2 }, l: [1] }, { a: { c: 3 }, l: [2] }), { a: { b: 1, c: 3 }, l: [2] });
  const evil = JSON.parse('{"__proto__": {"polluted": true}}');
  const out = mergeSettings({}, evil);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.deepEqual(machineProblems({ version: 1, runtime: { capacity: { max_load5: 20 } } }), []);
});
