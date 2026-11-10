#!/usr/bin/env node
// Parallel-safety check (W4, W6): reads a ticket plan and reports
//   (a) ownership overlaps between tickets of the same wave,
//   (b) same-surface conflicts between tickets of the same wave,
//   (c) which ready tickets may start now, given the tickets actually running and
//       the parallel limit.
//
// Running tickets and free slots are computed only from ticket states (`in progress`
// and `paused` hold a slot), never from merge events or a list passed in by hand.
//
// Usage: see HELP below. Exit 0: plan is clean. Exit 1: overlaps or conflicts found.
// Exit 2: bad usage or bad input.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseFrontmatter } from './lib/frontmatter.mjs';
import { parseYaml } from './lib/yaml.mjs';

const HELP = `usage: node scripts/parallel-safety.mjs [--tickets <folder> | --from <file|->]
                                         [--limit <n>] [--config <settings.yml>] [--json]

Checks a ticket plan for parallel safety and says which ready tickets may start now.

  --tickets <folder>  plain-files tickets folder (default: work/tickets)
  --from <file|->     a JSON array of tickets from another adapter instead; each item has
                      id, state, wave, owns, blocked_by, and optionally parent, surface,
                      claimed_by
  --limit <n>         parallel limit (default: parallel_limit from --config, else 4)
  --config <file>     project settings file to read parallel_limit from
  --json              print the report as JSON

Rules:
  - Paths in "owns" overlap when one equals the other or is a folder above it
    ("src/a/" owns "src/a/b.ts"; "src/a" is also treated as above "src/a/b.ts").
  - Two tickets of one wave conflict when their owns overlap or their surface is equal,
    unless one is blocked by the other (directly or through other tickets), which runs
    them in sequence. Parent tickets and dropped tickets are ignored.
  - Slots: a ticket in "in progress" or "paused" holds one. Free slots = limit - held.
  - Holders of files and surfaces: tickets in "in progress", "paused", "verifying", and
    "blocked" tickets that still have a claim.
  - Ready: "approved", not a parent, every blocker "merged" or "taste pending" (a
    "taste pending" blocker on the same surface does not count).
  - May start now: ready tickets, in wave then id order, that overlap no holder (or an
    earlier pick), share no surface with one, while free slots remain.

Exit codes: 0 clean plan, 1 overlaps or conflicts found, 2 bad usage or input.`;

export const STATES = ['proposed', 'approved', 'in progress', 'verifying', 'merged', 'taste pending', 'blocked', 'paused', 'dropped'];
const SLOT_STATES = new Set(['in progress', 'paused']);
const HOLD_STATES = new Set(['in progress', 'paused', 'verifying']);
const ID_RE = /^[A-Za-z0-9_-]+$/;

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}

// ---- Paths ----

