#!/usr/bin/env node
// Evidence bundler (W7, W12, P4): creates the bundle folder for a ticket and commit in the
// run folder, validates verdict.md against docs/contracts/evidence.md, scrubs every text
// file in the bundle with scripts/scrub.mjs and prints the summary of at most 15 lines.
//
// Command line:
//   node scripts/evidence.mjs create --run-folder <dir> --ticket <id> --commit <full sha>
//       [--replace]
//       Creates <run folder>/evidence/<ticket>/<sha>/ with screenshots/ and logs/ and
//       prints its path. A folder already there for the same commit is refused (exit 1),
//       so a later round never overwrites an earlier one; --replace discards it on purpose.
//   node scripts/evidence.mjs --help   prints the usage (exit 0).
//   node scripts/evidence.mjs validate <verdict.md> [--run-log <run-log.md>] [--evidence <dir>]
//       Prints one "path:line: error: message" per problem (exit 1), or the summary (exit 0).
//       A verdict for round 3 or more is checked against the run log's grants and the
//       ticket's other verdicts (docs/contracts/evidence.md, "Extra rounds"). --run-log and
//       --evidence (the run folder's evidence/ folder) default to the run folder the
//       verdict sits in (<run folder>/evidence/<ticket>/<sha>/verdict.md); a round above 2
//       with neither is rejected, never assumed granted.
//   node scripts/evidence.mjs finish <bundle folder>
//       Scrubs every text file in the bundle in place (report on stderr, never the
//       secret), then validates verdict.md (with the run folder's run-log.md and evidence/)
//       and checks it names the folder's ticket and commit. Prints the summary (exit 0) or
//       the problems (exit 1).
//   node scripts/evidence.mjs rounds <ticket> --run-log <run-log.md> --evidence <dir>
//       The round gate: reads the ticket's verdicts under <dir>/<ticket>/ and the grants in
//       the run log, and prints the next round ("round: <n>") and, above 2, the grant that
//       allows it ("granted_by: \"...\""), exit 0; or refuses with exit 1 when no
//       accepted grant covers that round, or when the evidence can't be read as the run
//       folder's evidence/ (checkEvidenceRoot, ticketVerdicts). Malformed grant lines are
//       reported on stderr.
//   node scripts/evidence.mjs record <ticket> <verifying|verified|failed> --round <n>
//       --commit <full sha> --run-log <run-log.md> [--note <text>]
//       Appends one verification record in the fixed form (RECORD_LINE_RE) under the run
//       log's lock and prints it; refuses (exit 1) a round lower than the ticket's current
//       count. The first such record is the cut-over: after it the gate counts only these
//       records, and any other line naming the ticket with a verification word refuses it.
// Exit 2: bad usage.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './lib/frontmatter.mjs';
import { scrub, loadDomainPatterns, defaultDeps as scrubDeps } from './scrub.mjs';
import { withLock } from './tickets-plain.mjs';

export const SECTIONS = ['Header', 'Done when', 'Formal checks', 'Tampering check', 'Not verified', 'For the owner'];
export const SUMMARY_MAX_LINES = 15;
export const SHA_RE = /^[0-9a-f]{40}$/;
export const TICKET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z$/;
const COST_RE = /^[0-9]+(?:\.[0-9]+)?$/;
// Files never scrubbed: screenshots (contract: PNG; other image types tolerated).
export const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const STATUSES = ['pass', 'fail', 'not verified', 'taste'];

const isInt = (v) => Number.isInteger(v);
const isRound = (v) => Number.isSafeInteger(v) && v >= 1;
const isCount = (v) => Number.isInteger(v) && v >= 0;

// Frontmatter keys from the contract: key -> [check, what it must be].
const KEYS = {
  ticket: [(v) => typeof v === 'string' && TICKET_RE.test(v), 'a ticket id'],
  commit: [(v) => typeof v === 'string' && SHA_RE.test(v), 'the full 40-character lowercase commit SHA, quoted'],
  round: [isRound, 'a plain positive integer: 1, 2, or an extra round 3 and up with granted_by'],
  date: [(v) => typeof v === 'string' && TIMESTAMP_RE.test(v), 'a quoted UTC timestamp such as "2026-11-10T12:30Z"'],
  duration_min: [isCount, 'an integer number of minutes'],
  tokens: [(v) => v === null || isCount(v), 'an integer or null'],
  cost_usd: [(v) => v === null || (typeof v === 'string' && COST_RE.test(v)), 'a number as a quoted string ("3.40") or null'],
  doctor: [(v) => v === 'pass' || v === 'fail' || v === 'n/a', 'pass, fail or n/a'],
  verdict: [(v) => v === 'pass' || v === 'fail', 'pass or fail'],
  items_total: [isCount, 'an integer'],
  items_pass: [isCount, 'an integer'],
  items_fail: [isCount, 'an integer'],
  items_not_verified: [isCount, 'an integer'],
  items_taste: [isCount, 'an integer'],
  formal_pass: [isCount, 'an integer'],
  formal_fail: [isCount, 'an integer'],
  tampering: [(v) => v === 'clean' || v === 'found', 'clean or found'],
};

// ---- Extra rounds (evidence.md "Extra rounds"; run-log.md "Decided for you", "Owner grants") ----

// Optional frontmatter keys: present only in some verdicts. granted_by: rounds above 2 only.
const OPTIONAL_KEYS = new Set(['granted_by']);
const EVENT_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
export const DFY_LINE_RE = /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) decided-for-you: (extra-round|merged-with-follow-up|blocked); (fail-safe|fail-open|-); follow-up ([A-Za-z0-9_-]+); (\S.*)$/;
export const OWNER_GRANT_LINE_RE = /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) owner-grant: g([1-9][0-9]*); rounds ([1-9][0-9]*)(?:-([1-9][0-9]*))?; (\S.*)$/;
export const DFY_NEAR_RE = /^decided[- ]for[- ]you/i;
export const OWNER_NEAR_RE = /^owner[- ]?grant/i;
export const GRANTED_BY_DFY_RE = /^decided-for-you ([A-Za-z0-9_-]+)-dfy$/;
export const GRANTED_BY_OWNER_RE = /^owner ([A-Za-z0-9_-]+)-g([1-9][0-9]*)$/;
// Near-miss check (run-log.md): a decision line is checked when its detail, or its ticket
// field and detail together (a line with no ticket), start with the words in any case and
// with any separators, so "decided_for_you", "Owner grant" or "decision decided for you: X"
// is reported as malformed instead of skipped.
const LOOSE_RE = /^\S+\s+decision(?=\s|$)(?:\s+(\S+))?\s*(.*)$/;
const DFY_LOOSE_WORDS = /^decided[\s_-]*for[\s_-]*you/i;
const OWNER_LOOSE_WORDS = /^owner[\s_-]*grant/i;
// Free text about a grant in a decision line that is not a grant line (reported, grants nothing).
const GRANT_WORDS_RE = /\bgrant(?:s|ed)?\b|\bextra[- ]?rounds?\b/i;

function looksLike(raw, detail, strict, loose) {
  if (strict.test(detail)) return true;
  const m = LOOSE_RE.exec(raw);
  return !!m && (loose.test(m[2]) || loose.test(`${m[1] ?? ''} ${m[2]}`.trim()));
}

const ticketWord = (ticket) => new RegExp(`(?:^|[^A-Za-z0-9_-])${ticket.replace(/[.]/g, '\\.')}(?![A-Za-z0-9_-])`);
const span = (g) => (g.a === g.b ? `round ${g.a}` : `rounds ${g.a}-${g.b}`);

