#!/usr/bin/env node
// Budget counter (W6, W12): counts tokens and cost from Claude Code transcripts, keeps
// the records in the run folder's budget.jsonl (docs/contracts/run-folder.md), and
// compares totals per ticket and per day against the budgets in project settings.
//
// Transcript shape (Claude Code JSONL, one entry per line): entries with
// "type": "assistant" carry "message": { "id", "model", "usage": { "input_tokens",
// "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", ... } }.
// One API message is written as several entries (one per content block) that repeat
// the same message id and usage, so usage is counted once per message id. When
// usage.iterations is present, the message's tokens are the sum over its iterations.
// Subagent transcripts carry an agentId; their session is recorded as agent-<agentId>.
//
// Exit 0: under or warn. Exit 1: over, or a USD budget whose cost is unknown and not
// already over. Exit 2: bad usage or bad input (malformed lines are listed, never skipped).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';

const HELP = `usage: node scripts/budget.mjs <command> [options]

Counts tokens and cost from Claude Code transcripts and checks them against budgets.

Commands:
  count  --transcript <file> [--transcript <file> ...] [--prices <file>]
         Totals per transcript; writes nothing.
  record --transcript <file> --ticket <id> --role <role> [--session <id>]
         [--prices <file>] [--run-folder <dir>] [--config <file>] [--now <ts>]
         Appends one record to <run folder>/budget.jsonl: the tokens and cost of the
         transcript since the previous record for the same session.
  report [--run-folder <dir>] [--config <file>] [--ticket <id>] [--date YYYY-MM-DD]
         [--warn-at <percent>] [--now <ts>]
         Totals per ticket (all days) and for one day, against the budgets.

Options:
  --transcript <file>  a Claude Code transcript (.jsonl)
  --ticket <id>        ticket id, or "-" for work outside a ticket
  --role <role>        coordinator, worker, verifier, prototyper or researcher
  --session <id>       session id for the record (default: from the transcript: its
                       sessionId, or agent-<agentId> for a subagent transcript)
  --prices <file>      JSON prices in USD per million tokens, by model:
                       {"<model>": {"input": 5, "output": 25, "cache_read": 0.5,
                       "cache_write": 6.25, "cache_write_1h": 10}}
                       (cache_write_1h optional). Without prices, cost is null.
  --run-folder <dir>   the run folder (default: run_folder from --config, else
                       <claude config dir>/stax/runs/<project>)
  --config <file>      project settings: budgets.*, timezone, project, run_folder
  --date YYYY-MM-DD    the day to report (default: today in the project timezone)
  --warn-at <percent>  warn from this share of a cap (default 80)
  --now <ts>           use this UTC time (YYYY-MM-DDTHH:MM:SSZ) instead of the clock
  --json               print JSON

Status per cap: under (< warn-at), warn (>= warn-at, < cap), over (>= cap), unknown
(a USD cap, some cost not priced and the known part below the cap).
Exit codes: 0 under or warn, 1 over or unknown, 2 bad usage or input.`;

export const ROLES = ['coordinator', 'worker', 'verifier', 'prototyper', 'researcher'];
const TS_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const TICKET_RE = /^(?:-|[A-Za-z0-9_-]+)$/;
const COUNT_FIELDS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'];
const RECORD_FIELDS = ['ts', 'ticket', 'role', 'session', ...COUNT_FIELDS, 'tokens', 'cost_usd'];

