// The ticket tree, read the same way by /ax:status and /ax:ship's gate (T54), so that the
// two never disagree about which tickets exist, which are children, and which ticket text
// is malformed. Read-only: nothing here writes.
//
// 1. Tree. Edges run from a ticket to each id in its "## Children" (any ticket that has the
//    section, parent or not) and from a `parent` to the ticket that names it, at any depth.
//    A root is a ticket with no `parent` that no "## Children" lists. Descendants are walked
//    once each; cycles are found with an iterative walk (each ticket visited once).
// 2. Folder (plain files). Every entry in the tickets folder is read. Any entry that is not a
//    regular file named exactly `<id>.md` (ID_RE, lower-case ".md") is unreadable and named:
//    other extensions, `C2.MD`, lock files, folders, links. So is a file that does not parse
//    or has an invalid id, state or parent. Line endings are LF or CRLF only: a ticket text
//    with any other line terminator (a CR not followed by LF, U+2028, U+2029, NEL, VT or FF)
//    is unreadable, since Markdown may end a line there.
// 3. Headings: an allow-list (owner rule, T53 round 1). Every heading-like line of a ticket
//    must be exactly one heading of the ticket contract (docs/contracts/tickets.md, "Body"):
//    the title "# <its id>" or "# <its id>: <ASCII title>" (only as the first heading-like
//    line, once), or one of ALLOWED_HEADINGS. Each appears at most once; a repeated one is a
//    problem. Only top-level lines can match: a heading-like line inside a blockquote, a list
//    item (any depth) or a footnote is always a problem. Any other heading-like line is a
//    problem and is named, so look-alike letters, invisible characters, digits for letters
//    and non-ASCII or control characters are caught by construction; nothing is normalised
//    or folded. Heading-like is:
//    - a line that starts with "#" after a prefix of whitespace (any Unicode space or format
//      character), ">", "\", list marks ("-", "*", "+", "1." or "1)") or a GFM footnote
//      label ("[^n]:");
//    - a line with an HTML heading tag, opening or closing ("<h1>" to "<h6>", any case,
//      spaces allowed), so a heading split over lines is caught at its tag;
//    - every line of the paragraph above a setext underline (a line of only "=" or only "-"
//      with optional spaces, also after ">" and list-mark prefixes). The walk back stops
//      only at a line that is empty or spaces and tabs, before or after dropping blockquote
//      marks. A line that is nothing but list marks ("1.", "*", "2. 1.") does not stop it:
//      CommonMark does not let such an item interrupt a paragraph, so it is heading text.
//    Exactly one "## Children" per ticket that has one, after "## Goal" and before
//    "## Done when" and "## Milestone log" (when those exist).
// 4. Unknown is never read as done: a `parent` naming no readable ticket, a root with no
//    "## Children" or with no children, a cycle, and any "## Children" line outside the
//    grammar below are all problems. (Callers add: a listed child with no readable ticket.)
//
// "## Children" accepted grammar (its lines run to the next "## " heading). Every line is
// blank or one of:
//   wave-line = wave ( " " wave )*          wave  = "Wave " N ": " list "."
//                                            (the last wave's "." may be left out)
//   list-line = list [ "." ]                list  = entry ( ", " entry )*
//   entry     = ID | ID "–" ID         (a range, en dash U+2013, no spaces)
//   ID        = [A-Za-z0-9_-]+ (the ticket id pattern of tickets.md); N = 0 | [1-9][0-9]*
// A range's two ends are the same prefix plus the same number of digits (1 to 15, so every
// number is exact), start <= end, at most 500 ids (`T10–T25`, `C08–C10`, `ACME-1–ACME-4`).
// Any other range is a problem (`C1–C010`, `C12–C10`). Anything else (an em dash,
// "C10 to C12", prose, bullets, trailing spaces) is a problem.
// Example (the v1 parent): "Wave 0: T00, T01. Wave 1: T10–T25. Wave 3: T40, T41."

import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.mjs';

export const ID_RE = /^[A-Za-z0-9_-]+$/;
export const STATES = ['proposed', 'approved', 'in progress', 'verifying', 'merged', 'taste pending', 'blocked', 'paused', 'dropped'];
export const TICKET_FILE_RE = /^([A-Za-z0-9_-]+)\.md$/;
export const MAX_DIGITS = 15;
export const MAX_RANGE = 500;
const ENTRY = '[A-Za-z0-9_-]+(?:–[A-Za-z0-9_-]+)?';
const LIST = `${ENTRY}(?:, ${ENTRY})*`;
const WAVE = `Wave (?:0|[1-9][0-9]*): ${LIST}`;
export const WAVE_LINE_RE = new RegExp(`^${WAVE}(?:\\. ${WAVE})*\\.?$`);
export const LIST_LINE_RE = new RegExp(`^${LIST}\\.?$`);
const RANGE_END_RE = /^(.*?)([0-9]+)$/;

