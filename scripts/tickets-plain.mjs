#!/usr/bin/env node
// Plain-files ticket operations: the built-in tickets adapter (docs/contracts/tickets.md).
//
// Every frontmatter write goes through this script, so no agent edits ticket frontmatter
// by hand. Writes take the per-ticket lock file, re-read the ticket, check, write and
// remove the lock. Only the frontmatter lines that change are rewritten; the body is
// kept byte for byte (a milestone is only ever appended to its end).
//
// Run `node scripts/tickets-plain.mjs --help` for the commands.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';
import { parseFrontmatter } from './lib/frontmatter.mjs';

// ---------------------------------------------------------------------------
// Constants from docs/contracts/tickets.md

const STATES = ['proposed', 'approved', 'in progress', 'verifying', 'merged', 'taste pending', 'blocked', 'paused', 'dropped'];
const PARENT_STATES = ['proposed', 'approved', 'in progress', 'merged', 'dropped'];
const MILESTONES = ['claimed', 'built', 'verifying', 'verdict', 'merged', 'blocked', 'paused', 'resumed', 'dropped',
  'proposed', 'approved', 'in progress', 'taste pending', 'pr', 'decision'];
const CLAIM_KEYS = ['claimed_by', 'claimed_at', 'heartbeat_at', 'lease_until'];
const KEYS = ['id', 'title', 'state', 'wave', 'parent', 'owns', 'blocked_by', 'size', 'risk', 'taste', 'surface',
  ...CLAIM_KEYS, 'blocked_reason', 'pr'];
const REQUIRED = ['id', 'title', 'state', 'wave', 'owns', 'blocked_by', 'size', 'risk', 'taste'];
const ID_RE = /^[A-Za-z0-9_-]+$/;
const HOLDER_RE = /^[A-Za-z0-9._/-]+$/;
const TS_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?Z$/;
const LEASE_MS = 60 * 60 * 1000;
const LOCK_ABANDONED_MS = 60 * 1000;
const LOCK_RETRY_MS = 200;
const LOCK_WAIT_MS = 5000;
const DROPPED_REASON = 'blocker dropped, needs replanning';
const SUMMARY_MAX_LINES = 15;
const SHA_RE = /^[0-9a-f]{40}$/;
// The verdict validator (docs/contracts/evidence.md) sits next to this script.
const VALIDATOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'evidence.mjs');

// Child tickets: from -> allowed targets through `set-state`. approved -> in progress
// happens only through `claim`; "any except merged -> dropped" is added in allowedTargets.
const CHILD_MOVES = {
  proposed: ['approved'],
  approved: ['blocked'],
  'in progress': ['verifying', 'blocked', 'paused', 'approved'],
  verifying: ['in progress', 'merged', 'taste pending', 'blocked', 'paused'],
  'taste pending': ['merged'],
  blocked: ['approved', 'in progress'],
  paused: ['in progress'],
  merged: [],
  dropped: [],
};
const PARENT_MOVES = {
  proposed: ['approved'],
  approved: ['in progress'],
  'in progress': ['merged'],
  merged: [],
  dropped: [],
};
// A move to any of these clears the claim fields, whatever the state it leaves.
const CLEARS_CLAIM_TO = ['approved', 'merged', 'taste pending', 'dropped'];

const USAGE = `usage: node scripts/tickets-plain.mjs <command> [args] [options]

Plain-files ticket operations (docs/contracts/tickets.md). Run them against the main
checkout's tickets folder; writes are refused inside a linked git worktree.

Commands:
  find-ready [--parent <id>] [--block-dropped --actor <a>]
      Ready child tickets in order (wave, then natural id). Also lists approved
      tickets with a dropped blocker; --block-dropped moves those to blocked.
  get <id>                         The full ticket: frontmatter, body, milestones.
  create [--actor <a>] --title <t> --wave <n> (--parent <id> | --parent-ticket)
         --size S|M|L --risk normal|risky --taste true|false --body-file <file>
         [--id <id> | --prefix <p>] [--owns <path>]... [--blocked-by <id>]...
         [--surface <s>]
      New ticket in state proposed. The body file holds the brief sections
      (## Goal, ## Done when, ...); the heading and milestone log are added.
      --parent-ticket makes a parent (no parent key; the body needs ## Children).
      The actor is optional; when given it is recorded on the proposed line.
  claim <id> --holder <h>          Atomic claim; renews the lease for the holder.
  heartbeat <id> --holder <h>      Renews the lease (heartbeat_at, lease_until).
  set-state <id> <state> --actor <a> [--reason <text>]
      Only transitions allowed by the contract; --reason is required for blocked.
  log <id> <milestone> [detail] --actor <a>
      Appends a milestone line; renews the lease only when the actor holds the
      claim of an in progress ticket. Milestones (no others):
      ${MILESTONES.slice(0, 9).join(', ')},
      ${MILESTONES.slice(9).join(', ')}.
  attach-evidence <id> pass|fail --verdict-file <path> --bundle <pointer> --actor <a>
      Validates verdict.md with evidence.mjs validate (next to this script) and
      appends the verdict line and its summary (at most 15 lines) in one locked
      write. The ticket must be verifying; the pointer is evidence/<id>/<sha>/.
  link-pr <id> <url-or-branch> --actor <a>   Stores pr and logs a pr milestone.
  close <id> merged|dropped --actor <a> [--reason <text>]
  release <id> --actor <a>         in progress -> approved, claim cleared.
  stale [--at <timestamp>]         in progress tickets whose lease has expired.

Options:
  --dir <path>   tickets folder (default: work/tickets/ under the current directory)
  --json         machine-readable output on stdout
  --help         this text

Holders and actors match [A-Za-z0-9._/-]+: a worker's ticket branch, coordinator or
owner. The script enforces transitions, not identity.
Exit codes: 0 ok, 1 failure (message on stderr names the file), 2 bad usage.`;

