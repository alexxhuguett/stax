#!/usr/bin/env node
// One-time setup for a clone of this repo: installs the pre-push hook that runs
// `node scripts/check.mjs` before every push (decision 2026-11-11, "Nobody pushes without
// a passing check").
//
// It sets core.hooksPath to `scripts/git-hooks` in the repository's shared config. Git
// reads a relative core.hooksPath from the root of the working tree running the hook
// (git-config(1), githooks(5)), and linked worktrees share that config, so one run covers
// the clone and every linked worktree, each using its own checked-out hook.
//
// It acts on the repository that contains this script, never on the current directory.
//
// Usage:
//   node scripts/setup.mjs           install (idempotent; prints what it did)
//   node scripts/setup.mjs --check   report whether it is installed (exit 0 yes, 1 no)
// Exit 2 on any other argument, with nothing changed.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOKS_PATH = 'scripts/git-hooks';
const USAGE = 'usage: node scripts/setup.mjs [--check]\n';

// Synchronous, complete writes, so nothing is lost when process.exit follows on a pipe.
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

function fail(message, code = 1) {
  writeAll(2, `setup: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  if (argv.length === 0) return { check: false };
  if (argv.length === 1 && argv[0] === '--check') return { check: true };
  writeAll(2, `setup: unexpected argument(s): ${argv.map((a) => JSON.stringify(a)).join(' ')}\n${USAGE}`);
  process.exit(2);
}

// Git with the variables a calling hook may export removed, so it reads this repository.
let cachedEnv = null;
function gitEnv() {
  if (cachedEnv) return cachedEnv;
  const env = { ...process.env };
  const names = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const name of names.split('\n').map((s) => s.trim()).filter(Boolean)) delete env[name];
  cachedEnv = env;
  return env;
}

function git(cwd, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = git(here, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!root) fail(`${here} is not inside a git working tree; run this from a clone of the repo`);

  const hook = path.join(root, HOOKS_PATH, 'pre-push');
  let hookOk = false;
  try {
    fs.accessSync(hook, fs.constants.X_OK);
    hookOk = true;
  } catch {
    hookOk = false;
  }

  // `--get` gives the value git will use here (worktree config, if any, wins over local).
  const effective = git(root, ['config', '--get', 'core.hooksPath'], { allowFail: true });
  const local = git(root, ['config', '--local', '--get', 'core.hooksPath'], { allowFail: true });

  if (opts.check) {
    const problems = [];
    if (effective !== HOOKS_PATH) problems.push(`core.hooksPath is ${effective === null ? 'not set' : `"${effective}"`}, expected "${HOOKS_PATH}"`);
    if (!hookOk) problems.push(`${hook} is missing or not executable`);
    if (problems.length === 0) {
      writeAll(1, `setup: installed: core.hooksPath is "${HOOKS_PATH}" and the pre-push hook is executable\n`);
      process.exit(0);
    }
    writeAll(1, `setup: not installed: ${problems.join('; ')}. Run: node scripts/setup.mjs\n`);
    process.exit(1);
  }

  if (!hookOk) fail(`${hook} is missing or not executable; restore it with git (git checkout -- ${HOOKS_PATH}) and run setup again`);
  if (local !== null && local !== HOOKS_PATH) {
    fail(`core.hooksPath is already set to "${local}" in this repository; setup will not replace it. Remove it (git config --local --unset core.hooksPath) and run setup again`);
  }

  if (local === HOOKS_PATH) {
    writeAll(1, `setup: already installed: core.hooksPath is "${HOOKS_PATH}"; nothing changed\n`);
  } else {
    git(root, ['config', '--local', 'core.hooksPath', HOOKS_PATH]);
    writeAll(1, `setup: set core.hooksPath to "${HOOKS_PATH}" for this clone and its linked worktrees\n`);
    // Hooks in the default folder stop running once core.hooksPath is set.
    const common = path.resolve(root, git(root, ['rev-parse', '--git-common-dir']));
    const oldHooks = path.join(common, 'hooks');
    const ignored = fs.existsSync(oldHooks) ? fs.readdirSync(oldHooks).filter((n) => !n.endsWith('.sample')) : [];
    if (ignored.length > 0) writeAll(1, `setup: note: these hooks in ${oldHooks} no longer run: ${ignored.join(', ')}\n`);
  }

  if (git(root, ['config', '--get', 'core.hooksPath'], { allowFail: true }) !== HOOKS_PATH) {
    fail(`core.hooksPath is overridden for this worktree (git config --show-origin --get core.hooksPath shows where); remove that override`);
  }
  writeAll(1, 'setup: pushes now run node scripts/check.mjs first and are refused if it fails\n');
}

try {
  main();
} catch (err) {
  fail(`unexpected error: ${err && err.message ? err.message.split('\n')[0] : String(err)}`);
}