// The heading lines of the ticket contract (docs/contracts/tickets.md, "Body"), besides the title.
export const ALLOWED_HEADINGS = ['## Goal', '## Scope', '## Children', '## Done when', '## Owns', '## Blocked by', '## Out of scope', '## References', '## Risk', '## Size', '## Milestone log'];
const FOOTNOTE = '\\[\\^[^\\]]*\\]:';
const ATX_LIKE_RE = new RegExp(`^(?:[\\s\\p{Z}\\p{Cf}>\\\\*+-]|[0-9]{1,9}[.)]|${FOOTNOTE})*#`, 'u');
const HTML_HEADING_RE = /<\s*\/?\s*h[1-6]/i;
const UNDERLINE_RE = /^[\s\p{Z}\p{Cf}]*(?:=+|-+)[\s\p{Z}\p{Cf}]*$/u;
const BLANK_RE = /^[ \t]*$/;
// Line terminators other than LF and CRLF (CommonMark ends a line at a lone CR; Unicode at the others).
export const OTHER_EOL_RE = /\r(?!\n)|[\u2028\u2029\u0085\v\f]/;
const QUOTE_PREFIX_RE = /^[ \t]*>/;
const LIST_PREFIX_RE = /^[ \t]*(?:>|[-*+](?=[ \t]|$)|[0-9]{1,9}[.)](?=[ \t]|$))/;
const FOOTNOTE_PREFIX_RE = new RegExp(`^[ \\t]*(?:>[ \\t]*)*${FOOTNOTE}`);
const CONTAINER_PREFIX_RE = new RegExp(`^[ \\t]*(?:>|[-*+](?=[ \\t]|$)|[0-9]{1,9}[.)](?=[ \\t]|$)|${FOOTNOTE})`);

/** Thrown for input the caller must refuse (a tickets folder that does not exist). */
export class TreeInputError extends Error {}

/** A value as a one-line message shows it: printable ASCII only, at most 60 characters. */
export function shown(v) {
  const safe = [...String(v)].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join('');
  return safe.length > 60 ? `${safe.slice(0, 57)}...` : safe;
}

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), 'en', { numeric: true });
}

/** A line with every blockquote, list-mark and footnote prefix dropped, at any depth. */
function inner(line, re = CONTAINER_PREFIX_RE) {
  let l = line;
  for (let m = re.exec(l); m && m[0].length; m = re.exec(l)) l = l.slice(m[0].length);
  return l;
}

/** The indexes of the heading-like lines of `lines` (rule 3 in the header), in order. */
export function headingLines(lines) {
  const found = new Set();
  const content = lines.map((l) => inner(l));
  const quoted = lines.map((l) => inner(l, QUOTE_PREFIX_RE));
  lines.forEach((l, i) => {
    if (ATX_LIKE_RE.test(l) || ATX_LIKE_RE.test(content[i]) || HTML_HEADING_RE.test(l)) found.add(i);
    if ([l, quoted[i], content[i]].some((x) => UNDERLINE_RE.test(x))) {
      for (let j = i - 1; j >= 0 && !BLANK_RE.test(lines[j]) && !BLANK_RE.test(quoted[j]); j--) found.add(j);
    }
  });
  return [...found].sort((a, b) => a - b);
}

