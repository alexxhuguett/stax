// /ax:stop, /ax:resume and /ax:clean, the runtime side (skills/stop/scripts/jobctl.mjs), a
// thin layer over the runtime's own stop, kill, cancel, resume, clean and event: stop is
// instant (launches paused, process groups ended by their recorded pid, never by pattern)
// and resumable (jobs become `stopped`; /ax:resume turns them into RESUMING jobs); stopping
// one ticket is final for it and leaves a shared batch alone unless confirmed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main as runtimeMain } from '../../scripts/runtime.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { readEvents } from '../../scripts/lib/runtime/events.mjs';
import { run } from '../../skills/stop/scripts/jobctl.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'stop', 'scripts', 'jobctl.mjs');
const VM = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 90000.\nPages occupied by compressor: 1000.\nSwapins: 1.\nSwapouts: 1.\n';

function machine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-jobctl-'));
  const rt = path.join(dir, 'rt');
  const config = path.join(dir, 'config.yml');
  fs.writeFileSync(config, 'version: 1\nruntime:\n  launch_gap_s: 0\n  max_jobs: 9\n  profiles:\n    cpu: 9\n');
  const alive = new Map(); // pid -> command line
  let nextPid = 4000;
  const killed = [];
  const runtime = {
    cwd: dir,
    env: {},
    platform: 'darwin',
    exists: (p) => fs.existsSync(p),
    exec: (cmd, args, o = {}) => {
      if (cmd === 'vm_stat') return { status: 0, stdout: VM, stderr: '' };
      if (cmd === 'sysctl' && args[1] === 'vm.swapusage') return { status: 0, stdout: 'total = 2048.00M  used = 100.00M  free = 1948.00M', stderr: '' };
      if (cmd === 'sysctl') return { status: 0, stdout: '{ 1.0 2.0 3.0 }', stderr: '' };
      if (cmd === 'df') return { status: 0, stdout: 'Filesystem 1024-blocks Used Available Capacity\n/dev/x 1 1 104857600 10% /', stderr: '' };
      if (cmd === 'ps') return alive.has(Number(args[1])) ? { status: 0, stdout: alive.get(Number(args[1])), stderr: '' } : { status: 1, stdout: '', stderr: '' };
      if (cmd === 'kill') return { status: alive.has(Number(args[1])) ? 0 : 1, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'status') return { status: 0, stdout: o.cwd && o.cwd.endsWith('dirty') ? ' M a.js\n' : '', stderr: '' };
      if (cmd === 'git') return { status: 1, stdout: '', stderr: 'not a repo' };
      return { status: 1, stdout: '', stderr: `unexpected ${cmd}` };
    },
    spawnDetached: () => {
      const pid = nextPid++;
      alive.set(pid, 'claude -p --output-format json');
      return pid;
    },
    killGroup: (pid, sig) => { killed.push([pid, sig]); alive.delete(pid); },
    sleep: () => {},
  };
  const deps = { runtime };
  const cli = (...argv) => runtimeMain([...argv, '--config', config, '--runtime-dir', rt], runtime);
  const ctl = (...argv) => run([...argv, '--config', config, '--runtime-dir', rt], deps);
  const queue = (id, tickets, extra = []) => {
    const brief = path.join(dir, `${id}.md`);
    fs.writeFileSync(brief, `Build ${tickets.join(' and ')} as described in the tickets. Push and report at the end, in full.`);
    cli('queue', '--kind', 'build', '--id', id, '--brief', brief, ...tickets.flatMap((t) => ['--ticket', t]), ...extra);
  };
  return { dir, rt, alive, killed, cli, ctl, queue, runtime };
}

test('stop-all: the runtime pauses and ends every running job by its recorded pid; jobs become stopped', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1'], ['--worktree', '/w/a-1', '--branch', 't/a-1']);
  m.queue('build-a-2', ['A-2']);
  m.cli('tick');
  m.cli('tick');
  m.queue('build-a-3', ['A-3']);
  const r = await m.ctl('stop-all');
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), true);
  assert.deepEqual(m.killed.map(([, s]) => s), ['SIGTERM', 'SIGTERM']);
  assert.deepEqual(r.stopped.map((k) => [k.id, k.state, typeof k.pid]), [['build-a-1', 'stopped', 'number'], ['build-a-2', 'stopped', 'number']]);
  assert.equal(r.stopped[0].worktree, '/w/a-1');
  assert.deepEqual(r.not_stopped, []);
  const jobs = readJobs(m.rt);
  assert.deepEqual(jobs.filter((j) => j.state === 'stopped').map((j) => j.id).sort(), ['build-a-1', 'build-a-2']);
  assert.equal(jobs.find((j) => j.id === 'build-a-3').state, 'queued');
  assert.ok(readEvents(m.rt).some((e) => e.type === 'decision' && /^stop: paused/.test(e.text)));
});

test('pause: nothing new launches, running jobs are left to end on their own', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  m.queue('build-a-2', ['A-2']);
  const r = await m.ctl('pause');
  assert.deepEqual([r.running.map((j) => j.id), r.queued.map((j) => j.id)], [['build-a-1'], ['build-a-2']]);
  assert.deepEqual(m.killed, []);
  assert.match(m.cli('tick').out, /paused/);
  assert.equal(readJobs(m.rt).find((j) => j.id === 'build-a-2').state, 'queued');
});

test('a pid that now belongs to another program is never signalled', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  const pid = Number(fs.readFileSync(path.join(m.rt, 'run', 'build-a-1.pid'), 'utf8'));
  m.alive.set(pid, '/usr/bin/vim notes.md');
  const r = await m.ctl('stop-all');
  assert.deepEqual(m.killed, []);
  assert.deepEqual(r.stopped, []);
  assert.deepEqual(r.not_stopped.map((j) => j.id), ['build-a-1']);
});