// ---------------------------------------------------------------------------
// Errors and output

export class Fail extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
const usage = (msg) => new Fail(`${msg}\n${USAGE}`, 2);

// ---------------------------------------------------------------------------
// Time

function parseTs(s) {
  const m = typeof s === 'string' ? TS_RE.exec(s) : null;
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  return Number.isNaN(ms) ? null : ms;
}
const tsSec = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
const tsMin = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ---------------------------------------------------------------------------
// Reading and validating tickets

function readTicketFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Fail(`${file}: ticket not found`);
    throw new Fail(`${file}: cannot read: ${err.message}`);
  }
  return parseTicketText(file, text);
}

function parseTicketText(file, text) {
  let fm;
  try {
    fm = parseFrontmatter(text);
  } catch (err) {
    if (err.name === 'YamlError' || err.name === 'FrontmatterError') {
      throw new Fail(`${file}:${err.line}: malformed frontmatter: ${err.reason}`);
    }
    throw err;
  }
  const t = { file, text, data: fm.data, body: fm.body, bodyLine: fm.bodyLine };
  validate(t);
  return t;
}

function has(data, key) {
  return Object.hasOwn(data, key) && data[key] !== null;
}

function validate(t) {
  const { file, data } = t;
  const bad = (msg) => new Fail(`${file}: ${msg}`);
  for (const key of Object.keys(data)) {
    if (!KEYS.includes(key)) throw bad(`unknown key "${key}" (allowed: ${KEYS.join(', ')})`);
  }
  for (const key of REQUIRED) {
    if (!Object.hasOwn(data, key)) throw bad(`missing required key "${key}"`);
  }
  const str = (key) => {
    if (typeof data[key] !== 'string' || data[key] === '') throw bad(`"${key}" must be a non-empty string, got ${JSON.stringify(data[key])}`);
  };
  str('id');
  if (!ID_RE.test(data.id)) throw bad(`id "${data.id}" must match ${ID_RE}`);
  const stem = path.basename(file, '.md');
  if (data.id !== stem) throw bad(`id "${data.id}" does not match the file name "${stem}"`);
  str('title');
  if (!STATES.includes(data.state)) throw bad(`unknown state ${JSON.stringify(data.state)} (allowed: ${STATES.join(', ')})`);
  if (!Number.isInteger(data.wave) || data.wave < 0) throw bad(`"wave" must be an integer >= 0, got ${JSON.stringify(data.wave)}`);
  for (const key of ['owns', 'blocked_by']) {
    if (!Array.isArray(data[key])) throw bad(`"${key}" must be a block list or [], got ${JSON.stringify(data[key])}`);
    for (const v of data[key]) {
      if (typeof v !== 'string' || v === '') throw bad(`every "${key}" entry must be a string (quote an all-digit id), got ${JSON.stringify(v)}`);
      if (key === 'blocked_by' && !ID_RE.test(v)) throw bad(`blocked_by entry "${v}" is not a ticket id`);
    }
  }
  if (!['S', 'M', 'L'].includes(data.size)) throw bad(`"size" must be S, M or L, got ${JSON.stringify(data.size)}`);
  if (!['normal', 'risky'].includes(data.risk)) throw bad(`"risk" must be normal or risky, got ${JSON.stringify(data.risk)}`);
  if (typeof data.taste !== 'boolean') throw bad(`"taste" must be true or false, got ${JSON.stringify(data.taste)}`);
  for (const key of ['parent', 'surface', 'blocked_reason', 'pr']) {
    if (has(data, key)) str(key);
  }
  if (has(data, 'parent') && !ID_RE.test(data.parent)) throw bad(`parent "${data.parent}" is not a ticket id`);
  const present = CLAIM_KEYS.filter((k) => has(data, k));
  if (present.length !== 0 && present.length !== CLAIM_KEYS.length) {
    throw bad(`claim fields must be all present or all absent; present: ${present.join(', ')}`);
  }
  if (present.length) {
    if (!HOLDER_RE.test(String(data.claimed_by))) throw bad(`claimed_by ${JSON.stringify(data.claimed_by)} must match ${HOLDER_RE}`);
    for (const k of CLAIM_KEYS.slice(1)) {
      if (parseTs(data[k]) === null) throw bad(`"${k}" must be a quoted UTC timestamp like "2026-11-10T09:05Z", got ${JSON.stringify(data[k])}`);
    }
  }
  if (!has(data, 'parent')) {
    if (!PARENT_STATES.includes(data.state)) throw bad(`a parent ticket (no "parent" key) cannot be in state "${data.state}"`);
    if (present.length) throw bad('a parent ticket (no "parent" key) is never claimed but has claim fields');
  }
  // Body: required sections; the milestone log is the last section.
  const headings = sectionHeadings(t.body);
  for (const h of ['Goal', 'Done when', 'Milestone log']) {
    if (!headings.includes(h)) throw bad(`body has no "## ${h}" section`);
  }
  if (headings[headings.length - 1] !== 'Milestone log') throw bad('"## Milestone log" must be the last section of the body');
}