/** The first rule a checked decided-for-you line breaks, or its ticket and outcome. */
function dfyRule(line) {
  const m = DFY_LINE_RE.exec(line);
  if (!m) return { rule: 'does not match the decided-for-you line pattern (run-log.md, "Decided for you")' };
  const [, , ticket, outcome, why, follow] = m;
  if (ticket === '-') return { rule: 'the ticket is "-"; a decided-for-you line is always about one ticket' };
  if (outcome === 'extra-round' && (why !== '-' || follow !== '-')) return { rule: 'extra-round needs "-" as why and "follow-up -"' };
  if (outcome === 'merged-with-follow-up' && (why !== 'fail-safe' || follow === '-')) return { rule: 'merged-with-follow-up needs "fail-safe" and a follow-up ticket id' };
  if (outcome === 'blocked' && why !== 'fail-open') return { rule: 'blocked needs "fail-open"' };
  return { ticket, outcome };
}

/** The first rule a checked owner-grant line breaks, or its ticket and grant. */
function ownerRule(line) {
  const m = OWNER_GRANT_LINE_RE.exec(line);
  if (!m) return { rule: 'does not match the owner-grant line pattern ("owner-grant: g<n>; rounds <a> or <a>-<b>; <note>")' };
  const [, , ticket, n, a, b] = m;
  if (ticket === '-') return { rule: 'the ticket is "-"; an owner grant is always for one ticket' };
  const num = Number(n);
  const first = Number(a);
  const last = b === undefined ? first : Number(b);
  if (![num, first, last].every(Number.isSafeInteger)) return { rule: 'a grant or round number is too large' };
  if (first < 3) return { rule: `the first round is ${first}; an owner grant covers rounds 3 and up` };
  if (b !== undefined && last <= first) return { rule: `the range ${a}-${b} does not increase; write "rounds ${a}" for one round` };
  return { ticket, grant: { id: `${ticket}-g${num}`, kind: 'owner', a: first, b: last } };
}

/**
 * Reads the grants in a run log's text, in run-log order (evidence.md, "Extra rounds").
 * A checked line that is not accepted, a second coordinator grant, a duplicate owner grant
 * id or a grant overlapping an earlier one grants nothing and is listed in `malformed`
 * with its line number and the first rule it breaks. `mentions` lists the other decision
 * lines that talk about a grant or an extra round in free text: they grant nothing either.
 * `lines` holds the number of every checked grant line, accepted or not.
 * @returns {{ byTicket: Map<string, Array<{id, kind, a, b, line}>>, malformed: Array<{line, ticket, message}>, mentions: Array<{line, text}>, lines: Set<number> }}
 */
export function readGrants(text) {
  const byTicket = new Map();
  const dfySeen = new Set();
  const malformed = [];
  const mentions = [];
  const lines = new Set();
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const no = i + 1;
    if (raw.trim() === '' || raw.startsWith('#') || raw.startsWith('  ')) return;
    const ev = EVENT_RE.exec(raw);
    if (!LOOSE_RE.test(raw)) return;
    const detail = ev && ev[2] === 'decision' ? (ev[4] ?? '') : '';
    let r;
    if (looksLike(raw, detail, DFY_NEAR_RE, DFY_LOOSE_WORDS)) r = dfyRule(raw);
    else if (looksLike(raw, detail, OWNER_NEAR_RE, OWNER_LOOSE_WORDS)) r = ownerRule(raw);
    else {
      if (ev && ev[2] === 'decision' && GRANT_WORDS_RE.test(`${ev[3]} ${detail}`)) mentions.push({ line: no, text: raw });
      return;
    }
    const ticket = r.ticket ?? (ev ? ev[3] : '-');
    lines.add(no);
    if (r.rule) {
      malformed.push({ line: no, ticket, message: r.rule, text: raw });
      return;
    }
    let grant = r.grant;
    if (r.outcome) {
      if (r.outcome !== 'extra-round') return;
      if (dfySeen.has(ticket)) {
        malformed.push({ line: no, ticket, message: `a second coordinator grant for ${ticket}; a ticket has at most one, ever: its first accepted extra-round line`, text: raw });
        return;
      }
      dfySeen.add(ticket);
      grant = { id: `${ticket}-dfy`, kind: 'coordinator', a: 3, b: 3 };
    }
    const have = byTicket.get(ticket) ?? [];
    if (have.some((g) => g.id === grant.id)) {
      malformed.push({ line: no, ticket, message: `grant id ${grant.id} is already used by line ${have.find((g) => g.id === grant.id).line}`, text: raw });
      return;
    }
    const clash = have.find((g) => g.a <= grant.b && grant.a <= g.b);
    if (clash) {
      malformed.push({ line: no, ticket, message: `${span(grant)} overlaps ${clash.id} (${span(clash)}, line ${clash.line}); each round has at most one grant`, text: raw });
      return;
    }
    have.push({ ...grant, line: no });
    byTicket.set(ticket, have);
  });
  return { byTicket, malformed, mentions, lines };
}

/** Run-log lines about a ticket that grant nothing: malformed grant lines and free text. */
export function grantProblems(grants, ticket) {
  const word = ticketWord(ticket);
  return {
    malformed: grants.malformed.filter((m) => m.ticket === ticket || word.test(m.text)),
    mentions: grants.mentions.filter((m) => word.test(m.text)),
  };
}

/** The accepted grant of a ticket that covers a round, or undefined. */
export function grantFor(grants, ticket, round) {
  return (grants.byTicket.get(ticket) ?? []).find((g) => g.a <= round && round <= g.b);
}

/** The granted_by text that cites a grant. */
export function citation(grant) {
  return grant.kind === 'coordinator' ? `decided-for-you ${grant.id}` : `owner ${grant.id}`;
}

// A dotfile (.DS_Store and the like) in the evidence root or a ticket folder is ignored;
// a dot folder or a symbolic link never is.
const isIgnoredDotfile = (e) => e.name.startsWith('.') && e.isFile();

/** Reads a verdict.md's frontmatter for counting; throws so a broken verdict never hides a round. */
function readCounted(file) {
  const fst = fs.lstatSync(file);
  if (fst.isSymbolicLink()) throw new Error(`${file} is a symbolic link; verdict.md must be a real file`);
  if (!fst.isFile()) throw new Error(`${file} is not a file`);
  let data;
  try {
    ({ data } = parseFrontmatter(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    throw new Error(`cannot read the round of ${file}: ${err.reason || err.message}`);
  }
  if (!isRound(data.round)) throw new Error(`${file} has no valid round (round: ${JSON.stringify(data.round)}); fix it before counting rounds`);
  return data;
}

/**
 * Every verdict of a ticket under <evidence dir>/<ticket>/<sha>/verdict.md. Every entry
 * counts: anything that is not a real <full SHA> folder holding a real file named exactly
 * verdict.md, whose `ticket` and `commit` match its folders, is refused (throws), so
 * nothing unknown is ever read as "no verdict". A missing ticket folder means no verdicts;
 * nextRound checks that against the run log.
 * @returns {{ verdicts: Array<{ file, round, commit, ticket, grantedBy }> }}
 */
export function ticketVerdicts(evidenceDir, ticket) {
  checkEvidenceRoot(evidenceDir);
  const dir = path.join(evidenceDir, ticket);
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`cannot read ${dir}: ${err.message}`);
    return { verdicts: [] };
  }
  if (st.isSymbolicLink()) throw new Error(`${dir} is a symbolic link; a ticket folder must be a real folder`);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder`);
  const verdicts = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (isIgnoredDotfile(e)) continue;
    const bundle = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`${bundle} is a symbolic link; a bundle must be a real <full commit SHA> folder`);
    if (!e.isDirectory() || !SHA_RE.test(e.name)) throw new Error(`${bundle} is not a bundle folder (a folder named by the full 40-character commit SHA)`);
    if (!fs.readdirSync(bundle).includes('verdict.md')) throw new Error(`${bundle} has no verdict.md; a verification may still be running, or the bundle is broken`);
    const file = path.join(bundle, 'verdict.md');
    const data = readCounted(file);
    if (data.ticket !== ticket) throw new Error(`${file} is filed under ${ticket} but its ticket is ${JSON.stringify(data.ticket)}; a verdict counts only in its own ticket's folder`);
    if (data.commit !== e.name) throw new Error(`${file} is filed under commit ${e.name} but its commit is ${JSON.stringify(data.commit)}`);
    verdicts.push({ file, round: data.round, commit: data.commit, ticket: data.ticket, grantedBy: data.granted_by });
  }
  return { verdicts };
}

