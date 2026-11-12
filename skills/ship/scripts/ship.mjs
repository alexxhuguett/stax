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
// Rules 1 to 4 and the "## Children" grammar are implemented once, in scripts/lib/tree.mjs,
// which /ax:status also uses (T54); that file's header is the reference, summarised here.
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
//        format character), ">", "\", list marks ("-", "*", "+", "1." or "1)") or a
//        GFM footnote label ("[^n]:"); a heading in a footnote always blocks;
//      - a line with an HTML heading tag, opening or closing ("<h1>" to "<h6>", any
//        case, spaces allowed), so a heading split over lines blocks at its tag;
//      - every line of the paragraph above a setext underline (a line of only "=" or
//        only "-" with optional spaces, also after ">" and list-mark prefixes): the walk
//        back stops only at a line that is empty or spaces and tabs, before or after
//        dropping ">" marks, so a line of Unicode spaces, or of list marks only ("1.",
//        "*"), is part of the heading.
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
import {
  ID_RE, STATES, WAVE_LINE_RE, LIST_LINE_RE, ALLOWED_HEADINGS, OTHER_EOL_RE, TreeInputError,
  shown, headingLines, expandRange, childIds, parseBody, ticketProblem, otherEol, readTicketsFolder,
  walkTree, descendantsOf, naturalCompare,
} from '../../../scripts/lib/tree.mjs';

// The tree rules (1 to 4) and the "## Children" grammar are shared with /ax:status.
export { ID_RE, STATES, WAVE_LINE_RE, LIST_LINE_RE, ALLOWED_HEADINGS, OTHER_EOL_RE, shown, headingLines, expandRange, childIds };
export { TreeInputError as InputError };

export const USAGE = 'usage: /ax:ship (no arguments; it ships the integration branch to production, asking before every step)';
export const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const MILESTONE_RE = /^- (\S+) ([a-z][a-z ]*?)(?::|$| \(by )/;

class UsageError extends Error {}

/** Checks the argument text. Returns { ok: true } when empty, else { reason }. */
export function checkArgs(text) {
  if (typeof text !== 'string') return { reason: 'no argument text' };
  const t = text.replace(/\n$/, '').replace(/^ +| +$/g, '');
  if (t === '') return { ok: true };
  return { reason: `it takes no arguments, got "${shown(t)}"` };
}

/** The milestone lines of a ticket body, with file line numbers. */
function milestonesOf(lines, bodyLine) {
  const ml = lines.findIndex((l) => /^## Milestone log\s*$/.test(l));
  if (ml === -1) return [];
  const mlEnd = lines.findIndex((l, i) => i > ml && /^## /.test(l));
  return lines.slice(ml + 1, mlEnd === -1 ? lines.length : mlEnd).map((text, i) => ({ text, line: bodyLine + ml + 1 + i })).filter((m) => m.text.startsWith('- '));
}

function ticket(raw, body, bodyLine, where) {
  const parsed = parseBody(body, bodyLine, raw.id);
  return { id: raw.id, state: raw.state, parent: raw.parent ?? null, parsed, milestones: milestonesOf(parsed.lines, bodyLine), where };
}

/**
 * Reads every entry of a plain-files tickets folder. Returns { tickets, unreadable, blockers }.
 * An entry that is not a regular file named exactly `<id>.md`, or a file that does not
 * parse or has an invalid id, state or parent, is unreadable (it blocks Ship).
 */
export function readFolder(dir) {
  const r = readTicketsFolder(dir);
  return { tickets: r.files.map((f) => ticket(f.data, f.body, f.bodyLine, f.where)), unreadable: r.unreadable, blockers: r.blockers };
}

/** Reads tickets as JSON from a tracker adapter: [{ id, state, parent?, body }]. Same result as readFolder. */
export function readJson(text, where) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new TreeInputError(`${where}: not valid JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw new TreeInputError(`${where}: expected a JSON array of tickets`);
  const tickets = [];
  const unreadable = [];
  list.forEach((raw, i) => {
    const w = `${where}: item ${i}`;
    const why = raw === null || typeof raw !== 'object' ? 'not an object' : ticketProblem(raw) ?? (typeof raw.body !== 'string' ? '"body" is not the ticket text' : otherEol(raw.body));
    if (why) unreadable.push({ where: w, reason: why });
    else tickets.push(ticket(raw, raw.body, 1, `${where}: ${raw.id}`));
  });
  return { tickets, unreadable };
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

/**
 * The gate report for { tickets, unreadable } (rules in the header). sinceMs limits
 * "shipping" (null = everything).
 */
export function gates({ tickets, unreadable = [], blockers = [] }, { sinceMs = null } = {}) {
  const byId = new Map();
  for (const t of tickets) {
    if (byId.has(t.id)) throw new TreeInputError(`ticket id "${t.id}" appears twice`);
    byId.set(t.id, t);
  }
  const problems = [...blockers, ...unreadable.map((u) => `unreadable ticket ${u.where}: ${u.reason}`)];
  if (tickets.length === 0 && unreadable.length === 0 && blockers.length === 0) problems.push('no tickets found: nothing shows the work is done');
  const tree = walkTree(tickets);
  const { edges, roots } = tree;
  problems.push(...tree.ticketProblems.map((p) => p.text), ...tree.rootProblems.map((p) => p.text));
  if (tickets.length > 0 && tree.descendants.size === 0) problems.push('no child tickets found: nothing shows the work is done');
  if (tree.cycle) problems.push(`cycle in the ticket tree: ${tree.cycle.join(' -> ')}`);
  const isOpen = (c) => !byId.has(c) || !DONE.has(byId.get(c).state);
  const label = (p, c) => (byId.has(c) ? `${c} (${byId.get(c).state})` : `${c} (listed in ${p}'s ## Children, no readable ticket)`);
  const open = [];
  for (const p of [...edges.keys()].sort(naturalCompare)) {
    const mine = [...edges.get(p)].sort(naturalCompare).filter(isOpen).map((c) => label(p, c));
    if (mine.length) open.push({ parent: p, children: mine });
  }
  // A root is done when it has children and nothing it reaches, at any depth, is open.
  const done = roots.filter((r) => edges.has(r) && edges.get(r).size > 0 && !descendantsOf(r, edges).some(isOpen));
  const taste = tickets.filter((t) => t.state === 'taste pending').map((t) => t.id).sort(naturalCompare);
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
  shipping.sort(naturalCompare);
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
        if (!(e instanceof TreeInputError) && e.code !== 'ENOENT') throw e;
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

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
