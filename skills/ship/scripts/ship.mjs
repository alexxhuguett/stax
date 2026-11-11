#!/usr/bin/env node
// /ax:ship's deterministic parts: the accepted input grammar (W9), the Ship gates read
// from the tickets (W8), and the CHANGELOG entry for the version (P1).
//
// Command line:
//   node ship.mjs args ['<argument text>']
//       The command's argument text comes as at most one argv word (the skill quotes
//       it); stdin is never read. Exit 0 and "args: ok" when there is no word or it is
//       empty; otherwise one usage line on stderr and exit 2.
//   node ship.mjs gates (--tickets <folder> | --from <file|->) [--since <timestamp>]
//       Exit 0 "gates: clear", 1 "gates: blocked" (with one line per blocker), 2 bad
//       usage or input. Also lists the tickets merged since <timestamp> (the last tag).
//   node ship.mjs changelog --file <CHANGELOG.md> [--tags <file>]
//       The newest released entry and its tag. Exit 0 "version: X tag: vX", 1 when there
//       is no released entry or it is already tagged (the tag names, one per line, in
//       <file>), 2 bad usage or input.
//
// Accepted argument grammar (the one argv word): empty. One trailing newline and spaces
// around the text are ignored; anything else, or a second word, is refused.
//
// Gates (W8; decision 2026-11-11 "Precedence": follow-ups that block Ship merge first).
// Closed by construction: no free text is matched, and Ship is clear only when every
// descendant of every root is known and done. A follow-up is a ticket like any other,
// so it blocks by its state alone, whatever its wording.
//   1. Tree. A root is a ticket with no `parent` that no "## Children" lists. Edges run
//      from a ticket to each id in its "## Children" (any ticket that has the section,
//      parent or not) and from a `parent` to the ticket that names it, at any depth.
//      Every ticket reached through an edge is a descendant; each one must exist, be
//      readable and be "merged" or "dropped". Cycles are found with an iterative walk
//      (each ticket visited once) and block.
//   2. Folder. Every entry in the tickets folder is read. Any entry that is not a regular
//      file named exactly `<id>.md` (ID_RE, lower-case ".md") blocks and is named: other
//      extensions, `C2.MD`, lock files, folders, links. A file that does not parse or has
//      an invalid id, state or parent blocks. Line endings are LF or CRLF only: a file (or
//      a JSON body) with any other line terminator (a CR not followed by LF, U+2028,
//      U+2029, NEL, VT or FF) blocks and is named, since Markdown may end a line there.
//   3. Headings: an allow-list (owner rule, T53 round 1). Every heading-like line of a
//      ticket must be exactly one heading of the ticket contract (docs/contracts/
//      tickets.md, "Body"): the title "# <its id>" or "# <its id>: <ASCII title>" (only
//      as the first heading-like line, once), "## Goal",
//      "## Scope", "## Children", "## Done when", "## Owns", "## Blocked by",
//      "## Out of scope", "## References", "## Risk", "## Size", "## Milestone log".
//      Each appears at most once; a repeated one blocks. Only top-level lines can match:
//      a heading-like line inside a blockquote or list item (any depth) always blocks.
//      Any other heading-like line blocks and is named, so look-alike letters, invisible
//      characters, digits for letters and non-ASCII or control characters block by
//      construction; nothing is normalised or folded. Heading-like is:
//      - a line that starts with "#" after a prefix of whitespace (any Unicode space or
//        format character), ">", "\", list marks ("-", "*", "+", "1." or "1)");
//      - a line with an HTML heading tag, opening or closing ("<h1>" to "<h6>", any
//        case, spaces allowed), so a heading split over lines blocks at its tag;
//      - every line of the paragraph above a setext underline (a line of only "=" or
//        only "-" with optional spaces, also after ">" and list-mark prefixes): the walk
//        back stops only at a line that is empty or spaces and tabs once those prefixes
//        are dropped, so a line of Unicode spaces is part of the heading.
//      Exactly one "## Children" per ticket that has one, after "## Goal" and before
//      "## Done when" and "## Milestone log" (when those exist).
//   4. Unknown is never read as done. Also blocking: a `parent` naming no readable ticket;
//      a root with no "## Children" or with no children; no tickets at all; no
//      descendants at all; any "## Children" line outside the grammar below.
//   5. taste pending: every ticket in "taste pending" is reported on its own line and
//      blocks until the owner clears it (moves it to "merged").
//
// "## Children" accepted grammar (its lines run to the next "## " heading). Every line
// is blank or one of:
//   wave-line = wave ( " " wave )*          wave  = "Wave " N ": " list "."
//                                            (the last wave's "." may be left out)
//   list-line = list [ "." ]                list  = entry ( ", " entry )*
//   entry     = ID | ID "–" ID         (a range, en dash U+2013, no spaces)
//   ID        = [A-Za-z0-9_-]+ (the ticket id pattern of tickets.md); N = 0 | [1-9][0-9]*
// A range's two ends are the same prefix plus the same number of digits (1 to 15, so
// every number is exact), start <= end, at most 500 ids (`T10–T25`, `C08–C10`,
// `ACME-1–ACME-4`). Any other range blocks with a message (`C1–C010`, `C12–C10`).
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
const TICKET_FILE_RE = /^([A-Za-z0-9_-]+)\.md$/;
const MAX_DIGITS = 15;
const MAX_RANGE = 500;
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

