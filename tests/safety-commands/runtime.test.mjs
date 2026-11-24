// End-to-end: the hooks as Claude Code runs them (a process reading the payload on
// stdin), against a real temporary git repository and settings files. Checks the exit
// codes and output format, the crash path, and that each hook runs well under a second.
//
// Speed is measured so that machine load can't break it. Always run:
// - CPU time: the hook process's own CPU time (node start-up included), reported by a
//   preload, must be under LIMIT_MS; handle()'s CPU time in this process must be under
//   HANDLE_CPU_MS. CPU time does not grow when other processes compete for the CPU.
// - Work: handle() may start at most MAX_GIT_CALLS git processes (no scans).
// - Wall time: under HANG_MS, a generous bound that only catches hangs.
// Opt-in (STAX_PERF=1): the strict wall-clock bound, LIMIT_MS per process, for a quiet
// machine.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle as alwaysStop } from '../../hooks/safety-commands/always-stop.mjs';
import { handle as repoLimits } from '../../hooks/safety-commands/repo-limits.mjs';
import { defaultDeps } from '../../hooks/safety-commands/lib/protocol.mjs';
import { PROJECT_YML, DOMAIN_YML } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOKS = {
  'always-stop': path.resolve(here, '../../hooks/safety-commands/always-stop.mjs'),
  'repo-limits': path.resolve(here, '../../hooks/safety-commands/repo-limits.mjs'),
};
const BRANCH = 't/T14-runtime';
const LIMIT_MS = 1000; // "well under a second": the whole process, node start-up included
const HANDLE_CPU_MS = 250;
const MAX_GIT_CALLS = 10;
const HANG_MS = 15000;
const STRICT = process.env.STAX_PERF === '1';
// Preload that reports the hook process's own CPU time on exit.
const CPU_PRELOAD = `data:text/javascript,process.on('exit',()=>{const u=process.cpuUsage();process.stderr.write('\\nCPU_US='+(u.user+u.system)+'\\n')})`;

let root;
let repo;
let configDir;

function git(...args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stax-safety-')));
  repo = path.join(root, 'app');
  configDir = path.join(root, 'claude-config');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', BRANCH);
  git('remote', 'add', 'origin', 'git@github.com:example-org/app.git');
  fs.mkdirSync(path.join(repo, '.stax'));
  fs.writeFileSync(path.join(repo, '.stax', 'config.yml'), PROJECT_YML);
  fs.mkdirSync(path.join(configDir, 'stax'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'stax', 'domain.yml'), DOMAIN_YML);
});

after(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

// The hooks' environment: the test's config dir, and no runtime job of the session that
// runs the tests (a job record there would change which branch is the agent's own).
function hookEnv(extra = {}) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir, ...extra };
  for (const k of ['STAX_JOB', 'STAX_RUNTIME_DIR']) if (!Object.hasOwn(extra, k)) delete env[k];
  return env;
}

function run(hook, stdin, extraEnv) {
  const env = hookEnv(extraEnv);
  const start = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [HOOKS[hook]], { input: stdin, encoding: 'utf8', env });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms };
}

const payload = (command) => JSON.stringify({
  session_id: 'test', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo, tool_use_id: 'toolu_test',
});

