// /ax:stop, /ax:resume and /ax:clean, the runtime side (skills/stop/scripts/jobctl.mjs):
// stop is instant (launches paused first, process groups killed by their recorded pid, never
// by pattern) and resumable (the runtime queues a RESUMING job that waits for /ax:resume);
// stopping one ticket is final for it and leaves a shared batch alone unless confirmed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main as runtimeMain } from '../../scripts/runtime.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { readEvents } from '../../scripts/lib/runtime/events.mjs';
import { run, killJob, defaultDeps } from '../../skills/stop/scripts/jobctl.mjs';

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
  };
  const deps = {
    runtime,
    kill: (pgid, sig) => { killed.push([pgid, sig]); alive.delete(-pgid); },
    sleep: async () => {},
    graceMs: 50,
  };
  const cli = (...argv) => runtimeMain([...argv, '--config', config, '--runtime-dir', rt], runtime);
  const ctl = (...argv) => run([...argv, '--config', config, '--runtime-dir', rt], deps);
  const queue = (id, tickets, extra = []) => {
    const brief = path.join(dir, `${id}.md`);
    fs.writeFileSync(brief, `Build ${tickets.join(' and ')} as described in the tickets. Push and report at the end, in full.`);
    cli('queue', '--kind', 'build', '--id', id, '--brief', brief, ...tickets.flatMap((t) => ['--ticket', t]), ...extra);
  };
  return { dir, rt, alive, killed, cli, ctl, queue };
}

test('stop-all: paused first, every running job killed by its recorded pid, RESUMING jobs held', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1'], ['--worktree', '/w/a-1', '--branch', 't/a-1']);
  m.queue('build-a-2', ['A-2']);
  m.cli('tick');
  m.cli('tick');
  m.queue('build-a-3', ['A-3']);
  const r = await m.ctl('stop-all');
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), true);
  assert.deepEqual(m.killed.map(([p, s]) => [p < 0, s]), [[true, 'SIGTERM'], [true, 'SIGTERM']], 'the process group, by negative pid');
  assert.deepEqual(r.kills.map((k) => [k.id, k.killed]), [['build-a-1', 'SIGTERM'], ['build-a-2', 'SIGTERM']]);
  assert.equal(r.kills[0].worktree, '/w/a-1');
  const jobs = readJobs(m.rt);
  assert.deepEqual(jobs.filter((j) => j.state === 'dead').map((j) => j.id).sort(), ['build-a-1', 'build-a-2']);
  // Each killed job has a RESUMING job, queued while launches are paused; nothing launched.
  assert.deepEqual(r.resuming.map((j) => [j.id, j.state]).sort(), [['build-a-1-r1', 'queued'], ['build-a-2-r1', 'queued']]);
  assert.equal(jobs.find((j) => j.id === 'build-a-3').state, 'queued');
  assert.ok(readEvents(m.rt).some((e) => e.type === 'decision' && /stop: 2 jobs killed/.test(e.text)));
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

test('a pid that now belongs to another program is never killed', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  const pid = Number(fs.readFileSync(path.join(m.rt, 'run', 'build-a-1.pid'), 'utf8'));
  m.alive.set(pid, '/usr/bin/vim notes.md');
  const r = await m.ctl('stop-all');
  assert.deepEqual(m.killed, []);
  assert.match(r.kills[0].skipped, /reused/);
});

test('a job that ignores SIGTERM gets SIGKILL after the grace time', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  const job = readJobs(m.rt)[0];
  const killed = [];
  const r = await killJob(m.rt, job, { runtime: { exec: (c, a) => ({ status: 0, stdout: 'claude -p', stderr: '' }) }, kill: (p, s) => killed.push(s), sleep: async () => {}, graceMs: 5 });
  assert.equal(r.killed, 'SIGKILL');
  assert.deepEqual(killed, ['SIGTERM', 'SIGKILL']);
});

test('stop-ticket: final for that ticket only; launches allowed again afterwards', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1'], ['--worktree', '/w/a-1', '--branch', 't/a-1']);
  m.queue('build-a-2', ['A-2']);
  m.cli('tick');
  m.cli('tick');
  m.queue('review-a-1', ['A-1']);
  const r = await m.ctl('stop-ticket', 'A-1');
  assert.deepEqual(r.kills.map((k) => k.id), ['build-a-1']);
  assert.deepEqual(r.cancelled.sort(), ['build-a-1-r1', 'review-a-1']);
  assert.deepEqual(r.worktrees, ['/w/a-1']);
  assert.deepEqual(r.branches, ['t/a-1']);
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), false, 'launches were allowed before, so they are again');
  const jobs = readJobs(m.rt);
  assert.equal(jobs.find((j) => j.id === 'build-a-2').state, 'running', 'the other ticket keeps running');
  assert.ok(!jobs.some((j) => j.tickets.includes('A-1') && ['queued', 'running', 'parked'].includes(j.state)));
});