export class InputError extends Error {
  /** @param {string} message @param {string[]} [details] one line per problem */
  constructor(message, details = []) {
    super(message);
    this.name = 'InputError';
    this.details = details;
  }
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const round6 = (x) => Math.round(x * 1e6) / 1e6;

// ---- Prices ----

export function readPrices(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new InputError(`${file}: ${e.code === 'ENOENT' ? 'no such file' : `not valid JSON (${e.message})`}`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new InputError(`${file}: expected an object of models`);
  for (const [model, p] of Object.entries(data)) {
    if (p === null || typeof p !== 'object') throw new InputError(`${file}: "${model}" must be an object of rates`);
    for (const k of ['input', 'output', 'cache_read', 'cache_write']) {
      if (typeof p[k] !== 'number' || !(p[k] >= 0)) throw new InputError(`${file}: "${model}.${k}" must be a number >= 0 (USD per million tokens)`);
    }
    if (Object.hasOwn(p, 'cache_write_1h') && (typeof p.cache_write_1h !== 'number' || !(p.cache_write_1h >= 0))) {
      throw new InputError(`${file}: "${model}.cache_write_1h" must be a number >= 0`);
    }
    for (const k of Object.keys(p)) {
      if (!['input', 'output', 'cache_read', 'cache_write', 'cache_write_1h'].includes(k)) throw new InputError(`${file}: "${model}.${k}" is not a known rate`);
    }
  }
  return data;
}

/** Cost in USD of one message's usage, or null when its model has no price. */
function messageCost(m, prices) {
  // A message with no tokens (e.g. a <synthetic> API-error message) costs nothing, priced or not.
  if (COUNT_FIELDS.every((k) => m[k] === 0)) return 0;
  const p = prices && Object.hasOwn(prices, m.model) ? prices[m.model] : null;
  if (!p) return null;
  let write = m.cache_write_tokens * p.cache_write;
  if (Object.hasOwn(p, 'cache_write_1h') && m.cache_write_1h > 0) {
    write = (m.cache_write_tokens - m.cache_write_1h) * p.cache_write + m.cache_write_1h * p.cache_write_1h;
  }
  return (m.input_tokens * p.input + m.output_tokens * p.output + m.cache_read_tokens * p.cache_read + write) / 1e6;
}

// ---- Transcripts ----

const USAGE_KEYS = {
  input_tokens: 'input_tokens',
  output_tokens: 'output_tokens',
  cache_read_tokens: 'cache_read_input_tokens',
  cache_write_tokens: 'cache_creation_input_tokens',
};

/** Counts from one usage object (top level or one iteration), or an error string. */
function readCounts(u, label) {
  const out = {};
  for (const [k, src] of Object.entries(USAGE_KEYS)) {
    const required = k === 'input_tokens' || k === 'output_tokens';
    const v = Object.hasOwn(u, src) && u[src] !== null ? u[src] : (required ? undefined : 0);
    if (!isCount(v)) return `${label}.${src} must be an integer >= 0`;
    out[k] = v;
  }
  const cc = u.cache_creation;
  const h = cc !== null && typeof cc === 'object' && cc.ephemeral_1h_input_tokens != null ? cc.ephemeral_1h_input_tokens : 0;
  if (!isCount(h)) return `${label}.cache_creation.ephemeral_1h_input_tokens must be an integer >= 0`;
  out.cache_write_1h = Math.min(h, out.cache_write_tokens);
  return out;
}

/**
 * Counts for one assistant message. When usage.iterations is a non-empty list, the
 * message's tokens are the sum over its iterations (the API's top-level fields leave
 * some iterations out, e.g. compaction); otherwise the top-level fields.
 */
export function readUsage(u) {
  if (!Array.isArray(u.iterations) || u.iterations.length === 0) return readCounts(u, 'usage');
  const sum = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cache_write_1h: 0 };
  for (const [i, it] of u.iterations.entries()) {
    if (it === null || typeof it !== 'object') return `usage.iterations[${i}] is not an object`;
    const c = readCounts(it, `usage.iterations[${i}]`);
    if (typeof c === 'string') return c;
    for (const k of Object.keys(sum)) sum[k] += c[k];
  }
  return sum;
}

/**
 * Parse a transcript. Every malformed line is collected; if any, throws InputError
 * listing them all.
 * @returns {{ session: string|null, messages: number, input_tokens: number, output_tokens: number,
 *   cache_read_tokens: number, cache_write_tokens: number, tokens: number, cost_usd: number|null,
 *   unpriced: string[] }}
 */
export function parseTranscript(text, where, prices = null) {
  const lines = String(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const bad = [];
  const byId = new Map();
  const sessions = new Set();
  const agents = new Set();
  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.trim() === '') return bad.push(`${where}:${n}: blank line`);
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return bad.push(`${where}:${n}: not valid JSON`);
    }
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return bad.push(`${where}:${n}: entry is not a JSON object`);
    if (typeof e.sessionId === 'string') sessions.add(e.sessionId);
    if (e.type !== 'assistant') return undefined;
    if (typeof e.agentId === 'string') agents.add(e.agentId);
    const m = e.message;
    if (m === null || typeof m !== 'object') return bad.push(`${where}:${n}: assistant entry has no "message" object`);
    if (typeof m.id !== 'string' || m.id === '') return bad.push(`${where}:${n}: assistant message has no "id"`);
    const u = m.usage;
    if (u === null || typeof u !== 'object') return bad.push(`${where}:${n}: assistant message has no "usage" object`);
    const read = readUsage(u);
    if (typeof read === 'string') return bad.push(`${where}:${n}: ${read}`);
    const rec = { model: typeof m.model === 'string' ? m.model : '', ...read };
    // One message is written once per content block with the same usage; keep the
    // largest value of each count, so a repeated or partial entry is never added twice.
    const seen = byId.get(m.id);
    if (seen) for (const k of [...COUNT_FIELDS, 'cache_write_1h']) rec[k] = Math.max(rec[k], seen[k]);
    byId.set(m.id, rec);
    return undefined;
  });
  if (bad.length) throw new InputError(`${where}: ${bad.length} malformed line(s); nothing was counted`, bad);
  if (agents.size > 1) throw new InputError(`${where}: the transcript names ${agents.size} agent ids; pass one agent's transcript`);
  const total = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  let cost = 0;
  const unpriced = new Set();
  for (const m of byId.values()) {
    for (const k of COUNT_FIELDS) total[k] += m[k];
    const c = messageCost(m, prices);
    if (c === null) unpriced.add(m.model || '(no model)');
    else cost += c;
  }
  const [sessionId] = sessions;
  const [agentId] = agents;
  return {
    session: agentId !== undefined ? `agent-${agentId}` : (sessions.size === 1 ? sessionId : null),
    messages: byId.size,
    ...total,
    tokens: COUNT_FIELDS.reduce((s, k) => s + total[k], 0),
    cost_usd: unpriced.size ? null : round6(cost),
    unpriced: [...unpriced].sort(),
  };
}

