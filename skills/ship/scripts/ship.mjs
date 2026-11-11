#!/usr/bin/env node
// /ax:ship's deterministic parts: the accepted input grammar (W9), the Ship gates read
// from the tickets (W8), and the CHANGELOG entry for the version (P1).
//
// Command line:
//   node ship.mjs args
//       Reads the command's argument text on stdin. Exit 0 and "args: ok" when it is
//       empty; otherwise one usage line on stderr and exit 2. Nothing else is read.
//   node ship.mjs gates (--tickets <folder> | --from <file|->) [--since <timestamp>]
//       Exit 0 "gates: clear", 1 "gates: blocked" (with one line per blocker), 2 bad
//       usage or input. Also lists the tickets merged since <timestamp> (the last tag).
//   node ship.mjs changelog --file <CHANGELOG.md> [--tags <file>]
//       The newest released entry and its tag. Exit 0 "version: X tag: vX", 1 when there
//       is no released entry or it is already tagged (the tag names, one per line, in
//       <file>), 2 bad usage or input.
//
// Accepted argument grammar (the whole text on stdin): empty. One trailing newline and
// spaces around the text are ignored; anything else is an argument and is refused.
//
// Gates (W8; decision 2026-11-11 "Precedence": follow-ups that block Ship merge first).
// No free text is matched: a follow-up is a child ticket like any other, so it blocks by
// its state alone, whatever its wording.
//   1. Ship takes no argument, so it covers every parent ticket (a ticket with no
//      `parent`). A parent's children are the ids in its "## Children" section plus every
//      ticket whose `parent` names it. Any child in a state other than "merged" or
//      "dropped" blocks. A parent whose children are all merged or dropped is done.
//   2. Unknown is never read as done. These block, each naming its ticket (and line):
//      a child listed in "## Children" with no readable ticket; a ticket file that does
//      not parse or has an invalid id, state or parent; a ticket with neither `parent`
//      nor "## Children"; a second "## Children" heading; any "## Children" line outside
//      the grammar below; a range that can't be expanded; a parent with no children; no
//      tickets or no child tickets at all.
//   3. taste pending: every ticket in "taste pending" is reported on its own line and
//      blocks until the owner clears it (moves it to "merged").
//
// "## Children" accepted grammar (one heading per parent; its lines run to the next
// "## " heading). Every line is blank or one of:
//   wave-line = wave ( " " wave )*          wave  = "Wave " N ": " list "."
//                                            (the last wave's "." may be left out)
//   list-line = list [ "." ]                list  = entry ( ", " entry )*
//   entry     = ID | ID "–" ID         (a range, en dash U+2013, no spaces)
//   ID        = [A-Za-z0-9_-]+ (the ticket id pattern of tickets.md); N = 0 | [1-9][0-9]*
// A range's ends are one prefix plus digits (`T10–T25`, `ACME-1–ACME-4`), the
// same prefix, start <= end, at most 500 ids; equal-width numbers keep their zero padding.
// Example (the v1 parent): "Wave 0: T00, T01. Wave 1: T10–T25. Wave 3: T40, T41."
// Anything else (an em dash, "C10 to C12", prose, bullets, trailing spaces) blocks.
//
// Changelog: Keep a Changelog headings. A released entry is "## [X]" or "## X" (an
// optional " - date" after it) where X matches SEMVER_RE; "## [Unreleased]" is skipped.
// The newest is the first one in the file. It must have at least one non-blank line
// before the next "## " heading. Its tag is "v" + X.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseFrontmatter } from '../../../scripts/lib/frontmatter.mjs';

