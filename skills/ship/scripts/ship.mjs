#!/usr/bin/env node
// /ax:ship's deterministic parts: the accepted input grammar (W9), the Ship gates read
// from the tickets and the run log (W8 taste pending; decision 2026-11-11 "Precedence":
// follow-ups that block Ship), and the CHANGELOG entry for the version (P1).
//
// Command line:
//   node ship.mjs args
//       Reads the command's argument text on stdin. Exit 0 and "args: ok" when it is
//       empty; otherwise one usage line on stderr and exit 2. Nothing else is read.
//   node ship.mjs gates (--tickets <folder> | --from <file|->) [--run-log <file>]
//                       [--since <timestamp>]
//       Exit 0 "gates: clear", 1 "gates: blocked" (with one line per blocker), 2 bad
//       usage or input. Also lists the tickets merged since <timestamp> (the last tag).
//   node ship.mjs changelog --file <CHANGELOG.md> [--tags <file>]
//       The newest released entry and its tag. Exit 0 "version: X tag: vX", 1 when there
//       is no released entry or it is already tagged (the tag names one per line in
//       <file>, as `git tag --list` prints them), 2 bad usage or input.
//
// Accepted argument grammar (the whole text on stdin): empty. One trailing newline and
// spaces around the text are ignored; anything else is an argument and is refused.
//
// Gates (all tickets the tracker holds, whatever their parent, so nothing in taste
// review reaches production by being filed under another plan):
//   1. taste pending: every ticket whose state is "taste pending" blocks. Only the owner
//      moves it on (to "merged"), which is how a taste review is cleared.
//   2. blocks Ship: a ticket is a Ship blocker when
//      a. its body, before "## Milestone log", says "blocks Ship" (BLOCKS_SHIP_RE); or
//      b. a line that says "blocks Ship" names it: a milestone line of any ticket, or an
//         event line of the run log (`<ts> <event> <ticket> <detail>`, lines starting
//         with "#" or two spaces skipped). Every "follow-up <ID>" in the line names a
//         blocker (FOLLOW_UP_RE; "follow-up -" names none); a line with no follow-up id
//         names its own ticket (the ticket file it is in, or the run-log ticket field).
//         An id after "follow-up" must contain a digit, so prose such as "follow-up of
//         T06" names no id and the line names its own ticket.
//      A Ship blocker is cleared only by state "merged" (merged after verification); any
//      other state, "dropped" included, blocks until the owner removes the mark. A
//      named id with no ticket is an input error, never skipped.
//   Over-matching (a line that only mentions "blocks Ship") can only add a blocker, so a
//   mistake here fails safe.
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
export const BLOCKS_SHIP_RE = /\bblocks? ship\b/i;
export const FOLLOW_UP_RE = /\bfollow-up ([A-Za-z_-]*[0-9][A-Za-z0-9_-]*)/gi;
export const ID_RE = /^[A-Za-z0-9_-]+$/;
export const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const STATES = ['proposed', 'approved', 'in progress', 'verifying', 'merged', 'taste pending', 'blocked', 'paused', 'dropped'];
const RUN_LINE_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
const MILESTONE_RE = /^- (\S+) ([a-z][a-z ]*?)(?::|$| \(by )/;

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

/** Splits a ticket body into the brief (before "## Milestone log") and milestone lines with line numbers. */
function splitBody(body, bodyLine) {
  const lines = body.split(/\r?\n/);
  const at = lines.findIndex((l) => /^## Milestone log\s*$/.test(l));
  const brief = (at === -1 ? lines : lines.slice(0, at)).join('\n');
  const milestones = at === -1 ? [] : lines.slice(at + 1).map((text, i) => ({ text, line: bodyLine + at + 1 + i })).filter((m) => m.text.startsWith('- '));
  return { brief, milestones };
}

function checkTicket(t, where) {
  if (typeof t.id !== 'string' || !ID_RE.test(t.id)) throw new InputError(`${where}: "id" must be a string of letters, digits, "_" and "-"`);
  if (!STATES.includes(t.state)) throw new InputError(`${where}: "state" must be one of ${STATES.join(', ')}`);
}

/** Reads a plain-files tickets folder: [{ id, state, brief, milestones, where }]. */
export function readFolder(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new InputError(`tickets folder "${dir}" does not exist`);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const where = path.join(dir, f);
    let fm;
    try {
      fm = parseFrontmatter(fs.readFileSync(where, 'utf8'));
    } catch (e) {
      throw new InputError(`${where}: ${e.message}`);
    }
    const { data, body, bodyLine } = fm;
    checkTicket(data, where);
    if (data.id !== f.slice(0, -3)) throw new InputError(`${where}: id "${data.id}" does not match the file name`);
    return { id: data.id, state: data.state, ...splitBody(body, bodyLine), where };
  });
}