// ---- budget.jsonl ----

/** Parse budget.jsonl; every malformed line is listed in the thrown InputError. */
export function parseBudgetFile(text, where) {
  const lines = String(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const bad = [];
  const records = [];
  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.trim() === '') return bad.push(`${where}:${n}: blank line`);
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      return bad.push(`${where}:${n}: not valid JSON`);
    }
    const problem = recordProblem(r);
    if (problem) return bad.push(`${where}:${n}: ${problem}`);
    records.push(r);
    return undefined;
  });
  if (bad.length) throw new InputError(`${where}: ${bad.length} malformed line(s); fix or remove them, totals were not computed`, bad);
  return records;
}

export function recordProblem(r) {
  if (r === null || typeof r !== 'object' || Array.isArray(r)) return 'record is not a JSON object';
  for (const k of Object.keys(r)) if (!RECORD_FIELDS.includes(k)) return `unknown field "${k}"`;
  for (const k of RECORD_FIELDS) if (!Object.hasOwn(r, k)) return `missing field "${k}"`;
  if (typeof r.ts !== 'string' || !TS_RE.test(r.ts) || Number.isNaN(Date.parse(r.ts))) return '"ts" must be a UTC timestamp like 2026-11-10T09:20:05Z';
  if (typeof r.ticket !== 'string' || !TICKET_RE.test(r.ticket)) return '"ticket" must be a ticket id string or "-"';
  if (!ROLES.includes(r.role)) return `"role" must be one of: ${ROLES.join(', ')}`;
  if (typeof r.session !== 'string' || r.session === '') return '"session" must be a non-empty string';
  for (const k of [...COUNT_FIELDS, 'tokens']) if (!isCount(r[k])) return `"${k}" must be an integer >= 0`;
  if (r.tokens !== COUNT_FIELDS.reduce((s, k) => s + r[k], 0)) return '"tokens" is not the sum of the four token counts';
  if (r.cost_usd !== null && (typeof r.cost_usd !== 'number' || !(r.cost_usd >= 0))) return '"cost_usd" must be a number >= 0 or null';
  return null;
}

function readBudgetFile(file) {
  if (!fs.existsSync(file)) return [];
  return parseBudgetFile(fs.readFileSync(file, 'utf8'), file);
}

