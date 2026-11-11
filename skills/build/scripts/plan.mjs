#!/usr/bin/env node
// /ax:build's deterministic parts: the accepted input grammar (W9) and the slot count
// from heartbeats (decision 2026-11-11, '"Running" comes from heartbeats, never from
// memory').
//
// Command line:
//   node plan.mjs args            reads the command's argument text on stdin
//       Exit 0 and "args: ok <id>" when it is exactly one ticket id; otherwise one
//       usage line on stderr and exit 2. Nothing else is read or changed.
//   node plan.mjs slots --parent <id> (--tickets <folder> | --from <file|->)
//                       [--limit <n> | --config <settings.yml>] [--now <ts>] [--json]
//       Which children of <parent> may start now. Prints running, claimed-not-running,
//       free slots and the ids to start, in order. Exit 0 ok, 2 bad usage or input.
//
// Accepted argument grammar (the whole text on stdin; one trailing newline and spaces
// around it are ignored, nothing else is trimmed):
//   ARG_RE = /^[A-Za-z0-9_-]+$/   (the ticket id pattern of docs/contracts/tickets.md)
// Whether the id is a parent ticket is checked by the skill with `get`, through the
// project's adapter, because this script knows no tracker.
//
// Slots (W1, W4, W6; decision 2026-11-11 on heartbeats):
//   - running: a child in "in progress" whose heartbeat_at is at most FRESH_MIN minutes
//     old at --now.
//   - claimed, not running: a child in "in progress" with no heartbeat_at, or an older
//     one (or one more than a minute in the future). Flagged to the owner, but it keeps
//     its slot: a quiet worker may still be running, and only the coordinator, after
//     confirming it is not, releases or restarts the ticket.
//   - slot holders: every child in "in progress" or "paused" (as in
//     scripts/parallel-safety.mjs). free slots = limit - slot holders (never below 0).
//     A missing heartbeat or a merge never frees a slot.
//   - holders of files and surfaces (as in scripts/parallel-safety.mjs): children in
//     "in progress", "paused", "verifying", and "blocked" ones that still have a claim,
//     whatever their parent, so a ticket never starts on files someone else holds.
//   - start: ready children of <parent> (approved, every blocker merged or taste
//     pending, the same-surface rule), in wave then natural id order, that overlap no
//     holder or earlier pick and share no surface with one, while free slots remain.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseFrontmatter } from '../../../scripts/lib/frontmatter.mjs';
import {
  normalizeTicket,
  notReadyReason,
  ownsOverlaps,
  compareIds,
  limitFromConfig,
  InputError,
} from '../../../scripts/parallel-safety.mjs';

export const ARG_RE = /^[A-Za-z0-9_-]+$/;
export const FRESH_MIN = 10;
const TS_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?Z$/;
const FUTURE_SLACK_MS = 60 * 1000;
const HOLD_STATES = new Set(['in progress', 'paused', 'verifying']);
const SLOT_STATES = new Set(['in progress', 'paused']);

export const USAGE = 'usage: /ax:build <parent ticket id>, exactly one id of letters, digits, "_" and "-", for example: /ax:build ACME-10';

/** A rejected value as the one-line message shows it: printable ASCII only, at most 60 characters. */
export function shown(v) {
  const safe = [...String(v)].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join('');
  return safe.length > 60 ? `${safe.slice(0, 57)}...` : safe;
}

/** Checks the argument text. Returns { id } when accepted, else { reason }. */
export function checkArgs(text) {
  if (typeof text !== 'string') return { reason: 'no argument text' };
  const t = text.replace(/\n$/, '').replace(/^ +| +$/g, '');
  if (t === '') return { reason: 'the parent ticket id is missing' };
  if (/ /.test(t) && t.split(/ +/).every((w) => ARG_RE.test(w))) return { reason: `expected exactly one id, got ${t.split(/ +/).length}` };
  if (!ARG_RE.test(t)) return { reason: `"${shown(t)}" is not a ticket id` };
  return { id: t };
}

export function parseTs(s) {
  const m = typeof s === 'string' ? TS_RE.exec(s) : null;
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  return Number.isNaN(ms) ? null : ms;
}