// Level-2 headings of a Markdown body, skipping fenced code blocks.
function sectionHeadings(body) {
  const out = [];
  let fence = null;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = /^## +(.+?) *$/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

function milestones(body) {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''));
  // The real heading is outside fenced code blocks; it is the last section (validate).
  let start = -1;
  let fence = null;
  lines.forEach((l, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
    } else if (fence === null && /^## +Milestone log *$/.test(l)) start = i;
  });
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('- ')) out.push({ line: line.slice(2), summary: [] });
    else if (line.startsWith('  ') && out.length) out[out.length - 1].summary.push(line.slice(2));
  }
  return out;
}

function ticketPath(dir, id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw usage(`bad ticket id ${JSON.stringify(id)}: must match ${ID_RE}`);
  return path.join(dir, `${id}.md`);
}

function readAll(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    throw new Fail(`${dir}: cannot read the tickets folder: ${err.message}`);
  }
  const map = new Map();
  for (const name of names.filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort()) {
    const t = readTicketFile(path.join(dir, name));
    map.set(t.data.id, t);
  }
  return map;
}

const isParent = (t) => !has(t.data, 'parent');
const hasClaim = (t) => has(t.data, 'claimed_by');

// ---------------------------------------------------------------------------
// Readiness (tickets.md, States; decision "Plain-files tickets: evidence, readiness, location")

function blockerStatus(t, all) {
  const waiting = [];
  const dropped = [];
  for (const id of t.data.blocked_by) {
    const b = all.get(id);
    if (!b) throw new Fail(`${t.file}: blocked_by names "${id}", which has no ticket file in ${path.dirname(t.file)}`);
    const s = b.data.state;
    if (s === 'merged') continue;
    if (s === 'dropped') { dropped.push(id); continue; }
    if (s === 'taste pending') {
      const same = has(t.data, 'surface') && has(b.data, 'surface') && t.data.surface === b.data.surface;
      if (!same) continue;
      waiting.push({ id, state: s, why: `same surface "${t.data.surface}", taste not cleared` });
      continue;
    }
    waiting.push({ id, state: s, why: `state ${s}` });
  }
  return { waiting, dropped };
}

function naturalCompare(a, b) {
  const pa = a.match(/\d+|\D+/g) ?? [];
  const pb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === y) continue;
    const nx = /^\d/.test(x);
    const ny = /^\d/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
      return x.length - y.length;
    }
    return x < y ? -1 : 1;
  }
  return pa.length - pb.length;
}

const byOrder = (a, b) => a.data.wave - b.data.wave || naturalCompare(a.data.id, b.data.id);

// ---------------------------------------------------------------------------
// Writing: scalar emission, line-level frontmatter edits, the lock

export function emitScalar(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean' || Number.isInteger(v)) return String(v);
  const s = String(v);
  try {
    const back = parseYaml(`k: ${s}`);
    if (back && back.k === s) return s;
  } catch {
    // not a plain value: quote it
  }
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
}

// Apply { key: value | undefined } to the frontmatter of text. undefined removes the key.
// Only the changed top-level lines are touched; new keys go at the end of the frontmatter.
export function editFrontmatter(text, changes) {
  const lines = text.split('\n');
  const close = lines.findIndex((l, i) => i > 0 && l.replace(/\r$/, '').trimEnd() === '---');
  const eol = lines[0].endsWith('\r') ? '\r' : '';
  const fm = lines.slice(1, close);
  for (const [key, value] of Object.entries(changes)) {
    const idx = fm.findIndex((l) => l.startsWith(`${key}:`) && /^[^:]+:( |\r?$)/.test(l));
    if (idx !== -1) {
      // A key holding a block (key: with lines indented below) is never edited here.
      const next = fm[idx + 1];
      if (next !== undefined && /^( |- |-\r?$)/.test(next) && /^[^:]+:\r?$/.test(fm[idx])) {
        throw new Error(`refusing to edit block key "${key}"`);
      }
    }
    if (value === undefined) {
      if (idx !== -1) fm.splice(idx, 1);
    } else {
      const line = `${key}: ${emitScalar(value)}${eol}`;
      if (idx !== -1) fm[idx] = line;
      else fm.push(line);
    }
  }
  return [lines[0], ...fm, ...lines.slice(close)].join('\n');
}

// Appends "- <line>" and, for a verdict, its summary lines indented by two spaces.
function appendMilestone(text, line, summary = []) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const sep = text.endsWith('\n') ? '' : eol;
  return `${text}${sep}- ${line}${eol}${summary.map((s) => `  ${s}${eol}`).join('')}`;
}

function milestoneLine(nowMs, milestone, detail, actor) {
  if (!MILESTONES.includes(milestone)) throw new Fail(`unknown milestone "${milestone}" (allowed: ${MILESTONES.join(', ')})`);
  if (detail && /[\r\n]/.test(detail)) throw new Fail('milestone detail must be one line');
  // tickets.md, Milestone log: "- <timestamp> <milestone>[: <detail>][ (by <actor>)]"
  return `${tsMin(nowMs)} ${milestone}${detail ? `: ${detail}` : ''}${actor ? ` (by ${actor})` : ''}`;
}