/**
 * Every verdict.md under any ticket folder of the evidence root, for the checks that span
 * folders: a verdict of this ticket filed elsewhere, and one grant cited for one round
 * twice. Historical bundle folders (short SHAs) are read too; symbolic links are refused.
 * @returns {Array<{ file, folder, ticket, round, grantedBy }>}
 */
export function allVerdicts(evidenceDir) {
  checkEvidenceRoot(evidenceDir);
  const out = [];
  for (const t of fs.readdirSync(evidenceDir, { withFileTypes: true })) {
    if (isIgnoredDotfile(t)) continue;
    const tdir = path.join(evidenceDir, t.name);
    for (const e of fs.readdirSync(tdir, { withFileTypes: true })) {
      if (isIgnoredDotfile(e)) continue;
      const bundle = path.join(tdir, e.name);
      if (e.isSymbolicLink()) throw new Error(`${bundle} is a symbolic link; a bundle must be a real folder`);
      if (!e.isDirectory() || !fs.readdirSync(bundle).includes('verdict.md')) continue;
      const file = path.join(bundle, 'verdict.md');
      try {
        const data = readCounted(file);
        out.push({ file, folder: t.name, ticket: data.ticket, round: data.round, grantedBy: data.granted_by });
      } catch (err) {
        // An old verdict outside the subset (historical) is kept as unreadable with what its
        // raw lines say; it is refused only by the checks of a ticket it may concern.
        let text = '';
        try {
          text = fs.readFileSync(file, 'utf8');
        } catch {
          // left empty: concerns every ticket
        }
        const tk = /^ticket:[ \t]*["']?([^"'\s]+)/m.exec(text);
        const gb = /^granted_by:[ \t]*(.*)$/m.exec(text);
        out.push({ file, folder: t.name, ticket: tk ? tk[1] : undefined, round: undefined, grantedBy: gb ? gb[1] : undefined, unreadable: err.message });
      }
    }
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- Verification records (T56) ----

/**
 * The one record form, written only by `evidence.mjs record`:
 * `<ts> verification <ticket> <verifying|verified|failed> round <n> commit <full sha>[; <note>]`.
 */
export const RECORD_LINE_RE = /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) verification (\S+) (verifying|verified|failed) round ([1-9][0-9]*) commit ([0-9a-f]{40})(?:; (\S.*))?$/;
export const RECORD_EVENTS = ['verifying', 'verified', 'failed'];
// After the cut-over, a line naming a ticket with one of these words, case-insensitive,
// that is not a record (nor a grant line) refuses that ticket: verif*, fail*, pass, round,
// verdict (each also with any ending, which only refuses more).
export const VERIFICATION_WORD_RE = /\b(?:verif|fail|pass|round|verdict)/i;
// A line whose event is "verification" is a record attempt: if it is not the exact form,
// it refuses the tickets it names even before the cut-over.
const VERIFICATION_EVENT_RE = /^\S+\s+verification(?:\s|$)/i;
// Historical reading: a round written as "round <n>", never "fix round <n>".
const ROUND_RE = /(?<!\bfix\s+)\bround\s+([1-9][0-9]*)\b/i;
const VERIFY_WORD_RE = /\b(verifying|verified|failed)\b/gi;

/** The record a line holds in the fixed form, or null. */
export function parseRecord(line) {
  const m = RECORD_LINE_RE.exec(line);
  if (!m || !TICKET_RE.test(m[2]) || !Number.isSafeInteger(Number(m[4]))) return null;
  return { ticket: m[2], event: m[3], round: Number(m[4]), commit: m[5], note: m[6] };
}

/** Matches a line that names the ticket id as a word (any case, which only refuses more). */
const namesTicket = (ticket) => new RegExp(`(?<![A-Za-z0-9_.-])${escapeRe(ticket)}(?![A-Za-z0-9_-])`, 'i');

/**
 * The verifications of a ticket the run log records.
 *
 * The **cut-over** is the log's first fixed-form record (`parseRecord`), of any ticket. From
 * it on, only fixed-form records count, each exactly as written. Any other line after it
 * that names the ticket together with a verification word (VERIFICATION_WORD_RE), and any
 * other ticket's record that names it, is listed in `stray`, and the gate refuses the
 * ticket: an unknown line never lowers the count. Grant lines (readGrants) are not stray.
 * A line whose event is `verification` but that is not the exact form is stray wherever
 * it is.
 *
 * Before the cut-over, the historical forms are read: every `verifying`, `verified` or
 * `failed` word in a line (any case; the line's event, a `; ...` segment or free text)
 * starts a phrase that ends at the next `;`, `(` or verification word. A `verifying`
 * phrase records every ticket it names (`verifying T20 T22`, `verifying T24 round 3, T06
 * round 3`), with the round written right after it. A `verified`/`failed` phrase records
 * each comma-separated item that starts with the ticket (`verified T2 PASS round 2, T1
 * FAIL round 3`), with the round written anywhere in the item as `round <n>` but never
 * `fix round <n>`. A `failed` item with no round is a verification too, except a merge
 * check or conflict (`failed T36 merge check fails`, `failed T1 merge conflict rebasing ...`, merge-ticket). Names inside parentheses record nothing.
 *
 * `verifications` lists each verification once, in run-log order: a `verifying` record
 * opens one; the next `verified`/`failed` record of the ticket closes it and is the same
 * verification (it gives the round when the opening line had none). A numbered record of a
 * round already listed is that verification again (a restart keeps its round). Every other
 * record, numbered or not, is one more verification, so an unnumbered restart counts twice
 * (fails safe). An unnumbered verification is at least one round above every verification
 * before it, and at least the first round of every accepted grant of the ticket written
 * before it (`atLeast`), so the count can never be lower than the verifications that happened.
 * @returns {{ rounds: Map<number, number>, unknown: number[], verifications: Array<{ line, round: number|null, atLeast: number }>, cutover: number|null, stray: Array<{ line, text }> }}
 *   round -> first line; lines with no round; each verification; the cut-over line; stray lines
 */
export function runLogRounds(runLogText, ticket) {
  const rounds = new Map();
  const unknown = [];
  const records = [];
  const stray = [];
  const lines = String(runLogText).split(/\r?\n/);
  const cut = lines.findIndex((l) => parseRecord(l) !== null);
  const cutover = cut === -1 ? null : cut + 1;
  const grants = readGrants(runLogText);
  const names = namesTicket(ticket);
  const word = new RegExp(`(?:^|[\\s,])${escapeRe(ticket)}(?=$|[\\s,;(])`, 'g');
  const add = (n, no, opens = false) => {
    records.push({ line: no, round: n, opens });
    if (n === null) unknown.push(no);
    else if (!rounds.has(n)) rounds.set(n, no);
  };
  const verifyingText = (text, no) => {
    for (const m of text.matchAll(word)) {
      const after = text.slice(m.index + m[0].length);
      // "<T> round <n>", or the build skill's "<T> verifier launched, round <n> on <sha>".
      const r = /^(?:\s+(?:fresh\s+)?verifier launched,?)?\s+round ([1-9][0-9]*)\b/i.exec(after);
      add(r ? Number(r[1]) : null, no, true);
    }
  };
  const closingText = (kind, text, no) => {
    for (const item of text.split(',')) {
      const t = item.trim();
      const first = t.split(/\s+/)[0];
      if (first.replace(/[:.!]+$/, '') !== ticket) continue;
      const rest = t.slice(first.length).trim();
      const r = ROUND_RE.exec(rest);
      if (r) add(Number(r[1]), no);
      else if (kind === 'verified' || !/^merge (?:check|conflict)\b/i.test(rest)) add(null, no);
    }
  };
  lines.forEach((raw, i) => {
    const no = i + 1;
    const rec = parseRecord(raw);
    if (rec) {
      if (rec.ticket === ticket) add(rec.round, no, rec.event === 'verifying');
      else if (names.test(raw)) stray.push({ line: no, text: raw });
      return;
    }
    const after = cutover !== null && no > cutover;
    const attempt = VERIFICATION_EVENT_RE.test(raw);
    if ((after || attempt) && !grants.lines.has(no) && names.test(raw) && (attempt || VERIFICATION_WORD_RE.test(raw))) {
      stray.push({ line: no, text: raw });
      return;
    }
    if (after || raw.startsWith('  ') || raw.startsWith('#') || !EVENT_RE.test(raw)) return;
    const hits = [...raw.matchAll(VERIFY_WORD_RE)];
    hits.forEach((h, k) => {
      const start = h.index + h[0].length;
      const ends = [raw.length, k + 1 < hits.length ? hits[k + 1].index : raw.length, raw.indexOf(';', start), raw.indexOf('(', start)].filter((e) => e >= start);
      const text = raw.slice(start, Math.min(...ends));
      if (h[1].toLowerCase() === 'verifying') verifyingText(text, no);
      else closingText(h[1].toLowerCase(), text, no);
    });
  });
  return { rounds, unknown, verifications: verificationsOf(records, grants.byTicket.get(ticket) ?? []), cutover, stray };
}

/** Groups a ticket's records into verifications and gives each the round it is at least. */
function verificationsOf(records, grants) {
  const list = [];
  const numbered = (n) => list.find((v) => v.round === n);
  let open = null;
  for (const rec of records) {
    if (rec.opens) {
      open = (rec.round !== null && numbered(rec.round)) || { line: rec.line, round: rec.round };
      if (!list.includes(open)) list.push(open);
      continue;
    }
    const closing = open;
    open = null;
    if (closing && (closing.round === null || rec.round === null || closing.round === rec.round)) {
      if (closing.round === null && rec.round !== null) {
        // The verifying line had no round; its verified/failed line gives it. A round already
        // listed means the same round verified again (a restart), not one more round.
        if (numbered(rec.round)) list.splice(list.indexOf(closing), 1);
        else closing.round = rec.round;
      }
      continue;
    }
    if (rec.round === null || !numbered(rec.round)) list.push({ line: rec.line, round: rec.round });
  }
  let prev = 0;
  return list.map((v) => {
    const floor = Math.max(0, ...grants.filter((g) => g.line < v.line).map((g) => g.a));
    const atLeast = v.round ?? Math.max(prev + 1, floor);
    prev = Math.max(prev, atLeast);
    return { line: v.line, round: v.round, atLeast };
  });
}

/**
 * Throws unless `dir` is an evidence root: a real folder named `evidence` whose entries
 * are all real folders named by a ticket id (dotfiles ignored). The run folder (it holds
 * run-log.md) and a ticket folder (it holds SHA folders) are refused. With `runLogPath`,
 * it must also be that run log's own sibling evidence/ folder.
 */
export function checkEvidenceRoot(dir, runLogPath) {
  let st;
  try {
    st = fs.statSync(dir);
  } catch (err) {
    throw new Error(`the evidence folder ${dir} does not exist (${err.code || err.message})`);
  }
  if (!st.isDirectory() || path.basename(fs.realpathSync(dir)) !== 'evidence') {
    throw new Error(`${dir} is not an evidence root; pass the run folder's evidence/ folder (<run folder>/evidence), which holds one folder per ticket`);
  }
  if (runLogPath !== undefined) {
    const own = path.join(path.dirname(fs.realpathSync(runLogPath)), 'evidence');
    if (fs.realpathSync(dir) !== own) throw new Error(`${dir} is not the evidence root of ${runLogPath}; --evidence must be the run folder's own evidence/ (${own})`);
  }
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (isIgnoredDotfile(e)) continue;
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`${p} is a symbolic link; the evidence root holds only real ticket folders`);
    if (!e.isDirectory() || !TICKET_RE.test(e.name) || SHA_RE.test(e.name)) {
      throw new Error(`${p} is not a ticket folder; is ${dir} really the run folder's evidence/ folder?`);
    }
  }
}