test('stop-ticket leaves a shared batch alone unless the owner confirms', async () => {
  const m = machine();
  m.queue('batch-x', ['A-1', 'A-2'], ['--branch', 't/batch-x', '--worktree', '/w/batch']);
  m.cli('tick');
  const r = await m.ctl('stop-ticket', 'A-1');
  assert.deepEqual(r.kills, []);
  assert.deepEqual(r.batch.map((j) => j.id), ['batch-x']);
  assert.deepEqual(r.worktrees, [], 'a shared worktree is never offered for removal');
  assert.equal(readJobs(m.rt)[0].state, 'running');
  const r2 = await m.ctl('stop-ticket', 'A-1', '--kill-batch');
  assert.deepEqual(r2.kills.map((k) => k.id), ['batch-x']);
});

test('stop-ticket keeps launches paused when they already were', async () => {
  const m = machine();
  m.cli('pause');
  await m.ctl('stop-ticket', 'A-1');
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), true);
});

test('resume: launches allowed, and the RESUMING jobs a stop left go out', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  m.cli('tick');
  await m.ctl('stop-all');
  await assert.rejects(m.ctl('resume', '--ticket', 'A-1'), /cannot launch one ticket's job while paused/);
  const r = await m.ctl('resume');
  assert.equal(fs.existsSync(path.join(m.rt, 'pause')), false);
  assert.match(r.tick, /launched build-a-1-r1/);
});

test('without --runtime-dir, the folder comes from the same lookup as /ax:status', async () => {
  const m = machine();
  const deps = { runtime: { ...defaultDeps().runtime }, where: () => ({ runtime_dir: m.rt, settings_file: null }), kill: () => {}, sleep: async () => {}, graceMs: 1 };
  m.cli('pause');
  const r = await run(['handover', '--by', 'me'], deps);
  assert.equal(r.paused, true);
});

test('handover: logged as an event with the runtime state', async () => {
  const m = machine();
  m.queue('build-a-1', ['A-1']);
  const r = await m.ctl('handover', '--by', 'session-2');
  assert.deepEqual([r.running, r.queued], [0, 1]);
  assert.ok(readEvents(m.rt).some((e) => e.type === 'handover' && /session-2 took over/.test(e.text)));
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
  assert.ok(r.cancelled.includes('build-a-1-r1'));
  assert.ok(r.cancelled.includes('build-a-2'));
  assert.deepEqual(r.worktrees.map((w) => [path.basename(w.path), w.dirty]).sort(), [['wt-clean', false], ['wt-dirty', true]]);
  assert.deepEqual(r.tickets, ['A-1', 'A-2']);
  assert.ok(!readJobs(m.rt).some((j) => ['queued', 'parked', 'running'].includes(j.state)));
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

test('a real process group is killed by its recorded pid', { skip: process.platform === 'win32' }, async () => {
  const m = machine();
  // A program whose command line is the agent's: a link named claude to sleep.
  const bin = path.join(m.dir, 'bin');
  fs.mkdirSync(bin);
  const sleep = ['/bin/sleep', '/usr/bin/sleep'].find((p) => fs.existsSync(p));
  fs.symlinkSync(sleep, path.join(bin, 'claude'));
  const child = spawn(path.join(bin, 'claude'), ['30'], { detached: true, stdio: 'ignore' });
  child.unref();
  m.queue('build-a-1', ['A-1']);
  fs.mkdirSync(path.join(m.rt, 'run'), { recursive: true });
  fs.writeFileSync(path.join(m.rt, 'run', 'build-a-1.pid'), `${child.pid}\n`);
  const deps = { ...defaultDeps(), graceMs: 3000 };
  const r = await killJob(m.rt, { id: 'build-a-1' }, deps);
  assert.ok(r.killed, JSON.stringify(r));
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(spawnSync('ps', ['-p', String(child.pid), '-o', 'stat=']).stdout.toString().trim().replace(/Z.*/, ''), '');
});
