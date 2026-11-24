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
//                       [--limit <n> | --config <settings.yml>] [--heartbeats <file>] [--now <ts>] [--json]
//       Which children of <parent> may start now. The limit is the jobs the runtime runs at
//       once: --limit, else runtime.max_jobs from --config, else 4 (parallel_limit is the
//       planning width parallel-safety checks a wave against, not this cap).
//       --heartbeats: the runtime's heartbeats.jsonl (runtime.md, "Heartbeats"); a ticket's
//       latest line counts as a heartbeat, so a ticket a live runtime job works on is
//       running even when nothing wrote heartbeat_at on the ticket. Prints running, claimed-not-running,
//       free slots and the ids to start, in order. Exit 0 ok, 2 bad usage or input.
//       --run-log <file>: also reads the run state (below); unless it is "active",
//       nothing starts and a "run:" line says why (the pause guard).
//       --for <id>: "recount, then launch" for one launch or relaunch; adds a last line
//       "launch: ok <id>: <why>" (exit 0) or "launch: wait <id>: <why>" (exit 1).
//       With --run-log it also lists "conflict rounds due": verifying children whose
//       merge hit a conflict (or a failing check on the new base) and whose worker has
//       not been relaunched yet; each relaunches only through --for like any other.
//       --batch <id>,<id>[,...]: the same check for a batch (several tickets, one branch,
//       one worker): "launch: ok|wait <ids>: <why>", exit 0 or 1 (see "Batch check").
//   node plan.mjs run --run-log <file>
//       Prints "run: <active|paused|stopped|ended|none>" from the last run-level line.
//       Exit 0 (any state), 2 when the log is missing or a line is malformed.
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
//     scripts/parallel-safety.mjs). Slots used = their distinct claim holders (a ticket
//     with no claim counts alone), since a batch's tickets share one branch and one
//     worker (decision 2026-11-24, batches). free slots = limit - slots used (never
//     below 0). A missing heartbeat or a merge never frees a slot.
//   - a ticket in "in progress" counts as running when any ticket held by the same
//     claim holder has a fresh heartbeat: a batch's worker heartbeats the ticket it is on.
//   - holders of files and surfaces (as in scripts/parallel-safety.mjs): children in
//     "in progress", "paused", "verifying", and "blocked" ones that still have a claim,
//     whatever their parent, so a ticket never starts on files someone else holds.
//   - start: ready children of <parent> (approved, every blocker merged or taste
//     pending, the same-surface rule), in wave then natural id order, that overlap no
//     holder or earlier pick and share no surface with one, while free slots remain.
//
// Run state (the pause guard; the run-level lines of docs/contracts/run-log.md, read as
// /ax:pause's runctl.mjs reads them): the last of run-start, run-end, and paused,
// resumed or stopped with ticket "-". run-start and resumed: active; run-end: ended;
// paused, stopped: themselves; no such line: none. Only "active" may start work.
//
// Launch check (--for <id>, one launch or relaunch, always on a fresh recount):
//   - approved: ok only when the id is in "start" (ready, no overlap, a free slot);
//   - verifying or blocked (fix round, extra round, follow-up merged): ok only with a
//     free slot, and, with no claim, no overlap with a holder's files or surface;
//   - in progress: ok, a restart in the slot it already holds;
//   - paused: wait, it continues only through /ax:resume;
//   - anything else, a ticket of another parent, or a run that is not active: wait.
//
// Batch check (--batch, two or more ids in build order, always on a fresh recount): ok
// only when the run is active, every id is an approved child of <parent>, every blocker
// is merged (or taste pending on another surface) or an earlier ticket of the batch, no
// ticket overlaps a holder outside the batch in files or surface, and one slot is free.
// Which tickets are related enough to share a batch is the coordinator's judgment.

import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '../../../scripts/lib/frontmatter.mjs';
import {
  normalizeTicket,
  notReadyReason,
  ownsOverlaps,
  compareIds,
  InputError,
} from '../../../scripts/parallel-safety.mjs';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';
import { runtimeSettings } from '../../../scripts/lib/runtime/config.mjs';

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