/** Throws when a verdict that can't be read may concern the ticket (its folder, its ticket line, or a grant of it). */
function concerning(ticket, all) {
  const word = ticketWord(ticket);
  const bad = all.find((v) => v.unreadable && (v.folder === ticket || v.ticket === undefined || v.ticket === ticket || (v.grantedBy !== undefined && word.test(v.grantedBy))));
  if (bad) throw new Error(`${bad.unreadable}; it may be a verdict of ${ticket}, so it can't be left out of the count`);
}

/**
 * Throws when the evidence and the run log disagree about a ticket's verdicts, or when a
 * verdict of the ticket is filed under another ticket, or one grant of the ticket is cited
 * twice for one round anywhere under the evidence root.
 */
function crossCheck(ticket, verdicts, log, all) {
  concerning(ticket, all);
  const misfiled = all.find((v) => (v.ticket === ticket) !== (v.folder === ticket));
  if (misfiled) throw new Error(`${misfiled.file} is filed under ${misfiled.folder} but its ticket is ${JSON.stringify(misfiled.ticket)}; a verdict counts only in its own ticket's folder`);
  const cites = new Map();
  for (const v of all) {
    const m = typeof v.grantedBy === 'string' && (GRANTED_BY_DFY_RE.exec(v.grantedBy) || GRANTED_BY_OWNER_RE.exec(v.grantedBy));
    if (!m || m[1] !== ticket) continue;
    const key = `${v.grantedBy} round ${v.round}`;
    if (cites.has(key)) throw new Error(`"${v.grantedBy}" is cited for round ${v.round} twice (${cites.get(key)} and ${v.file}); a grant covers one verdict per round`);
    cites.set(key, v.file);
  }
  const have = new Set(verdicts.map((v) => v.round));
  for (const [r, no] of log.rounds) {
    if (!have.has(r)) throw new Error(`the run log records round ${r} of ${ticket} (line ${no}), but the evidence has no verdict for that round; the evidence and the run log disagree`);
  }
  // Each numbered round takes one verdict of that round; each verification with no round
  // number takes a distinct remaining verdict of at least the round it must be (T56), the
  // lowest first, so a lost bundle or a verdict with too low a round is never read as fine.
  const pool = [...verdicts];
  for (const r of log.rounds.keys()) pool.splice(pool.findIndex((v) => v.round === r), 1);
  const open = log.verifications.filter((v) => v.round === null).sort((a, b) => a.atLeast - b.atLeast || a.line - b.line);
  for (const u of open) {
    const fits = pool.filter((v) => v.round >= u.atLeast).sort((a, b) => a.round - b.round)[0];
    if (!fits) throw new Error(`the run log records a verification of ${ticket} with no round number (line ${u.line}); it is round ${u.atLeast} or later, but no verdict of ${ticket} of round ${u.atLeast} or later is left for it; the evidence and the run log disagree (is a bundle lost, or does a verdict carry too low a round?)`);
    pool.splice(pool.indexOf(fits), 1);
  }
  const unrecorded = pool.find((v) => !log.rounds.has(v.round));
  if (unrecorded) throw new Error(`${unrecorded.file} (round ${unrecorded.round}) has no record in the run log; the evidence and the run log disagree`);
}

/**
 * The round and granted_by rules of the accepted grammar (W9). The verdict alone settles
 * the pairing, both granted_by forms and the ticket match; `grants` (readGrants of the run
 * log) adds the grant checks; `others` (the ticket's other verdicts) adds uniqueness.
 */