export const USAGE = 'usage: /ax:ship (no arguments; it ships the integration branch to production, asking before every step)';
export const ID_RE = /^[A-Za-z0-9_-]+$/;
export const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const STATES = ['proposed', 'approved', 'in progress', 'verifying', 'merged', 'taste pending', 'blocked', 'paused', 'dropped'];
const MILESTONE_RE = /^- (\S+) ([a-z][a-z ]*?)(?::|$| \(by )/;
const CHILDREN_HEADING_RE = /^## Children\s*$/;
const ENTRY = '[A-Za-z0-9_-]+(?:\u2013[A-Za-z0-9_-]+)?';
const LIST = `${ENTRY}(?:, ${ENTRY})*`;
const WAVE = `Wave (?:0|[1-9][0-9]*): ${LIST}`;
export const WAVE_LINE_RE = new RegExp(`^${WAVE}(?:\\. ${WAVE})*\\.?$`);
export const LIST_LINE_RE = new RegExp(`^${LIST}\\.?$`);
const RANGE_END_RE = /^(.*?)([0-9]+)$/;

export class InputError extends Error {}
class UsageError extends Error {}

/** A rejected value as the one-line message shows it: printable ASCII only, at most 60 characters. */
export function shown(v) {
  const safe = [...String(v)].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join('');
  return safe.length > 60 ? `${safe.slice(0, 57)}...` : safe;
}

/** Checks the argument text. Returns { ok: true } when empty, else { reason }. */
export function checkArgs(text) {
  if (typeof text !== 'string') return { reason: 'no argument text' };
  const t = text.replace(/\n$/, '').replace(/^ +| +$/g, '');
  if (t === '') return { ok: true };
  return { reason: `it takes no arguments, got "${shown(t)}"` };
}

/** Splits a ticket body into its "## Children" text (null when absent) and milestone lines with line numbers. */
function splitBody(body, bodyLine) {
  const lines = body.split(/\r?\n/);
  const section = (name) => {
    const at = lines.findIndex((l) => new RegExp(`^## ${name}\\s*$`).test(l));
    if (at === -1) return null;
    const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
    return { at, text: lines.slice(at + 1, end === -1 ? lines.length : end).join('\n') };
  };
  const ch = section('Children');
  const ml = section('Milestone log');
  const milestones = ml === null ? [] : ml.text.split('\n').map((text, i) => ({ text, line: bodyLine + ml.at + 1 + i })).filter((m) => m.text.startsWith('- '));
  const childrenHeadings = lines.map((l, i) => (CHILDREN_HEADING_RE.test(l) ? bodyLine + i : null)).filter((n) => n !== null);
  return { childrenText: ch === null ? null : ch.text, childrenLine: ch === null ? null : bodyLine + ch.at + 1, childrenHeadings, milestones };
}

/** Why a raw ticket can't be used, or null. */
function problem(t) {
  if (typeof t.id !== 'string' || !ID_RE.test(t.id)) return '"id" is not a ticket id';
  if (!STATES.includes(t.state)) return `"state" is not one of ${STATES.join(', ')}`;
  if (Object.hasOwn(t, 'parent') && t.parent !== null && (typeof t.parent !== 'string' || !ID_RE.test(t.parent))) return '"parent" is not a ticket id';
  return null;
}

function ticket(raw, body, bodyLine, where) {
  return { id: raw.id, state: raw.state, parent: raw.parent ?? null, ...splitBody(body, bodyLine), where };
}

/**
 * Reads a plain-files tickets folder. Returns { tickets, unreadable }: a file that does
 * not parse, or whose id, state or parent is not valid, is unreadable (it blocks Ship).
 */
export function readFolder(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new InputError(`tickets folder "${dir}" does not exist`);
  const tickets = [];
  const unreadable = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
    const where = path.join(dir, f);
    let fm;
    try {
      fm = parseFrontmatter(fs.readFileSync(where, 'utf8'));
    } catch (e) {
      unreadable.push({ where, reason: e.message });
      continue;
    }
    const why = problem(fm.data) ?? (fm.data.id !== f.slice(0, -3) ? `id "${fm.data.id}" does not match the file name` : null);
    if (why) unreadable.push({ where, reason: why });
    else tickets.push(ticket(fm.data, fm.body, fm.bodyLine, where));
  }
  return { tickets, unreadable };
}

