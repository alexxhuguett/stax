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

export function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-gh-'));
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
  const read = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const write = (fn) => {
    const s = read();
    fn(s);
    fs.writeFileSync(statePath, JSON.stringify(s, null, 2));
  };
  const args = (script, argv) => [path.join(ADAPTER, script), ...argv];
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
  const runAsync = (argv) => new Promise((resolve) => {
    const child = spawn(process.execPath, args('tickets-gh.mjs', [...argv, '--repo', REPO, '--trust', BOT]), { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { dir, statePath, env, read, write, run, runRaw, runAsync, cleanup };
}
