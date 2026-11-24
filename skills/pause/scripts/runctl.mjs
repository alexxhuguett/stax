#!/usr/bin/env node
// The deterministic parts of /ax:pause, /ax:resume and /ax:stop (W6, W11): the accepted
// input grammar (W9), run-log lines stamped from the clock, the run's state and latest
// resume note, and which tickets are in flight, judged from heartbeats only.
//
// Command line (exit 0 ok, 1 failure with a message on stderr, 2 bad usage or input):
//   node runctl.mjs args pause|resume|stop|clean
//       Reads the command's argument text on stdin. pause and clean accept no
//       argument ("args: ok"); stop and resume accept none ("args: whole run") or exactly
//       one ticket id, STOP_ID_RE ("args: one ticket <id>"). The two outputs can never
//       be confused. Anything else: one usage line on stderr, nothing on stdout, exit 2.
//   node runctl.mjs fit <id> --slots <file|->
//       Whether /ax:resume may continue paused ticket <id> now, from a fresh slot
//       report of /ax:build's `plan.mjs slots --json --run-log ...`: "fit: ok <id>:
//       <why>" (exit 0) or "fit: wait <id>: <why>" (exit 1).
//   node runctl.mjs state --run-log <file> [--json]
//       The run's state from its last run-level line (active, paused, stopped, ended,
//       none), the parent of the latest run-start, and the latest paused or stopped
//       note with its continuation lines.
//   node runctl.mjs log --run-log <file> <event> <ticket> [<detail>] [--item <text>]...
//       Appends one event line stamped with the current UTC time, then one
//       continuation line per --item ("<ticket> <branch> <commit|none> <what>"; only
//       for paused and stopped). There is no option to type a timestamp.
//   node runctl.mjs inflight (--tickets <folder> | --from <file|->) [--parent <id>] [--json]
//       Child tickets in progress, verifying, paused or blocked with a claim, each
//       marked running (in progress with a heartbeat at most FRESH_MIN minutes old) or
//       claimed-not-running (in progress otherwise). Memory of a launch counts for
//       nothing (decision 2026-11-11, '"Running" comes from heartbeats').

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseFrontmatter } from '../../../scripts/lib/frontmatter.mjs';

export const ID_RE = /^[A-Za-z0-9_-]+$/;
// /ax:stop's one-ticket argument: inside the tickets contract's id pattern (ID_RE), and
// narrower: uppercase letters, digits, "_" and "-", starting with a letter or digit and
// holding at least one digit (ACME-12, T38, 34). So a word (`all`, `now`), a lowercase
// value or a flag (`--all`) is never read as a ticket, and never as the whole run.
export const STOP_ID_RE = /^(?=[A-Z0-9_-]*[0-9])[A-Z0-9][A-Z0-9_-]*$/;
export const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
export const COMMIT_RE = /^(?:[0-9a-f]{7,40}|none)$/;
export const TS_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?Z$/;
export const LINE_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
export const ITEM_RE = /^(\S+) (\S+) (\S+) (\S.*)$/;
export const FRESH_MIN = 10;
const FUTURE_SLACK_MS = 60 * 1000;

// Events of docs/contracts/run-log.md; `log` writes no other word.
export const EVENTS = [
  'approved', 'started', 'built', 'verifying', 'verified', 'failed', 'merged', 'blocked',
  'dropped', 'needs-decision', 'decision', 'signal', 'proposed', 'granted', 'paused',
  'resumed', 'stopped', 'budget-hit', 'dev-broken', 'dev-fixed', 'digest', 'run-start', 'run-end',
  'revert', 'fix-forward', 'written-off', 'handover',
];
// The coordinator's decisions taken alone (run-log.md, "Merges and handovers"): each line
// must match its grammar whole, so the digest never has to guess what one meant.
const TS_PART = '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z';
export const SHAPED = {
  revert: new RegExp(`^${TS_PART} revert - (#[1-9][0-9]*|-) [0-9a-f]{7,40}; tickets [A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*; [^;]+; \\S.*$`),
  'fix-forward': new RegExp(`^${TS_PART} fix-forward - (#[1-9][0-9]*|-) [0-9a-f]{7,40}; tickets [A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*; fix (#[1-9][0-9]*|-); \\S.*$`),
  'written-off': new RegExp(`^${TS_PART} written-off [A-Za-z0-9_][A-Za-z0-9_-]* (#[1-9][0-9]*|-); [^;]+; \\S.*$`),
  handover: new RegExp(`^${TS_PART} handover - from [A-Za-z0-9_.-]+; to [A-Za-z0-9_.-]+; \\S.*$`),
};
const NOTE_EVENTS = new Set(['paused', 'stopped']);
const RUN_EVENTS = new Set(['run-start', 'run-end', 'paused', 'resumed', 'stopped']);
const INFLIGHT_STATES = new Set(['in progress', 'verifying', 'paused', 'blocked']);