function checkRound(text, data, { grants, others } = {}) {
  const errors = [];
  const round = data.round;
  if (!isRound(round)) return errors;
  const has = Object.hasOwn(data, 'granted_by');
  const gb = data.granted_by;
  const gbLine = frontmatterLine(text, 'granted_by');
  if (round <= 2) {
    if (has) errors.push({ line: gbLine, message: `"granted_by" must be left out for round ${round}; only an extra round (3 and up) cites a grant` });
    return errors;
  }
  if (!has || gb === null) {
    errors.push({ line: frontmatterLine(text, 'round'), message: `"round" must be 1 or 2 unless granted_by cites the run-log grant for this extra round (round ${round} has none)` });
    return errors;
  }
  const raw = text.split(/\r?\n/)[gbLine - 1] ?? '';
  const forms = '"decided-for-you <ticket>-dfy" (round 3 only) or "owner <ticket>-g<n>"';
  if (typeof gb !== 'string' || !/^granted_by:\s*["']/.test(raw)) {
    errors.push({ line: gbLine, message: `"granted_by" must be a quoted string citing one grant: ${forms}` });
    return errors;
  }
  const dfy = GRANTED_BY_DFY_RE.exec(gb);
  const owner = GRANTED_BY_OWNER_RE.exec(gb);
  if (!dfy && !owner) {
    errors.push({ line: gbLine, message: `"granted_by" is "${clip(gb, 80)}"; it must be ${forms}` });
    return errors;
  }
  const cited = (dfy || owner)[1];
  if (cited !== data.ticket) {
    errors.push({ line: gbLine, message: `"granted_by" cites a grant of ${cited}, but this verdict is for ${data.ticket}` });
    return errors;
  }
  if (dfy && round !== 3) {
    errors.push({ line: gbLine, message: `"decided-for-you ${cited}-dfy" covers round 3 only; round ${round} needs an owner grant ("owner ${cited}-g<n>")` });
    return errors;
  }
  if (grants) {
    const id = dfy ? `${cited}-dfy` : `${cited}-g${Number(owner[2])}`;
    const grant = (grants.byTicket.get(cited) ?? []).find((g) => g.id === id);
    if (!grant) {
      const bad = grantProblems(grants, cited).malformed.map((m) => `line ${m.line}: ${m.message}`);
      const what = dfy ? `coordinator grant ${id} (the ticket's first accepted decided-for-you: extra-round line)` : `owner grant ${id} (an accepted owner-grant line)`;
      errors.push({ line: gbLine, message: `the run log has no ${what}${bad.length ? `; malformed grant lines for ${cited}, which grant nothing: ${bad.join('; ')}` : ''}` });
    } else if (round < grant.a || round > grant.b) {
      errors.push({ line: gbLine, message: `${id} covers ${span(grant)}, not round ${round}` });
    }
  }
  if (others) {
    const dup = others.find((o) => o.round === round);
    if (dup) errors.push({ line: frontmatterLine(text, 'round'), message: `another verdict of ${data.ticket} already has round ${round} (${dup.file}); a grant covers one verdict per round` });
  }
  return errors;
}

/**
 * The next round of a ticket and the grant that allows it (the round gate). The count
 * comes from both sources and the higher wins: the rounds the run log records for the
 * ticket (append-only, authoritative) and the ticket's verdicts. When they disagree (a
 * recorded round with no verdict, a verdict with no record, records but no verdicts), or a
 * verdict is filed in the wrong place, or a grant is cited twice for one round, it throws.
 * Rounds 1 and 2 need no grant; round 3 and up need an accepted grant that covers it.
 * `runLogPath`, when given, must be the run folder whose evidence/ `evidenceDir` is.
 * @returns {{ ok: boolean, round: number, grant?: object, grantedBy?: string, malformed, mentions }}
 */
export function nextRound(ticket, runLogText, evidenceDir, runLogPath) {
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) throw new Error(`"${ticket}" is not a ticket id (letters, digits, ".", "_", "-")`);
  checkEvidenceRoot(evidenceDir, runLogPath);
  const grants = readGrants(runLogText);
  const log = runLogRounds(runLogText, ticket);
  if (log.stray.length) {
    const s = log.stray[0];
    const since = log.cutover !== null && s.line > log.cutover ? `from the cut-over (line ${log.cutover}, the first fixed-form record) on, only records written by "evidence.mjs record" count` : 'a "verification" line must be the exact form written by "evidence.mjs record"';
    throw new Error(`${path.basename(runLogPath ?? 'run-log.md')} line ${s.line} names ${ticket} with a verification word but is not a verification record (${clip(s.text, 120)}); ${since}, so this line can't be counted and the gate can't tell the round. Ask the owner how to settle it.`);
  }
  const { verdicts } = ticketVerdicts(evidenceDir, ticket);
  const firstRecord = Math.min(...log.rounds.values(), ...log.unknown);
  if (verdicts.length === 0 && Number.isFinite(firstRecord)) {
    const where = fs.existsSync(path.join(evidenceDir, ticket)) ? `${ticket} has no verdicts in ${evidenceDir}` : `${ticket} has no folder in ${evidenceDir}`;
    throw new Error(`${where}, but the run log has a verification of it (line ${firstRecord}); is --evidence the run folder's evidence/ folder, or are bundles missing?`);
  }
  crossCheck(ticket, verdicts, log, allVerdicts(evidenceDir));
  const top = Math.max(0, ...verdicts.map((v) => v.round), ...log.rounds.keys(), ...log.verifications.map((v) => v.atLeast));
  const round = top + 1;
  const out = { round, ...grantProblems(grants, ticket) };
  if (round <= 2) return { ok: true, ...out };
  const grant = grantFor(grants, ticket, round);
  if (!grant) return { ok: false, ...out };
  return { ok: true, grant, grantedBy: citation(grant), ...out };
}

/** Thrown for bad `record` input (exit 2), as opposed to a refusal (exit 1). */
export class RecordUsageError extends Error {}

/** The fixed-form record line for the given fields, after checking each one. */
export function recordLine({ ticket, event, round, commit, note }, now = new Date()) {
  const bad = (m) => {
    throw new RecordUsageError(m);
  };
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) bad(`"${ticket}" is not a ticket id (letters, digits, ".", "_", "-")`);
  if (!RECORD_EVENTS.includes(event)) bad(`"${event}" is not a record event; use ${RECORD_EVENTS.join(', ')}`);
  if (typeof round !== 'string' || !/^[1-9][0-9]*$/.test(round) || !Number.isSafeInteger(Number(round))) bad(`--round "${round}" is not a positive whole number`);
  if (typeof commit !== 'string' || !SHA_RE.test(commit)) bad(`--commit "${commit}" is not a full 40-character lowercase SHA; use the output of git rev-parse <commit>`);
  if (note !== undefined && (!/^\S[^\r\n]*$/.test(note) || note.trim() === '')) bad('--note must be one line of text that starts with a non-space character');
  const line = `${now.toISOString().slice(0, 16)}Z verification ${ticket} ${event} round ${Number(round)} commit ${commit}${note === undefined ? '' : `; ${note.trimEnd()}`}`;
  if (!parseRecord(line)) bad(`the record would not be in the fixed form: ${line}`);
  return line;
}

/** The round count the run log records for a ticket: never lowered by an unknown record. */
export function recordedCount(runLogText, ticket) {
  const log = runLogRounds(runLogText, ticket);
  return Math.max(0, ...log.rounds.keys(), ...log.verifications.map((v) => v.atLeast));
}

/**
 * Appends one fixed-form verification record to the run log under its lock
 * (<run-log>.lock, the tickets script's lock rules), after refusing a round lower than the
 * ticket's current count. Returns the line written.
 */
export function appendRecord(runLogPath, fields, { now = new Date() } = {}) {
  const line = recordLine(fields, now);
  const dir = path.dirname(path.resolve(runLogPath));
  return withLock(dir, path.basename(runLogPath), 'evidence-record', () => {
    let text;
    try {
      text = fs.readFileSync(runLogPath, 'utf8');
    } catch (err) {
      throw new Error(`cannot read the run log ${runLogPath}: ${err.message}`);
    }
    const count = recordedCount(text, fields.ticket);
    if (Number(fields.round) < count) {
      throw new Error(`round ${Number(fields.round)} is lower than ${fields.ticket}'s current count (round ${count}) in ${runLogPath}; a record never lowers the count. Nothing written.`);
    }
    fs.appendFileSync(runLogPath, `${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`);
    return line;
  });
}