/** The record to append for one transcript, given the records already in the file. */
export function nextRecord(records, transcript, { ticket, role, session, ts }) {
  const prev = records.filter((r) => r.session === session);
  const delta = {};
  for (const k of COUNT_FIELDS) {
    const before = prev.reduce((s, r) => s + r[k], 0);
    delta[k] = transcript[k] - before;
    if (delta[k] < 0) {
      throw new InputError(`session "${session}": the transcript has ${transcript[k]} ${k} but ${before} are already recorded; is this the right transcript?`);
    }
  }
  let cost = null;
  if (transcript.cost_usd !== null && prev.every((r) => r.cost_usd !== null)) {
    cost = round6(transcript.cost_usd - prev.reduce((s, r) => s + r.cost_usd, 0));
    if (cost < 0) cost = 0; // prices lowered since an earlier record; never a negative cost
  }
  return { ts, ticket, role, session, ...delta, tokens: COUNT_FIELDS.reduce((s, k) => s + delta[k], 0), cost_usd: cost };
}

// ---- Settings ----

/** budgets, timezone, project and run_folder from a project settings file. */
export function readSettings(file) {
  let data;
  try {
    data = parseYaml(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new InputError(`${file}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`);
  }
  data ??= {};
  const s = { per_ticket_usd: null, per_day_usd: null, per_ticket_tokens: null, per_day_tokens: null, timezone: null, project: null, run_folder: null };
  const b = Object.hasOwn(data, 'budgets') ? data.budgets : null;
  if (b !== null) {
    if (typeof b !== 'object' || Array.isArray(b)) throw new InputError(`${file}: "budgets" must be a mapping`);
    for (const k of Object.keys(b)) {
      if (!Object.hasOwn(s, k) || !k.startsWith('per_')) throw new InputError(`${file}: unknown key "budgets.${k}"`);
      const v = b[k];
      if (v === null) continue;
      if (k.endsWith('_tokens')) {
        if (!isCount(v)) throw new InputError(`${file}: "budgets.${k}" must be an integer >= 0 or null`);
        s[k] = v;
      } else if (isCount(v) && v > 0) s[k] = v;
      else if (typeof v === 'string' && /^[0-9]+(?:\.[0-9]+)?$/.test(v) && Number(v) > 0) s[k] = Number(v);
      // Above 0, like the runtime and onboarding: a cap of 0 would block every launch.
      else throw new InputError(`${file}: "budgets.${k}" must be above 0: a whole number of dollars, a quoted decimal like "12.5", or null`);
    }
  }
  for (const k of ['timezone', 'project', 'run_folder']) {
    if (!Object.hasOwn(data, k) || data[k] === null) continue;
    if (typeof data[k] !== 'string') throw new InputError(`${file}: "${k}" must be a string`);
    s[k] = data[k];
  }
  if (s.timezone !== null) checkTimezone(s.timezone, file);
  return s;
}

function checkTimezone(tz, where) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
  } catch {
    throw new InputError(`${where}: timezone "${tz}" is not a known IANA time zone`);
  }
}

/** YYYY-MM-DD of an instant in a time zone. */
export function dayOf(ts, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ts));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The run folder, per docs/contracts/run-folder.md. */
export function resolveRunFolder(opts, settings, env = process.env) {
  if (opts.runFolder) return path.resolve(opts.runFolder);
  if (settings.run_folder) return path.resolve(settings.run_folder.replace(/^~(?=\/|$)/, os.homedir()));
  let project = settings.project;
  if (!project) {
    const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
    if (r.status !== 0) throw new InputError('cannot find the run folder: not in a git repo; pass --run-folder <dir> or --config with "project"');
    project = path.basename(path.dirname(r.stdout.trim()));
  }
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(configDir, 'stax', 'runs', project);
}

// ---- Report ----

function check(name, cap, spent, known, warnAt) {
  if (cap === null) return { budget: name, cap: null, spent, status: 'no cap' };
  const share = cap === 0 ? (spent > 0 ? Infinity : 1) : spent / cap;
  let status;
  if (spent >= cap) status = 'over';
  else if (!known) status = 'unknown';
  else if (share * 100 >= warnAt) status = 'warn';
  else status = 'under';
  return { budget: name, cap, spent, status };
}

const RANK = { 'no cap': 0, under: 1, warn: 2, unknown: 3, over: 4 };
const worst = (checks) => checks.reduce((w, c) => (RANK[c.status] > RANK[w] ? c.status : w), 'under');

function sum(records) {
  const tokens = records.reduce((s, r) => s + r.tokens, 0);
  const known = records.every((r) => r.cost_usd !== null);
  const cost = round6(records.reduce((s, r) => s + (r.cost_usd ?? 0), 0));
  return { records: records.length, tokens, cost_usd: cost, cost_known: known };
}

/**
 * @param {object[]} records parsed budget.jsonl records
 * @param {{ settings: object, date: string, timezone: string, warnAt: number, ticket?: string|null }} o
 */