export const USAGE = {
  pause: 'usage: /ax:pause, with no arguments',
  resume: 'usage: /ax:resume [<ticket id>], nothing to resume the whole run, or one ticket id (uppercase letters, digits, "_" and "-", with a digit) to resume one ticket, for example: /ax:resume ACME-12',
  clean: 'usage: /ax:clean, with no arguments',
  stop: 'usage: /ax:stop [<ticket id>], nothing to stop the whole run, or one ticket id (uppercase letters, digits, "_" and "-", with a digit) to stop one ticket, for example: /ax:stop ACME-12',
};

export class InputError extends Error {}

/** A rejected value as a one-line message shows it: printable ASCII, at most 60 characters. */
export function shown(v) {
  const safe = [...String(v)].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join('');
  return safe.length > 60 ? `${safe.slice(0, 57)}...` : safe;
}

/**
 * Checks a command's argument text. Returns { ok: 'ok' } (pause, clean),
 * { ok: 'whole-run' } or { ok: 'ticket', id } (stop, resume), or { reason }.
 */
export function checkArgs(command, text) {
  if (!Object.hasOwn(USAGE, command)) throw new InputError(`unknown command "${shown(command)}"; expected pause, resume, stop or clean`);
  if (typeof text !== 'string') return { reason: 'no argument text' };
  const t = text.replace(/\n$/, '').replace(/^ +| +$/g, '');
  if (command !== 'stop' && command !== 'resume') return t === '' ? { ok: 'ok' } : { reason: `it takes no arguments, got "${shown(t)}"` };
  if (t === '') return { ok: 'whole-run' };
  const words = t.split(/ +/);
  if (words.length > 1 && words.every((w) => ID_RE.test(w))) return { reason: `expected at most one ticket id, got ${words.length}` };
  if (!STOP_ID_RE.test(t)) return { reason: `"${shown(t)}" is not a ticket id` };
  return { ok: 'ticket', id: t };
}

/**
 * The launch check for one paused ticket that /ax:resume would continue, on a fresh slot
 * report from /ax:build's `plan.mjs slots --json --run-log ...` (its pause guard and slot
 * count are used as they are, never recomputed). A paused ticket already holds a slot in
 * that count; it may continue only while the holders that are not paused leave room
 * under the limit, so a lowered limit or work started meanwhile keeps it paused.
 */
export function fit(report, id) {
  if (!report || typeof report !== 'object' || !Number.isInteger(report.limit) || !Array.isArray(report.slot_holders) || !Array.isArray(report.paused)) {
    throw new InputError('expected the slot report of plan.mjs slots --json (limit, slot_holders, paused)');
  }
  if (!ID_RE.test(id)) throw new InputError(`"${shown(id)}" is not a ticket id`);
  const wait = (why) => ({ id, ok: false, why });
  if (!report.run || typeof report.run !== 'object') return wait('the slot report has no run state; make it with --run-log so the pause guard applies');
  if (report.run.state !== 'active') return wait(`run is ${report.run.state}; continue nothing`);
  if (!report.paused.includes(id)) return wait(`${id} is not paused`);
  const others = report.slot_holders.filter((h) => !report.paused.includes(h));
  if (others.length >= report.limit) return wait(`no free slot: ${others.length} of ${report.limit} held by ${others.join(', ')}`);
  return { id, ok: true, why: `a slot (${others.length + 1} of ${report.limit} once continued)` };
}

export function parseTs(s) {
  const m = typeof s === 'string' ? TS_RE.exec(s) : null;
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  return Number.isNaN(ms) ? null : ms;
}

/** UTC minute timestamp for the run log, from a clock in milliseconds. */
export function stamp(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 16) + 'Z';
}

function oneLine(v, what) {
  if (typeof v !== 'string' || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(v)) {
    throw new InputError(`${what} must be one line of text with no control characters`);
  }
  return v;
}

/** Parses a continuation item "<ticket> <branch> <commit|none> <what>". */
export function parseItem(text, where) {
  const m = ITEM_RE.exec(text);
  if (!m) throw new InputError(`${where}: expected "<ticket> <branch> <commit|none> <what>"`);
  const [, ticket, branch, commit, what] = m;
  if (!ID_RE.test(ticket)) throw new InputError(`${where}: "${shown(ticket)}" is not a ticket id`);
  if (!BRANCH_RE.test(branch)) throw new InputError(`${where}: "${shown(branch)}" is not a branch name`);
  if (!COMMIT_RE.test(commit)) throw new InputError(`${where}: commit "${shown(commit)}" must be 7 to 40 lowercase hex characters or "none"`);
  return { ticket, branch, commit, what };
}