/** `runtime.max_jobs` from a project settings file (the runtime's default when unset). */
export function maxJobsFromConfig(file) {
  let data;
  try {
    data = parseYaml(fs.readFileSync(file, 'utf8')) ?? {};
  } catch (e) {
    throw new InputError(`${file}: ${e.message}`);
  }
  try {
    return runtimeSettings(Object.hasOwn(data, 'runtime') ? data.runtime : null).max_jobs;
  } catch (e) {
    throw new InputError(`${file}: runtime: ${e.message}`);
  }
}

/**
 * The runtime's heartbeats.jsonl: Map of ticket id to its latest line's time, as a UTC
 * timestamp (YYYY-MM-DDTHH:MM:SSZ). Only lines of a job whose record (`jobs/<job>.json` next
 * to the file) is still `running` count, so a cancelled or stopped job's last heartbeat never
 * makes its ticket look worked on. A missing file is no heartbeats; a malformed line fails
 * loudly, so a broken file never reads as "nothing runs".
 */
export function readHeartbeats(file) {
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  const states = new Map();
  const running = (job) => {
    if (typeof job !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(job)) return false;
    if (!states.has(job)) {
      let st = null;
      try {
        st = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'jobs', `${job}.json`), 'utf8')).state ?? null;
      } catch {
        st = null; // no record: not a job that runs now
      }
      states.set(job, st);
    }
    return states.get(job) === 'running';
  };
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    let h;
    try {
      h = JSON.parse(line);
    } catch {
      throw new InputError(`${file}:${i + 1}: not a JSON line`);
    }
    const ms = typeof h?.t === 'string' ? Date.parse(h.t) : NaN;
    if (typeof h?.ticket !== 'string' || Number.isNaN(ms)) throw new InputError(`${file}:${i + 1}: expected {"t", "ticket", "job"}`);
    if (!running(h.job)) return;
    if (!out.has(h.ticket) || out.get(h.ticket) < ms) out.set(h.ticket, ms);
  });
  return new Map([...out].map(([k, ms]) => [k, new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')]));
}

/** Each ticket's heartbeat_at becomes the later of its own and the runtime's. */
export function withRuntimeHeartbeats(tickets, beats) {
  return tickets.map((t) => {
    const b = beats.get(t.id);
    if (!b) return t;
    const own = parseTs(t.heartbeat_at);
    return own !== null && own >= parseTs(b) ? t : { ...t, heartbeat_at: b };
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
  const fresh = (t) => {
    const hb = parseTs(t.heartbeat_at);
    const age = hb === null ? null : nowMs - hb;
    return age !== null && age <= FRESH_MIN * 60 * 1000 && age >= -FUTURE_SLACK_MS;
  };
  const inProgress = children.filter((c) => c.state === 'in progress');
  for (const t of [...inProgress].sort((a, b) => compareIds(a.id, b.id))) {
    const hb = parseTs(t.heartbeat_at);
    const age = hb === null ? null : nowMs - hb;
    if (fresh(t) || (t.claimed_by !== null && inProgress.some((o) => o.claimed_by === t.claimed_by && fresh(o)))) running.push(t.id);
    else {
      notRunning.push({
        id: t.id,
        holder: t.claimed_by,
        heartbeat_at: t.heartbeat_at,
        why: hb === null ? 'no heartbeat recorded' : age < 0 ? 'heartbeat is in the future' : `no heartbeat for ${Math.floor(age / 60000)} min`,
      });
    }
  }
  const slotTickets = children.filter((t) => SLOT_STATES.has(t.state));
  const slotHolders = slotTickets.map((t) => t.id).sort(compareIds);
  const slotsUsed = new Set(slotTickets.map((t) => t.claimed_by ?? `#${t.id}`)).size;
  const free = Math.max(0, limit - slotsUsed);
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
      skipped.push({ id: t.id, reason: `no free slot (${slotsUsed + start.length} of ${limit} in use)` });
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
    slots_used: slotsUsed,
    free_slots: free,
    start,
    skipped,
    open_children: open,
    children_total: mine.length,
  };
}

const LOG_LINE_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
const RUN_EVENTS = new Set(['run-start', 'run-end', 'paused', 'resumed', 'stopped']);

/** A run log's event lines: { line, event, ticket, detail }; continuation lines skipped. */
function logEvents(text) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '' || line.startsWith('#') || line.startsWith('  ')) return;
    const m = LOG_LINE_RE.exec(line);
    if (!m || parseTs(m[1]) === null) throw new InputError(`run log line ${i + 1}: not "<timestamp> <event> <ticket> <detail>"; fix or remove that line, then retry`);
    out.push({ line: i + 1, event: m[2], ticket: m[3], detail: m[4] ?? '' });
  });
  return out;
}