function writeAtomic(file, text) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readLock(lockPath) {
  try {
    const content = fs.readFileSync(lockPath, 'utf8');
    const mtime = fs.statSync(lockPath).mtimeMs;
    return { content, mtime };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function lockInfo(lock) {
  const m = /^([A-Za-z0-9._/-]+) ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)\n$/.exec(lock.content);
  const ts = m ? parseTs(m[2]) : null;
  if (m && ts !== null) return { holder: m[1], stamp: m[2], bornMs: ts, malformed: false };
  return { holder: null, stamp: null, bornMs: lock.mtime, malformed: true };
}

// Takes <dir>/<id>.lock (tickets.md, Claiming 2-5), runs fn, removes the lock.
// deps lets tests replace the lock reader to simulate another writer between two reads.
export function withLock(dir, id, holder, fn, deps = {}) {
  const readLockFn = deps.readLock ?? readLock;
  const lockPath = path.join(dir, `${id}.lock`);
  const start = Date.now();
  let mine = null;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      mine = `${holder} ${tsSec(Date.now())}\n`;
      try {
        fs.writeSync(fd, mine);
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw new Fail(`${lockPath}: cannot create the lock: ${err.message}`);
    }
    const lock = readLockFn(lockPath);
    if (lock === null) continue; // removed between our create and read: try again now
    const info = lockInfo(lock);
    if (Date.now() - info.bornMs > LOCK_ABANDONED_MS) {
      // Abandoned. Remove it only if it is unchanged on a re-read, then retry the create.
      const again = readLockFn(lockPath);
      if (again !== null && again.content === lock.content && again.mtime === lock.mtime) {
        try {
          fs.unlinkSync(lockPath);
        } catch (err) {
          if (err.code !== 'ENOENT') throw new Fail(`${lockPath}: cannot remove the abandoned lock: ${err.message}`);
        }
      }
      if (Date.now() - start < LOCK_WAIT_MS) continue;
    }
    if (Date.now() - start + LOCK_RETRY_MS > LOCK_WAIT_MS) {
      const who = info.malformed ? `malformed content ${JSON.stringify(lock.content)}` : `held by ${info.holder} since ${info.stamp}`;
      throw new Fail(`${lockPath}: lock busy after retry (${who}); try again shortly`);
    }
    sleep(LOCK_RETRY_MS);
  }
  try {
    return fn();
  } finally {
    const now = readLock(lockPath);
    if (now !== null && now.content === mine) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // already gone
      }
    }
  }
}

// Main checkout only (tickets.md, Location): refuse writes inside a linked worktree,
// whose .git is a file rather than a folder.
function assertMainCheckout(dir) {
  let cur = path.resolve(dir);
  for (;;) {
    const g = path.join(cur, '.git');
    let st = null;
    try {
      st = fs.statSync(g);
    } catch {
      // keep walking up
    }
    if (st) {
      if (st.isFile()) {
        throw new Fail(`${dir}: this tickets folder is inside a linked git worktree (${cur}); plain-files tickets are written only in the main checkout, so pass --dir <main checkout>/work/tickets`);
      }
      return;
    }
    const up = path.dirname(cur);
    if (up === cur) return;
    cur = up;
  }
}

function checkHolder(value, flag) {
  if (typeof value !== 'string' || value === '') throw usage(`${flag} is required`);
  if (!HOLDER_RE.test(value)) throw usage(`${flag} "${value}" must match ${HOLDER_RE} (a ticket branch, coordinator or owner)`);
  return value;
}

// One locked write: re-read the ticket, let fn return { changes, milestone, result }.
function lockedUpdate(dir, id, actor, fn) {
  assertMainCheckout(dir);
  const file = ticketPath(dir, id);
  if (!fs.existsSync(file)) throw new Fail(`${file}: ticket not found`);
  return withLock(dir, id, actor, () => {
    const t = readTicketFile(file);
    const now = Date.now();
    const { changes = {}, milestone = null, summary = [], result } = fn(t, now);
    let text = editFrontmatter(t.text, changes);
    if (milestone) text = appendMilestone(text, milestone, summary);
    const after = parseTicketText(file, text); // never write a ticket we can't read back
    writeAtomic(file, text);
    return { ticket: after, result, milestone };
  });
}

// ---------------------------------------------------------------------------
// Commands

function leaseFields(now) {
  return { heartbeat_at: tsSec(now), lease_until: tsSec(now + LEASE_MS) };
}

function cmdFindReady(dir, opts) {
  const all = readAll(dir);
  if (opts.parent !== undefined && !all.has(opts.parent)) throw new Fail(`${ticketPath(dir, opts.parent)}: parent ticket not found`);
  const candidates = [...all.values()]
    .filter((t) => !isParent(t) && t.data.state === 'approved')
    .filter((t) => opts.parent === undefined || t.data.parent === opts.parent)
    .sort(byOrder);
  const ready = [];
  const droppedBlockers = [];
  for (const t of candidates) {
    const { waiting, dropped } = blockerStatus(t, all);
    if (dropped.length) droppedBlockers.push({ id: t.data.id, dropped });
    else if (!waiting.length) ready.push(t);
  }
  const moved = [];
  if (opts['block-dropped']) {
    const actor = checkHolder(opts.actor, '--actor');
    for (const d of droppedBlockers) {
      lockedUpdate(dir, d.id, actor, (t, now) => {
        if (t.data.state !== 'approved') return { result: null };
        return {
          changes: { state: 'blocked', blocked_reason: DROPPED_REASON },
          milestone: milestoneLine(now, 'blocked', `${DROPPED_REASON} (${d.dropped.join(', ')})`, actor),
        };
      });
      moved.push(d.id);
    }
  } else if (opts.actor !== undefined) {
    throw usage('--actor with find-ready needs --block-dropped');
  }
  const json = {
    ready: ready.map((t) => ({
      id: t.data.id, title: t.data.title, wave: t.data.wave, owns: t.data.owns,
      surface: has(t.data, 'surface') ? t.data.surface : null,
    })),
    dropped_blockers: droppedBlockers,
    moved_to_blocked: moved,
  };
  const lines = [`${ready.length} ready${ready.length ? `: ${ready.map((t) => t.data.id).join(', ')}` : ''}`];
  for (const d of droppedBlockers) {
    lines.push(`${d.id}: blocker ${d.dropped.join(', ')} dropped; ${moved.includes(d.id) ? 'moved to blocked' : 'needs blocked ("blocker dropped, needs replanning"), run with --block-dropped'}`);
  }
  return { json, human: lines.join('\n') };
}