/** The lines `log` appends, stamped at `nowMs`. */
export function formatLog({ event, ticket, detail = '', items = [] }, nowMs) {
  if (!EVENTS.includes(event)) throw new InputError(`"${shown(event)}" is not a run-log event; expected one of: ${EVENTS.join(', ')}`);
  if (ticket !== '-' && !ID_RE.test(ticket)) throw new InputError(`"${shown(ticket)}" is not a ticket id or "-"`);
  oneLine(detail, 'the detail');
  if (items.length && !NOTE_EVENTS.has(event)) throw new InputError(`--item is only for paused and stopped lines, not ${event}`);
  const lines = [`${stamp(nowMs)} ${event} ${ticket}${detail === '' ? '' : ` ${detail}`}`];
  if (Object.hasOwn(SHAPED, event) && !SHAPED[event].test(lines[0])) {
    throw new InputError(`a ${event} line must match its shape in docs/contracts/run-log.md ("Merges and handovers"); nothing was written`);
  }
  items.forEach((it, i) => {
    const p = parseItem(oneLine(it, `--item ${i + 1}`), `--item ${i + 1}`);
    lines.push(`  ${p.ticket} ${p.branch} ${p.commit} ${p.what}`);
  });
  return lines;
}

/** Appends lines to an existing run log, adding a missing final newline first. */
export function appendLog(file, lines) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new InputError(`run log "${file}" does not exist; pause, resume and stop act only on a build run`);
  }
  const text = fs.readFileSync(file, 'utf8');
  const sep = text === '' || text.endsWith('\n') ? '' : '\n';
  fs.appendFileSync(file, `${sep}${lines.join('\n')}\n`);
}

/** Parses a run log's text into event lines with their continuation lines. */
export function parseLog(text) {
  const events = [];
  text.split('\n').forEach((raw, i) => {
    const n = i + 1;
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '' || line.startsWith('#')) return;
    if (line.startsWith('  ')) {
      if (!events.length) throw new InputError(`run log line ${n}: a continuation line with no event line above it`);
      events.at(-1).items.push({ line: n, text: line.slice(2) });
      return;
    }
    const m = LINE_RE.exec(line);
    if (!m || parseTs(m[1]) === null) throw new InputError(`run log line ${n}: not "<timestamp> <event> <ticket> <detail>"; fix or remove that line, then retry`);
    events.push({ line: n, ts: m[1], event: m[2], ticket: m[3], detail: m[4] ?? '', items: [] });
  });
  return events;
}

/** The run's state from its last run-level line, the parent and the latest note. */
export function runState(events) {
  let last = null;
  let start = null;
  let note = null;
  for (const e of events) {
    if (e.event === 'run-start') start = e;
    if (NOTE_EVENTS.has(e.event) && e.ticket === '-') note = e;
    if (RUN_EVENTS.has(e.event) && (e.event.startsWith('run-') || e.ticket === '-')) last = e;
  }
  const state = !last ? 'none'
    : last.event === 'run-start' || last.event === 'resumed' ? 'active'
      : last.event === 'run-end' ? 'ended' : last.event;
  const out = { state, parent: start ? start.ticket : null, last: last ? { line: last.line, ts: last.ts, event: last.event, detail: last.detail } : null, note: null };
  if (note) {
    out.note = {
      line: note.line, ts: note.ts, event: note.event, detail: note.detail,
      items: note.items.map((it) => ({ line: it.line, ...parseItem(it.text, `run log line ${it.line}`) })),
    };
  }
  return out;
}

/** In-flight child tickets, judged from heartbeats at `nowMs`. */
export function inflight(tickets, { parent = null, nowMs }) {
  const out = [];
  for (const t of tickets) {
    if (!t || typeof t !== 'object' || !Object.hasOwn(t, 'id')) throw new InputError('a ticket without an id');
    if (!Object.hasOwn(t, 'parent') || t.parent === null) continue;
    if (parent !== null && t.parent !== parent) continue;
    if (!INFLIGHT_STATES.has(t.state)) continue;
    const holder = Object.hasOwn(t, 'claimed_by') ? t.claimed_by : null;
    if (t.state === 'blocked' && !holder) continue;
    const hb = Object.hasOwn(t, 'heartbeat_at') ? t.heartbeat_at : null;
    const hbMs = hb === null ? null : parseTs(hb);
    if (hb !== null && hbMs === null) throw new InputError(`${t.id}: heartbeat_at "${shown(hb)}" is not a UTC timestamp`);
    let status = t.state;
    if (t.state === 'in progress') {
      const fresh = hbMs !== null && hbMs <= nowMs + FUTURE_SLACK_MS && nowMs - hbMs <= FRESH_MIN * 60 * 1000;
      status = fresh ? 'running' : 'claimed-not-running';
    }
    out.push({ id: t.id, state: t.state, status, holder, heartbeat_at: hb });
  }
  return out;
}

