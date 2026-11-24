// Fifth verification round: the emergency stop finds the right runtime folder with unreadable
// settings (a registry of folders, then a tolerant scan for run_folder), says so loudly when
// it finds no running job, warns once; `pause --all`; a whole-line bold Pushed line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { main as runtimeMain, pushedLine } from '../../scripts/runtime.mjs';
import { run as jobctl } from '../../skills/stop/scripts/jobctl.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const BUDGET_SCRIPT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'scripts', 'budget.mjs');

/** A fake machine inside a repo whose main checkout is <dir>/app, with a job running in `rt`. */
function repoMachine({ rt = null, runFolder = null } = {}) {
  const m = fakeMachine();
  const main = path.join(m.dir, 'app');
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  m.gitResults['worktree list'] = { status: 0, stdout: `worktree ${main}\nHEAD a\nbranch refs/heads/dev\n\nworktree ${main}-wt/build-acme-7\nHEAD b\nbranch refs/heads/t/a\n`, stderr: '' };
  if (runFolder) fs.appendFileSync(m.config, `run_folder: ${runFolder}\n`);
  const dir = rt ?? m.rt;
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  const cli = (...argv) => runtimeMain([...argv, '--config', m.config, '--runtime-dir', dir], m.deps);
  cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', b, '--ticket', 'ACME-7', '--worktree', `${main}-wt/build-acme-7`);
  cli('tick');
  const warnings = [];
  m.deps.warn = (t) => warnings.push(t);
  return { m, main, dir, warnings, cli };
}
const breakSettings = (m) => fs.appendFileSync(m.config, 'budgets:\n  per_ticket_usd: 1.5x\n');
const registry = (m) => JSON.parse(fs.readFileSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json'), 'utf8'));
const stopLoose = (m) => runtimeMain(['stop', '--config', m.config], m.deps);

test('(a) a successful load registers the runtime folder; with unreadable settings stop uses it', () => {
  const runFolder = path.join(fakeMachine().dir, 'elsewhere');
  const alt = path.join(runFolder, 'runtime');
  const { m, main, dir } = repoMachine({ rt: alt, runFolder });
  runtimeMain(['status', '--config', m.config], m.deps); // the repo's own settings name the folder
  fs.writeFileSync(m.config, fs.readFileSync(m.config, 'utf8').replace(/^run_folder: .*\n/m, '')); // only the registry knows it now
  assert.equal(registry(m)[main], alt);
  breakSettings(m);
  assert.equal(stopLoose(m).code, 0);
  assert.equal(readJobs(dir).find((j) => j.id === 'build-acme-7').state, 'stopped');
});

test('(b) no registry: the unreadable project file is scanned for run_folder', () => {
  const runFolder = path.join(fakeMachine().dir, 'altrun');
  const { m, dir } = repoMachine({ rt: path.join(runFolder, 'runtime'), runFolder });
  fs.rmSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json'), { force: true });
  breakSettings(m);
  assert.equal(stopLoose(m).code, 0);
  assert.equal(readJobs(dir).find((j) => j.id === 'build-acme-7').state, 'stopped');
});

test('(c) unreadable settings and no running job found: exit 1, loud, never a silent success', () => {
  const { m } = repoMachine({ rt: path.join(fakeMachine().dir, 'lost', 'runtime') });
  fs.rmSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json'), { force: true });
  breakSettings(m);
  assert.throws(() => stopLoose(m), /settings unreadable; no running jobs found in .*; pass --runtime-dir/);
});

test('unreadable settings: running jobs of this repo in other registered folders are stopped, others are not', () => {
  const { m, main } = repoMachine();
  // Another registered folder: one job in this repo's worktree, one elsewhere.
  const other = fakeMachine();
  const b = path.join(other.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  other.cli('queue', '--kind', 'build', '--id', 'build-mine', '--brief', b, '--ticket', 'ACME-7', '--worktree', `${main}-wt/build-acme-7`);
  other.cli('queue', '--kind', 'build', '--id', 'build-theirs', '--brief', b, '--ticket', 'ACME-7', '--worktree', '/other/repo-wt/x');
  other.cli('tick');
  other.cli('tick');
  // Its processes are alive on this machine too.
  m.deps.exec = ((orig) => (cmd, args, o = {}) => (cmd === 'ps' && other.alive.has(Number(args[1])) ? { status: 0, stdout: 'claude -p', stderr: '' } : orig(cmd, args, o)))(m.deps.exec);
  const reg = path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json');
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  fs.writeFileSync(reg, JSON.stringify({ [main]: m.rt, '/some/other/main': other.rt }));
  breakSettings(m);
  assert.equal(stopLoose(m).code, 0);
  const states = Object.fromEntries(readJobs(other.rt).map((j) => [j.id, j.state]));
  assert.deepEqual(states, { 'build-mine': 'stopped', 'build-theirs': 'running' });
  assert.equal(readJobs(m.rt).find((j) => j.id === 'build-acme-7').state, 'stopped');
});

test('jobctl stop-all with unreadable settings: stops via the registry, one settings warning', async () => {
  const runFolder = path.join(fakeMachine().dir, 'jrun');
  const { m, dir, warnings } = repoMachine({ rt: path.join(runFolder, 'runtime'), runFolder });
  runtimeMain(['status', '--config', m.config], m.deps);
  fs.writeFileSync(m.config, fs.readFileSync(m.config, 'utf8').replace(/^run_folder: .*\n/m, ''));
  breakSettings(m);
  const r = await jobctl(['stop-all', '--config', m.config], { runtime: m.deps });
  assert.deepEqual(r.stopped.map((j) => j.id), ['build-acme-7']);
  assert.equal(warnings.filter((w) => /could not be read/.test(w)).length, 1);
});

test('pause --all halts a ticket resumed alone even when already paused', () => {
  const m = fakeMachine();
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', b, '--ticket', 'ACME-7');
  m.cli('tick');
  m.cli('stop');
  m.cli('resume', '--ticket', 'ACME-7');
  assert.match(m.cli('pause').out, /already paused/);
  assert.match(m.cli('pause', '--all').out, /paused/);
  assert.ok(!fs.existsSync(path.join(m.rt, 'released.txt')));
  assert.ok(readJobs(m.rt).every((j) => j.hold !== false));
});

test('Pushed line: a whole-line bold form is accepted', () => {
  assert.equal(pushedLine(`done\n**Pushed: ${SHA}**`), SHA);
  assert.equal(pushedLine('done\n**Pushed: none.**'), 'none');
  assert.equal(pushedLine('done\n**Pushed: 0123456**'), null);
});

test('budget.mjs refuses a USD cap of 0, like the runtime and onboarding', () => {
  const dir = fakeMachine().dir;
  const cfg = path.join(dir, 'c.yml');
  fs.writeFileSync(cfg, 'version: 1\nbudgets:\n  per_day_usd: 0\n');
  const r = spawnSync(process.execPath, [BUDGET_SCRIPT, 'report', '--config', cfg, '--run-folder', dir], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /per_day_usd.*above 0/);
});