/** Reads tickets as JSON from a tracker adapter: [{ id, state, body }], body = the ticket text after the frontmatter. */
export function readJson(text, where) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new InputError(`${where}: not valid JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw new InputError(`${where}: expected a JSON array of tickets`);
  return list.map((raw, i) => {
    const w = `${where}: item ${i}`;
    if (raw === null || typeof raw !== 'object') throw new InputError(`${w}: expected an object`);
    checkTicket(raw, w);
    if (typeof raw.body !== 'string') throw new InputError(`${w}: "body" must be the ticket text`);
    return { id: raw.id, state: raw.state, ...splitBody(raw.body, 1), where: `${where}: ${raw.id}` };
  });
}

/** Ids a "blocks Ship" line names: its follow-up ids, else its own ticket. */
function namedIds(text, own) {
  const ids = [...text.matchAll(FOLLOW_UP_RE)].map((m) => m[1]);
  return ids.length ? ids : [own];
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

/** The gate report. runLog is the run log's text or null. sinceMs limits "shipping" (null = everything). */
export function gates(tickets, { runLog = null, runLogWhere = 'run log', sinceMs = null } = {}) {
  const byId = new Map();
  for (const t of tickets) {
    if (byId.has(t.id)) throw new InputError(`ticket id "${t.id}" appears twice`);
    byId.set(t.id, t);
  }
  const taste = tickets.filter((t) => t.state === 'taste pending').map((t) => t.id);
  const sources = new Map(); // id -> first place that names it
  const add = (id, from) => {
    if (!sources.has(id)) sources.set(id, from);
  };
  for (const t of tickets) {
    if (BLOCKS_SHIP_RE.test(t.brief)) add(t.id, `${t.where} (its brief)`);
    for (const m of t.milestones) {
      if (BLOCKS_SHIP_RE.test(m.text)) for (const id of namedIds(m.text, t.id)) add(id, `${t.where}:${m.line}`);
    }
  }
  if (runLog !== null) {
    runLog.split(/\r?\n/).forEach((line, i) => {
      if (line === '' || line.startsWith('#') || line.startsWith('  ')) return;
      if (!BLOCKS_SHIP_RE.test(line)) return;
      const m = RUN_LINE_RE.exec(line);
      const own = m && ID_RE.test(m[3]) && m[3] !== '-' ? m[3] : null;
      const ids = [...line.matchAll(FOLLOW_UP_RE)].map((x) => x[1]);
      const named = ids.length ? ids : own ? [own] : [];
      if (!named.length) throw new InputError(`${runLogWhere}:${i + 1}: says "blocks Ship" but names no ticket; fix the line or name the follow-up`);
      for (const id of named) add(id, `${runLogWhere}:${i + 1}`);
    });
  }
  const blockers = [];
  for (const [id, from] of sources) {
    const t = byId.get(id);
    if (!t) throw new InputError(`${from}: names "${id}" as blocking Ship, but there is no ticket "${id}"`);
    blockers.push({ id, state: t.state, from, open: t.state !== 'merged' });
  }
  blockers.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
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
  shipping.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const open = blockers.filter((b) => b.open);
  return { clear: taste.length === 0 && open.length === 0, taste, blockers, open, shipping };
}

export function formatGates(r) {
  const lines = [`gates: ${r.clear ? 'clear' : 'blocked'}`];
  lines.push(`taste pending: ${r.taste.length ? `${r.taste.join(', ')} (the owner reviews each before Ship)` : 'none'}`);
  if (!r.blockers.length) lines.push('blocks Ship: none');
  for (const b of r.blockers) lines.push(`blocks Ship: ${b.id} ${b.open ? `OPEN (${b.state})` : 'merged'}, named in ${b.from}`);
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
      const o = parseOpts(rest, ['--tickets', '--from', '--run-log', '--since']);
      if (Object.hasOwn(o, '--tickets') === Object.hasOwn(o, '--from')) throw new UsageError('pass exactly one of --tickets or --from');
      let sinceMs = null;
      if (Object.hasOwn(o, '--since')) {
        sinceMs = toMs(o['--since']);
        if (sinceMs === null) throw new UsageError('--since must be a date or timestamp, for example 2026-11-10T09:05:00+01:00');
      }
      try {
        const tickets = Object.hasOwn(o, '--from')
          ? readJson(o['--from'] === '-' ? stdin() : fs.readFileSync(o['--from'], 'utf8'), o['--from'] === '-' ? 'stdin' : o['--from'])
          : readFolder(o['--tickets']);
        const runLog = Object.hasOwn(o, '--run-log') ? fs.readFileSync(o['--run-log'], 'utf8') : null;
        const r = gates(tickets, { runLog, runLogWhere: o['--run-log'], sinceMs });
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