// The heading lines of the ticket contract (docs/contracts/tickets.md, "Body"), besides the title.
export const ALLOWED_HEADINGS = ['## Goal', '## Scope', '## Children', '## Done when', '## Owns', '## Blocked by', '## Out of scope', '## References', '## Risk', '## Size', '## Milestone log'];
const ATX_LIKE_RE = /^(?:[\s\p{Z}\p{Cf}>\\*+-]|[0-9]{1,9}[.)])*#/u;
const HTML_HEADING_RE = /<\s*\/?\s*h[1-6]/i;
const UNDERLINE_RE = /^[\s\p{Z}\p{Cf}]*(?:=+|-+)[\s\p{Z}\p{Cf}]*$/u;
const BLANK_RE = /^[ \t]*$/;
// Line terminators other than LF and CRLF (CommonMark ends a line at a lone CR; Unicode at the others).
export const OTHER_EOL_RE = /\r(?!\n)|[\u2028\u2029\u0085\v\f]/;
const QUOTE_PREFIX_RE = /^[ \t]*>/;
const CONTAINER_PREFIX_RE = /^[ \t]*(?:>|[-*+](?=[ \t]|$)|[0-9]{1,9}[.)](?=[ \t]|$))/;

/** A line with every blockquote and list-mark prefix dropped, at any depth. */
function inner(line, re = CONTAINER_PREFIX_RE) {
  let l = line;
  for (let m = re.exec(l); m; m = re.exec(l)) l = l.slice(m[0].length);
  return l;
}

/** Whether a line sits in a blockquote or list item (it has a container prefix). */
function inContainer(line) {
  return CONTAINER_PREFIX_RE.test(line);
}

/** The indexes of the heading-like lines of `lines` (rule 3 in the header), in order. */
export function headingLines(lines) {
  const found = new Set();
  const content = lines.map((l) => inner(l));
  lines.forEach((l, i) => {
    if (ATX_LIKE_RE.test(l) || ATX_LIKE_RE.test(content[i]) || HTML_HEADING_RE.test(l)) found.add(i);
    if ([l, inner(l, QUOTE_PREFIX_RE), content[i]].some((x) => UNDERLINE_RE.test(x))) {
      for (let j = i - 1; j >= 0 && !BLANK_RE.test(lines[j]) && !BLANK_RE.test(content[j]); j--) found.add(j);
    }
  });
  return [...found].sort((a, b) => a - b);
}

/** Whether a line has the form of the ticket's title heading. */
function isTitle(line, id) {
  if (typeof id !== 'string') return false;
  return line === `# ${id}` || (line.startsWith(`# ${id}: `) && /^[\x20-\x7e]+$/.test(line));
}

