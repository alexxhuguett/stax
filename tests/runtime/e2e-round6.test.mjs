// Sixth verification round: with unreadable settings, stop --ticket and kill touch only this
// repo's jobs in another repo's registered folder; an explicit --runtime-dir never registers;
// "running" means a live process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { main as runtimeMain } from '../../scripts/runtime.mjs';
import { run as jobctl } from '../../skills/stop/scripts/jobctl.mjs';

const T7 = BRIEF.replaceAll('ACME-7', 'T7').replaceAll('acme-7', 't7');

/**
 * This repo (main <dir>/app) with unreadable settings, and another repo's registered folder
 * holding two jobs for ticket T7: `build-t7` in the other repo's worktree, and `mine-t7` in
 * one of this repo's worktrees. Both processes are alive on this machine.
 */
function world() {
  const m = fakeMachine();
  const main = path.join(m.dir, 'app');
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  m.gitResults['worktree list'] = { status: 0, stdout: `worktree ${main}\nHEAD a\nbranch refs/heads/dev\n\nworktree ${main}-wt/mine-t7\nHEAD b\nbranch refs/heads/t/T7-x\n`, stderr: '' };
  const other = fakeMachine();
  const b = path.join(other.dir, 'b.md');
  fs.writeFileSync(b, T7);
  other.cli('queue', '--kind', 'build', '--id', 'build-t7', '--brief', b, '--ticket', 'T7', '--worktree', '/other/repo-wt/build-t7');
  other.cli('queue', '--kind', 'build', '--id', 'mine-t7', '--brief', b, '--ticket', 'T7', '--worktree', `${main}-wt/mine-t7`);
  other.cli('tick');
  other.cli('tick');
  m.deps.exec = ((orig) => (cmd, args, o = {}) => (cmd === 'ps' && other.alive.has(Number(args[1])) ? { status: 0, stdout: 'claude -p', stderr: '' } : orig(cmd, args, o)))(m.deps.exec);
  m.deps.killGroup = ((orig) => (pid, sig) => { other.alive.delete(pid); orig(pid, sig); })(m.deps.killGroup);
  fs.mkdirSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax'), { recursive: true });
  fs.writeFileSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json'), JSON.stringify({ '/some/other/main': other.rt }));
  fs.appendFileSync(m.config, 'budgets:\n  per_ticket_usd: 1.5x\n');
  m.deps.warn = () => {};
  const states = () => Object.fromEntries(readJobs(other.rt).map((j) => [j.id, j.state]));
  return { m, other, main, states };
}

test('loose stop --ticket touches only this repo\'s job and reports the other repo\'s as skipped', () => {
  const { m, states } = world();
  const r = runtimeMain(['stop', '--ticket', 'T7', '--config', m.config], m.deps);
  const rep = JSON.parse(r.out);
  assert.deepEqual(rep.cancelled, ['mine-t7']);
  assert.deepEqual(rep.skipped, ['build-t7']);
  assert.deepEqual(states(), { 'build-t7': 'running', 'mine-t7': 'cancelled' });
});

test('loose kill of a job id that exists only in another repo\'s folder is refused, the job untouched', () => {
  const { m, states } = world();
  assert.throws(() => runtimeMain(['kill', 'build-t7', '--config', m.config], m.deps), /build-t7.*not this repo's/);
  assert.equal(states()['build-t7'], 'running');
  assert.equal(runtimeMain(['kill', 'mine-t7', '--config', m.config], m.deps).code, 0);
  assert.equal(states()['mine-t7'], 'cancelled');
});

test('loose jobctl stop-ticket touches only this repo\'s job', async () => {
  const { m, states } = world();
  const r = await jobctl(['stop-ticket', 'T7', '--config', m.config], { runtime: m.deps });
  assert.deepEqual(r.kills, ['mine-t7']);
  assert.deepEqual(r.skipped, ['build-t7']);
  assert.deepEqual(states(), { 'build-t7': 'running', 'mine-t7': 'cancelled' });
});

test('an explicit --runtime-dir is never registered for the repo; its own folder is', () => {
  const m = fakeMachine();
  const main = path.join(m.dir, 'app');
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  const reg = path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json');
  runtimeMain(['status', '--config', m.config, '--runtime-dir', path.join(m.dir, 'foreign')], m.deps);
  assert.ok(!fs.existsSync(reg) || !JSON.parse(fs.readFileSync(reg, 'utf8'))[main]);
  fs.appendFileSync(m.config, `run_folder: ${path.join(m.dir, 'own')}\n`);
  runtimeMain(['status', '--config', m.config], m.deps);
  assert.equal(JSON.parse(fs.readFileSync(reg, 'utf8'))[main], path.join(m.dir, 'own', 'runtime'));
});

test('a folder whose running records have dead pids counts as no running jobs: exit 1, loud', () => {
  const m = fakeMachine();
  const main = path.join(m.dir, 'app');
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', b, '--ticket', 'ACME-7');
  m.cli('tick');
  m.alive.clear(); // the process died; the record still says running
  fs.mkdirSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax'), { recursive: true });
  fs.writeFileSync(path.join(m.deps.env.CLAUDE_CONFIG_DIR, 'stax', 'runtimes.json'), JSON.stringify({ [main]: m.rt }));
  fs.appendFileSync(m.config, 'budgets:\n  per_ticket_usd: 1.5x\n');
  m.deps.warn = () => {};
  assert.throws(() => runtimeMain(['stop', '--config', m.config], m.deps), /settings unreadable; no running jobs found/);
});