/** Reads tickets as JSON from a tracker adapter: [{ id, state, parent?, body }]. Same result as readFolder. */
export function readJson(text, where) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new InputError(`${where}: not valid JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw new InputError(`${where}: expected a JSON array of tickets`);
  const tickets = [];
  const unreadable = [];
  list.forEach((raw, i) => {
    const w = `${where}: item ${i}`;
    const why = raw === null || typeof raw !== 'object' ? 'not an object' : problem(raw) ?? (typeof raw.body !== 'string' ? '"body" is not the ticket text' : null);
    if (why) unreadable.push({ where: w, reason: why });
    else tickets.push(ticket(raw, raw.body, 1, `${where}: ${raw.id}`));
  });
  return { tickets, unreadable };
}

/** Expands one range "A–B" into its ids, or returns { reason }. */
function expandRange(from, to) {
  const x = RANGE_END_RE.exec(from);
  const y = RANGE_END_RE.exec(to);
  if (!x || !y) return { reason: `"${shown(`${from}–${to}`)}" is not a range: both ends must end in digits` };
  if (x[1] !== y[1]) return { reason: `"${shown(`${from}–${to}`)}" is not a range: the ends have different prefixes` };
  const a = Number(x[2]);
  const b = Number(y[2]);
  if (a > b) return { reason: `"${shown(`${from}–${to}`)}" is not a range: it runs backwards` };
  if (b - a > 500) return { reason: `"${shown(`${from}–${to}`)}" lists more than 500 ids` };
  const width = x[2].length === y[2].length ? x[2].length : 0;
  const ids = [];
  for (let n = a; n <= b; n++) ids.push(`${x[1]}${String(n).padStart(width, '0')}`);
  return { ids };
}

/**
 * The ids a "## Children" section lists, read with the accepted grammar in the header.
 * `firstLine` is the file line of the section's first line. Returns { ids, errors }, each
 * error naming its line; a line outside the grammar is an error, never skipped.
 */
export function childIds(text, firstLine = 1) {
  const ids = [];
  const errors = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (line === '') return;
    const at = `line ${firstLine + i}`;
    if (!WAVE_LINE_RE.test(line) && !LIST_LINE_RE.test(line)) {
      errors.push(`${at}: "${shown(line)}" is outside the accepted grammar (Wave N: id, id–id.)`);
      return;
    }
    const entries = line.replace(/(^|\. )Wave (?:0|[1-9][0-9]*): /g, (m, sep) => (sep ? ', ' : '')).replace(/\.$/, '').split(', ');
    for (const e of entries) {
      const [from, to] = e.split('\u2013');
      if (to === undefined) ids.push(from);
      else {
        const r = expandRange(from, to);
        if (r.reason) errors.push(`${at}: ${r.reason}`);
        else ids.push(...r.ids);
      }
    }
  });
  return { ids: [...new Set(ids)], errors };
}

/** Timestamp or date to milliseconds (UTC), or null. Accepts an offset (git's %cI). */
export function toMs(s) {
  if (typeof s !== 'string') return null;
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return Date.parse(`${s}T00:00:00Z`);
  const m = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2})(:[0-9]{2})?(Z|[+-][0-9]{2}:[0-9]{2})$/.exec(s);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}T${m[2]}${m[3] ?? ':00'}${m[4]}`);
  return Number.isNaN(ms) ? null : ms;
}

const DONE = new Set(['merged', 'dropped']);

function cmp(a, b) {
  return a.localeCompare(b, 'en', { numeric: true });
}

/**
 * The gate report for { tickets, unreadable }. sinceMs limits "shipping" (null = everything).
 * Every parent counts (Ship takes no argument): its children are the ids in its
 * "## Children" plus every ticket whose `parent` names it. A child in any state but
 * merged or dropped blocks; so does a listed child with no readable ticket, and any
 * unreadable ticket file. Taste pending is reported on its own line.
 */
