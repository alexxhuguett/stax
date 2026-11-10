// heartbeat and budget: on tool use by a worker, at most once per rate window, renews the
// lease of the ticket the worker holds (`scripts/tickets-plain.mjs heartbeat`) and records
// its token count (`scripts/budget.mjs record`, then `report`). When a budget is reached
// it tells the worker to stop at a checkpoint. Rules and registration:
// hooks/session/README.md.
//
// Event: PostToolUse. Context for the worker goes out as hookSpecificOutput JSON.
// Fails open (P4): run.mjs turns any throw into exit 0 with a note on stderr.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  FIELD_AGENT_ID,
  FIELD_AGENT_TYPE,
  FIELD_CWD,
  FIELD_SESSION_ID,
  FIELD_TRANSCRIPT,
  RATE_WINDOW_MS,
  SCRIPT_TIMEOUT_MS,
  WORKER_TYPES,
  postToolUseContext,
} from './constants.mjs';
import { HOLDER_RE, ID_RE, gitContext, loadProject, runFolder } from './project.mjs';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts');
const PLAIN_FILES = 'plain-files';

export function defaultDeps() {
  return {
    env: process.env,
    homedir: os.homedir,
    now: Date.now,
    stateDir: path.join(os.tmpdir(), 'stax-session-hooks'),
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    writeFile: (p, text) => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    },
    exists: (p) => fs.existsSync(p),
    git: (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000 }),
    // Runs scripts/<script> with Node; resolves to { code, stdout, stderr }, never rejects.
    runScript: (script, args, cwd) => new Promise((resolve) => {
      execFile(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd, encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      });
    }),
    log: (line) => process.stderr.write(`ax heartbeat: ${line}\n`),
  };
}

export function isWorker(payload) {
  return payload !== null && typeof payload === 'object' && WORKER_TYPES.includes(payload[FIELD_AGENT_TYPE]);
}

/**
 * True when this worker had no heartbeat inside the rate window; then the window starts
 * now. The stamp is written before any work, so parallel tool calls don't both run.
 */
export function takeSlot(payload, deps) {
  const key = crypto.createHash('sha256')
    .update(`${payload[FIELD_SESSION_ID]}\n${payload[FIELD_AGENT_ID] ?? ''}`)
    .digest('hex')
    .slice(0, 32);
  const file = path.join(deps.stateDir, `heartbeat-${key}.json`);
  const now = deps.now();
  let at = null;
  try {
    const data = JSON.parse(deps.readFile(file));
    if (data && Number.isFinite(data.at)) at = data.at;
  } catch {
    at = null; // missing or unreadable stamp: no heartbeat yet
  }
  if (at !== null && now >= at && now - at < RATE_WINDOW_MS) return false;
  deps.writeFile(file, `${JSON.stringify({ at: now })}\n`);
  return true;
}

/** Ticket ids a branch t/<id>-<slug> may name: every prefix ending before a "-". */
export function candidateIds(branch) {
  const rest = branch.slice(2);
  const parts = rest.split('-');
  const ids = [];
  for (let i = 1; i <= parts.length; i++) {
    const id = parts.slice(0, i).join('-');
    if (ID_RE.test(id)) ids.push(id);
  }
  return ids;
}

/** The worker's own transcript: the subagent transcript when the hook fires in one. */
export function workerTranscript(payload) {
  const t = payload[FIELD_TRANSCRIPT];
  if (typeof t !== 'string' || t === '') return null;
  const agentId = payload[FIELD_AGENT_ID];
  if (agentId === undefined || agentId === null || agentId === '') return t;
  if (typeof agentId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(agentId)) return null;
  const name = agentId.startsWith('agent-') ? agentId : `agent-${agentId}`;
  return path.join(t.replace(/\.jsonl$/, ''), 'subagents', `${name}.jsonl`);
}

