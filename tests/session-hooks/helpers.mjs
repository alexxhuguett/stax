// Shared setup for the session-hook tests: a throwaway main checkout `example-app` with a
// linked ticket worktree, a Claude config dir, a run folder and a hook state folder, all
// in the system temp folder. Nothing touches the real tickets or run folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnTimed } from '../lib/timing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(here, 'fixtures');
export const HOOKS = path.resolve(here, '../../hooks/session');
export const RUN = path.join(HOOKS, 'run.mjs');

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

export const BRANCH = 't/ACME-12-search-box';
export const SESSION = '00000000-0000-4000-8000-0000000000aa';
export const AGENT_ID = 'a00000000000000wk';

/** A main checkout on `dev`, a worktree on BRANCH, a config dir and a run folder. */
export function makeWorld() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ax-session-hooks-')));
  const repo = path.join(base, 'example-app');
  const wt = path.join(base, 'wt-ACME-12');
  const home = path.join(base, 'home');
  const configDir = path.join(base, 'claude-config');
  const stateDir = path.join(base, 'state');
  const transcripts = path.join(base, 'transcripts');
  for (const d of [repo, home, configDir, transcripts]) fs.mkdirSync(d, { recursive: true });
  git(base, 'init', '-q', '-b', 'dev', repo);
  fs.writeFileSync(path.join(repo, 'README.md'), '# example-app\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Initial commit');
  git(repo, 'worktree', 'add', '-q', '-b', BRANCH, wt);

  const world = {
    base, repo, wt, home, configDir, stateDir, transcripts,
    run: path.join(configDir, 'stax', 'runs', 'example-app'),
    tickets: path.join(repo, 'work', 'tickets'),
    write(p, text) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    },
    /** Project settings in the user's config dir (the worktree has no .stax/). */
    config(text = 'version: 1\n') {
      world.write(path.join(configDir, 'stax', 'projects', 'example-app.yml'), text);
    },
    ticket(text = fixture('ticket-claimed.md')) {
      world.write(path.join(world.tickets, 'ACME-12.md'), text);
    },
    /** The worker's subagent transcript, where Claude Code keeps it. */
    transcript(text = fixture('worker-transcript.jsonl')) {
      world.write(path.join(transcripts, SESSION, 'subagents', `agent-${AGENT_ID}.jsonl`), text);
    },
    readTicket() {
      return fs.readFileSync(path.join(world.tickets, 'ACME-12.md'), 'utf8');
    },
    deps(extra = {}) {
      return {
        env: { CLAUDE_CONFIG_DIR: configDir },
        homedir: () => home,
        now: () => Date.now(),
        stateDir,
        readFile: (p) => fs.readFileSync(p, 'utf8'),
        writeFile: (p, text) => {
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, text);
        },
        exists: (p) => fs.existsSync(p),
        git: (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }),
        log: () => {},
        ...extra,
      };
    },
    workerPayload(extra = {}) {
      return {
        session_id: SESSION,
        transcript_path: path.join(transcripts, `${SESSION}.jsonl`),
        cwd: wt,
        hook_event_name: 'PostToolUse',
        agent_id: AGENT_ID,
        agent_type: 'ax:worker',
        tool_name: 'Bash',
        tool_input: { command: 'npm test' },
        ...extra,
      };
    },
    startPayload(cwd = wt, extra = {}) {
      return {
        session_id: SESSION,
        transcript_path: path.join(transcripts, `${SESSION}.jsonl`),
        cwd,
        hook_event_name: 'SessionStart',
        source: 'startup',
        ...extra,
      };
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
  return world;
}

/**
 * Spawns a hook the way Claude Code does: payload JSON on stdin. wallMs and cpuMs (CPU
 * time of the hook and its children) are for runtime budgets (tests/lib/timing.mjs).
 */
export function spawnHook(name, input, env, runFile = RUN) {
  const r = spawnTimed(process.execPath, [runFile, ...(name === undefined ? [] : [name])], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, wallMs: r.wallMs, cpuMs: r.cpuMs };
}

/** Collects what a hook writes, for runHandle. */
export function io() {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    stdout: { write: (s) => { out.stdout += s; } },
    stderr: { write: (s) => { out.stderr += s; } },
  };
}
