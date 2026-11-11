// Shared setup for the agent-hook tests: a throwaway git repo, Claude config dir and run
// folder in the system temp folder, and the deps the hooks take.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnTimed } from '../lib/timing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(here, 'fixtures');
export const HOOKS = path.resolve(here, '../../hooks/agents');

export const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

// Git without the user's global settings, hooks or signing.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.org',
};

export function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A fresh repo `example-app` on branch `branch` with one commit, plus its config dir. */
export function makeWorld({ branch = 't/ACME-12-search-box' } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ax-agents-hooks-')));
  const repo = path.join(base, 'example-app');
  const home = path.join(base, 'home');
  const configDir = path.join(base, 'claude-config');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(home);
  fs.mkdirSync(configDir);
  git(base, 'init', '-q', '-b', 'dev', repo);
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 1;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Initial commit');
  if (branch) git(repo, 'checkout', '-q', '-b', branch);
  const world = {
    base,
    repo,
    home,
    configDir,
    get head() {
      return git(repo, 'rev-parse', 'HEAD');
    },
    get run() {
      return path.join(configDir, 'stax', 'runs', 'example-app');
    },
    evidence(ticket = 'ACME-12', commit = world.head) {
      return path.join(world.run, 'evidence', ticket, commit);
    },
    commit(rel, text) {
      const p = path.join(repo, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
      git(repo, 'add', rel);
      git(repo, 'commit', '-q', '-m', `Add ${rel}`);
    },
    write(p, text) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    },
    deps(extra = {}) {
      return {
        env: { CLAUDE_CONFIG_DIR: configDir },
        homedir: () => home,
        readFile: (p) => fs.readFileSync(p, 'utf8'),
        readdir: (p) => fs.readdirSync(p),
        realpath: (p) => fs.realpathSync(p),
        git: (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }),
        ...extra,
      };
    },
    /** Environment for spawning a hook as Claude Code would. */
    spawnEnv() {
      return { ...GIT_ENV, CLAUDE_CONFIG_DIR: configDir, HOME: home };
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
  return world;
}

/**
 * A deps.git that behaves like the one in deps() (output, or a throw on failure) and
 * reports each call's CPU time to add(), for runtime budgets (tests/lib/timing.mjs).
 */
export function timedGit(add, env = GIT_ENV) {
  return (args, cwd) => {
    const r = spawnTimed('git', ['-C', cwd, ...args], { encoding: 'utf8', env });
    add(r.cpuMs);
    if (r.status !== 0) {
      const err = new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      err.status = r.status;
      err.stderr = r.stderr;
      throw err;
    }
    return r.stdout;
  };
}

export function verdictText(commit, edit = (t) => t) {
  return edit(fixture('verdict-valid.md').replace('COMMIT', commit));
}