function cmdGet(dir, id) {
  const t = readTicketFile(ticketPath(dir, id));
  const ms = milestones(t.body);
  return {
    json: { file: t.file, frontmatter: t.data, body: t.body, milestones: ms },
    human: `${t.data.id} [${t.data.state}] ${t.data.title} (wave ${t.data.wave}, ${ms.length} milestone(s))`,
  };
}

function cmdCreate(dir, opts) {
  assertMainCheckout(dir);
  // The actor is optional on create (verbs.md); recorded on the proposed line when given.
  const actor = opts.actor === undefined ? null : checkHolder(opts.actor, '--actor');
  const asParent = opts['parent-ticket'] === true;
  if (asParent && opts.parent !== undefined) throw usage('give --parent and --parent-ticket, not both: a parent ticket has no parent');
  if (!asParent && opts.parent === undefined) throw usage('create needs --parent <id> for a child, or --parent-ticket for a parent (a W2 brief field is missing)');
  for (const k of ['title', 'wave', 'size', 'risk', 'taste', 'body-file']) {
    if (opts[k] === undefined) throw usage(`create needs --${k} (a W2 brief field is missing)`);
  }
  if (!/^(?:0|[1-9][0-9]*)$/.test(opts.wave)) throw usage(`--wave must be an integer >= 0, got "${opts.wave}"`);
  if (!['true', 'false'].includes(opts.taste)) throw usage(`--taste must be true or false, got "${opts.taste}"`);
  if (opts.id !== undefined && opts.prefix !== undefined) throw usage('give --id or --prefix, not both');
  let briefText;
  try {
    briefText = fs.readFileSync(opts['body-file'], 'utf8');
  } catch (err) {
    throw new Fail(`${opts['body-file']}: cannot read the body file: ${err.message}`);
  }
  const heads = sectionHeadings(briefText);
  for (const h of ['Goal', 'Done when']) {
    if (!heads.includes(h)) throw new Fail(`${opts['body-file']}: a W2 brief field is missing: no "## ${h}" section`);
  }
  if (heads.includes('Milestone log')) throw new Fail(`${opts['body-file']}: leave out "## Milestone log"; create adds it`);
  // tickets.md, Body: a parent ticket has "## Children" (its waves and ids) instead of "## Scope".
  if (asParent && !heads.includes('Children')) throw new Fail(`${opts['body-file']}: a parent ticket needs a "## Children" section (its waves and child ids)`);
  const all = readAll(dir);
  let id = opts.id;
  if (id === undefined) {
    const prefix = opts.prefix ?? 'T';
    if (!/^[A-Za-z_-]*$/.test(prefix)) throw usage(`--prefix "${prefix}" must be letters, "_" or "-"`);
    let max = 0;
    for (const k of all.keys()) {
      const m = k.startsWith(prefix) ? /^[0-9]+$/.exec(k.slice(prefix.length)) : null;
      if (m) max = Math.max(max, Number(m[0]));
    }
    id = `${prefix}${max + 1}`;
  }
  const file = ticketPath(dir, id);
  const data = { id, title: opts.title, state: 'proposed', wave: Number(opts.wave) };
  if (!asParent) data.parent = opts.parent;
  Object.assign(data, {
    owns: opts.owns ?? [], blocked_by: opts['blocked-by'] ?? [], size: opts.size, risk: opts.risk,
    taste: opts.taste === 'true',
  });
  if (opts.surface !== undefined) data.surface = opts.surface;
  const fm = [];
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v)) {
      if (!v.length) fm.push(`${k}: []`);
      else fm.push(`${k}:`, ...v.map((x) => `  - ${emitScalar(x)}`));
    } else fm.push(`${k}: ${emitScalar(v)}`);
  }
  const brief = briefText.replace(/^\s*\n/, '').replace(/\s*$/, '');
  const text = `---\n${fm.join('\n')}\n---\n\n# ${id}: ${opts.title}\n\n${brief}\n\n## Milestone log\n- ${milestoneLine(Date.now(), 'proposed', '', actor)}\n`;
  const t = parseTicketText(file, text);
  for (const b of t.data.blocked_by) {
    if (!all.has(b)) throw new Fail(`${file}: blocked_by names "${b}", which has no ticket file in ${dir}`);
  }
  if (!asParent && !all.has(t.data.parent)) throw new Fail(`${file}: parent "${t.data.parent}" has no ticket file in ${dir}`);
  try {
    fs.writeFileSync(file, text, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') throw new Fail(`${file}: a ticket with id "${id}" already exists`);
    throw new Fail(`${file}: cannot write: ${err.message}`);
  }
  return { json: { id, file, state: 'proposed' }, human: `created ${id} (proposed): ${file}` };
}