describe('hooks as processes', () => {
  test('always-stop: an always-stop action prints an "ask" decision and exits 0', () => {
    const r = run('always-stop', payload('git push origin main'));
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /production branch "main"/);
  });

  test('always-stop: an allowed action exits 0 with no output (no decision)', () => {
    const r = run('always-stop', payload(`git push -u origin ${BRANCH}`));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
  });

  test('repo-limits: an out-of-list repo exits 2 with the reason on stderr', () => {
    const r = run('repo-limits', payload('git clone https://github.com/outside-org/tool'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /outside-org\/tool.*outside this domain's allowed orgs and repos/);
    assert.equal(r.stdout, '');
  });

  test('repo-limits: an allowed push exits 0 with no output', () => {
    const r = run('repo-limits', payload(`git push -u origin ${BRANCH}`));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
  });

  test('always-stop: a batch job opens and readies its draft PR from its job record, under a second of CPU', () => {
    const rt = path.join(root, 'rt');
    fs.mkdirSync(path.join(rt, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(rt, 'jobs', 'batch-acme-11.json'), JSON.stringify({ id: 'batch-acme-11', kind: 'batch', branch: BRANCH, pr: 7 }));
    const env = hookEnv({ STAX_JOB: 'batch-acme-11', STAX_RUNTIME_DIR: rt });
    for (const command of ['gh pr create --draft --base dev --title "ACME-11: Orders" --body "Tickets: ACME-11"', 'gh pr ready 7']) {
      const r = spawnSync(process.execPath, ['--import', CPU_PRELOAD, HOOKS['always-stop']], { input: payload(command), encoding: 'utf8', env, timeout: HANG_MS });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, '', `expected no decision (allow) for ${command}, got ${r.stdout}`);
      const cpuMs = Number(/CPU_US=(\d+)/.exec(r.stderr)[1]) / 1000;
      assert.ok(cpuMs < LIMIT_MS, `always-stop used ${cpuMs.toFixed(0)} ms of CPU; the limit is ${LIMIT_MS} ms`);
    }
    const merge = run('always-stop', payload('gh pr merge 7 --merge'), { STAX_JOB: 'batch-acme-11', STAX_RUNTIME_DIR: rt });
    assert.equal(JSON.parse(merge.stdout).hookSpecificOutput.permissionDecision, 'ask');
  });

  for (const hook of Object.keys(HOOKS)) {
    test(`${hook}: stdin that is not JSON blocks (crash fails closed)`, () => {
      const r = run(hook, 'this is not json');
      assert.equal(r.status, 2);
      assert.match(r.stderr, new RegExp(`${hook} hook failed, so the action is blocked \\(fail closed\\)`));
    });

    test(`${hook}: empty stdin blocks`, () => {
      const r = run(hook, '');
      assert.equal(r.status, 2);
      assert.match(r.stderr, /fail closed/);
    });

    test(`${hook}: a typical payload uses well under a second of CPU, and never hangs`, () => {
      const env = hookEnv();
      const input = payload(`git fetch origin && git rebase origin/dev && git push --force-with-lease origin ${BRANCH}`);
      const start = process.hrtime.bigint();
      const r = spawnSync(process.execPath, ['--import', CPU_PRELOAD, HOOKS[hook]], { input, encoding: 'utf8', env, timeout: HANG_MS });
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      assert.equal(r.status, 0, r.stderr);
      const m = /CPU_US=(\d+)/.exec(r.stderr);
      assert.ok(m, `no CPU report in stderr: ${r.stderr}`);
      const cpuMs = Number(m[1]) / 1000;
      assert.ok(cpuMs < LIMIT_MS, `${hook} used ${cpuMs.toFixed(0)} ms of CPU; the limit is ${LIMIT_MS} ms`);
      assert.ok(ms < HANG_MS, `${hook} took ${ms.toFixed(0)} ms of wall time; the hang limit is ${HANG_MS} ms`);
    });

    test(`${hook}: wall time is under ${LIMIT_MS} ms with STAX_PERF=1, else under the hang limit`, () => {
      const limit = STRICT ? LIMIT_MS : HANG_MS;
      const r = run(hook, payload(`git fetch origin && git rebase origin/dev && git push --force-with-lease origin ${BRANCH}`));
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.ms < limit, `${hook} took ${r.ms.toFixed(0)} ms; the limit is ${limit} ms${STRICT ? ' (STAX_PERF=1)' : ''}`);
    });
  }

  test('handle() itself, with real git, uses a small fraction of a second of CPU and few git calls', () => {
    const real = defaultDeps();
    let gitCalls = 0;
    const deps = { ...real, env: hookEnv(), git: (...a) => { gitCalls += 1; return real.git(...a); } };
    const p = JSON.parse(payload(`git add -A && git commit -m "x" && git push -u origin ${BRANCH} && gh pr view 1`));
    for (const [name, handle] of [['always-stop', alwaysStop], ['repo-limits', repoLimits]]) {
      gitCalls = 0;
      const before = process.cpuUsage();
      const r = handle(p, deps);
      const used = process.cpuUsage(before);
      const cpuMs = (used.user + used.system) / 1000;
      assert.equal(r.decision, 'allow', `${name}: ${r.reason}`);
      assert.ok(cpuMs < HANDLE_CPU_MS, `${name} handle() used ${cpuMs.toFixed(0)} ms of CPU; the limit is ${HANDLE_CPU_MS} ms`);
      assert.ok(gitCalls <= MAX_GIT_CALLS, `${name} handle() ran git ${gitCalls} times; the limit is ${MAX_GIT_CALLS}`);
    }
  });
});