/** <run folder>/evidence/<ticket>/<sha>/, after checking the ticket id and the SHA. */
export function bundleDir(runFolder, ticket, commit) {
  if (typeof runFolder !== 'string' || runFolder === '') throw new Error('the run folder is missing');
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) throw new Error(`"${ticket}" is not a ticket id (letters, digits, ".", "_", "-")`);
  if (typeof commit !== 'string' || !SHA_RE.test(commit)) {
    throw new Error(`"${commit}" is not a full 40-character lowercase SHA; use the output of git rev-parse <commit>`);
  }
  return path.join(path.resolve(runFolder), 'evidence', ticket, commit);
}

/**
 * Creates the bundle folder with screenshots/ and logs/. A folder that already exists for
 * the same ticket and commit is never overwritten silently, so a second round can't erase
 * the first: it is refused unless `replace` is set (a deliberate re-run of the same
 * verification). A second round on a new commit gets its own folder anyway.
 */
export function createBundle(runFolder, ticket, commit, { replace = false } = {}) {
  const dir = bundleDir(runFolder, ticket, commit);
  if (fs.existsSync(dir)) {
    if (!replace) {
      throw new Error(`a bundle for ${ticket} at ${commit.slice(0, 7)} already exists (${dir}); a new round needs a new commit, or pass --replace to discard it and verify this commit again`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(dir, 'screenshots'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  return dir;
}

function frontmatterLine(text, key) {
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length && lines[i] !== '---'; i++) {
    if (lines[i].startsWith(`${key}:`)) return i + 1;
  }
  return 1;
}

/** The body's ## sections and ### blocks, skipping fenced code. */
function parseBody(body, bodyLine) {
  const lines = body.split(/\r?\n/);
  const sections = [];
  let fence = null;
  lines.forEach((line, i) => {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      if (fence === null) fence = f[1];
      else if (f[1] === fence) fence = null;
    }
    const m = fence === null && !f ? /^##\s+(.*?)\s*$/.exec(line) : null;
    if (m && !line.startsWith('###')) sections.push({ name: m[1], line: bodyLine + i, lines: [] });
    else if (sections.length) sections[sections.length - 1].lines.push({ text: line, line: bodyLine + i, inFence: fence !== null || !!f });
  });
  return sections;
}

function plain(s) {
  return s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(s, n = 140) {
  return s.length > n ? `${s.slice(0, n - 3)}...` : s;
}

function parseItems(section, errors) {
  const items = [];
  let cur = null;
  for (const l of section.lines) {
    if (!l.inFence && l.text.startsWith('### ')) {
      const m = /^###\s+([0-9]+)\.\s+(.+?)\s*$/.exec(l.text);
      if (!m) errors.push({ line: l.line, message: `"${l.text}" must be "### <number>. <item>", numbered as in the brief` });
      cur = { number: m ? Number(m[1]) : null, title: m ? plain(m[2]) : plain(l.text.slice(4)), line: l.line, text: [] };
      items.push(cur);
    } else if (cur) {
      cur.text.push(l.text);
    }
  }
  for (const it of items) {
    const body = it.text.join('\n');
    const m = /\*\*\s*(pass|fail|not verified|taste)\s*[.:]?\s*\*\*([^\n]*)/i.exec(body);
    if (!m) {
      errors.push({ line: it.line, message: `item ${it.number ?? '?'} has no status; write **pass.**, **fail.**, **not verified.** or **taste.**` });
      continue;
    }
    it.status = m[1].toLowerCase();
    const label = /^\s*(?:Why|Try|How to try)\s*:\s*(.+)$/im.exec(body);
    const rest = plain(m[2]).replace(/^[.:\s]+/, '');
    it.reason = label ? plain(label[1]) : (/^(.*?[.!?])(?:\s|$)/.exec(rest) || [null, rest])[1].replace(/[.!?]$/, '');
    // The layer field: "Layer <layers>." at the start of the item's text. Only it decides
    // whether the item drives the app; "L2" elsewhere in the proof doesn't count.
    const layer = /^\s*Layer\s+([^.\n]+)/m.exec(body);
    if (!layer) {
      errors.push({ line: it.line, message: `item ${it.number ?? '?'} has no layer; start its text with "Layer L0.", "Layer L1.", "Layer L2." or "Layer L3 taste."` });
      it.layerL2 = false;
    } else {
      it.layer = layer[1].trim();
      it.layerL2 = /\bL2\b/.test(it.layer);
    }
  }
  return items;
}

/**
 * Validates a verdict.md text against docs/contracts/evidence.md.
 * `opts.grants` (readGrants of the run log) checks that the grant an extra round cites
 * exists, is accepted and covers the round; `opts.others` (the ticket's other verdicts,
 * { file, round }) enforces one verdict per round above 2. Without them only what the
 * verdict alone settles is checked; the command line never leaves them out for round 3+.
 * @returns {{ ok: boolean, errors: Array<{ line: number, message: string }>, data?: object, items?: Array, sections?: Array }}
 */
export function validateVerdict(text, opts = {}) {
  const errors = [];
  let fm;
  try {
    fm = parseFrontmatter(text);
  } catch (err) {
    return { ok: false, errors: [{ line: err.line || 1, message: err.reason || err.message }] };
  }
  const { data, body, bodyLine } = fm;

  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(KEYS, key) && !OPTIONAL_KEYS.has(key)) errors.push({ line: frontmatterLine(text, key), message: `unknown frontmatter key "${key}"` });
  }
  for (const [key, [check, want]] of Object.entries(KEYS)) {
    if (!Object.hasOwn(data, key)) errors.push({ line: 1, message: `frontmatter key "${key}" is missing` });
    else if (!check(data[key])) errors.push({ line: frontmatterLine(text, key), message: `"${key}" must be ${want}` });
  }
  errors.push(...checkRound(text, data, opts));
  const counts = ['items_pass', 'items_fail', 'items_not_verified', 'items_taste'];
  if (counts.every((k) => isInt(data[k])) && isInt(data.items_total)) {
    const sum = counts.reduce((a, k) => a + data[k], 0);
    if (sum !== data.items_total) {
      errors.push({ line: frontmatterLine(text, 'items_total'), message: `items_pass + items_fail + items_not_verified + items_taste is ${sum}, but items_total is ${data.items_total}` });
    }
  }
  if (data.verdict === 'pass') {
    const why = [];
    if (data.doctor === 'fail') why.push('doctor is fail');
    if (data.items_fail !== 0) why.push('items_fail is not 0');
    if (data.formal_fail !== 0) why.push('formal_fail is not 0');
    if (data.tampering !== 'clean') why.push('tampering is not clean');
    if (why.length) errors.push({ line: frontmatterLine(text, 'verdict'), message: `verdict pass is not allowed: ${why.join(', ')}` });
  }

  const sections = parseBody(body, bodyLine);
  const seen = new Map();
  for (const s of sections) {
    if (!SECTIONS.includes(s.name)) errors.push({ line: s.line, message: `unknown section "## ${s.name}"; verdict.md has exactly: ${SECTIONS.map((n) => `## ${n}`).join(', ')}` });
    else if (seen.has(s.name)) errors.push({ line: s.line, message: `section "## ${s.name}" appears twice` });
    else seen.set(s.name, s);
  }
  for (const name of SECTIONS) {
    if (!seen.has(name)) errors.push({ line: bodyLine, message: `missing section "## ${name}"` });
  }
  const present = sections.filter((s) => SECTIONS.includes(s.name)).map((s) => s.name);
  const expectedOrder = SECTIONS.filter((n) => seen.has(n));
  const firstSeen = [...new Set(present)];
  if (firstSeen.join('\n') !== expectedOrder.join('\n')) {
    errors.push({ line: bodyLine, message: `sections are out of order; the order is: ${SECTIONS.join(', ')}` });
  }
  for (const [name, s] of seen) {
    if (!s.lines.some((l) => l.text.trim() !== '')) errors.push({ line: s.line, message: `section "## ${name}" is empty; write None. if there is nothing to report` });
  }

  let items = [];
  if (seen.has('Done when')) {
    const s = seen.get('Done when');
    items = parseItems(s, errors);
    if (isInt(data.items_total) && items.length !== data.items_total) {
      errors.push({ line: s.line, message: `"## Done when" has ${items.length} item blocks, but items_total is ${data.items_total}` });
    }
    const keyOf = { pass: 'items_pass', fail: 'items_fail', 'not verified': 'items_not_verified', taste: 'items_taste' };
    for (const st of STATUSES) {
      const n = items.filter((it) => it.status === st).length;
      if (items.every((it) => it.status) && isInt(data[keyOf[st]]) && n !== data[keyOf[st]]) {
        errors.push({ line: s.line, message: `${n} items are marked ${st}, but ${keyOf[st]} is ${data[keyOf[st]]}` });
      }
    }
    if (data.doctor === 'n/a') {
      const l2 = items.find((it) => it.layerL2);
      if (l2) errors.push({ line: l2.line, message: `doctor is n/a, but item ${l2.number} is checked at layer L2; the Doctor must run` });
    }
  }
  return { ok: errors.length === 0, errors, data, items, sections: [...seen.values()] };
}

/** The summary of at most 15 lines, from a valid verdict (validateVerdict's result). */
export function summarize(v) {
  const d = v.data;
  const head = [
    `${d.ticket} ${d.verdict} on ${d.commit.slice(0, 7)} (round ${d.round}, ${d.duration_min} min)`,
    `Done when: ${d.items_pass} pass, ${d.items_fail} fail, ${d.items_not_verified} not verified, ${d.items_taste} taste`,
    `Formal: ${d.formal_pass} pass, ${d.formal_fail} fail`,
  ];
  if (d.tampering === 'clean') {
    head.push('Tampering: clean');
  } else {
    const s = v.sections.find((x) => x.name === 'Tampering check');
    const first = s ? s.lines.map((l) => plain(l.text)).find((t) => t !== '') : '';
    head.push(`Tampering: ${clip(first || 'found')}`);
  }
  const label = { fail: 'Fail', 'not verified': 'Not verified', taste: 'Taste' };
  const per = [];
  for (const st of ['fail', 'not verified', 'taste']) {
    for (const it of v.items.filter((x) => x.status === st)) {
      const title = it.title.replace(/^taste item:\s*/i, '');
      per.push(clip(`${label[st]} ${it.number}: ${title}${it.reason ? `: ${it.reason}` : ''}`));
    }
  }
  const tail = `Bundle: evidence/${d.ticket}/${d.commit}/`;
  const room = SUMMARY_MAX_LINES - head.length - 1;
  let shown = per;
  if (per.length > room) {
    shown = per.slice(0, room - 1);
    shown.push(`... ${per.length - (room - 1)} more in the bundle`);
  }
  return [...head, ...shown, tail].join('\n');
}

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = path.join(rel, e.name);
    if (e.isSymbolicLink()) throw new Error(`${r} is a symbolic link; a bundle holds only real files`);
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push(r);
    else throw new Error(`${r} is not a regular file`);
  }
  return out;
}

/**
 * Scrubs every text file in the bundle in place. Images are skipped; any other file must
 * be UTF-8 text, or this throws, so nothing unscrubbed is left behind silently.
 * @returns {Array<{ file: string, id: string, line: number }>}
 */
export function scrubBundle(dir, extra = []) {
  const redactions = [];
  for (const rel of walk(dir)) {
    if (BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
    const abs = path.join(dir, rel);
    const buf = fs.readFileSync(abs);
    const text = buf.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(buf) || text.includes('\0')) {
      throw new Error(`${rel} is not UTF-8 text and not an image (${[...BINARY_EXTENSIONS].join(', ')}); it can't be scrubbed, so remove it or save it as text`);
    }
    const r = scrub(text, { extra });
    if (r.report.length) {
      fs.writeFileSync(abs, r.text);
      for (const x of r.report) redactions.push({ file: rel, ...x });
    }
  }
  return redactions;
}

/**
 * What validateVerdict needs to check an extra round (3 and up): the run log's grants and
 * the ticket's other verdicts. `runLog` and `evidence` paths default to the run folder the
 * verdict sits in (<run folder>/evidence/<ticket>/<sha>/verdict.md). When either can't be
 * read for a round above 2, an error says so: the round is never assumed granted.
 * @returns {{ opts: { grants?, others? }, errors: Array<{ line, message }> }}
 */
export function extraRoundContext(text, verdictPath, { runLog, evidence } = {}) {
  let data;
  try {
    ({ data } = parseFrontmatter(text));
  } catch {
    return { opts: {}, errors: [] };
  }
  if (!isRound(data.round) || data.round <= 2 || typeof data.ticket !== 'string' || !TICKET_RE.test(data.ticket)) return { opts: {}, errors: [] };
  const errors = [];
  const line = frontmatterLine(text, 'round');
  const bundle = path.dirname(path.resolve(verdictPath));
  const inRun = SHA_RE.test(path.basename(bundle)) && path.basename(path.dirname(path.dirname(bundle))) === 'evidence';
  const runLogPath = runLog ?? (inRun ? path.join(path.dirname(path.dirname(path.dirname(bundle))), 'run-log.md') : undefined);
  const evidenceDir = evidence ?? (inRun ? path.dirname(path.dirname(bundle)) : undefined);
  const opts = {};
  let runLogText;
  if (runLogPath === undefined) {
    errors.push({ line, message: `round ${data.round} is an extra round; its grant can't be checked without the run log (pass --run-log <run-log.md>)` });
  } else {
    try {
      runLogText = fs.readFileSync(runLogPath, 'utf8');
      opts.grants = readGrants(runLogText);
    } catch (err) {
      errors.push({ line, message: `round ${data.round} is an extra round; cannot read the run log ${runLogPath} to check its grant: ${err.message}` });
    }
  }
  if (evidenceDir === undefined) {
    errors.push({ line, message: `round ${data.round} is an extra round; one verdict per round can't be checked without the ticket's other verdicts (pass --evidence <run folder>/evidence)` });
  } else {
    try {
      // The run log's own evidence/ only; every bundle of the ticket read strictly; and
      // every verdict of the ticket anywhere under the root counts for uniqueness.
      checkEvidenceRoot(evidenceDir, runLogText === undefined ? undefined : runLogPath);
      ticketVerdicts(evidenceDir, data.ticket);
      const self = fs.existsSync(verdictPath) ? fs.realpathSync(verdictPath) : path.resolve(verdictPath);
      const all = allVerdicts(evidenceDir).filter((o) => fs.realpathSync(o.file) !== self);
      concerning(data.ticket, all);
      const misfiled = all.find((v) => (v.ticket === data.ticket) !== (v.folder === data.ticket));
      if (misfiled) throw new Error(`${misfiled.file} is filed under ${misfiled.folder} but its ticket is ${JSON.stringify(misfiled.ticket)}; a verdict counts only in its own ticket's folder`);
      opts.others = all.filter((o) => !o.unreadable && o.ticket === data.ticket);
    } catch (err) {
      errors.push({ line, message: err.message });
    }
  }
  return { opts, errors };
}

/**
 * For a verdict.md inside a bundle (<run folder>/evidence/<ticket>/<sha>/verdict.md): its
 * `ticket` must be the folder's ticket and its `commit` the folder's SHA, at any round.
 */
export function folderErrors(text, verdictPath) {
  const bundle = path.dirname(path.resolve(verdictPath));
  if (!SHA_RE.test(path.basename(bundle)) || path.basename(path.dirname(path.dirname(bundle))) !== 'evidence') return [];
  let data;
  try {
    ({ data } = parseFrontmatter(text));
  } catch {
    return [];
  }
  const errors = [];
  const folder = path.basename(path.dirname(bundle));
  if (data.ticket !== folder) errors.push({ line: frontmatterLine(text, 'ticket'), message: `ticket is ${JSON.stringify(data.ticket)} but the verdict is filed under ${folder}; a verdict counts only in its own ticket's folder` });
  if (data.commit !== path.basename(bundle)) errors.push({ line: frontmatterLine(text, 'commit'), message: `commit does not match the bundle folder ${path.basename(bundle)}` });
  return errors;
}

/** Scrubs a bundle, then validates its verdict.md against the folder it is in. */
export function finishBundle(dir, extra = []) {
  const abs = path.resolve(dir);
  const commit = path.basename(abs);
  const ticket = path.basename(path.dirname(abs));
  const errors = [];
  if (!SHA_RE.test(commit) || path.basename(path.dirname(path.dirname(abs))) !== 'evidence') {
    throw new Error(`${dir} is not a bundle folder (<run folder>/evidence/<ticket>/<full commit SHA>/)`);
  }
  const redactions = scrubBundle(abs, extra);
  const verdictPath = path.join(abs, 'verdict.md');
  if (!fs.existsSync(verdictPath)) {
    return { ok: false, redactions, errors: [{ file: 'verdict.md', line: 1, message: 'verdict.md is missing' }] };
  }
  const text = fs.readFileSync(verdictPath, 'utf8');
  const ctx = extraRoundContext(text, verdictPath, {});
  const v = validateVerdict(text, ctx.opts);
  for (const e of [...ctx.errors, ...v.errors]) errors.push({ file: 'verdict.md', ...e });
  if (v.data && v.data.ticket !== ticket) errors.push({ file: 'verdict.md', line: 1, message: `ticket is "${v.data.ticket}" but the folder is for ${ticket}` });
  if (v.data && v.data.commit !== commit) errors.push({ file: 'verdict.md', line: 1, message: 'commit does not match the folder name' });
  const ok = errors.length === 0;
  return { ok, redactions, errors, summary: ok ? summarize(v) : undefined };
}

// ---- Command line ----

const USAGE = `usage:
  node scripts/evidence.mjs create --run-folder <dir> --ticket <id> --commit <full sha> [--replace]
  node scripts/evidence.mjs validate <verdict.md> [--run-log <run-log.md>] [--evidence <run folder>/evidence]
  node scripts/evidence.mjs finish <bundle folder>
  node scripts/evidence.mjs rounds <ticket> --run-log <run-log.md> --evidence <run folder>/evidence
  node scripts/evidence.mjs record <ticket> <verifying|verified|failed> --round <n> --commit <full sha> --run-log <run-log.md> [--note <text>]`;

function usage(message) {
  process.stderr.write(`evidence: ${message}\n${USAGE}\n`);
  process.exit(2);
}

/** Splits "--name value" options (only those in `known`) from positional arguments. */
function parseOptions(args, known) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    if (!known.includes(a)) usage(`unknown option "${a}"`);
    if (args[i + 1] === undefined || args[i + 1] === '') usage(`${a} needs a value`);
    if (Object.hasOwn(opts, a.slice(2))) usage(`${a} is given twice`);
    opts[a.slice(2)] = args[++i];
  }
  return { positional, opts };
}

