#!/usr/bin/env node
// no-finish-without-evidence: a worker can't stop without a committed hand-off note in the
// handoff.md format, and a verifier can't stop without a verdict.md that passes the
// evidence.md format, for the commit it is on (P4, W5, W7). Every other agent is let
// through untouched. Rules and limits: hooks/agents/README.md.
//
// Events: SubagentStop (matcher ^(ax:)?(worker|verifier|backend-verifier|frontend-verifier)$) and Stop (no matcher; it acts
// only when the session itself runs as one of those agents with --agent).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  EVENT_STOP,
  EVENT_SUBAGENT_STOP,
  FIELD_CWD,
  FIELD_EVENT,
  VERIFIER_TYPES,
  WORKER_TYPES,
} from './constants.mjs';
import { ID_RE, gitContext, loadSettings, runFolder } from './context.mjs';
import { validateHandoff, validateVerdict } from './contracts.mjs';
import { agentType } from './verifier-cant-edit.mjs';
import { isEntry, runHook } from './run.mjs';

const NAME = 'no-finish-without-evidence';

const block = (reason) => ({ decision: 'block', reason });

/** The worker's note: <docs.handoffs>/<id>.md, committed at HEAD on branch t/<id>-<slug>. */
export function checkWorker(cwd, deps) {
  const git = gitContext(cwd, deps);
  const settings = loadSettings(git, deps);
  const how = 'Write the hand-off note in the docs/contracts/handoff.md format and commit it on the ticket branch before finishing.';
  if (settings.docs.location !== 'repo') {
    return block(`hand-off notes for this project go to the docs location "${settings.docs.location}", which this hook can't read, so it can't confirm the note. Ask the engineer.`);
  }
  if (!git.branch) return block(`the worker is on a detached HEAD, not a ticket branch t/<id>-<slug>. ${how}`);
  if (!git.branch.startsWith('t/')) return block(`the worker is on "${git.branch}", not a ticket branch t/<id>-<slug>. ${how}`);
  const dir = path.posix.normalize(settings.docs.handoffs.replace(/\\/g, '/')).replace(/\/+$/, '');
  if (path.posix.isAbsolute(dir) || dir === '..' || dir.startsWith('../') || dir === '.') {
    throw new Error(`docs.handoffs "${settings.docs.handoffs}" must be a folder inside the repo`);
  }
  const listing = String(deps.git(['ls-tree', '--name-only', 'HEAD', '--', `${dir}/`], git.top));
  const candidates = [];
  for (const file of listing.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (path.posix.dirname(file) !== dir || !file.endsWith('.md')) continue;
    const id = path.posix.basename(file, '.md');
    if (ID_RE.test(id) && (git.branch === `t/${id}` || git.branch.startsWith(`t/${id}-`))) candidates.push({ file, id });
  }
  if (candidates.length === 0) {
    return block(`no hand-off note for branch "${git.branch}" is committed at ${dir}/<id>.md. ${how}`);
  }
  const problems = [];
  for (const { file, id } of candidates) {
    const text = String(deps.git(['cat-file', 'blob', `HEAD:${file}`], git.top));
    const found = validateHandoff(text, { ticket: id, branch: git.branch });
    if (found.length === 0) return { decision: 'allow' };
    problems.push(`${file}: ${found.join('; ')}`);
  }
  return block(`the committed hand-off note is not in the handoff.md format: ${problems.join(' | ')}. ${how}`);
}

/** The verifier's verdict: <run folder>/evidence/<ticket>/<HEAD>/verdict.md. */
export function checkVerifier(cwd, deps) {
  const git = gitContext(cwd, deps);
  const settings = loadSettings(git, deps);
  const root = path.join(runFolder(settings, deps), 'evidence');
  const how = 'Write verdict.md in the docs/contracts/evidence.md format in the evidence folder before finishing.';
  let tickets;
  try {
    tickets = deps.readdir(root);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
    tickets = [];
  }
  const problems = [];
  let valid = 0;
  for (const ticket of [...tickets].sort()) {
    if (!ID_RE.test(ticket)) continue;
    const file = path.join(root, ticket, git.head, 'verdict.md');
    let text;
    try {
      text = deps.readFile(file);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue;
      throw err;
    }
    const found = validateVerdict(text, { ticket, commit: git.head });
    if (found.length === 0) valid++;
    else problems.push(`${file}: ${found.join('; ')}`);
  }
  if (problems.length) return block(`verdict.md is not in the evidence.md format: ${problems.join(' | ')}. ${how}`);
  if (valid === 0) {
    return block(`there is no verdict.md for commit ${git.head} at ${path.join(root, '<ticket>', git.head, 'verdict.md')}. ${how}`);
  }
  return { decision: 'allow' };
}

export function handle(payload, deps) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('the hook payload must be a JSON object');
  const event = payload[FIELD_EVENT];
  if (event !== EVENT_STOP && event !== EVENT_SUBAGENT_STOP) {
    throw new Error(`"${FIELD_EVENT}" must be ${EVENT_STOP} or ${EVENT_SUBAGENT_STOP}, got ${JSON.stringify(event)}`);
  }
  const cwd = payload[FIELD_CWD];
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error(`"${FIELD_CWD}" must be an absolute path`);
  const type = agentType(payload);
  if (type !== null && WORKER_TYPES.includes(type)) return checkWorker(cwd, deps);
  if (type !== null && VERIFIER_TYPES.includes(type)) return checkVerifier(cwd, deps);
  return { decision: 'allow' };
}

export const defaultDeps = {
  env: process.env,
  homedir: () => os.homedir(),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
  readdir: (p) => fs.readdirSync(p),
  realpath: (p) => fs.realpathSync(p),
  git: (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
};

/** Runs the hook on stdin; stop-entry.mjs (the registered command) calls it. */
export function main() {
  runHook(NAME, handle, defaultDeps, { stopJson: true });
}

if (isEntry(import.meta.url)) main();