const CONFLICT_RE = /^merge (?:conflict|check fails) /;
const CONFLICT_DONE = new Set(['started', 'verifying', 'merged', 'blocked', 'dropped', 'paused', 'stopped']);

/**
 * Tickets with a merge-conflict round due (merge-ticket "Conflicts", routes 2 and 4): a
 * "failed <id> merge conflict ..." or "failed <id> merge check fails ..." line with no
 * later started, verifying, merged, blocked, dropped, paused or stopped line for <id>.
 */
export function conflictRounds(text) {
  const due = new Set();
  for (const e of logEvents(text)) {
    if (e.event === 'failed' && CONFLICT_RE.test(e.detail)) due.add(e.ticket);
    else if (CONFLICT_DONE.has(e.event)) due.delete(e.ticket);
  }
  return [...due].sort(compareIds);
}

/**
 * The run state from a run log's text: { state, line, resumed } of the last run-level line;
 * `resumed` lists the tickets resumed alone (`resumed <ID>`) after it, which run while the
 * rest stays paused, so a pass must not pause the run again over them.
 */
export function runState(text) {
  let last = null;
  let resumed = [];
  for (const { event, ticket, line } of logEvents(text)) {
    if (RUN_EVENTS.has(event) && (event.startsWith('run-') || ticket === '-')) { last = { event, line }; resumed = []; }
    else if (event === 'resumed' && !resumed.includes(ticket)) resumed.push(ticket);
  }
  if (!last) return { state: 'none', line: null, resumed: [] };
  const state = last.event === 'run-start' || last.event === 'resumed' ? 'active' : last.event === 'run-end' ? 'ended' : last.event;
  return { state, line: last.line, resumed: ['paused', 'stopped'].includes(state) ? resumed : [] };
}

/** Applies the pause guard and the launch check to a slot report. */
export function decide(r, tickets, { run = null, forId = null, runText = null, batch = null } = {}) {
  const out = { ...r, run, paused: tickets.filter((t) => t.parent === r.parent && t.state === 'paused').map((t) => t.id).sort(compareIds) };
  if (runText !== null) {
    const due = new Set(conflictRounds(runText));
    out.conflict_rounds = tickets.filter((t) => t.parent === r.parent && t.state === 'verifying' && due.has(t.id)).map((t) => t.id).sort(compareIds);
  }
  const hold = run !== null && run.state !== 'active';
  if (hold) {
    out.skipped = [...r.skipped, ...r.start.map((id) => ({ id, reason: `run is ${run.state}` }))];
    out.start = [];
  }
  if (batch !== null) return batchCheck(out, tickets, batch, hold ? run : null);
  if (forId === null) return out;
  const t = tickets.find((x) => x.id === forId);
  const wait = (why) => ({ ...out, launch: { id: forId, ok: false, why } });
  const ok = (why) => ({ ...out, launch: { id: forId, ok: true, why } });
  if (!t) return wait('not a ticket here');
  if (t.parent !== r.parent) return wait(`not a child of ${r.parent}`);
  if (hold) return wait(`run is ${run.state}${run.line ? ` (run log line ${run.line})` : ''}; start nothing`);
  if (t.state === 'paused') return wait('paused; it continues only through /ax:resume');
  if (t.state === 'in progress') return ok('restart in the slot it holds');
  if (t.state === 'approved') {
    if (out.start.includes(forId)) return ok(`a free slot (${r.slots_used + 1} of ${r.limit} once launched)`);
    const s = r.skipped.find((x) => x.id === forId);
    return wait(s ? s.reason : 'not ready');
  }
  if (t.state === 'verifying' || t.state === 'blocked') {
    if (r.free_slots < 1) return wait(`no free slot (${r.slots_used} of ${r.limit} in use)`);
    if (t.claimed_by === null) {
      const others = tickets.filter((h) => h.id !== forId && !h.isParent && (HOLD_STATES.has(h.state) || (h.state === 'blocked' && h.claimed_by !== null)));
      const clash = others.find((h) => ownsOverlaps(t.owns, h.owns).length > 0);
      if (clash) return wait(`owns overlap with ${clash.id}`);
      const surf = t.surface !== null && others.find((h) => h.surface === t.surface);
      if (surf) return wait(`surface "${t.surface}" is in use by ${surf.id}`);
    }
    return ok(`a free slot (${r.slots_used + 1} of ${r.limit} once relaunched)`);
  }
  return wait(`state "${t.state}" is not launched`);
}

