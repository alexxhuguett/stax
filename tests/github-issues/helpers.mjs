// Shared setup for the GitHub Issues adapter tests: a temp state file for the fake `gh`
// in fixtures/bin, an environment whose PATH finds that fake first, and runners for the
// adapter scripts. Nothing here reaches the network.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderBody, renderEvent, LABEL_SPECS, stateLabel } from '../../adapters/github-issues/model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_BIN = path.join(here, 'fixtures', 'bin');
export const ADAPTER = path.resolve(here, '..', '..', 'adapters', 'github-issues');
export const REPO = 'example-org/example-repo';
export const BOT = 'example-bot';

export const BRIEF = '# Brief\n\n## Goal\nA goal.\n\n## Done when\n1. A test passes.\n';

export function meta(over = {}) {
  return { wave: 1, owns: ['src/a/'], size: 'M', risk: 'normal', taste: false, ...over };
}

export function issue(number, { title = `Ticket ${number}`, state = 'approved', parent = 1, blockedBy = [], m = meta(), comments = [], closed } = {}) {
  const final = state === 'merged' || state === 'dropped';
  return {
    number, title, body: renderBody(m, BRIEF), labels: [stateLabel(state)],
    state: closed ?? final ? 'CLOSED' : 'OPEN', stateReason: null, assignees: [], parent, blockedBy, comments,
  };
}

export function event(id, at, fields, text, login = BOT) {
  return { id, user: { login }, created_at: at, body: renderEvent(fields, text) };
}

// The plugin root holds scripts/ next to adapters/. With `tree`, the adapter and the
// shared readers are copied into a temp plugin root, so a test can put a fake
// scripts/evidence.mjs (the verdict validator) there, or leave it out, without touching
// the repo: `tree: { validator: '<source of evidence.mjs>' }` or `tree: { validator: null }`.
const REPO_ROOT = path.resolve(here, '..', '..');

function copyTree(dir, { validator }) {
  // The real path: a script runs its command line only when argv[1] is its own file.
  const root = path.join(fs.realpathSync(dir), 'plugin');
  const adapter = path.join(root, 'adapters', 'github-issues');
  fs.mkdirSync(adapter, { recursive: true });
  for (const f of fs.readdirSync(ADAPTER).filter((n) => n.endsWith('.mjs'))) {
    fs.copyFileSync(path.join(ADAPTER, f), path.join(adapter, f));
  }
  fs.cpSync(path.join(REPO_ROOT, 'scripts', 'lib'), path.join(root, 'scripts', 'lib'), { recursive: true });
  if (validator != null) fs.writeFileSync(path.join(root, 'scripts', 'evidence.mjs'), validator);
  return adapter;
}

export function setup(extra = {}, { tree } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-gh-'));
  const adapterDir = tree ? copyTree(dir, tree) : ADAPTER;
  const statePath = path.join(dir, 'state.json');
  const state = {
    repo: REPO, login: BOT, clock: '2026-11-10T09:00:00Z', tick_ms: 1000, auth_ok: true,
    labels: LABEL_SPECS.map((s) => s.name), next_issue: 100, next_comment: 1000, issues: {}, calls: [],
    ...extra,
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const env = {
    ...process.env,
    PATH: [FAKE_BIN, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    FAKE_GH_STATE: statePath,
    GH_TOKEN: 'fake-token-never-used',
    GH_HOST: 'example.invalid',
  };
  delete env.NODE_TEST_CONTEXT;
  // The fake gh and git take this same lock (a directory next to the state file) for
  // every read-modify-write; the test takes it too, so a test reading or opening a gate
  // while fake processes run in parallel never sees a half-written file or loses an update.
  const lock = `${statePath}.lock`;
  const locked = (fn) => {
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        fs.mkdirSync(lock);
        break;
      } catch (err) {
        if (err.code !== 'EEXIST' || Date.now() > deadline) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      return fn();
    } finally {
      fs.rmdirSync(lock);
    }
  };
  const read = () => locked(() => JSON.parse(fs.readFileSync(statePath, 'utf8')));
  const write = (fn) => locked(() => {
    const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    fn(s);
    fs.writeFileSync(statePath, JSON.stringify(s, null, 2));
  });
  const args = (script, argv) => [path.join(adapterDir, script), ...argv];
  const run = (argv, { script = 'tickets-gh.mjs', trust = true } = {}) => {
    const full = [...argv, '--repo', REPO, ...(trust ? ['--trust', BOT] : [])];
    const r = spawnSync(process.execPath, args(script, full), { env, encoding: 'utf8' });
    let json = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      // not JSON: a failure, checked by the caller
    }
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
  };
  const runRaw = (script, argv) => spawnSync(process.execPath, args(script, argv), { env, encoding: 'utf8' });
  // `actor` names this process for the fake gh's per-process gates (FAKE_GH_ACTOR).
  const runAsync = (argv, { actor } = {}) => new Promise((resolve) => {
    const childEnv = actor ? { ...env, FAKE_GH_ACTOR: actor } : env;
    const child = spawn(process.execPath, args('tickets-gh.mjs', [...argv, '--repo', REPO, '--trust', BOT]), { env: childEnv });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { dir, adapterDir, statePath, env, read, write, run, runRaw, runAsync, cleanup };
}