/** Split an owned path into segments; throws on paths a plan must never contain. */
export function pathSegments(p, where) {
  if (typeof p !== 'string' || p.trim() === '') throw new InputError(`${where}: an owns entry is empty or not a string`);
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new InputError(`${where}: owns entry "${p}" is absolute; use a repo-relative path`);
  const segs = p.replace(/^\.\//, '').split('/').filter((s) => s !== '' && s !== '.');
  if (segs.includes('..')) throw new InputError(`${where}: owns entry "${p}" contains ".."; use a repo-relative path inside the repo`);
  if (segs.length === 0) throw new InputError(`${where}: owns entry "${p}" names the whole repo; list the folders instead`);
  return segs;
}

/** True when one owned path equals the other or lies above it. */
export function pathsOverlap(a, b) {
  const sa = pathSegments(a, 'owns');
  const sb = pathSegments(b, 'owns');
  const n = Math.min(sa.length, sb.length);
  for (let i = 0; i < n; i++) if (sa[i] !== sb[i]) return false;
  return true;
}

/** All overlapping [pathOfA, pathOfB] pairs between two owns lists. */
export function ownsOverlaps(ownsA, ownsB) {
  const out = [];
  for (const a of ownsA) for (const b of ownsB) if (pathsOverlap(a, b)) out.push([a, b]);
  return out;
}

// ---- Tickets ----

/** Natural id order: T2 before T10. */
export function compareIds(a, b) {
  return a.localeCompare(b, 'en', { numeric: true });
}

/** Validate the fields this check needs; returns a normalized ticket. */
export function normalizeTicket(raw, where) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError(`${where}: a ticket must be an object`);
  const t = {};
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) throw new InputError(`${where}: "id" must be a string matching [A-Za-z0-9_-]+ (quote all-digit ids)`);
  t.id = raw.id;
  if (!STATES.includes(raw.state)) throw new InputError(`${where}: "state" is ${JSON.stringify(raw.state)}; expected one of: ${STATES.join(', ')}`);
  t.state = raw.state;
  if (!Number.isInteger(raw.wave) || raw.wave < 0) throw new InputError(`${where}: "wave" must be an integer >= 0`);
  t.wave = raw.wave;
  for (const key of ['owns', 'blocked_by']) {
    if (!Array.isArray(raw[key])) throw new InputError(`${where}: "${key}" must be a list (use [] for none)`);
    for (const v of raw[key]) if (typeof v !== 'string') throw new InputError(`${where}: every "${key}" entry must be a string (quote all-digit ids)`);
  }
  for (const p of raw.owns) pathSegments(p, where);
  t.owns = [...raw.owns];
  t.blocked_by = [...raw.blocked_by];
  for (const key of ['parent', 'surface', 'claimed_by']) {
    const v = Object.hasOwn(raw, key) ? raw[key] : null;
    if (v !== null && v !== undefined && typeof v !== 'string') throw new InputError(`${where}: "${key}" must be a string`);
    t[key] = v ?? null;
  }
  t.isParent = t.parent === null;
  return t;
}

/** Read every <id>.md in a plain-files tickets folder. */
export function readTicketsFolder(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new InputError(`tickets folder "${dir}" does not exist; pass --tickets <folder>`);
  }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(compareIds);
  return files.map((f) => {
    const where = path.join(dir, f);
    let data;
    try {
      ({ data } = parseFrontmatter(fs.readFileSync(where, 'utf8')));
    } catch (e) {
      throw new InputError(`${where}: ${e.message}`);
    }
    const t = normalizeTicket(data, where);
    if (t.id !== f.slice(0, -3)) throw new InputError(`${where}: id "${t.id}" does not match the file name`);
    return t;
  });
}