/** The launch check for a batch: several approved tickets on one branch, one slot. */
function batchCheck(out, tickets, ids, heldRun) {
  const label = ids.join(',');
  const wait = (why) => ({ ...out, launch: { id: label, ok: false, why } });
  if (heldRun) return wait(`run is ${heldRun.state}; start nothing`);
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const members = new Set(ids);
  for (const [i, id] of ids.entries()) {
    const t = byId.get(id);
    if (!t) return wait(`${id} is not a ticket here`);
    if (t.parent !== out.parent) return wait(`${id} is not a child of ${out.parent}`);
    if (t.state !== 'approved') return wait(`${id} is ${t.state}, not approved`);
    const later = t.blocked_by.find((b) => members.has(b) && ids.indexOf(b) > i);
    if (later) return wait(`${id} is blocked by ${later}, which comes later in the batch`);
    const outside = { ...t, blocked_by: t.blocked_by.filter((b) => !members.has(b)) };
    const reason = notReadyReason(outside, byId);
    if (reason !== null) return wait(`${id}: ${reason}`);
    const others = tickets.filter((h) => !members.has(h.id) && !h.isParent && (HOLD_STATES.has(h.state) || (h.state === 'blocked' && h.claimed_by !== null)));
    const clash = others.find((h) => ownsOverlaps(t.owns, h.owns).length > 0);
    if (clash) return wait(`${id}: owns overlap with ${clash.id}`);
    const surf = t.surface !== null && others.find((h) => h.surface === t.surface);
    if (surf) return wait(`${id}: surface "${t.surface}" is in use by ${surf.id}`);
  }
  if (out.free_slots < 1) return wait(`no free slot (${out.slots_used} of ${out.limit} in use)`);
  return { ...out, launch: { id: label, ok: true, why: `one slot for ${ids.length} tickets (${out.slots_used + 1} of ${out.limit} once launched)` } };
}

export function format(r) {
  const lines = [`slots: ${r.parent} at ${r.at}, limit ${r.limit}, slots held ${r.slots_used}${r.slot_holders.length ? ` (${r.slot_holders.join(', ')})` : ''}, running ${r.running.length}${r.running.length ? ` (${r.running.join(', ')})` : ''}, free ${r.free_slots}`];
  for (const n of r.claimed_not_running) lines.push(`claimed, not running: ${n.id} held by ${n.holder ?? '(no claim)'}: ${n.why}; keeps its slot`);
  lines.push(`start: ${r.start.length ? r.start.join(', ') : 'none'}`);
  for (const s of r.skipped) lines.push(`not now: ${s.id}: ${s.reason}`);
  lines.push(`open children: ${r.open_children.length ? r.open_children.join(', ') : 'none'}`);
  lines.push(`children: ${r.children_total}`);
  if (r.conflict_rounds && r.conflict_rounds.length) lines.push(`conflict rounds due: ${r.conflict_rounds.join(', ')}`);
  if (r.paused && r.paused.length) lines.push(`paused: ${r.paused.join(', ')} (continue only through /ax:resume)`);
  if (r.run && r.run.state !== 'active') lines.push(`run: ${r.run.state}; start nothing`);
  if (r.launch) lines.push(`launch: ${r.launch.ok ? 'ok' : 'wait'} ${r.launch.id}: ${r.launch.why}`);
  return lines.join('\n');
}