/** Normalizes one ticket and keeps its heartbeat_at. */
function withHeartbeat(raw, where) {
  const t = normalizeTicket(raw, where);
  const hb = Object.hasOwn(raw, 'heartbeat_at') ? raw.heartbeat_at : null;
  if (hb !== null && hb !== undefined && parseTs(hb) === null) {
    throw new InputError(`${where}: "heartbeat_at" must be a UTC timestamp YYYY-MM-DDTHH:MM[:SS]Z`);
  }
  t.heartbeat_at = hb ?? null;
  return t;
}

export function readFolder(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new InputError(`tickets folder "${dir}" does not exist`);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(compareIds).map((f) => {
    const where = path.join(dir, f);
    let data;
    try {
      ({ data } = parseFrontmatter(fs.readFileSync(where, 'utf8')));
    } catch (e) {
      throw new InputError(`${where}: ${e.message}`);
    }
    const t = withHeartbeat(data, where);
    if (t.id !== f.slice(0, -3)) throw new InputError(`${where}: id "${t.id}" does not match the file name`);
    return t;
  });
}

export function readJson(text, where) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new InputError(`${where}: not valid JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw new InputError(`${where}: expected a JSON array of tickets`);
  return list.map((raw, i) => withHeartbeat(raw, `${where}: item ${i}`));
}

/** The slot report for one parent at time `nowMs`. */
export function slots(tickets, { parent, limit, nowMs }) {
  if (!Number.isInteger(limit) || limit < 1) throw new InputError('the parallel limit must be an integer >= 1');
  const byId = new Map();
  for (const t of tickets) {
    if (byId.has(t.id)) throw new InputError(`ticket id "${t.id}" appears twice`);
    byId.set(t.id, t);
  }
  const p = byId.get(parent);
  if (!p) throw new InputError(`parent "${parent}" is not a ticket here`);
  if (!p.isParent) throw new InputError(`"${parent}" is a child ticket (its parent is ${p.parent}), not a parent ticket`);
  for (const t of tickets) {
    for (const b of t.blocked_by) if (!byId.has(b)) throw new InputError(`${t.id}: blocked_by names "${b}", which is not a ticket here`);
  }
  const children = tickets.filter((t) => !t.isParent);
  const running = [];
  const notRunning = [];
  for (const t of children.filter((c) => c.state === 'in progress').sort((a, b) => compareIds(a.id, b.id))) {
    const hb = parseTs(t.heartbeat_at);
    const age = hb === null ? null : nowMs - hb;
    if (age !== null && age <= FRESH_MIN * 60 * 1000 && age >= -FUTURE_SLACK_MS) running.push(t.id);
    else {
      notRunning.push({
        id: t.id,
        holder: t.claimed_by,
        heartbeat_at: t.heartbeat_at,
        why: hb === null ? 'no heartbeat recorded' : age < 0 ? 'heartbeat is in the future' : `no heartbeat for ${Math.floor(age / 60000)} min`,
      });
    }
  }
  const slotHolders = children.filter((t) => SLOT_STATES.has(t.state)).map((t) => t.id).sort(compareIds);
  const free = Math.max(0, limit - slotHolders.length);
  const holders = children.filter((t) => HOLD_STATES.has(t.state) || (t.state === 'blocked' && t.claimed_by !== null));
  const mine = children.filter((t) => t.parent === parent).sort((a, b) => a.wave - b.wave || compareIds(a.id, b.id));
  const start = [];
  const skipped = [];
  const taken = [...holders];
  for (const t of mine) {
    if (t.state !== 'approved') continue;
    const reason = notReadyReason(t, byId);
    if (reason !== null) {
      skipped.push({ id: t.id, reason });
      continue;
    }
    const clash = taken.find((h) => ownsOverlaps(t.owns, h.owns).length > 0);
    if (clash) {
      skipped.push({ id: t.id, reason: `owns overlap with ${clash.id}` });
      continue;
    }
    const surf = t.surface !== null && taken.find((h) => h.surface === t.surface);
    if (surf) {
      skipped.push({ id: t.id, reason: `surface "${t.surface}" is in use by ${surf.id}` });
      continue;
    }
    if (start.length >= free) {
      skipped.push({ id: t.id, reason: `no free slot (${slotHolders.length + start.length} of ${limit} in use)` });
      continue;
    }
    start.push(t.id);
    taken.push(t);
  }
  const open = mine.filter((t) => !['merged', 'taste pending', 'dropped', 'blocked'].includes(t.state)).map((t) => t.id);
  return {
    parent,
    at: new Date(nowMs).toISOString().slice(0, 19) + 'Z',
    limit,
    running,
    claimed_not_running: notRunning,
    slot_holders: slotHolders,
    free_slots: free,
    start,
    skipped,
    open_children: open,
  };
}

export function format(r) {
  const lines = [`slots: ${r.parent} at ${r.at}, limit ${r.limit}, slots held ${r.slot_holders.length}${r.slot_holders.length ? ` (${r.slot_holders.join(', ')})` : ''}, running ${r.running.length}${r.running.length ? ` (${r.running.join(', ')})` : ''}, free ${r.free_slots}`];
  for (const n of r.claimed_not_running) lines.push(`claimed, not running: ${n.id} held by ${n.holder ?? '(no claim)'}: ${n.why}; keeps its slot`);
  lines.push(`start: ${r.start.length ? r.start.join(', ') : 'none'}`);
  for (const s of r.skipped) lines.push(`not now: ${s.id}: ${s.reason}`);
  lines.push(`open children: ${r.open_children.length ? r.open_children.join(', ') : 'none'}`);
  return lines.join('\n');
}

class UsageError extends Error {}

function parseSlotArgs(argv) {
  const o = { parent: null, tickets: null, from: null, limit: null, config: null, now: null, json: false };
  const need = (i, flag) => {
    if (argv[i + 1] === undefined) throw new UsageError(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--parent') o.parent = need(i++, a);
    else if (a === '--tickets') o.tickets = need(i++, a);
    else if (a === '--from') o.from = need(i++, a);
    else if (a === '--config') o.config = need(i++, a);
    else if (a === '--now') o.now = need(i++, a);
    else if (a === '--limit') {
      const v = need(i++, a);
      if (!/^[1-9][0-9]*$/.test(v)) throw new UsageError(`--limit must be an integer >= 1, got "${v}"`);
      o.limit = Number(v);
    } else throw new UsageError(`unknown option "${shown(a)}"`);
  }
  if (o.parent === null || !ARG_RE.test(o.parent)) throw new UsageError('--parent <id> is required');
  if ((o.tickets === null) === (o.from === null)) throw new UsageError('pass exactly one of --tickets or --from');
  if (o.now !== null && parseTs(o.now) === null) throw new UsageError('--now must be a UTC timestamp YYYY-MM-DDTHH:MM[:SS]Z');
  return o;
}

export function main(argv, { stdout = process.stdout, stderr = process.stderr, stdin = () => fs.readFileSync(0, 'utf8'), now = () => Date.now() } = {}) {
  const [cmd, ...rest] = argv;
  if (cmd === 'args') {
    if (rest.length !== 0) {
      stderr.write(`build: pass the argument text on stdin, not as arguments\n${USAGE}\n`);
      return 2;
    }
    const r = checkArgs(stdin());
    if (r.reason) {
      stderr.write(`build: ${r.reason}. ${USAGE}\n`);
      return 2;
    }
    stdout.write(`args: ok ${r.id}\n`);
    return 0;
  }
  if (cmd === 'slots') {
    let o;
    try {
      o = parseSlotArgs(rest);
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      stderr.write(`build slots: ${e.message}\n`);
      return 2;
    }
    try {
      const tickets = o.from !== null
        ? readJson(o.from === '-' ? stdin() : fs.readFileSync(o.from, 'utf8'), o.from === '-' ? 'stdin' : o.from)
        : readFolder(o.tickets);
      const limit = o.limit ?? (o.config ? limitFromConfig(o.config) : null) ?? 4;
      const r = slots(tickets, { parent: o.parent, limit, nowMs: o.now !== null ? parseTs(o.now) : now() });
      stdout.write(o.json ? `${JSON.stringify(r, null, 2)}\n` : `${format(r)}\n`);
      return 0;
    } catch (e) {
      if (!(e instanceof InputError) && e.code !== 'ENOENT') throw e;
      stderr.write(`build slots: ${e.message}\n`);
      return 2;
    }
  }
  stderr.write(`build: unknown command "${shown(cmd ?? '')}"; use "args" or "slots"\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
