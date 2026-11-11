#!/usr/bin/env node
// One-time setup for a clone of this repo: installs the pre-push hook that runs
// `node scripts/check.mjs` on every pushed commit (decision 2026-11-11, "Nobody pushes
// without a passing check").
//
// It copies scripts/git-hooks/pre-push and pre-push.mjs into <git-common-dir>/stax-hooks/,
// makes them executable, and sets core.hooksPath to that absolute folder in the clone's
// shared config. Linked worktrees read that config (git-config(1), git-worktree(1)), and
// an absolute path does not depend on the commit a checkout is on or on the directory git
// runs from, so every checkout and worktree of the clone runs the same hook. Re-run it
// after the hook changes in the repo; `--check` says when the copy is out of date.
//
// It acts on the repository that contains this script, never on the current directory.
//
// Usage:
//   node scripts/setup.mjs           install or update (idempotent; prints what it did)
//   node scripts/setup.mjs --check   report whether it is installed (exit 0 yes, 1 no)
// Exit 2 on any other argument, with nothing changed.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK_FILES = ['pre-push', 'pre-push.mjs'];
const INSTALL_DIR = 'stax-hooks';
const OLD_RELATIVE = 'scripts/git-hooks'; // what the first version of setup installed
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

const isExecutable = (p) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = git(here, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!root) fail(`${here} is not inside a git working tree; run this from a clone of the repo`);

  const source = path.join(here, 'git-hooks');
  const common = fs.realpathSync(path.resolve(root, git(root, ['rev-parse', '--git-common-dir'])));
  const target = path.join(common, INSTALL_DIR);
  const sourceText = {};
  for (const f of HOOK_FILES) {
    const p = path.join(source, f);
    if (!fs.existsSync(p)) fail(`${p} is missing; restore it with git (git checkout -- scripts/git-hooks) and run setup again`);
    sourceText[f] = fs.readFileSync(p);
  }

  // `--get` gives the value git uses here (a worktree config, if any, wins over local).
  const effective = git(root, ['config', '--get', 'core.hooksPath'], { allowFail: true });
  const local = git(root, ['config', '--local', '--get', 'core.hooksPath'], { allowFail: true });

  const copyProblems = () => {
    const problems = [];
    for (const f of HOOK_FILES) {
      const p = path.join(target, f);
      if (!fs.existsSync(p)) problems.push(`${p} is missing`);
      else if (!fs.readFileSync(p).equals(sourceText[f])) problems.push(`${p} is out of date`);
      else if (!isExecutable(p)) problems.push(`${p} is not executable`);
    }
    return problems;
  };

  if (opts.check) {
    const problems = [];
    if (effective !== target) problems.push(`core.hooksPath is ${effective === null ? 'not set' : `"${effective}"`}, expected "${target}"`);
    problems.push(...copyProblems());
    if (problems.length === 0) {
      writeAll(1, `setup: installed: core.hooksPath is "${target}" and the pre-push hook there is current and executable\n`);
      process.exit(0);
    }
    writeAll(1, `setup: not installed: ${problems.join('; ')}. Run: node scripts/setup.mjs\n`);
    process.exit(1);
  }

  if (local !== null && local !== target && local !== OLD_RELATIVE) {
    fail(`core.hooksPath is already set to "${local}" in this repository; setup will not replace it. Remove it (git config --local --unset core.hooksPath) and run setup again`);
  }

  const done = [];
  fs.mkdirSync(target, { recursive: true });
  for (const f of HOOK_FILES) {
    const p = path.join(target, f);
    if (!fs.existsSync(p) || !fs.readFileSync(p).equals(sourceText[f])) {
      fs.writeFileSync(p, sourceText[f]);
      done.push(`copied ${f} to ${target}`);
    }
    if ((fs.statSync(p).mode & 0o777) !== 0o755) {
      fs.chmodSync(p, 0o755);
      done.push(`made ${f} executable`);
    }
  }
  if (local !== target) {
    git(root, ['config', '--local', 'core.hooksPath', target]);
    done.push(`set core.hooksPath to "${target}"${local === OLD_RELATIVE ? ` (was "${OLD_RELATIVE}")` : ''}`);
    if (local === null) {
      // Hooks in the default folder stop running once core.hooksPath is set.
      const oldHooks = path.join(common, 'hooks');
      const ignored = fs.existsSync(oldHooks) ? fs.readdirSync(oldHooks).filter((n) => !n.endsWith('.sample')) : [];
      if (ignored.length > 0) done.push(`note: these hooks in ${oldHooks} no longer run: ${ignored.join(', ')}`);
    }
  }

  if (git(root, ['config', '--get', 'core.hooksPath'], { allowFail: true }) !== target) {
    fail('core.hooksPath is overridden for this worktree (git config --show-origin --get core.hooksPath shows where); remove that override');
  }
  if (done.length === 0) {
    writeAll(1, `setup: already installed: core.hooksPath is "${target}"; nothing changed\n`);
  } else {
    for (const line of done) writeAll(1, `setup: ${line}\n`);
    writeAll(1, 'setup: pushes from this clone and all its worktrees now run node scripts/check.mjs on each pushed commit and are refused if it fails\n');
  }
}

try {
  main();
} catch (err) {
  fail(`unexpected error: ${err && err.message ? err.message.split('\n')[0] : String(err)}`);
}