export function gates({ tickets, unreadable = [] }, { sinceMs = null } = {}) {
  const byId = new Map();
  for (const t of tickets) {
    if (byId.has(t.id)) throw new InputError(`ticket id "${t.id}" appears twice`);
    byId.set(t.id, t);
  }
  const groups = new Map(); // parent id -> Set of child ids
  const add = (p, c) => {
    if (!groups.has(p)) groups.set(p, new Set());
    groups.get(p).add(c);
  };
  const problems = unreadable.map((u) => `unreadable ticket ${u.where}: ${u.reason}`);
  if (tickets.length === 0 && unreadable.length === 0) problems.push('no tickets found: nothing shows the work is done');
  for (const t of tickets) {
    if (t.parent !== null) {
      add(t.parent, t.id);
      continue;
    }
    if (!groups.has(t.id)) groups.set(t.id, new Set());
    if (t.childrenText === null) {
      // A parent brief always has "## Children" (tickets.md); without it this may be a
      // child that lost its `parent` key, so it is never read as a finished parent.
      problems.push(`${t.id} has no \`parent\` and no "## Children" section, so it is neither a valid child nor a valid parent`);
      continue;
    }
    if (t.childrenHeadings.length > 1) {
      problems.push(`${t.id} has ${t.childrenHeadings.length} "## Children" headings (lines ${t.childrenHeadings.join(', ')}); a parent has exactly one`);
    }
    const { ids, errors } = childIds(t.childrenText, t.childrenLine);
    for (const e of errors) problems.push(`${t.id} ## Children, ${e}`);
    for (const c of ids) add(t.id, c);
  }
  const taste = tickets.filter((t) => t.state === 'taste pending').map((t) => t.id).sort(cmp);
  const open = [];
  const done = [];
  for (const p of [...groups.keys()].sort(cmp)) {
    const mine = [];
    for (const c of [...groups.get(p)].sort(cmp)) {
      const t = byId.get(c);
      if (!t) mine.push(`${c} (listed in ${p}'s ## Children, no readable ticket)`);
      else if (!DONE.has(t.state)) mine.push(`${c} (${t.state})`);
    }
    if (groups.get(p).size === 0) problems.push(`${p} has no children: a parent with nothing listed is never read as done`);
    else if (mine.length) open.push({ parent: p, children: mine });
    else done.push(p);
  }
  if (tickets.length > 0 && [...groups.values()].every((g) => g.size === 0)) problems.push('no child tickets found: nothing shows the work is done');
  const shipping = [];
  for (const t of tickets) {
    const hit = t.milestones.find((m) => {
      const x = MILESTONE_RE.exec(m.text);
      if (!x || !['merged', 'taste pending'].includes(x[2])) return false;
      if (sinceMs === null) return true;
      const ms = toMs(x[1]);
      // A date-only line counts for its whole day; an unreadable time is listed, never hidden.
      const end = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(x[1]) ? ms + 86400000 - 1 : ms;
      return ms === null || end >= sinceMs;
    });
    if (hit) shipping.push(t.id);
  }
  shipping.sort(cmp);
  return { clear: taste.length === 0 && open.length === 0 && problems.length === 0, taste, open, done, problems, shipping };
}

export function formatGates(r) {
  const lines = [`gates: ${r.clear ? 'clear' : 'blocked'}`];
  lines.push(`taste pending: ${r.taste.length ? `${r.taste.join(', ')} (the owner reviews each before Ship)` : 'none'}`);
  if (!r.open.length) lines.push('open children: none');
  for (const o of r.open) lines.push(`open children of ${o.parent}: ${o.children.join(', ')}`);
  for (const p of r.problems) lines.push(`blocked: ${p}`);
  lines.push(`parents done: ${r.done.length ? r.done.join(', ') : 'none'}`);
  lines.push(`tickets merged since the last tag: ${r.shipping.length ? r.shipping.join(', ') : 'none'}`);
  return lines.join('\n');
}

