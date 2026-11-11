// Scratch world for the setup and pre-push tests: a clone with a bare remote, both in a
// fresh temp folder. The clone gets copies of scripts/setup.mjs and scripts/git-hooks/, plus
// a stub scripts/check.mjs the test controls. Nothing touches the real repository: setup
// acts on the repository that contains the copy being run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_SCRIPTS = path.resolve(here, '../../scripts');

// Git without the user's global settings, hooks or signing, and without variables an
// outer git hook may have exported (an inherited GIT_DIR would point at the real repo).
const localVars = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  .split('\n').map((s) => s.trim()).filter(Boolean);
export const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !localVars.includes(k))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.org',
};
delete ENV.NODE_TEST_CONTEXT;

export function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Runs git and returns { status, stdout, stderr } instead of throwing. */
export function gitRun(cwd, ...args) {
  return gitRaw({ cwd, args: ['-C', cwd, ...args] });
}

/** Runs git with `args` from `cwd`, with extra environment variables, without -C. */
export function gitRaw({ cwd, args, env = {} }) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...ENV, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Stub checks. They print the same summary lines as the real check.mjs. The hook runs them
// in a temporary worktree of the pushed commit.
export const PASS = [
  "console.log('stub check passed in ' + process.cwd());",
  "console.log('stub GIT_DIR=' + (process.env.GIT_DIR ?? 'unset'));",
  "console.log('tests: 1 file(s), passed');",
  "console.log('check: OK');",
  '',
].join('\n');
export const FAIL_TESTS = [
  "console.log('stub check failed in ' + process.cwd());",
  "console.log('tests: 1 file(s), FAILED');",
  "console.log('lint: 0 skill(s) linted, 0 error(s), 0 warning(s)');",
  "console.log('check: FAILED');",
  'process.exit(1);',
  '',
].join('\n');
export const FAIL_LINT = [
  "console.log('tests: 1 file(s), passed');",
  "console.log('lint: 1 skill(s) linted, 2 error(s), 0 warning(s)');",
  "console.log('check: FAILED');",
  'process.exit(1);',
  '',
].join('\n');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    fs.copyFileSync(path.join(from, name), path.join(to, name));
    fs.chmodSync(path.join(to, name), fs.statSync(path.join(from, name)).mode);
  }
}

/** Wraps a test body: a fresh world, always cleaned up. */
export function withWorld(fn) {
  return () => {
    const w = makeWorld();
    try {
      fn(w);
    } finally {
      w.cleanup();
    }
  };
}

export function makeWorld() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ax-setup-')));
  const remote = path.join(base, 'remote.git');
  const repo = path.join(base, 'clone');
  git(base, 'init', '-q', '--bare', remote);
  git(base, 'init', '-q', '-b', 'main', repo);
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(REAL_SCRIPTS, 'setup.mjs'), path.join(repo, 'scripts', 'setup.mjs'));
  copyDir(path.join(REAL_SCRIPTS, 'git-hooks'), path.join(repo, 'scripts', 'git-hooks'));
  fs.writeFileSync(path.join(repo, 'scripts', 'check.mjs'), PASS);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Initial commit');
  git(repo, 'remote', 'add', 'origin', remote);

  return {
    base, remote, repo,
    /** Runs the copy of setup.mjs inside `checkout` (default: the main clone). */
    setup(args = [], checkout = repo) {
      const r = spawnSync(process.execPath, [path.join(checkout, 'scripts', 'setup.mjs'), ...args], { cwd: base, encoding: 'utf8', env: ENV });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    /** Commits a new stub check in `checkout`. */
    setCheck(checkout, body, message = 'Change the check') {
      fs.writeFileSync(path.join(checkout, 'scripts', 'check.mjs'), body);
      git(checkout, 'add', '.');
      git(checkout, 'commit', '-q', '--allow-empty', '-m', message);
    },
    push(checkout, ...refspec) {
      return gitRun(checkout, 'push', 'origin', ...refspec);
    },
    /** The folder setup installs the hook into. */
    installDir: path.join(fs.realpathSync(path.join(repo, '.git')), 'stax-hooks'),
    /** Worktrees git knows about, as paths. */
    worktrees() {
      return git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
    },
    remoteHas(ref) {
      return gitRun(remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${ref}`).status === 0;
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}
