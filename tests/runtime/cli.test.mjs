import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../../scripts/runtime.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { readEvents } from '../../scripts/lib/runtime/events.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/runtime.mjs');
const VM = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 90000.\nPages occupied by compressor: 1000.\nSwapins: 1.\nSwapouts: 1.\n';

function fakeMachine({ prs = [], devRun = [{ status: 'completed', conclusion: 'success' }], gitResults = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-cli-'));
  const rt = path.join(dir, 'rt');
  const config = path.join(dir, 'config.yml');
  fs.writeFileSync(config, `version: 1
identity:
  github: builder
runtime:
  launch_gap_s: 0
  accounts:
    - name: main
      config_dir: ${dir}/acct-main
    - name: spare
      config_dir: ${dir}/acct-spare
`);
  const alive = new Set();
  const spawned = [];
  const calls = [];
  let nextPid = 1000;
  const deps = {
    cwd: dir,
    env: { CLAUDE_CONFIG_DIR: path.join(dir, 'cfg') }, // never the real config dir
    platform: 'darwin',
    exists: (p) => fs.existsSync(p),
    exec: (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'vm_stat') return { status: 0, stdout: VM, stderr: '' };
      if (cmd === 'sysctl' && args[1] === 'vm.swapusage') return { status: 0, stdout: 'total = 2048.00M  used = 100.00M  free = 1948.00M', stderr: '' };
      if (cmd === 'sysctl') return { status: 0, stdout: '{ 1.0 2.0 3.0 }', stderr: '' };
      if (cmd === 'df') return { status: 0, stdout: 'Filesystem 1024-blocks Used Available Capacity\n/dev/x 1 1 104857600 10% /', stderr: '' };
      if (cmd === 'ps') return alive.has(Number(args[1])) ? { status: 0, stdout: 'claude -p --output-format json', stderr: '' } : { status: 1, stdout: '', stderr: '' };
      if (cmd === 'kill') return { status: alive.has(Number(args[1])) ? 0 : 1, stdout: '', stderr: '' };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: JSON.stringify(prs), stderr: '' };
      if (cmd === 'gh' && args[0] === 'run') return { status: 0, stdout: JSON.stringify(devRun), stderr: '' };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'git') {
        const key = args.join(' ');
        for (const [k, v] of Object.entries(gitResults)) if (key.startsWith(k)) return v;
        if (args[0] === 'rev-parse') return { status: 1, stdout: '', stderr: 'not a repo' };
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: `unexpected ${cmd}` };
    },
    spawnDetached: (cmd, args, o) => {
      const pid = nextPid++;
      alive.add(pid);
      spawned.push({ cmd, args, o, pid });
      return pid;
    },
  };
  const cli = (...argv) => main([...argv, '--config', config, '--runtime-dir', rt], deps);
  return { dir, rt, deps, cli, alive, spawned, calls };
}

const BRIEF = 'Build ACME-7 on branch t/acme-7-x. Read the ticket, write tests first, build, push, open a PR. Report at the end.';

