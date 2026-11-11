// The one definition of "the pre-push hook is installed" for a clone of this repo, used by
// `node scripts/setup.mjs` (to repair and to answer --check) and meant for any other script
// that wants to warn about drift (for example scripts/check.mjs).
//
// A clone is installed when ALL of these hold, read from the checkout that contains this
// file:
//   1. `git config --get core.hooksPath` equals `<current git common dir>/stax-hooks`
//      (absolute, with the common dir resolved through symlinks);
//   2. for each of HOOK_FILES, `<that folder>/<file>` exists, is executable, and its bytes
//      equal the tracked `scripts/git-hooks/<file>` of this checkout.
// Anything else is drift. Git runs no hook at all when the folder, the file or its
// executable bit is missing, or when the path points into another (old) clone, so a
// drifted clone pushes without a check: the reason this definition is strict.
//
// A core.hooksPath that is ours but stale is one setup may repair: the relative
// `scripts/git-hooks` of the first version, or any path whose last part is `stax-hooks`
// (for example the old path of a moved or copied clone). Any other value is foreign.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const HOOK_FILES = ['pre-push', 'pre-push.mjs'];
export const INSTALL_DIR = 'stax-hooks';
export const OLD_RELATIVE = 'scripts/git-hooks';

const HOOKS_SOURCE = path.dirname(fileURLToPath(import.meta.url));

let cachedEnv = null;
/** The environment without the variables git exports to hooks, so git reads this repo. */
export function gitEnv() {
  if (cachedEnv) return cachedEnv;
  const env = { ...process.env };
  const names = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const name of names.split('\n').map((s) => s.trim()).filter(Boolean)) delete env[name];
  cachedEnv = env;
  return env;
}

export function git(cwd, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

/** True when `value` is a core.hooksPath that an install of ours wrote. */
export function isOurs(value) {
  if (value === null || value === undefined) return false;
  if (value === OLD_RELATIVE) return true;
  return path.basename(value.replace(/[\\/]+$/, '')) === INSTALL_DIR;
}

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the install state of the clone that contains this file.
 * Returns { root, common, target, source, local, localAll, effective, problems }; problems
 * is empty exactly when the clone is installed. `local` is the value git uses from the
 * local config (the last one), `localAll` every local value in order ([] when unset), so
 * that setup can see a core.hooksPath given several times with `git config --add`.
 * Throws when this file is not in a git working tree (err.code NOT_A_GIT_TREE), so a
 * caller can tell "no clone to install into" from a broken install.
 */
export function installState() {
  const root = git(HOOKS_SOURCE, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!root) {
    const err = new Error(`${HOOKS_SOURCE} is not inside a git working tree`);
    err.code = 'NOT_A_GIT_TREE';
    throw err;
  }
  const common = fs.realpathSync(path.resolve(root, git(root, ['rev-parse', '--git-common-dir'])));
  const target = path.join(common, INSTALL_DIR);
  const source = {};
  for (const f of HOOK_FILES) {
    const p = path.join(HOOKS_SOURCE, f);
    if (!fs.existsSync(p)) throw new Error(`${p} is missing; restore it with git (git checkout -- scripts/git-hooks)`);
    source[f] = fs.readFileSync(p);
  }
  // `--get` gives the value git uses here (a worktree config, if any, wins over local).
  const effective = git(root, ['config', '--get', 'core.hooksPath'], { allowFail: true });
  const local = git(root, ['config', '--local', '--get', 'core.hooksPath'], { allowFail: true });
  // NUL-separated, so an empty value or one with trailing spaces is kept as it is.
  const all = git(root, ['config', '--local', '-z', '--get-all', 'core.hooksPath'], { allowFail: true });
  const localAll = all === null ? [] : all.split('\0').slice(0, -1);

  const problems = [];
  if (effective !== target) problems.push(`core.hooksPath is ${effective === null ? 'not set' : `"${effective}"`}, expected "${target}"`);
  for (const f of HOOK_FILES) {
    const p = path.join(target, f);
    if (!fs.existsSync(p)) problems.push(`${p} is missing`);
    else if (!fs.readFileSync(p).equals(source[f])) problems.push(`${p} is out of date`);
    else if (!isExecutable(p)) problems.push(`${p} is not executable`);
  }
  return { root, common, target, source, local, localAll, effective, problems };
}