/** Checks the argument text. Returns { ok: true } when empty, else { reason }. */
export function checkArgs(text) {
  if (typeof text !== 'string') return { reason: 'no argument text' };
  const t = text.replace(/\n$/, '').replace(/^ +| +$/g, '');
  if (t === '') return { ok: true };
  return { reason: `it takes no arguments, got "${shown(t)}"` };
}

/**
 * Splits a ticket body: its "## Children" text and file line (null when absent), the
 * heading problems (rule 3), and the milestone lines with line numbers.
 */
function splitBody(body, bodyLine, id) {
  const lines = body.split(/\r?\n/);
  const first = (re) => lines.findIndex((l) => re.test(l));
  const headingProblems = [];
  const exact = [];
  const seen = new Map(); // allowed heading -> first line index
  const heads = headingLines(lines);
  heads.forEach((i, n) => {
    const l = lines[i];
    const at = `line ${bodyLine + i}: heading "${shown(l)}"`;
    const not = `${at} is not exactly "## Children" or another heading of the ticket contract`;
    if (inContainer(l)) headingProblems.push(`${not}: it is inside a blockquote or list, and ticket headings are top-level lines`);
    else if (l === '## Children') exact.push(i);
    else if (isTitle(l, id)) {
      if (n !== 0) headingProblems.push(`${not}: the title "# ${id}" is only the first heading, once`);
    } else if (!ALLOWED_HEADINGS.includes(l)) headingProblems.push(not);
    else if (seen.has(l)) headingProblems.push(`${at} repeats line ${bodyLine + seen.get(l)}; each heading appears at most once`);
    else seen.set(l, i);
  });
  if (exact.length > 1) headingProblems.push(`has ${exact.length} "## Children" headings (lines ${exact.map((i) => bodyLine + i).join(', ')}); a ticket has at most one`);
  let childrenText = null;
  let childrenLine = null;
  if (exact.length >= 1) {
    const at = exact[0];
    const goal = first(/^## Goal\s*$/);
    const doneWhen = first(/^## Done when\s*$/);
    const log = first(/^## Milestone log\s*$/);
    if ((goal !== -1 && at < goal) || (doneWhen !== -1 && at > doneWhen) || (log !== -1 && at > log)) {
      headingProblems.push(`line ${bodyLine + at}: "## Children" is out of place (it goes after "## Goal" and before "## Done when" and "## Milestone log")`);
    }
    const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
    childrenText = lines.slice(at + 1, end === -1 ? lines.length : end).join('\n');
    childrenLine = bodyLine + at + 1;
  }
  const ml = first(/^## Milestone log\s*$/);
  const mlEnd = ml === -1 ? -1 : lines.findIndex((l, i) => i > ml && /^## /.test(l));
  const milestones = ml === -1 ? [] : lines.slice(ml + 1, mlEnd === -1 ? lines.length : mlEnd).map((text, i) => ({ text, line: bodyLine + ml + 1 + i })).filter((m) => m.text.startsWith('- '));
  return { childrenText, childrenLine, headingProblems, milestones };
}

/** Why a raw ticket can't be used, or null. */
function problem(t) {
  if (typeof t.id !== 'string' || !ID_RE.test(t.id)) return '"id" is not a ticket id';
  if (!STATES.includes(t.state)) return `"state" is not one of ${STATES.join(', ')}`;
  if (Object.hasOwn(t, 'parent') && t.parent !== null && (typeof t.parent !== 'string' || !ID_RE.test(t.parent))) return '"parent" is not a ticket id';
  return null;
}

function ticket(raw, body, bodyLine, where) {
  return { id: raw.id, state: raw.state, parent: raw.parent ?? null, ...splitBody(body, bodyLine, raw.id), where };
}

/**
 * Reads every entry of a plain-files tickets folder. Returns { tickets, unreadable }.
 * An entry that is not a regular file named exactly `<id>.md`, or a file that does not
 * parse or has an invalid id, state or parent, is unreadable (it blocks Ship).
 */
export function readFolder(dir) {
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new InputError(`tickets folder "${dir}" does not exist`);
    return { tickets: [], unreadable: [], blockers: [unlistable(dir, e)] };
  }
  if (!stat.isDirectory()) throw new InputError(`tickets folder "${dir}" does not exist`);
  const tickets = [];
  const unreadable = [];
  let listed;
  try {
    listed = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return { tickets: [], unreadable: [], blockers: [unlistable(dir, e)] };
  }
  const entries = listed.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const d of entries) {
    const where = path.join(dir, d.name);
    const m = TICKET_FILE_RE.exec(d.name);
    if (!m) {
      unreadable.push({ where, reason: /\.lock$/.test(d.name) ? 'a lock file: a ticket write is in progress or crashed; wait and run the gate again' : 'not a ticket file (exactly <id>.md, lower-case .md)' });
      continue;
    }
    if (!d.isFile()) {
      unreadable.push({ where, reason: 'not a regular file' });
      continue;
    }
    let fm;
    try {
      const text = fs.readFileSync(where, 'utf8');
      const eol = otherEol(text);
      if (eol) {
        unreadable.push({ where, reason: eol });
        continue;
      }
      fm = parseFrontmatter(text);
    } catch (e) {
      unreadable.push({ where, reason: e.message });
      continue;
    }
    const why = problem(fm.data) ?? (fm.data.id !== m[1] ? `id "${shown(fm.data.id)}" does not match the file name` : null);
    if (why) unreadable.push({ where, reason: why });
    else tickets.push(ticket(fm.data, fm.body, fm.bodyLine, where));
  }
  return { tickets, unreadable, blockers: [] };
}

/** Why a ticket text has a line terminator other than LF or CRLF, or null (rule 2). */
function otherEol(text) {
  const m = OTHER_EOL_RE.exec(text);
  if (!m) return null;
  const line = text.slice(0, m.index).split('\n').length;
  return `line ${line}: a line terminator other than LF or CRLF (\\u{${m[0].codePointAt(0).toString(16)}}); ticket files use LF line endings only`;
}

/** The blocker for a tickets folder that can't be listed: named, with the system's reason. */
function unlistable(dir, e) {
  return `tickets folder "${dir}" cannot be listed (${e.code ?? 'error'}): check that it exists and you may read it, then run the gate again`;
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
    const why = raw === null || typeof raw !== 'object' ? 'not an object' : problem(raw) ?? (typeof raw.body !== 'string' ? '"body" is not the ticket text' : otherEol(raw.body));
    if (why) unreadable.push({ where: w, reason: why });
    else tickets.push(ticket(raw, raw.body, 1, `${where}: ${raw.id}`));
  });
  return { tickets, unreadable };
}

/** Expands one range "A–B" into its ids, or returns { reason }. Never loops past 500 ids. */
export function expandRange(from, to) {
  const text = `"${shown(`${from}–${to}`)}"`;
  const x = RANGE_END_RE.exec(from);
  const y = RANGE_END_RE.exec(to);
  if (!x || !y) return { reason: `${text} is not a range: both ends must end in digits` };
  if (x[1] !== y[1]) return { reason: `${text} is not a range: the ends have different prefixes` };
  if (x[2].length !== y[2].length) return { reason: `${text} is not a range: the ends have different digit widths` };
  if (x[2].length > MAX_DIGITS) return { reason: `${text} is not a range: more than ${MAX_DIGITS} digits` };
  const a = Number(x[2]);
  const b = Number(y[2]);
  if (a > b) return { reason: `${text} is not a range: it runs backwards` };
  if (b - a + 1 > MAX_RANGE) return { reason: `${text} lists more than ${MAX_RANGE} ids` };
  const ids = [];
  for (let i = 0; i <= b - a; i++) ids.push(`${x[1]}${String(a + i).padStart(x[2].length, '0')}`);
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
      const [from, to] = e.split('–');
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

/** The first cycle in the edge map, as [a, b, ..., a], or null. Iterative, each node once. */
function findCycle(edges) {
  const color = new Map(); // undefined white, 1 grey (on the path), 2 black
  for (const start of [...edges.keys()].sort(cmp)) {
    if (color.has(start)) continue;
    const stack = [[start, [...(edges.get(start) ?? [])].sort(cmp), 0]];
    const pathIds = [start];
    color.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top[2] >= top[1].length) {
        color.set(top[0], 2);
        stack.pop();
        pathIds.pop();
        continue;
      }
      const next = top[1][top[2]++];
      const c = color.get(next);
      if (c === 1) return [...pathIds.slice(pathIds.indexOf(next)), next];
      if (c === 2) continue;
      color.set(next, 1);
      pathIds.push(next);
      stack.push([next, [...(edges.get(next) ?? [])].sort(cmp), 0]);
    }
  }
  return null;
}