test('queue, launch, finish: the whole path through the runner', () => {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  assert.match(m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7', '--branch', 't/acme-7-x', '--profile', 'memory').out, /queued build-acme-7/);
  const r = m.cli('tick');
  assert.match(r.out, /launched build-acme-7/);
  const s = m.spawned[0];
  assert.equal(s.cmd, 'claude');
  assert.equal(s.o.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, '0');
  assert.equal(s.o.env.CLAUDE_CONFIG_DIR, path.join(m.dir, 'acct-main'));
  // The job's hooks find its own record: STAX_JOB names it, STAX_RUNTIME_DIR is its folder.
  assert.equal(s.o.env.STAX_JOB, 'build-acme-7');
  assert.equal(s.o.env.STAX_RUNTIME_DIR, path.resolve(m.rt));
  assert.ok(fs.existsSync(path.join(s.o.env.STAX_RUNTIME_DIR, 'jobs', 'build-acme-7.json')));
  assert.equal(readJobs(m.rt)[0].state, 'running');
  // the job ends with a normal report
  m.alive.clear();
  fs.writeFileSync(s.o.stdout, JSON.stringify({ result: 'PR #31 opened; all done-when items proven', is_error: false, total_cost_usd: 2.5, num_turns: 20 }));
  m.cli('tick');
  const j = readJobs(m.rt).find((x) => x.id === 'build-acme-7');
  assert.equal(j.state, 'finished');
  assert.equal(j.outcome, 'ok');
  assert.equal(j.cost_usd, 2.5);
  const types = readEvents(m.rt).map((e) => e.type);
  assert.deepEqual(types.filter((t) => t !== 'capacity'), ['queue', 'launch', 'end']);
});

test('a refused brief never reaches the queue', () => {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF.replace('ACME-7', '{{TICKET}}'));
  assert.throws(() => m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7'), /placeholder/);
  assert.equal(readJobs(m.rt).length, 0);
});

test('a usage limit parks the job, marks the account and queues a RESUMING job', () => {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7', '--branch', 't/acme-7-x', '--worktree', '/w/acme-7');
  m.cli('tick', '--now', '2026-11-24T10:00:00Z');
  m.alive.clear();
  fs.writeFileSync(m.spawned[0].o.stdout, JSON.stringify({ result: "You've hit your 5-hour limit · resets 3pm", is_error: true }));
  m.cli('tick', '--now', '2026-11-24T10:01:00Z');
  const jobs = readJobs(m.rt);
  assert.equal(jobs.find((x) => x.id === 'build-acme-7').state, 'superseded');
  const resume = jobs.find((x) => x.resume_of === 'build-acme-7');
  assert.equal(resume.state, 'parked');
  assert.ok(resume.park_until);
  assert.match(fs.readFileSync(path.join(m.rt, 'briefs', `${resume.id}.md`), 'utf8'), /^RESUMING build-acme-7/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(m.rt, 'accounts.json'), 'utf8')).unhealthy.main);
  assert.equal(resume.account, null); // not pinned to the account that hit its limit
  // until the reset nothing launches; at the reset it launches on a healthy account
  assert.match(m.cli('tick', '--now', '2026-11-24T10:30:00Z').out, /nothing launched/);
  const r = m.cli('tick', '--now', '2026-11-25T04:00:00Z'); // past 3pm in any zone
  assert.match(r.out, /launched build-acme-7-r1/);
  const alerts = fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8');
  assert.match(alerts, /usage limit/);
});

test('a process that ended with no report is dead and resumes', () => {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7', '--branch', 't/acme-7-x');
  m.cli('tick');
  m.alive.clear();
  fs.rmSync(m.spawned[0].o.stdout, { force: true });
  m.cli('tick');
  const jobs = readJobs(m.rt);
  assert.equal(jobs.find((x) => x.id === 'build-acme-7').state, 'dead');
  assert.ok(jobs.some((x) => x.resume_of === 'build-acme-7'));
});

test('pause stops launches; reserved accounts are skipped', () => {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7');
  m.cli('pause');
  assert.match(m.cli('tick').out, /paused/);
  m.cli('unpause');
  m.cli('account', 'reserve', 'main');
  m.cli('tick');
  assert.equal(m.spawned[0].o.env.CLAUDE_CONFIG_DIR, path.join(m.dir, 'acct-spare'));
});

test('lanes through the CLI: take, refuse a second holder, release', () => {
  const m = fakeMachine();
  m.alive.add(4242);
  assert.match(m.cli('lane', 'take', 'test-cpu-1', '--job', 'build-a', '--pid', '4242').out, /took/);
  assert.throws(() => m.cli('lane', 'take', 'test-cpu-1', '--job', 'build-b', '--pid', '4242'), /held by build-a/);
  m.alive.clear();
  assert.match(m.cli('lane', 'reap').out, /test-cpu-1/);
});

test('autopilot: green PR gets a verification job; merge verdict merges and records the tickets', () => {
  const pr = { number: 31, title: 'ACME-7: search box', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };
  const m = fakeMachine({ prs: [pr], gitResults: { 'merge-base --is-ancestor': { status: 0, stdout: '', stderr: '' } } });
  assert.match(m.cli('autopilot').out, /review 31/);
  const review = readJobs(m.rt).find((x) => x.kind === 'review');
  assert.equal(review.pr, 31);
  assert.match(fs.readFileSync(path.join(m.rt, 'briefs', `${review.id}.md`), 'utf8'), /read to aim, run to/);
  // the verification finishes with "merge"
  m.cli('tick');
  m.alive.clear();
  fs.writeFileSync(path.join(m.rt, 'out', `${review.id}.json`), JSON.stringify({ result: 'merge\nNo blocking findings.', is_error: false }));
  m.cli('tick');
  assert.match(m.cli('autopilot').out, /merge 31/);
  assert.ok(m.calls.some((c) => c.startsWith('gh pr merge 31 --merge')));
  assert.match(fs.readFileSync(path.join(m.rt, 'to-close.txt'), 'utf8'), /^ACME-7 #31/);
});

test('the CLI exits 2 on bad usage and prints help', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-cli-'));
  const r = spawnSync(process.execPath, [SCRIPT, 'frobnicate', '--runtime-dir', tmpDir], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(tmpDir, 'cfg') } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command frobnicate/);
  const h = spawnSync(process.execPath, [SCRIPT, 'help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /usage: node scripts\/runtime.mjs/);
});

