// The pre-push check, started by the `pre-push` shim next to this file. `node
// scripts/setup.mjs` copies both files into <git-common-dir>/stax-hooks/ and points
// core.hooksPath there (an absolute path), so every checkout and linked worktree of the
// clone runs this copy, whatever commit it is on.
//
// Contract:
// - For every ref update git passes on stdin (deletes skipped), the pushed commit is checked
//   out into a temporary detached worktree and its own `node scripts/check.mjs` runs there.
//   So the check sees exactly the commits being pushed: not the working tree, not
//   uncommitted files, not another branch. Each commit is checked once per push. The
//   temporary worktree is removed afterwards, also on failure.
// - Every check passes (exit 0): the push goes ahead.
// - Any check fails, times out, or anything here goes wrong: the push is refused (exit 1)
//   with one line on stderr naming the failing step. A safety rule fails closed.
// - Timeout: a check still running after TIMEOUT_MS (20 minutes) is killed with its whole
//   process group and the push is refused. AX_PRE_PUSH_TIMEOUT_MS may set a shorter limit
//   (it is ignored unless it is a positive integer below TIMEOUT_MS), so it can only make a
//   push be refused sooner, never let one through.
// - There is no bypass flag or variable. Git's own `--no-verify` must not be used (decision
//   2026-11-11, "Nobody pushes without a passing check").
// - In tests, the check is controlled by committing a stub `scripts/check.mjs` in the
//   commit being pushed; nothing in the environment can swap the command.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const PREFIX = 'pre-push:';
const ZERO_SHA = /^0+$/;
export const TIMEOUT_MS = 20 * 60 * 1000;

// Synchronous, complete writes. process.stderr.write is asynchronous on a pipe, and the
// process.exit that follows would cut off the check output and the refusal line.
function writeAll(fd, text) {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(text);
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off);
    } catch (err) {
      if (err.code !== 'EAGAIN') throw err;
    }
  }
}

/** Ref updates from the hook's stdin, deletes and no-op updates left out. */
export function refUpdates(stdinText) {
  const updates = [];
  for (const line of stdinText.split('\n')) {
    if (line.trim() === '') continue;
    const parts = line.trim().split(/ +/);
    if (parts.length !== 4) throw new Error(`unexpected line on stdin: "${line}"`);
    const [localRef, localSha, remoteRef, remoteSha] = parts;
    if (ZERO_SHA.test(localSha)) continue;
    if (localSha === remoteSha) continue;
    updates.push({ localRef, localSha, remoteRef });
  }
  return updates;
}

/** Names of the failing steps, read from check.mjs's summary lines. */
export function failingSteps(output, status) {
  const steps = [];
  for (const line of output.split('\n')) {
    if (/^tests: .*FAILED/.test(line)) steps.push('tests');
    const lint = /^lint: .*?(\d+) error\(s\)/.exec(line);
    if (lint && Number(lint[1]) > 0) steps.push('lint');
  }
  if (status === 2) steps.push('usage (check.mjs exit 2)');
  if (steps.length === 0) steps.push(`check.mjs (exit ${status === null ? 'by signal' : status}, no step named in its output)`);
  return steps;
}

function timeoutMs(env) {
  const raw = env.AX_PRE_PUSH_TIMEOUT_MS;
  if (raw && /^[1-9][0-9]*$/.test(raw) && Number(raw) < TIMEOUT_MS) return Number(raw);
  return TIMEOUT_MS;
}

let current = null; // { child, wt } while a check runs, for cleanup on a signal

function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

function refuse(reason) {
  writeAll(2, `${PREFIX} push refused: ${reason}. Fix it and push again; never use --no-verify.\n`);
  process.exit(1);
}

// Git run against this repository, from outside any work tree, with the variables a hook
// inherits removed, so they cannot redirect it.
function makeGit(gitDir, cleanEnv) {
  return (args) => execFileSync('git', [`--git-dir=${gitDir}`, ...args], { encoding: 'utf8', env: cleanEnv, cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function runCheck(dir, env, limit) {
  return new Promise((resolve) => {
    // Own process group, so a timeout kills the check and everything it started.
    const child = spawn(process.execPath, [path.join(dir, 'scripts', 'check.mjs')], { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    current.child = child;
    let output = '';
    let timedOut = false;
    const onData = (chunk) => {
      writeAll(2, chunk);
      output += chunk.toString('utf8');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, limit);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ error: err, output, status: null, timedOut });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      killGroup(child); // anything it left running in its group
      current.child = null;
      resolve({ output, status, timedOut });
    });
  });
}

async function checkCommit(git, cleanEnv, sha, label, limit) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ax-pre-push-')));
  const wt = path.join(tmp, 'wt');
  current = { child: null, git, wt, tmp };
  try {
    git(['worktree', 'add', '--detach', '--quiet', wt, sha]);
    if (!fs.existsSync(path.join(wt, 'scripts', 'check.mjs'))) {
      return `${label} has no scripts/check.mjs, so the check cannot run`;
    }
    writeAll(2, `${PREFIX} running node scripts/check.mjs on ${label}\n`);
    const r = await runCheck(wt, cleanEnv, limit);
    if (r.error) return `could not run node scripts/check.mjs on ${label} (${r.error.message})`;
    if (r.timedOut) return `node scripts/check.mjs on ${label} timed out after ${Math.round(limit / 1000)} s and was stopped`;
    if (r.status !== 0) return `node scripts/check.mjs failed on ${label} at step ${failingSteps(r.output, r.status).join(', ')}`;
    return null;
  } finally {
    cleanup();
  }
}

function cleanup() {
  if (!current) return;
  const { child, git, wt, tmp } = current;
  current = null;
  if (child) killGroup(child);
  try {
    git(['worktree', 'remove', '--force', wt]);
  } catch {
    // fall through to the manual removal below
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    git(['worktree', 'prune']);
  } catch {
    // nothing more to do; a stale entry is pruned by git later
  }
}

async function main() {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      cleanup();
      refuse(`interrupted by ${sig}`);
    });
  }
  const updates = refUpdates(fs.readFileSync(0, 'utf8'));
  if (updates.length === 0) process.exit(0);

  // Resolved with the environment git gave the hook (GIT_DIR may be all there is).
  const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const cleanEnv = { ...process.env };
  const localVars = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  for (const name of localVars.split('\n').map((s) => s.trim()).filter(Boolean)) delete cleanEnv[name];
  delete cleanEnv.NODE_TEST_CONTEXT;
  const git = makeGit(gitDir, cleanEnv);
  const limit = timeoutMs(process.env);

  const seen = new Set();
  for (const u of updates) {
    let commit;
    try {
      commit = git(['rev-parse', '--verify', '--quiet', `${u.localSha}^{commit}`]);
    } catch {
      refuse(`${u.localRef} (${u.localSha}) is not a commit, so the check cannot run on it`);
    }
    if (seen.has(commit)) continue;
    seen.add(commit);
    const label = `${commit.slice(0, 12)} (${u.localRef} -> ${u.remoteRef})`;
    const problem = await checkCommit(git, cleanEnv, commit, label, limit);
    if (problem) refuse(problem);
  }
  writeAll(2, `${PREFIX} check passed on ${seen.size} commit(s)\n`);
  process.exit(0);
}

main().catch((err) => {
  cleanup();
  refuse(`the hook itself failed (${err && err.message ? err.message.split('\n')[0] : String(err)})`);
});