export function buildReport(records, { settings, date, timezone, warnAt, ticket = null }) {
  const dayRecords = records.filter((r) => dayOf(r.ts, timezone) === date);
  const d = sum(dayRecords);
  const day = {
    date,
    ...d,
    checks: [
      check('per_day_usd', settings.per_day_usd, d.cost_usd, d.cost_known, warnAt),
      check('per_day_tokens', settings.per_day_tokens, d.tokens, true, warnAt),
    ],
  };
  day.status = worst(day.checks);
  const ids = ticket !== null ? [ticket] : [...new Set(records.map((r) => r.ticket))].filter((id) => id !== '-');
  ids.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const tickets = ids.map((id) => {
    const t = sum(records.filter((r) => r.ticket === id));
    const checks = id === '-' ? [] : [
      check('per_ticket_usd', settings.per_ticket_usd, t.cost_usd, t.cost_known, warnAt),
      check('per_ticket_tokens', settings.per_ticket_tokens, t.tokens, true, warnAt),
    ];
    return { ticket: id, ...t, checks, status: worst(checks) };
  });
  return { timezone, warn_at: warnAt, day, tickets, status: worst([day, ...tickets]) };
}

const fmtInt = (n) => n.toLocaleString('en-US');
const fmtUsd = (x) => `$${x.toFixed(2)}`;

export function formatReport(r) {
  const cost = (x) => (x.cost_known ? fmtUsd(x.cost_usd) : `unknown, at least ${fmtUsd(x.cost_usd)}`);
  const checks = (list) => list.map((c) => {
    if (c.status === 'no cap') return `${c.budget}: no cap`;
    const capS = c.budget.endsWith('_usd') ? fmtUsd(c.cap) : fmtInt(c.cap);
    return `${c.budget} ${capS}: ${c.status}`;
  }).join('; ');
  const lines = [`budget: day ${r.day.date} (${r.timezone}), warn at ${r.warn_at}%`];
  lines.push(`day: ${fmtInt(r.day.tokens)} tokens, ${cost(r.day)} in ${r.day.records} record(s); ${checks(r.day.checks)}`);
  for (const t of r.tickets) {
    lines.push(`ticket ${t.ticket}: ${fmtInt(t.tokens)} tokens, ${cost(t)} in ${t.records} record(s)${t.checks.length ? `; ${checks(t.checks)}` : ''}`);
  }
  lines.push(`status: ${r.status}`);
  return lines.join('\n');
}

// ---- Command line ----

class UsageError extends Error {}

function parseArgs(argv) {
  const o = { command: null, transcripts: [], ticket: null, role: null, session: null, prices: null, runFolder: null, config: null, date: null, warnAt: 80, now: null, json: false, help: false };
  const need = (i, flag) => {
    if (argv[i + 1] === undefined) throw new UsageError(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--json') o.json = true;
    else if (a === '--transcript') o.transcripts.push(need(i++, a));
    else if (a === '--ticket') o.ticket = need(i++, a);
    else if (a === '--role') o.role = need(i++, a);
    else if (a === '--session') o.session = need(i++, a);
    else if (a === '--prices') o.prices = need(i++, a);
    else if (a === '--run-folder') o.runFolder = need(i++, a);
    else if (a === '--config') o.config = need(i++, a);
    else if (a === '--date') o.date = need(i++, a);
    else if (a === '--now') o.now = need(i++, a);
    else if (a === '--warn-at') {
      const v = need(i++, a);
      if (!/^[1-9][0-9]*$/.test(v) || Number(v) > 100) throw new UsageError(`--warn-at must be a whole percent from 1 to 100, got "${v}"`);
      o.warnAt = Number(v);
    } else if (a.startsWith('-')) throw new UsageError(`unknown option "${a}"`);
    else if (o.command === null) o.command = a;
    else throw new UsageError(`unexpected argument "${a}"`);
  }
  if (o.help) return o;
  if (!['count', 'record', 'report'].includes(o.command)) {
    throw new UsageError(o.command === null ? 'missing command: count, record or report' : `unknown command "${o.command}"; use count, record or report`);
  }
  if (o.ticket !== null && !TICKET_RE.test(o.ticket)) throw new UsageError(`--ticket "${o.ticket}" is not a ticket id or "-"`);
  if (o.role !== null && !ROLES.includes(o.role)) throw new UsageError(`--role must be one of: ${ROLES.join(', ')}`);
  if (o.date !== null && (!DATE_RE.test(o.date) || Number.isNaN(Date.parse(`${o.date}T00:00:00Z`)))) throw new UsageError(`--date must be YYYY-MM-DD, got "${o.date}"`);
  if (o.now !== null && (!TS_RE.test(o.now) || Number.isNaN(Date.parse(o.now)))) throw new UsageError(`--now must be a UTC timestamp like 2026-11-10T09:20:05Z, got "${o.now}"`);
  if (o.command === 'count' && o.transcripts.length === 0) throw new UsageError('count needs at least one --transcript');
  if (o.command === 'record') {
    if (o.transcripts.length !== 1) throw new UsageError('record needs exactly one --transcript');
    if (o.ticket === null) throw new UsageError('record needs --ticket (an id, or "-" for work outside a ticket)');
    if (o.role === null) throw new UsageError('record needs --role');
  }
  return o;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new InputError(`${file}: cannot read (${e.code ?? e.message})`);
  }
}