/** Whether a line has the form of the ticket's title heading. */
function isTitle(line, id) {
  if (typeof id !== 'string') return false;
  return line === `# ${id}` || (line.startsWith(`# ${id}: `) && /^[\x20-\x7e]+$/.test(line));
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

/**
 * Reads a ticket body (rule 3 and the "## Children" grammar). `bodyLine` is the file line
 * of the body's first line; `id` the ticket's id (for its title heading). Returns:
 *   lines            the body's lines;
 *   headingProblems  heading problems, worded to follow the ticket id;
 *   childrenText     the "## Children" section's text, or null when there is none;
 *   childrenLine     the file line of that section's first line, or null;
 *   ids, errors      the ids that section lists and its grammar errors (childIds);
 *   extraIds, extraErrors
 *                    the same for the text under every other heading-like line that reads
 *                    as "Children" (a second "## Children", "## children", "Children" over
 *                    a setext underline, ...). Each of those headings is already a heading
 *                    problem; status still looks these ids up, so a child named only there is
 *                    shown, never hidden. Ship blocks on the heading problem alone.
 */
export function parseBody(body, bodyLine = 1, id = null) {
  const lines = body.split(/\r?\n/);
  const first = (re) => lines.findIndex((l) => re.test(l));
  const headingProblems = [];
  const exact = [];
  const seen = new Map(); // allowed heading -> first line index
  const heads = headingLines(lines);
  const flagged = [];
  heads.forEach((i, n) => {
    const l = lines[i];
    const at = `line ${bodyLine + i}: heading "${shown(l)}"`;
    const not = `${at} is not exactly "## Children" or another heading of the ticket contract`;
    if (FOOTNOTE_PREFIX_RE.test(l)) {
      headingProblems.push(`${not}: it is inside a footnote, and ticket headings are top-level lines`);
      flagged.push(i);
    } else if (LIST_PREFIX_RE.test(l)) {
      headingProblems.push(`${not}: it is inside a blockquote or list, and ticket headings are top-level lines`);
      flagged.push(i);
    } else if (l === '## Children') exact.push(i);
    else if (isTitle(l, id)) {
      if (n !== 0) headingProblems.push(`${not}: the title "# ${id}" is only the first heading, once`);
    } else if (!ALLOWED_HEADINGS.includes(l)) {
      headingProblems.push(not);
      flagged.push(i);
    } else if (seen.has(l)) headingProblems.push(`${at} repeats line ${bodyLine + seen.get(l)}; each heading appears at most once`);
    else seen.set(l, i);
  });
  if (exact.length > 1) headingProblems.push(`has ${exact.length} "## Children" headings (lines ${exact.map((i) => bodyLine + i).join(', ')}); a ticket has at most one`);
  let childrenText = null;
  let childrenLine = null;
  let ids = [];
  let errors = [];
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
    ({ ids, errors } = childIds(childrenText, childrenLine));
  }
  // Ids under every other heading that reads as "Children": the lines after the heading
  // (and its underline) up to the next heading-like line.
  const extraIds = [];
  const extraErrors = [];
  const headSet = new Set(heads);
  const readsAsChildren = (l) => /children/i.test(l.replace(/[^A-Za-z]/g, ''));
  const underline = (l) => [l, inner(l, QUOTE_PREFIX_RE), inner(l)].some((x) => UNDERLINE_RE.test(x));
  const done = new Set();
  for (const i of [...exact.slice(1), ...flagged.filter((k) => readsAsChildren(lines[k]))].sort((a, b) => a - b)) {
    let start = i + 1;
    while (start < lines.length && (headSet.has(start) || underline(lines[start]))) start++;
    if (done.has(start)) continue;
    done.add(start);
    let end = start;
    while (end < lines.length && !headSet.has(end)) end++;
    const text = lines.slice(start, end).map((l) => inner(l).replace(/^[ \t]+/, '')).join('\n');
    const r = childIds(text, bodyLine + start);
    extraIds.push(...r.ids);
    extraErrors.push(...r.errors);
  }
  return { lines, headingProblems, childrenText, childrenLine, ids, errors, extraIds: [...new Set(extraIds)], extraErrors };
}

/** Why a ticket's frontmatter (or adapter record) can't be used, or null. */
export function ticketProblem(t) {
  if (typeof t.id !== 'string' || !ID_RE.test(t.id)) return '"id" is not a ticket id';
  if (!STATES.includes(t.state)) return `"state" is not one of ${STATES.join(', ')}`;
  if (Object.hasOwn(t, 'parent') && t.parent !== null && (typeof t.parent !== 'string' || !ID_RE.test(t.parent))) return '"parent" is not a ticket id';
  return null;
}

/** Why a ticket text has a line terminator other than LF or CRLF, or null (rule 2). */
export function otherEol(text) {
  const m = OTHER_EOL_RE.exec(text);
  if (!m) return null;
  const line = text.slice(0, m.index).split('\n').length;
  return `line ${line}: a line terminator other than LF or CRLF (\\u{${m[0].codePointAt(0).toString(16)}}); ticket files use LF line endings only`;
}

/** The problem for a tickets folder that can't be listed: named, with the system's reason. */
export function unlistable(dir, e) {
  return `tickets folder "${dir}" cannot be listed (${e.code ?? 'error'}): check that it exists and you may read it, then run the gate again`;
}