/** A run log's text; a missing file fails, so the guard never reads "no log" as "active". */
export function readRunLog(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new InputError(`run log "${file}" does not exist`);
  return fs.readFileSync(file, 'utf8');
}

class UsageError extends Error {}

function parseSlotArgs(argv) {
  const o = { parent: null, tickets: null, from: null, limit: null, config: null, now: null, json: false, runLog: null, forId: null, batch: null, heartbeats: null };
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
    else if (a === '--run-log') o.runLog = need(i++, a);
    else if (a === '--heartbeats') o.heartbeats = need(i++, a);
    else if (a === '--for') {
      o.forId = need(i++, a);
      if (!ARG_RE.test(o.forId)) throw new UsageError(`--for needs a ticket id, got "${shown(o.forId)}"`);
    } else if (a === '--batch') {
      const ids = need(i++, a).split(',');
      if (ids.length < 2 || ids.some((x) => !ARG_RE.test(x))) throw new UsageError('--batch needs two or more ticket ids separated by commas, no spaces');
      if (new Set(ids).size !== ids.length) throw new UsageError('--batch names a ticket twice');
      o.batch = ids;
    } else if (a === '--limit') {
      const v = need(i++, a);
      if (!/^[1-9][0-9]*$/.test(v)) throw new UsageError(`--limit must be an integer >= 1, got "${v}"`);
      o.limit = Number(v);
    } else throw new UsageError(`unknown option "${shown(a)}"`);
  }
  if (o.parent === null || !ARG_RE.test(o.parent)) throw new UsageError('--parent <id> is required');
  if ((o.tickets === null) === (o.from === null)) throw new UsageError('pass exactly one of --tickets or --from');
  if (o.forId !== null && o.batch !== null) throw new UsageError('pass --for or --batch, not both');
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
      const read = o.from !== null
        ? readJson(o.from === '-' ? stdin() : fs.readFileSync(o.from, 'utf8'), o.from === '-' ? 'stdin' : o.from)
        : readFolder(o.tickets);
      const tickets = o.heartbeats !== null ? withRuntimeHeartbeats(read, readHeartbeats(o.heartbeats)) : read;
      const limit = o.limit ?? (o.config ? maxJobsFromConfig(o.config) : null) ?? 4;
      const runText = o.runLog !== null ? readRunLog(o.runLog) : null;
      const run = runText !== null ? runState(runText) : null;
      const r = decide(slots(tickets, { parent: o.parent, limit, nowMs: o.now !== null ? parseTs(o.now) : now() }), tickets, { run, forId: o.forId, runText, batch: o.batch });
      stdout.write(o.json ? `${JSON.stringify(r, null, 2)}\n` : `${format(r)}\n`);
      return r.launch && !r.launch.ok ? 1 : 0;
    } catch (e) {
      if (!(e instanceof InputError) && e.code !== 'ENOENT') throw e;
      stderr.write(`build slots: ${e.message}\n`);
      return 2;
    }
  }
  if (cmd === 'run') {
    if (rest.length !== 2 || rest[0] !== '--run-log') {
      stderr.write('build run: usage: plan.mjs run --run-log <file>\n');
      return 2;
    }
    try {
      const st = runState(readRunLog(rest[1]));
      stdout.write(`run: ${st.state}\n${st.resumed.length ? `resumed tickets: ${st.resumed.join(' ')}\n` : ''}`);
      return 0;
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      stderr.write(`build run: ${e.message}\n`);
      return 2;
    }
  }
  stderr.write(`build: unknown command "${shown(cmd ?? '')}"; use "args", "slots" or "run"\n`);
  return 2;
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