const nowTs = (o) => o.now ?? `${new Date().toISOString().slice(0, 19)}Z`;

export function main(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    stderr.write(`budget: ${e.message}\nRun with --help for usage.\n`);
    return 2;
  }
  if (o.help) {
    stdout.write(`${HELP}\n`);
    return 0;
  }
  try {
    const prices = o.prices ? readPrices(o.prices) : null;
    if (o.command === 'count') {
      const results = o.transcripts.map((f) => ({ transcript: f, ...parseTranscript(readText(f), f, prices) }));
      if (o.json) stdout.write(`${JSON.stringify(results, null, 2)}\n`);
      else {
        for (const t of results) {
          stdout.write(`${t.transcript}: session ${t.session ?? '(none)'}, ${t.messages} message(s), ${fmtInt(t.tokens)} tokens (input ${fmtInt(t.input_tokens)}, output ${fmtInt(t.output_tokens)}, cache read ${fmtInt(t.cache_read_tokens)}, cache write ${fmtInt(t.cache_write_tokens)}), cost ${t.cost_usd === null ? `unknown (no price for: ${t.unpriced.join(', ')})` : fmtUsd(t.cost_usd)}\n`);
        }
      }
      return 0;
    }
    const settings = o.config ? readSettings(o.config) : readSettings.empty();
    const folder = resolveRunFolder(o, settings, env);
    const file = path.join(folder, 'budget.jsonl');
    const records = readBudgetFile(file);
    if (o.command === 'record') {
      const t = parseTranscript(readText(o.transcripts[0]), o.transcripts[0], prices);
      const session = o.session ?? t.session;
      if (!session) throw new InputError(`${o.transcripts[0]}: the transcript has no single session id; pass --session <id>`);
      const rec = nextRecord(records, t, { ticket: o.ticket, role: o.role, session, ts: nowTs(o) });
      fs.mkdirSync(folder, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(rec)}\n`);
      stdout.write(o.json ? `${JSON.stringify(rec)}\n` : `budget: recorded ${fmtInt(rec.tokens)} tokens, cost ${rec.cost_usd === null ? 'unknown' : fmtUsd(rec.cost_usd)} for ${rec.ticket} (session ${session})\n`);
      return 0;
    }
    const timezone = settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const date = o.date ?? dayOf(nowTs(o), timezone);
    const report = buildReport(records, { settings, date, timezone, warnAt: o.warnAt, ticket: o.ticket === '-' ? '-' : o.ticket });
    stdout.write(o.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);
    return report.status === 'over' || report.status === 'unknown' ? 1 : 0;
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    stderr.write(`budget: ${e.message}\n${e.details.map((d) => `  ${d}\n`).join('')}`);
    return 2;
  }
}

readSettings.empty = () => ({ per_ticket_usd: null, per_day_usd: null, per_ticket_tokens: null, per_day_tokens: null, timezone: null, project: null, run_folder: null });

/**
 * True when this file is the script node was asked to run. Both sides are resolved to
 * real paths: node loads the main module by its real path while process.argv[1] keeps
 * the path as typed, so through a symlinked plugin root a plain comparison is false and
 * the script would exit 0 without doing anything.
 */
function isEntry() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return path.resolve(process.argv[1]) === self;
  }
}

if (isEntry()) {
  process.exitCode = main(process.argv.slice(2));
}