/**
 * Reads every entry of a plain-files tickets folder, read-only (rule 2). Returns
 * { files: [{ id, data, body, bodyLine, where }], unreadable: [{ where, reason }],
 * blockers: [text] } in file-name order; `blockers` holds the problem for a folder that
 * can't be listed. Throws TreeInputError when the folder does not exist.
 */
export function readTicketsFolder(dir) {
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new TreeInputError(`tickets folder "${dir}" does not exist`);
    return { files: [], unreadable: [], blockers: [unlistable(dir, e)] };
  }
  if (!stat.isDirectory()) throw new TreeInputError(`tickets folder "${dir}" does not exist`);
  let listed;
  try {
    listed = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return { files: [], unreadable: [], blockers: [unlistable(dir, e)] };
  }
  const files = [];
  const unreadable = [];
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
    const why = ticketProblem(fm.data) ?? (fm.data.id !== m[1] ? `id "${shown(fm.data.id)}" does not match the file name` : null);
    if (why) unreadable.push({ where, reason: why });
    else files.push({ id: fm.data.id, data: fm.data, body: fm.body, bodyLine: fm.bodyLine, where });
  }
  return { files, unreadable, blockers: [] };
}

/** The first cycle in the edge map, as [a, b, ..., a], or null. Iterative, each node once. */
export function findCycle(edges, cmp = naturalCompare) {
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
 * The whole tree (rules 1 and 4) over `list`: [{ id, parent, parsed }] where `parsed` is
 * parseBody's result, in the caller's order (ids unique; the caller checks). With
 * `extra`, ids under a Children-like heading other than the one exact section are edges
 * too. Returns { edges, listedBy, ticketProblems, roots, rootProblems, descendants, cycle };
 * each problem is { ids, text } with the ticket ids it concerns.
 */
export function walkTree(list, { extra = false, cmp = naturalCompare } = {}) {
  const byId = new Map(list.map((t) => [t.id, t]));
  const edges = new Map(); // ticket id -> Set of child ids
  const listedBy = new Map(); // child id -> ids whose "## Children" list it
  const edge = (p, c) => {
    if (!edges.has(p)) edges.set(p, new Set());
    edges.get(p).add(c);
  };
  const listed = (p, c) => {
    edge(p, c);
    listedBy.set(c, [...(listedBy.get(c) ?? []), p]);
  };
  const ticketProblems = [];
  for (const t of list) {
    const p = t.parsed;
    for (const h of p.headingProblems) ticketProblems.push({ ids: [t.id], text: `${t.id} ${h}` });
    if (p.childrenText !== null) {
      for (const e of p.errors) ticketProblems.push({ ids: [t.id], text: `${t.id} ## Children, ${e}` });
      for (const c of p.ids) listed(t.id, c);
    }
    if (extra) {
      for (const e of p.extraErrors) ticketProblems.push({ ids: [t.id], text: `${t.id} ## Children, ${e}` });
      for (const c of p.extraIds) listed(t.id, c);
    }
    if (t.parent !== null) {
      edge(t.parent, t.id);
      if (!byId.has(t.parent)) ticketProblems.push({ ids: [t.id], text: `${t.id} names parent "${t.parent}", which has no readable ticket` });
    }
  }
  const descendants = new Set();
  for (const set of edges.values()) for (const c of set) descendants.add(c);
  const roots = list.filter((t) => t.parent === null && !descendants.has(t.id)).map((t) => t.id).sort(cmp);
  const rootProblems = [];
  for (const r of roots) {
    if (byId.get(r).parsed.childrenText === null) rootProblems.push({ ids: [r], text: `${r} has no \`parent\` and no "## Children" section, and no ticket lists it, so it is neither a valid child nor a valid parent` });
    else if (!edges.has(r) || edges.get(r).size === 0) rootProblems.push({ ids: [r], text: `${r} has no children: a parent with nothing listed is never read as done` });
  }
  return { edges, listedBy, ticketProblems, roots, rootProblems, descendants, cycle: findCycle(edges, cmp) };
}

/** Every id below `id` at any depth, each once, breadth first (a cycle ends the walk). */
export function descendantsOf(id, edges) {
  const seen = new Set([id]);
  const queue = [id];
  const out = [];
  while (queue.length) {
    for (const c of edges.get(queue.shift()) ?? []) {
      if (seen.has(c)) continue;
      seen.add(c);
      out.push(c);
      queue.push(c);
    }
  }
  return out;
}