/** The newest released CHANGELOG entry: { version, tag, line } or { reason }. */
export function changelog(text, tags = []) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^## +\[?([^\]\s]+)\]?(?: +- +.*)?\s*$/.exec(lines[i]);
    if (!m) continue;
    if (/^unreleased$/i.test(m[1])) continue;
    if (!SEMVER_RE.test(m[1])) return { reason: `line ${i + 1}: "${shown(m[1])}" is not a version X.Y.Z` };
    let j = i + 1;
    while (j < lines.length && !lines[j].startsWith('## ') && lines[j].trim() === '') j++;
    if (j >= lines.length || lines[j].startsWith('## ')) return { reason: `line ${i + 1}: the entry for ${m[1]} is empty` };
    const tag = `v${m[1]}`;
    if (tags.includes(tag)) return { reason: `the newest entry, ${m[1]} (line ${i + 1}), is already tagged ${tag}; add an entry for the new version on the integration branch` };
    return { version: m[1], tag, line: i + 1 };
  }
  return { reason: 'no released entry (only "Unreleased"); add "## [X.Y.Z] - <date>" with its changes on the integration branch' };
}

function parseOpts(argv, known) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!known.includes(a)) throw new UsageError(`unknown option "${shown(a)}"`);
    if (Object.hasOwn(o, a)) throw new UsageError(`${a} given twice`);
    if (argv[i + 1] === undefined) throw new UsageError(`${a} needs a value`);
    o[a] = argv[++i];
  }
  return o;
}

export function main(argv, { stdout = process.stdout, stderr = process.stderr, stdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'args') {
      if (rest.length !== 0) throw new UsageError('pass the argument text on stdin, not as arguments');
      const r = checkArgs(stdin());
      if (r.reason) {
        stderr.write(`ship: ${r.reason}. ${USAGE}\n`);
        return 2;
      }
      stdout.write('args: ok\n');
      return 0;
    }
    if (cmd === 'gates') {
      const o = parseOpts(rest, ['--tickets', '--from', '--since']);
      if (Object.hasOwn(o, '--tickets') === Object.hasOwn(o, '--from')) throw new UsageError('pass exactly one of --tickets or --from');
      let sinceMs = null;
      if (Object.hasOwn(o, '--since')) {
        sinceMs = toMs(o['--since']);
        if (sinceMs === null) throw new UsageError('--since must be a date or timestamp, for example 2026-11-10T09:05:00+01:00');
      }
      try {
        const read = Object.hasOwn(o, '--from')
          ? readJson(o['--from'] === '-' ? stdin() : fs.readFileSync(o['--from'], 'utf8'), o['--from'] === '-' ? 'stdin' : o['--from'])
          : readFolder(o['--tickets']);
        const r = gates(read, { sinceMs });
        stdout.write(`${formatGates(r)}\n`);
        return r.clear ? 0 : 1;
      } catch (e) {
        if (!(e instanceof InputError) && e.code !== 'ENOENT') throw e;
        stderr.write(`ship gates: ${e.message}\n`);
        return 2;
      }
    }
    if (cmd === 'changelog') {
      const o = parseOpts(rest, ['--file', '--tags']);
      if (!Object.hasOwn(o, '--file')) throw new UsageError('--file <CHANGELOG.md> is required');
      let text;
      let tags = [];
      try {
        text = fs.readFileSync(o['--file'], 'utf8');
        if (Object.hasOwn(o, '--tags')) tags = fs.readFileSync(o['--tags'], 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        stderr.write(`ship changelog: ${e.path} does not exist\n`);
        return 2;
      }
      const r = changelog(text, tags);
      if (r.reason) {
        stdout.write(`changelog: blocked: ${r.reason}\n`);
        return 1;
      }
      stdout.write(`version: ${r.version} tag: ${r.tag} (${o['--file']}:${r.line})\n`);
      return 0;
    }
    throw new UsageError(`unknown command "${shown(cmd ?? '')}"; use "args", "gates" or "changelog"`);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    stderr.write(`ship${cmd && ['args', 'gates', 'changelog'].includes(cmd) ? ` ${cmd}` : ''}: ${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