function cmdClaim(dir, id, opts) {
  const holder = checkHolder(opts.holder, '--holder');
  const file = ticketPath(dir, id);
  const out = lockedUpdate(dir, id, holder, (t, now) => {
    const d = t.data;
    if (isParent(t)) throw new Fail(`${file}: ${id} is a parent ticket, which is never claimed`);
    const lease = leaseFields(now);
    if (d.state === 'approved') {
      const all = readAll(dir);
      const { waiting, dropped } = blockerStatus(t, all);
      if (dropped.length) throw new Fail(`${file}: not ready: blocker ${dropped.join(', ')} dropped (the coordinator moves ${id} to blocked)`);
      if (waiting.length) throw new Fail(`${file}: not ready: waiting for ${waiting.map((w) => `${w.id} (${w.why})`).join(', ')}`);
      return {
        changes: { state: 'in progress', claimed_by: holder, claimed_at: tsSec(now), ...lease },
        milestone: milestoneLine(now, 'claimed', holder),
        result: 'claimed',
      };
    }
    if (d.state !== 'in progress') throw new Fail(`${file}: not claimable in state "${d.state}" (only a ready ticket or an in progress ticket with an expired lease)`);
    const expired = !hasClaim(t) || now > parseTs(d.lease_until);
    if (hasClaim(t) && d.claimed_by === holder && !expired) {
      return { changes: lease, result: 'renewed' };
    }
    if (!expired) throw new Fail(`${file}: live claim held by ${d.claimed_by} until ${d.lease_until}`);
    const prev = hasClaim(t) ? `takeover from ${d.claimed_by}, lease expired ${d.lease_until}` : 'takeover, no previous claim';
    return {
      changes: { claimed_by: holder, claimed_at: tsSec(now), ...lease },
      milestone: milestoneLine(now, 'claimed', `${holder}, ${prev}`),
      result: 'takeover',
    };
  });
  // Re-read after the write (tickets.md, Claiming 6).
  const check = readTicketFile(file);
  if (check.data.claimed_by !== holder) throw new Fail(`${file}: claim lost: claimed_by is ${check.data.claimed_by} after writing`);
  const d = check.data;
  return {
    json: { id, result: out.result, holder: d.claimed_by, claimed_at: d.claimed_at, lease_until: d.lease_until },
    human: `${id} ${out.result} by ${holder}, lease until ${d.lease_until}`,
  };
}

function cmdHeartbeat(dir, id, opts) {
  const holder = checkHolder(opts.holder, '--holder');
  const file = ticketPath(dir, id);
  const out = lockedUpdate(dir, id, holder, (t, now) => {
    if (!hasClaim(t) || t.data.claimed_by !== holder) {
      throw new Fail(`${file}: ${holder} is not the current claimant (claimed_by: ${hasClaim(t) ? t.data.claimed_by : 'none'}); the claim is lost, stop`);
    }
    if (t.data.state !== 'in progress') throw new Fail(`${file}: heartbeat needs state "in progress", the ticket is "${t.data.state}"`);
    return { changes: leaseFields(now) };
  });
  const d = out.ticket.data;
  return { json: { id, holder, heartbeat_at: d.heartbeat_at, lease_until: d.lease_until }, human: `${id} lease until ${d.lease_until}` };
}

function allowedTargets(t) {
  const table = isParent(t) ? PARENT_MOVES : CHILD_MOVES;
  const list = [...(table[t.data.state] ?? [])];
  if (t.data.state !== 'merged' && t.data.state !== 'dropped') list.push('dropped');
  return list;
}

// The change set for a state transition; shared by set-state, close and release.
function transition(t, to, actor, reason, now) {
  const file = t.file;
  const from = t.data.state;
  if (!STATES.includes(to)) throw new Fail(`${file}: unknown state "${to}" (allowed: ${STATES.join(', ')})`);
  const allowed = allowedTargets(t);
  if (!allowed.includes(to)) {
    const hint = !isParent(t) && from === 'approved' && to === 'in progress' ? '; use claim' : '';
    throw new Fail(`${file}: transition "${from}" -> "${to}" is not allowed for a ${isParent(t) ? 'parent' : 'child'} ticket (allowed from "${from}": ${allowed.join(', ') || 'none'})${hint}`);
  }
  if (to === 'blocked' && !reason) throw new Fail(`${file}: set-state blocked needs --reason`);
  if (reason !== undefined && /[\r\n]/.test(reason)) throw new Fail(`${file}: --reason must be one line`);
  const changes = { state: to };
  if (to === 'blocked') changes.blocked_reason = reason;
  if (from === 'blocked') changes.blocked_reason = undefined;
  if (CLEARS_CLAIM_TO.includes(to)) {
    // tickets.md, Claiming 9: approved, merged, taste pending and dropped never keep a claim.
    for (const k of CLAIM_KEYS) changes[k] = undefined;
  }
  if (to === 'in progress' && !isParent(t)) {
    // Back to work (from paused, blocked or verifying): a fresh lease, so it is not stale on arrival.
    // No claim to resume: refused rather than half-filled (claim fields are all or none).
    if (!hasClaim(t)) throw new Fail(`${file}: "${from}" -> "in progress" needs an existing claim to resume; this ticket has none, so move it to approved and claim it`);
    Object.assign(changes, leaseFields(now));
  }
  const milestone = from === 'paused' && to === 'in progress' ? 'resumed' : to;
  return { changes, milestone: milestoneLine(now, milestone, reason, actor) };
}

function cmdSetState(dir, id, to, opts, verb = 'set-state') {
  const actor = checkHolder(opts.actor, '--actor');
  if (to === undefined) throw usage(`${verb} needs a state`);
  let from;
  const out = lockedUpdate(dir, id, actor, (t, now) => {
    from = t.data.state;
    return transition(t, to, actor, opts.reason, now);
  });
  return { json: { id, from, state: to, milestone: out.milestone }, human: `${id}: ${from} -> ${to}` };
}