function fail(message) {
  process.stderr.write(`evidence: ${message}\n`);
  process.exit(1);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  if (cmd === 'create') {
    const opts = {};
    for (let i = 0; i < rest.length; i += 2) {
      const k = rest[i];
      if (k === '--replace') {
        opts.replace = true;
        i -= 1;
        continue;
      }
      if (!['--run-folder', '--ticket', '--commit'].includes(k)) usage(`unknown option "${k}"`);
      if (rest[i + 1] === undefined) usage(`${k} needs a value`);
      opts[k.slice(2)] = rest[i + 1];
    }
    for (const k of ['run-folder', 'ticket', 'commit']) if (!opts[k]) usage(`--${k} is required`);
    try {
      process.stdout.write(`${createBundle(opts['run-folder'], opts.ticket, opts.commit, { replace: opts.replace === true })}\n`);
    } catch (err) {
      fail(err.message);
    }
  } else if (cmd === 'validate') {
    const { positional, opts } = parseOptions(rest, ['--run-log', '--evidence']);
    if (positional.length !== 1) usage('validate takes one verdict.md path');
    const file = positional[0];
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      fail(`cannot read ${file}: ${err.message}`);
    }
    const ctx = extraRoundContext(text, file, { runLog: opts['run-log'], evidence: opts.evidence });
    const v = validateVerdict(text, ctx.opts);
    const errors = [...folderErrors(text, file), ...ctx.errors, ...v.errors];
    if (errors.length) {
      for (const e of errors) process.stdout.write(`${file}:${e.line}: error: ${e.message}\n`);
      process.exit(1);
    }
    process.stdout.write(`${summarize(v)}\n`);
  } else if (cmd === 'rounds') {
    const { positional, opts } = parseOptions(rest, ['--run-log', '--evidence']);
    if (positional.length !== 1) usage('rounds takes one ticket id');
    for (const k of ['run-log', 'evidence']) if (!opts[k]) usage(`--${k} is required`);
    const ticket = positional[0];
    let r;
    try {
      const runLog = fs.readFileSync(opts['run-log'], 'utf8');
      r = nextRound(ticket, runLog, opts.evidence, opts['run-log']);
    } catch (err) {
      fail(`refused: ${err.message}`);
    }
    for (const m of r.malformed) process.stderr.write(`rounds: ${opts['run-log']}:${m.line}: malformed grant or decided-for-you line, grants nothing: ${m.message}\n`);
    for (const m of r.mentions) process.stderr.write(`rounds: ${opts['run-log']}:${m.line}: free text about a grant, not a grant line; it grants nothing\n`);
    if (!r.ok) {
      const need = r.round === 3
        ? `round 3 needs ${ticket}'s first decided-for-you: extra-round line or an owner-grant line covering it`
        : `round ${r.round} needs an owner-grant line covering it, written only when the owner grants it`;
      fail(`refused: ${ticket} round ${r.round} has no accepted grant in the run log; ${need} (run-log.md). Do not launch it; block the ticket and ask the owner.`);
    }
    process.stdout.write(`round: ${r.round}\n`);
    if (r.grantedBy) process.stdout.write(`granted_by: "${r.grantedBy}"\n`);
  } else if (cmd === 'record') {
    const { positional, opts } = parseOptions(rest, ['--round', '--commit', '--run-log', '--note']);
    if (positional.length !== 2) usage('record takes a ticket id and an event (verifying, verified or failed)');
    for (const k of ['round', 'commit', 'run-log']) if (!opts[k]) usage(`--${k} is required`);
    let line;
    try {
      line = appendRecord(opts['run-log'], { ticket: positional[0], event: positional[1], round: opts.round, commit: opts.commit, note: opts.note });
    } catch (err) {
      if (err instanceof RecordUsageError) usage(err.message);
      fail(`refused: ${err.message}`);
    }
    process.stdout.write(`${line}\n`);
  } else if (cmd === 'finish') {
    if (rest.length !== 1) usage('finish takes one bundle folder');
    let result;
    try {
      result = finishBundle(rest[0], loadDomainPatterns(scrubDeps));
    } catch (err) {
      fail(err.message);
    }
    for (const r of result.redactions) process.stderr.write(`scrub: ${r.id} at ${r.file} line ${r.line}\n`);
    process.stderr.write(`scrub: ${result.redactions.length} redaction${result.redactions.length === 1 ? '' : 's'} in the bundle\n`);
    if (!result.ok) {
      for (const e of result.errors) process.stdout.write(`${path.join(rest[0], e.file)}:${e.line}: error: ${e.message}\n`);
      process.exit(1);
    }
    process.stdout.write(`${result.summary}\n`);
  } else {
    usage(cmd ? `unknown command "${cmd}"` : 'a command is required');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