export function readTicketsJson(text, where) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new InputError(`${where}: not valid JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw new InputError(`${where}: expected a JSON array of tickets`);
  return list.map((raw, i) => normalizeTicket(raw, `${where}: item ${i}`));
}

// ---- The check ----

function indexTickets(tickets) {
  const byId = new Map();
  for (const t of tickets) {
    if (byId.has(t.id)) throw new InputError(`ticket id "${t.id}" appears twice`);
    byId.set(t.id, t);
  }
  for (const t of tickets) {
    for (const b of t.blocked_by) {
      if (!byId.has(b)) throw new InputError(`${t.id}: blocked_by names "${b}", which is not a ticket in this plan`);
    }
  }
  return byId;
}

/** Ids that `id` waits on, directly or through other tickets. */
function blockersOf(id, byId, memo = new Map(), stack = new Set()) {
  if (memo.has(id)) return memo.get(id);
  if (stack.has(id)) throw new InputError(`blocked_by has a cycle through "${id}"`);
  stack.add(id);
  const all = new Set();
  for (const b of byId.get(id).blocked_by) {
    all.add(b);
    for (const x of blockersOf(b, byId, memo, stack)) all.add(x);
  }
  stack.delete(id);
  memo.set(id, all);
  return all;
}

/** Why a ticket is not ready, or null when it is ready. */
export function notReadyReason(t, byId) {
  if (t.isParent) return 'parent ticket, never started';
  if (t.state !== 'approved') return `state is ${t.state}`;
  for (const id of t.blocked_by) {
    const b = byId.get(id);
    if (b.state === 'merged') continue;
    if (b.state === 'taste pending') {
      if (t.surface !== null && t.surface === b.surface) return `blocker ${id} is taste pending on the same surface "${t.surface}"`;
      continue;
    }
    if (b.state === 'dropped') return `blocker ${id} was dropped, needs replanning`;
    return `blocker ${id} is ${b.state}`;
  }
  return null;
}

const holdsWork = (t) => !t.isParent && (HOLD_STATES.has(t.state) || (t.state === 'blocked' && t.claimed_by !== null));

/**
 * @param {object[]} tickets normalized tickets
 * @param {number} limit the parallel limit
 */
export function checkPlan(tickets, limit) {
  if (!Number.isInteger(limit) || limit < 1) throw new InputError('the parallel limit must be an integer >= 1');
  const byId = indexTickets(tickets);
  const memo = new Map();
  for (const t of tickets) blockersOf(t.id, byId, memo); // a blocked_by cycle fails here
  const sequenced = (a, b) => blockersOf(a.id, byId, memo).has(b.id) || blockersOf(b.id, byId, memo).has(a.id);
  const children = tickets.filter((t) => !t.isParent);
  const sorted = [...children].sort((a, b) => a.wave - b.wave || compareIds(a.id, b.id));

  // (a), (b): pairs inside one wave.
  const overlaps = [];
  const surfaceConflicts = [];
  const sequencedPairs = [];
  const planned = sorted.filter((t) => t.state !== 'dropped');
  for (let i = 0; i < planned.length; i++) {
    for (let j = i + 1; j < planned.length; j++) {
      const a = planned[i];
      const b = planned[j];
      if (a.wave !== b.wave) continue;
      const paths = ownsOverlaps(a.owns, b.owns);
      const sameSurface = a.surface !== null && a.surface === b.surface;
      if (paths.length === 0 && !sameSurface) continue;
      if (sequenced(a, b)) {
        sequencedPairs.push({ wave: a.wave, tickets: [a.id, b.id], paths, surface: sameSurface ? a.surface : null });
        continue;
      }
      if (paths.length > 0) overlaps.push({ wave: a.wave, tickets: [a.id, b.id], paths });
      if (sameSurface) surfaceConflicts.push({ wave: a.wave, tickets: [a.id, b.id], surface: a.surface });
    }
  }

  // Tickets holding work right now; any two of them that collide is a live conflict.
  const holders = sorted.filter(holdsWork);
  const runningConflicts = [];
  for (let i = 0; i < holders.length; i++) {
    for (let j = i + 1; j < holders.length; j++) {
      const a = holders[i];
      const b = holders[j];
      const paths = ownsOverlaps(a.owns, b.owns);
      const sameSurface = a.surface !== null && a.surface === b.surface;
      if (paths.length > 0 || sameSurface) {
        runningConflicts.push({ tickets: [a.id, b.id], paths, surface: sameSurface ? a.surface : null });
      }
    }
  }

  // (c): slots come from states only.
  const slotHolders = children.filter((t) => SLOT_STATES.has(t.state)).map((t) => t.id).sort(compareIds);
  const freeSlots = Math.max(0, limit - slotHolders.length);
  const mayStart = [];
  const notStartable = [];
  const waiting = [];
  const taken = [...holders];
  for (const t of sorted) {
    if (t.state !== 'approved') continue;
    const reason = notReadyReason(t, byId);
    if (reason !== null) {
      waiting.push({ id: t.id, reason });
      continue;
    }
    const clash = taken.find((h) => ownsOverlaps(t.owns, h.owns).length > 0);
    if (clash) {
      const [p, q] = ownsOverlaps(t.owns, clash.owns)[0];
      notStartable.push({ id: t.id, reason: `owns ${p}, overlapping ${q} held by ${clash.id}` });
      continue;
    }
    const surf = t.surface !== null && taken.find((h) => h.surface === t.surface);
    if (surf) {
      notStartable.push({ id: t.id, reason: `surface "${t.surface}" is in use by ${surf.id}` });
      continue;
    }
    if (mayStart.length >= freeSlots) {
      notStartable.push({ id: t.id, reason: `parallel limit reached (${slotHolders.length + mayStart.length} of ${limit} slots in use)` });
      continue;
    }
    mayStart.push(t.id);
    taken.push(t);
  }

  return {
    ok: overlaps.length === 0 && surfaceConflicts.length === 0 && runningConflicts.length === 0,
    tickets: tickets.length,
    limit,
    running: slotHolders,
    free_slots: freeSlots,
    overlaps,
    surface_conflicts: surfaceConflicts,
    running_conflicts: runningConflicts,
    sequenced: sequencedPairs,
    may_start: mayStart,
    not_startable: notStartable,
    waiting,
  };
}

export function formatReport(r) {
  const lines = [];
  lines.push(`parallel-safety: ${r.tickets} ticket(s), limit ${r.limit}, running ${r.running.length}${r.running.length ? ` (${r.running.join(', ')})` : ''}, free slots ${r.free_slots}`);
  const pairs = (title, list, fmt) => {
    lines.push(`${title}: ${list.length === 0 ? 'none' : ''}`.trimEnd());
    for (const x of list) lines.push(`  ${fmt(x)}`);
  };
  pairs('wave overlaps', r.overlaps, (o) => `wave ${o.wave}: ${o.tickets.join(' and ')} both own ${o.paths.map(([a, b]) => (a === b ? a : `${a} / ${b}`)).join(', ')}`);
  pairs('surface conflicts', r.surface_conflicts, (o) => `wave ${o.wave}: ${o.tickets.join(' and ')} share surface "${o.surface}"`);
  pairs('running conflicts', r.running_conflicts, (o) => `${o.tickets.join(' and ')} hold work at once: ${[...o.paths.map(([a, b]) => (a === b ? a : `${a} / ${b}`)), ...(o.surface ? [`surface "${o.surface}"`] : [])].join(', ')}`);
  if (r.sequenced.length) {
    lines.push(`sequenced (overlap ordered by blocked_by, not a conflict): ${r.sequenced.map((o) => o.tickets.join(' and ')).join(', ')}`);
  }
  lines.push(`may start now: ${r.may_start.length ? r.may_start.join(', ') : 'none'}`);
  if (r.not_startable.length) {
    lines.push('ready but not startable:');
    for (const x of r.not_startable) lines.push(`  ${x.id}: ${x.reason}`);
  }
  if (r.waiting.length) {
    lines.push('approved but not ready:');
    for (const x of r.waiting) lines.push(`  ${x.id}: ${x.reason}`);
  }
  lines.push(r.ok ? 'plan: OK' : 'plan: OVERLAPS FOUND');
  return lines.join('\n');
}

/** parallel_limit from a project settings file, or null when it is not set. */
export function limitFromConfig(file) {
  let data;
  try {
    data = parseYaml(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new InputError(`${file}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`);
  }
  if (data === null || !Object.hasOwn(data, 'parallel_limit') || data.parallel_limit === null) return null;
  if (!Number.isInteger(data.parallel_limit) || data.parallel_limit < 1) throw new InputError(`${file}: parallel_limit must be an integer >= 1`);
  return data.parallel_limit;
}

function parseArgs(argv) {
  const o = { tickets: null, from: null, limit: null, config: null, json: false, help: false };
  const need = (i, flag) => {
    if (argv[i + 1] === undefined) throw new UsageError(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--json') o.json = true;
    else if (a === '--tickets') o.tickets = need(i++, a);
    else if (a === '--from') o.from = need(i++, a);
    else if (a === '--config') o.config = need(i++, a);
    else if (a === '--limit') {
      const v = need(i++, a);
      if (!/^[1-9][0-9]*$/.test(v)) throw new UsageError(`--limit must be an integer >= 1, got "${v}"`);
      o.limit = Number(v);
    } else throw new UsageError(`unknown option "${a}"`);
  }
  if (o.tickets !== null && o.from !== null) throw new UsageError('pass either --tickets or --from, not both');
  return o;
}

class UsageError extends Error {}

export function main(argv, { stdout = process.stdout, stderr = process.stderr, stdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    stderr.write(`parallel-safety: ${e.message}\nRun with --help for usage.\n`);
    return 2;
  }
  if (opts.help) {
    stdout.write(`${HELP}\n`);
    return 0;
  }
  try {
    const tickets = opts.from !== null
      ? readTicketsJson(opts.from === '-' ? stdin() : readFile(opts.from), opts.from === '-' ? 'stdin' : opts.from)
      : readTicketsFolder(opts.tickets ?? 'work/tickets');
    const limit = opts.limit ?? (opts.config ? limitFromConfig(opts.config) : null) ?? 4;
    const report = checkPlan(tickets, limit);
    stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);
    return report.ok ? 0 : 1;
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    stderr.write(`parallel-safety: ${e.message}\n`);
    return 2;
  }
}

function readFile(f) {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch (e) {
    throw new InputError(`${f}: cannot read (${e.code ?? e.message})`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