function cmdLog(dir, id, milestone, detail, opts) {
  const actor = checkHolder(opts.actor, '--actor');
  if (milestone === undefined) throw usage('log needs a milestone');
  const out = lockedUpdate(dir, id, actor, (t, now) => {
    const line = milestoneLine(now, milestone, detail, actor);
    const renew = hasClaim(t) && t.data.claimed_by === actor && t.data.state === 'in progress';
    return { changes: renew ? leaseFields(now) : {}, milestone: line, result: renew };
  });
  return { json: { id, line: `- ${out.milestone}`, lease_renewed: out.result }, human: `${id}: - ${out.milestone}` };
}

// tickets.md, Milestone log ("Attach evidence"); evidence.md for verdict.md and the summary.
// The validator runs before the lock is taken, so the locked part stays well under a second.
function cmdAttachEvidence(dir, id, verdict, opts, validator = VALIDATOR) {
  const actor = checkHolder(opts.actor, '--actor');
  if (!['pass', 'fail'].includes(verdict)) throw usage(`attach-evidence: verdict must be pass or fail, got "${verdict}"`);
  for (const k of ['verdict-file', 'bundle']) {
    if (typeof opts[k] !== 'string' || opts[k] === '') throw usage(`attach-evidence: --${k} is required`);
  }
  const file = ticketPath(dir, id);
  const verdictFile = path.resolve(opts['verdict-file']);
  if (!fs.existsSync(validator)) {
    throw new Fail(`validator missing: ${validator} not found, so ${verdictFile} cannot be validated; attach evidence only once scripts/evidence.mjs is on this branch`);
  }
  const v = spawnSync(process.execPath, [validator, 'validate', verdictFile], { encoding: 'utf8' });
  if (v.error) throw new Fail(`${validator}: cannot run the validator: ${v.error.message}`);
  if (v.status !== 0) {
    const out = `${v.stdout}${v.stderr}`.trim();
    if (v.status === 1) throw new Fail(`${verdictFile}: verdict.md is not valid:\n${out}`);
    throw new Fail(`${validator}: validator failed with exit ${v.status}:\n${out}`);
  }
  // The summary is what the validator prints (evidence.md, Summary).
  const summary = v.stdout.replace(/\r/g, '').replace(/\n+$/, '').split('\n');
  if (summary.length > SUMMARY_MAX_LINES) throw new Fail(`${verdictFile}: summary has ${summary.length} lines; at most ${SUMMARY_MAX_LINES}`);
  if (summary.some((l) => l.trim() === '')) throw new Fail(`${verdictFile}: the validator printed an empty summary line`);
  let fm;
  try {
    fm = parseFrontmatter(fs.readFileSync(verdictFile, 'utf8')).data;
  } catch (err) {
    throw new Fail(`${verdictFile}: cannot read the verdict frontmatter: ${err.message}`);
  }
  if (fm.ticket !== id) throw new Fail(`${verdictFile}: verdict.md names ticket "${fm.ticket}", not "${id}"`);
  if (fm.verdict !== verdict) throw new Fail(`${verdictFile}: verdict "${verdict}" does not match verdict.md (${fm.verdict})`);
  if (typeof fm.commit !== 'string' || !SHA_RE.test(fm.commit)) throw new Fail(`${verdictFile}: commit must be a full 40-character SHA`);
  if (!Number.isInteger(fm.round)) throw new Fail(`${verdictFile}: round must be an integer`);
  if (!summary[0].startsWith(`${id} ${verdict} `)) throw new Fail(`${verdictFile}: the summary's first line does not start with "${id} ${verdict}"`);
  // The pointer is relative to the run folder (run-folder.md): evidence/<id>/<full sha>/.
  const pointer = opts.bundle.endsWith('/') ? opts.bundle : `${opts.bundle}/`;
  const expected = `evidence/${id}/${fm.commit}/`;
  if (pointer !== expected) throw new Fail(`${file}: bundle pointer "${opts.bundle}" must be "${expected}", relative to the run folder`);
  if (!verdictFile.split(path.sep).join('/').endsWith(`/${expected}verdict.md`)) {
    throw new Fail(`${verdictFile}: the verdict file is not inside the bundle ${expected}`);
  }
  lockedUpdate(dir, id, actor, (t, now) => {
    if (isParent(t)) throw new Fail(`${file}: ${id} is a parent ticket; evidence goes on its children`);
    if (t.data.state !== 'verifying') throw new Fail(`${file}: attach-evidence needs state "verifying", the ticket is "${t.data.state}"`);
    return { milestone: milestoneLine(now, 'verdict', `${verdict}, round ${fm.round}; bundle ${pointer}`, actor), summary };
  });
  return { json: { id, verdict, pointer, summary_lines: summary.length }, human: `${id}: verdict ${verdict} attached, bundle ${pointer}` };
}

function cmdLinkPr(dir, id, link, opts) {
  const actor = checkHolder(opts.actor, '--actor');
  if (!link) throw usage('link-pr needs a PR URL or branch');
  if (/\s/.test(link)) throw usage(`PR link "${link}" must not contain whitespace`);
  lockedUpdate(dir, id, actor, (t, now) => ({ changes: { pr: link }, milestone: milestoneLine(now, 'pr', link, actor) }));
  return { json: { id, pr: link }, human: `${id}: pr ${link}` };
}

