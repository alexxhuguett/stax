// The pre-push check, started by the `pre-push` shim next to this file.
//
// Contract:
// - Runs `node scripts/check.mjs` from the root of the working tree being pushed (the main
//   checkout or a linked worktree), so each checkout is checked against its own files.
// - Check passes (exit 0): the push goes ahead.
// - Check fails, or anything here goes wrong: the push is refused (exit 1) with one line on
//   stderr naming the failing step. A safety rule fails closed.
// - A push that only deletes remote branches pushes no code and is not checked.
// - There is no bypass flag or variable. Git's own `--no-verify` must not be used (decision
//   2026-11-11, "Nobody pushes without a passing check").
// - In tests, the check is controlled by putting a stub `scripts/check.mjs` in the scratch
//   repository being pushed; nothing in the environment can swap the command.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const PREFIX = 'pre-push:';

// Synchronous, complete writes. process.stderr.write is asynchronous on a pipe, and the
// process.exit that follows would cut off the check output and the refusal line.
function writeAll(fd, text) {
  const buf = Buffer.from(text);
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off);
    } catch (err) {
      if (err.code !== 'EAGAIN') throw err;
    }
  }
}
const ZERO_SHA = /^0+$/;

/** True when every ref line on stdin is a delete (local object name all zeros). */
export function isDeleteOnly(stdinText) {
  const lines = stdinText.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return false;
  return lines.every((l) => {
    const parts = l.trim().split(/ +/);
    return parts.length === 4 && ZERO_SHA.test(parts[1]);
  });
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

function refuse(reason) {
  writeAll(2, `${PREFIX} push refused: ${reason}. Fix it and push again; never use --no-verify.\n`);
  process.exit(1);
}

function main() {
  const stdinText = fs.readFileSync(0, 'utf8');
  if (isDeleteOnly(stdinText)) process.exit(0);

  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const check = path.join(root, 'scripts', 'check.mjs');
  if (!fs.existsSync(check)) refuse(`${check} not found, so the check cannot run`);

  // Git exports GIT_DIR and friends to hooks. The check's tests create scratch repositories,
  // and an inherited GIT_DIR would point their git commands at this repository instead.
  const env = { ...process.env };
  const localVars = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  for (const name of localVars.split('\n').map((s) => s.trim()).filter(Boolean)) delete env[name];
  delete env.NODE_TEST_CONTEXT;

  writeAll(2, `${PREFIX} running node scripts/check.mjs in ${root}\n`);
  const r = spawnSync(process.execPath, [check], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  if (r.error) refuse(`could not run node scripts/check.mjs (${r.error.message})`);
  writeAll(2, r.stdout);
  writeAll(2, r.stderr);
  if (r.status === 0) {
    writeAll(2, `${PREFIX} check passed\n`);
    process.exit(0);
  }
  refuse(`node scripts/check.mjs failed at step ${failingSteps(`${r.stdout}\n${r.stderr}`, r.status).join(', ')}`);
}

try {
  main();
} catch (err) {
  refuse(`the hook itself failed (${err && err.message ? err.message.split('\n')[0] : String(err)})`);
}