function readFolder(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new InputError(`tickets folder "${dir}" does not exist`);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const where = path.join(dir, f);
    try {
      return parseFrontmatter(fs.readFileSync(where, 'utf8')).data;
    } catch (e) {
      throw new InputError(`${where}: ${e.message}`);
    }
  });
}

function readJson(text, where) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new InputError(`${where}: not valid JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw new InputError(`${where}: expected a JSON array of tickets`);
  return list;
}

function printState(s) {
  const lines = [`run: ${s.state}`, `parent: ${s.parent ?? '-'}`];
  if (s.last) lines.push(`last: line ${s.last.line} ${s.last.ts} ${s.last.event} ${s.last.detail}`.trimEnd());
  if (s.note) {
    lines.push(`note: line ${s.note.line} ${s.note.ts} ${s.note.event} ${s.note.detail}`.trimEnd());
    for (const it of s.note.items) lines.push(`  ${it.ticket} ${it.branch} ${it.commit} ${it.what}`);
  }
  return lines.join('\n');
}

export function main(argv, { stdin = () => fs.readFileSync(0, 'utf8'), now = () => Date.now(), out = console.log, err = console.error } = {}) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'args') {
      if (rest.length !== 1) throw new InputError('usage: runctl.mjs args pause|resume|stop|clean (argument text on stdin)');
      const r = checkArgs(rest[0], stdin());
      if (r.reason) {
        err(`${rest[0]}: ${r.reason}. ${USAGE[rest[0]]}`);
        return 2;
      }
      out(r.ok === 'ok' ? 'args: ok' : r.ok === 'whole-run' ? 'args: whole run' : `args: one ticket ${r.id}`);
      return 0;
    }
    if (cmd === 'fit') {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { slots: { type: 'string' } } });
      if (positionals.length !== 1 || !values.slots) throw new InputError('usage: runctl.mjs fit <ticket id> --slots <file|->');
      const where = values.slots === '-' ? 'stdin' : values.slots;
      let report;
      try {
        report = JSON.parse(values.slots === '-' ? stdin() : fs.readFileSync(values.slots, 'utf8'));
      } catch (e) {
        throw new InputError(`${where}: not a readable JSON slot report (${e.message})`);
      }
      const r = fit(report, positionals[0]);
      out(`fit: ${r.ok ? 'ok' : 'wait'} ${r.id}: ${r.why}`);
      return r.ok ? 0 : 1;
    }
    if (cmd === 'state') {
      const { values } = parseArgs({ args: rest, options: { 'run-log': { type: 'string' }, json: { type: 'boolean' } } });
      if (!values['run-log']) throw new InputError('state needs --run-log <file>');
      const file = values['run-log'];
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const s = runState(parseLog(text));
      out(values.json ? JSON.stringify(s, null, 2) : printState(s));
      return 0;
    }
    if (cmd === 'log') {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { 'run-log': { type: 'string' }, item: { type: 'string', multiple: true } } });
      if (!values['run-log']) throw new InputError('log needs --run-log <file>');
      if (positionals.length < 2 || positionals.length > 3) throw new InputError('usage: runctl.mjs log --run-log <file> <event> <ticket> [<detail>] [--item <text>]...');
      const [event, ticket, detail = ''] = positionals;
      const lines = formatLog({ event, ticket, detail, items: values.item ?? [] }, now());
      appendLog(values['run-log'], lines);
      out(lines.join('\n'));
      return 0;
    }
    if (cmd === 'inflight') {
      const { values } = parseArgs({ args: rest, options: { tickets: { type: 'string' }, from: { type: 'string' }, parent: { type: 'string' }, json: { type: 'boolean' } } });
      if (!values.tickets === !values.from) throw new InputError('inflight needs exactly one of --tickets <folder> or --from <file|->');
      if (values.parent !== undefined && !ID_RE.test(values.parent)) throw new InputError(`"${shown(values.parent)}" is not a ticket id`);
      const list = values.tickets ? readFolder(values.tickets)
        : readJson(values.from === '-' ? stdin() : fs.readFileSync(values.from, 'utf8'), values.from === '-' ? 'stdin' : values.from);
      const rows = inflight(list, { parent: values.parent ?? null, nowMs: now() });
      if (values.json) out(JSON.stringify(rows, null, 2));
      else out(rows.length ? rows.map((r) => `${r.id} ${r.status} ${r.holder ?? '-'} heartbeat ${r.heartbeat_at ?? '-'}`).join('\n') : 'inflight: none');
      return 0;
    }
    throw new InputError('usage: runctl.mjs args|state|log|inflight ... (see the comment at the top of this file)');
  } catch (e) {
    if (e instanceof InputError || e?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e?.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || e?.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      err(`runctl: ${e.message}`);
      return 2;
    }
    err(`runctl: ${e.message}`);
    return 1;
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