function firstLine(text) {
  return String(text).trim().split('\n')[0] ?? '';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The ticket this worker's branch holds a live claim on, or null. */
async function heldTicket(dir, branch, cwd, deps) {
  for (const id of candidateIds(branch)) {
    if (!deps.exists(path.join(dir, `${id}.md`))) continue;
    const r = await deps.runScript('tickets-plain.mjs', ['get', id, '--dir', dir, '--json'], cwd);
    const out = r.code === 0 ? parseJson(r.stdout) : null;
    if (!out || !out.frontmatter) {
      deps.log(`cannot read ticket ${id}: ${firstLine(r.stderr) || 'no output'}`);
      continue;
    }
    if (out.frontmatter.claimed_by === branch && out.frontmatter.state === 'in progress') return id;
  }
  return null;
}

const fmtCap = (c) => (c.budget.endsWith('_usd') ? `$${Number(c.cap).toFixed(2)}` : `${c.cap} tokens`);
const fmtSpent = (c) => (c.budget.endsWith('_usd') ? `$${Number(c.spent).toFixed(2)}` : `${c.spent} tokens`);

/** Caps at or over their limit in a budget.mjs report. */
export function overChecks(report) {
  const over = [];
  if (!report || typeof report !== 'object') return over;
  for (const c of report.day?.checks ?? []) if (c.status === 'over') over.push(c);
  for (const t of report.tickets ?? []) for (const c of t.checks ?? []) if (c.status === 'over') over.push(c);
  return over;
}

async function updateBudget(ticket, payload, project, cwd, deps) {
  const transcript = workerTranscript(payload);
  if (transcript === null || !deps.exists(transcript)) {
    deps.log(`no transcript to count for ${ticket}`);
    return [];
  }
  const rf = runFolder(project, deps);
  const common = ['--run-folder', rf, ...(project.file ? ['--config', project.file] : [])];
  const rec = await deps.runScript('budget.mjs', ['record', '--transcript', transcript, '--ticket', ticket, '--role', 'worker', ...common], cwd);
  if (rec.code !== 0) deps.log(`budget record failed for ${ticket}: ${firstLine(rec.stderr)}`);
  const rep = await deps.runScript('budget.mjs', ['report', '--json', '--ticket', ticket, ...common], cwd);
  const report = parseJson(rep.stdout);
  if (report === null) {
    deps.log(`budget report failed for ${ticket}: ${firstLine(rep.stderr)}`);
    return [];
  }
  const over = overChecks(report);
  if (!over.length) return [];
  const which = over.map((c) => `${c.budget} (cap ${fmtCap(c)}, spent ${fmtSpent(c)})`).join('; ');
  return [
    `Budget reached for ${ticket}: ${which}. Stop at a checkpoint now: finish the current step only, ` +
      'commit your work in progress on your branch, push it, and report to the coordinator where you are and what is left. Start nothing new.',
  ];
}

async function renewLease(ticket, branch, dir, cwd, deps) {
  const r = await deps.runScript('tickets-plain.mjs', ['heartbeat', ticket, '--holder', branch, '--dir', dir, '--json'], cwd);
  if (r.code === 0) return [];
  const why = firstLine(r.stderr) || 'no message';
  deps.log(`heartbeat for ${ticket} failed: ${why}`);
  if (/not the current claimant/.test(why)) {
    return [`Heartbeat for ${ticket} failed: ${why}. You have lost the claim: stop and report to the coordinator.`];
  }
  return [];
}

/** PostToolUse: renews the lease and the budget count, at most once per rate window. */
export async function handle(payload, deps) {
  if (!isWorker(payload)) return { stdout: '' }; // checked before any file or git access
  const sid = payload[FIELD_SESSION_ID];
  const cwd = payload[FIELD_CWD];
  if (typeof sid !== 'string' || sid === '') throw new Error(`"${FIELD_SESSION_ID}" must be a non-empty string`);
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error(`"${FIELD_CWD}" must be an absolute path`);
  if (!takeSlot(payload, deps)) return { stdout: '' };

  const git = gitContext(cwd, deps);
  if (git === null || git.branch === null || !git.branch.startsWith('t/') || !HOLDER_RE.test(git.branch)) return { stdout: '' };
  const project = loadProject(git, deps);
  if (project === null) return { stdout: '' };
  if (project.adapter !== PLAIN_FILES) {
    deps.log(`tracker adapter "${project.adapter}" has no heartbeat here yet; skipped`);
    return { stdout: '' };
  }
  // Tickets live in the main checkout only (tickets.md, Location).
  const dir = path.resolve(git.main, project.ticketsFolder);
  const ticket = await heldTicket(dir, git.branch, git.main, deps);
  if (ticket === null) return { stdout: '' };

  const [lease, budget] = await Promise.all([
    renewLease(ticket, git.branch, dir, git.main, deps),
    updateBudget(ticket, payload, project, git.main, deps),
  ]);
  const messages = [...lease, ...budget];
  return { stdout: messages.length ? postToolUseContext(messages.join('\n')) : '' };
}