/**
 * The gate report for { tickets, unreadable } (rules in the header). sinceMs limits
 * "shipping" (null = everything).
 */
export function gates({ tickets, unreadable = [], blockers = [] }, { sinceMs = null } = {}) {
  const byId = new Map();
  for (const t of tickets) {
    if (byId.has(t.id)) throw new InputError(`ticket id "${t.id}" appears twice`);
    byId.set(t.id, t);
  }
  const problems = [...blockers, ...unreadable.map((u) => `unreadable ticket ${u.where}: ${u.reason}`)];
  if (tickets.length === 0 && unreadable.length === 0 && blockers.length === 0) problems.push('no tickets found: nothing shows the work is done');
  const edges = new Map(); // ticket id -> Set of child ids
  const edge = (p, c) => {
    if (!edges.has(p)) edges.set(p, new Set());
    edges.get(p).add(c);
  };
  for (const t of tickets) {
    for (const h of t.headingProblems) problems.push(`${t.id} ${h}`);
    if (t.childrenText !== null) {
      const { ids, errors } = childIds(t.childrenText, t.childrenLine);
      for (const e of errors) problems.push(`${t.id} ## Children, ${e}`);
      for (const c of ids) edge(t.id, c);
    }
    if (t.parent !== null) {
      edge(t.parent, t.id);
      if (!byId.has(t.parent)) problems.push(`${t.id} names parent "${t.parent}", which has no readable ticket`);
    }
  }
  const descendants = new Set();
  for (const set of edges.values()) for (const c of set) descendants.add(c);
  const roots = tickets.filter((t) => t.parent === null && !descendants.has(t.id)).map((t) => t.id).sort(cmp);
  for (const r of roots) {
    const t = byId.get(r);
    if (t.childrenText === null) problems.push(`${r} has no \`parent\` and no "## Children" section, and no ticket lists it, so it is neither a valid child nor a valid parent`);
    else if (!edges.has(r) || edges.get(r).size === 0) problems.push(`${r} has no children: a parent with nothing listed is never read as done`);
  }
  if (tickets.length > 0 && descendants.size === 0) problems.push('no child tickets found: nothing shows the work is done');
  const cycle = findCycle(edges);
  if (cycle) problems.push(`cycle in the ticket tree: ${cycle.join(' -> ')}`);
  const isOpen = (c) => !byId.has(c) || !DONE.has(byId.get(c).state);
  const label = (p, c) => (byId.has(c) ? `${c} (${byId.get(c).state})` : `${c} (listed in ${p}'s ## Children, no readable ticket)`);
  const open = [];
  for (const p of [...edges.keys()].sort(cmp)) {
    const mine = [...edges.get(p)].sort(cmp).filter(isOpen).map((c) => label(p, c));
    if (mine.length) open.push({ parent: p, children: mine });
  }
  // A root is done when nothing it reaches, at any depth, is open (each ticket visited once).
  const done = [];
  for (const r of roots) {
    const seen = new Set([r]);
    const queue = [r];
    let ok = edges.has(r) && edges.get(r).size > 0;
    while (queue.length && ok) {
      for (const c of edges.get(queue.shift()) ?? []) {
        if (seen.has(c)) continue;
        seen.add(c);
        if (isOpen(c)) ok = false;
        queue.push(c);
      }
    }
    if (ok) done.push(r);
  }
  const taste = tickets.filter((t) => t.state === 'taste pending').map((t) => t.id).sort(cmp);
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
      // Never stdin: the text comes as one quoted argv word, so no heredoc marker can end it.
      const r = rest.length > 1 ? { reason: `it takes no arguments, got "${shown(rest.join(' '))}"` } : checkArgs(rest[0] ?? '');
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