function cmdStale(dir, opts) {
  const at = opts.at === undefined ? Date.now() : parseTs(opts.at);
  if (at === null) throw usage(`--at must be a UTC timestamp like 2026-11-10T09:05Z, got "${opts.at}"`);
  const all = readAll(dir);
  const inProgress = [...all.values()].filter((t) => !isParent(t) && t.data.state === 'in progress').sort(byOrder);
  const stale = inProgress
    .filter((t) => hasClaim(t) && at > parseTs(t.data.lease_until))
    .map((t) => ({ id: t.data.id, holder: t.data.claimed_by, heartbeat_at: t.data.heartbeat_at, lease_until: t.data.lease_until }));
  // in progress with no claim fields at all (set by hand, not through claim): no lease to judge.
  const noClaim = inProgress.filter((t) => !hasClaim(t)).map((t) => t.data.id);
  const lines = [`${stale.length} with an expired lease at ${tsSec(at)}`,
    ...stale.map((s) => `${s.id}: ${s.holder}, last heartbeat ${s.heartbeat_at}, lease until ${s.lease_until}`)];
  if (noClaim.length) lines.push(`in progress with no claim (not judged): ${noClaim.join(', ')}`);
  return { json: { at: tsSec(at), stale, no_claim: noClaim }, human: lines.join('\n') };
}

// ---------------------------------------------------------------------------
// CLI

function run(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        dir: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
        holder: { type: 'string' }, actor: { type: 'string' }, reason: { type: 'string' },
        parent: { type: 'string' }, 'block-dropped': { type: 'boolean' }, at: { type: 'string' },
        id: { type: 'string' }, prefix: { type: 'string' }, title: { type: 'string' }, wave: { type: 'string' },
        owns: { type: 'string', multiple: true }, 'blocked-by': { type: 'string', multiple: true },
        size: { type: 'string' }, risk: { type: 'string' }, taste: { type: 'string' },
        surface: { type: 'string' }, 'body-file': { type: 'string' }, 'parent-ticket': { type: 'boolean' },
        'verdict-file': { type: 'string' }, bundle: { type: 'string' },
      },
    });
  } catch (err) {
    throw usage(err.message);
  }
  const { values: o, positionals: p } = parsed;
  if (o.help) return { help: true };
  const dir = path.resolve(o.dir ?? 'work/tickets');
  const [cmd, a, b, c, ...extra] = p;
  const arity = (n) => {
    if (p.length - 1 > n) throw usage(`${cmd}: unexpected argument "${p[n + 1]}"`);
  };
  const need = (v, what) => {
    if (v === undefined) throw usage(`${cmd} needs ${what}`);
    return v;
  };
  if (extra.length) throw usage(`unexpected argument "${extra[0]}"`);
  switch (cmd) {
    case 'find-ready': arity(0); return cmdFindReady(dir, o);
    case 'get': arity(1); return cmdGet(dir, need(a, 'a ticket id'));
    case 'create': arity(0); return cmdCreate(dir, o);
    case 'claim': arity(1); return cmdClaim(dir, need(a, 'a ticket id'), o);
    case 'heartbeat': arity(1); return cmdHeartbeat(dir, need(a, 'a ticket id'), o);
    case 'set-state': arity(2); return cmdSetState(dir, need(a, 'a ticket id'), need(b, 'a state'), o);
    case 'log': arity(3); return cmdLog(dir, need(a, 'a ticket id'), need(b, 'a milestone'), c, o);
    case 'attach-evidence': arity(2); return cmdAttachEvidence(dir, need(a, 'a ticket id'), need(b, 'a verdict (pass or fail)'), o);
    case 'link-pr': arity(2); return cmdLinkPr(dir, need(a, 'a ticket id'), need(b, 'a PR URL or branch'), o);
    case 'close': {
      arity(2);
      const outcome = need(b, 'an outcome (merged or dropped)');
      if (!['merged', 'dropped'].includes(outcome)) throw usage(`close outcome must be merged or dropped, got "${outcome}"`);
      return cmdSetState(dir, need(a, 'a ticket id'), outcome, o, 'close');
    }
    case 'release': {
      arity(1);
      const id = need(a, 'a ticket id');
      const file = ticketPath(dir, id);
      const t = readTicketFile(file);
      if (t.data.state !== 'in progress' || isParent(t)) throw new Fail(`${file}: release needs a child ticket in state "in progress", it is "${t.data.state}"`);
      return cmdSetState(dir, id, 'approved', { ...o, reason: o.reason ?? 'claim released' }, 'release');
    }
    case 'stale': arity(0); return cmdStale(dir, o);
    case undefined: throw usage('missing command');
    default: throw usage(`unknown command "${cmd}"`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  try {
    const out = run(argv);
    if (out.help) {
      process.stdout.write(`${USAGE}\n`);
      return 0;
    }
    process.stdout.write(json ? `${JSON.stringify({ ok: true, ...out.json }, null, 2)}\n` : `${out.human}\n`);
    return 0;
  } catch (err) {
    const code = err instanceof Fail ? err.code : 1;
    const message = err instanceof Fail ? err.message : `unexpected error: ${err.stack ?? err}`;
    process.stderr.write(`tickets-plain: ${message}\n`);
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: message.split('\n')[0] })}\n`);
    return code;
  }
}

// Run as a command; importing the module (tests) only loads the functions.
const invoked = process.argv[1] ? fs.realpathSync(process.argv[1]) : '';
if (invoked === fs.realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main();