test('stop-ticket: final for that ticket only; no pause', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1'], ['--worktree', '/w/a-1', '--branch', 't/a-1']);
  m.queue('build-a-2', ['A-2']);
  m.cli('tick');
  m.cli('tick');
  m.queue('review-a-1', ['A-1']);
  const r = await m.ctl('stop-ticket', 'A-1');
  assert.deepEqual(r.kills, ['build-a-1']);
  assert.deepEqual(r.cancelled, ['review-a-1']);
  assert.deepEqual(r.worktrees, ['/w/a-1']);
  assert.deepEqual(r.branches, ['t/a-1']);
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), false);
  const jobs = readJobs(m.rt);
  assert.equal(jobs.find((j) => j.id === 'build-a-2').state, 'running', 'the other ticket keeps running');
  assert.ok(!jobs.some((j) => j.tickets.includes('A-1') && ['queued', 'running', 'parked', 'stopped'].includes(j.state)));
});

test('stop-ticket leaves a shared batch alone unless the owner confirms', async () => {
  const m = machine();
  m.queue('batch-x', ['A-1', 'A-2'], ['--branch', 't/batch-x', '--worktree', '/w/batch']);
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  const r = await m.ctl('stop-ticket', 'A-1');
  assert.deepEqual(r.kills, []);
  assert.deepEqual(r.cancelled, ['build-a-1'], 'its own queued job is still cancelled');
  assert.deepEqual(r.batch.map((j) => j.id), ['batch-x']);
  assert.deepEqual(r.worktrees, [], 'a shared worktree is never offered for removal');
  assert.equal(readJobs(m.rt).find((j) => j.id === 'batch-x').state, 'running');
  const r2 = await m.ctl('stop-ticket', 'A-1', '--kill-batch');
  assert.deepEqual(r2.kills, ['batch-x']);
  assert.equal(readJobs(m.rt).find((j) => j.id === 'batch-x').state, 'cancelled');
});

test('stop-ticket keeps launches paused when they already were', async () => {
  const m = machine();
  m.cli('pause');
  await m.ctl('stop-ticket', 'A-1');
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), true);
});

test('resume: launches allowed, and the stopped jobs go out again as RESUMING jobs', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  await m.ctl('stop-all');
  const r = await m.ctl('resume');
  assert.equal(r.paused, false);
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), false);
  assert.match(r.tick, /launched build-a-1-r1/);
  assert.equal(readJobs(m.rt).find((j) => j.id === 'build-a-1').state, 'superseded');
});

test('resume --ticket: only that ticket goes out; the rest stays paused', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.queue('build-a-2', ['A-2']);
  m.cli('tick');
  m.cli('tick');
  await m.ctl('stop-all');
  const r = await m.ctl('resume', '--ticket', 'A-1');
  assert.equal(r.paused, true);
  assert.match(r.tick, /launched build-a-1-r1/);
  assert.equal(readJobs(m.rt).find((j) => j.id === 'build-a-2').state, 'stopped');
});

test('without --runtime-dir, the folder is the one the runtime reports in status --json', async () => {
  const m = machine();
  const config = path.join(m.dir, 'config2.yml');
  const runFolder = path.join(m.dir, 'run-folder');
  fs.writeFileSync(config, `version: 1\nrun_folder: ${runFolder}\n`);
  const r = await run(['handover', '--by', 'me', '--config', config], { runtime: m.runtime });
  assert.equal(r.paused, false);
  assert.ok(readEvents(path.join(runFolder, 'runtime')).some((e) => e.type === 'handover'));
});

test('handover: logged as an event with the runtime state', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  const r = await m.ctl('handover', '--by', 'session-2');
  assert.deepEqual([r.running, r.queued], [0, 1]);
  assert.ok(readEvents(m.rt).some((e) => e.type === 'handover' && e.by === 'coordinator' && /session-2 took over/.test(e.text)));
  await assert.rejects(m.ctl('handover', '--by', 'a b'), /handover needs --by/);
});

test('clean: only for a paused run with nothing running; cancels and lists worktrees with uncommitted work', async () => {
  const m = machine();
  const dirty = path.join(m.dir, 'wt-dirty');
  const clean = path.join(m.dir, 'wt-clean');
  fs.mkdirSync(dirty);
  fs.mkdirSync(clean);
  m.queue('build-a-1', ['A-1'], ['--worktree', dirty]);
  m.queue('build-a-2', ['A-2'], ['--worktree', clean]);
  await assert.rejects(m.ctl('clean'), /launches are allowed/);
  m.cli('tick');
  await m.ctl('stop-all');
  const r = await m.ctl('clean');
  assert.deepEqual(r.cancelled.sort(), ['build-a-1', 'build-a-2']);
  assert.deepEqual(r.worktrees.map((w) => [path.basename(w.path), w.dirty]).sort(), [['wt-clean', false], ['wt-dirty', true]]);
  assert.deepEqual(r.tickets, ['A-1', 'A-2']);
  assert.ok(!readJobs(m.rt).some((j) => ['queued', 'parked', 'running', 'stopped'].includes(j.state)));
});

test('bad input: usage and exit 2, nothing changed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-jobctl-'));
  for (const argv of [[], ['stop-ticket', 'all', '--runtime-dir', dir], ['stop-ticket', 'a-1', '--runtime-dir', dir], ['stop-all', 'now', '--runtime-dir', dir], ['explode', '--runtime-dir', dir]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 2, argv.join(' '));
    assert.match(r.stderr, /^jobctl: /);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});
