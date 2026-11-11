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
// Exit 2: bad usage.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './lib/frontmatter.mjs';
import { scrub, loadDomainPatterns, defaultDeps as scrubDeps } from './scrub.mjs';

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
 * @returns {{ byTicket: Map<string, Array<{id, kind, a, b, line}>>, malformed: Array<{line, ticket, message}>, mentions: Array<{line, text}> }}
 */
export function readGrants(text) {
  const byTicket = new Map();
  const dfySeen = new Set();
  const malformed = [];
  const mentions = [];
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
  return { byTicket, malformed, mentions };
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

/**
 * The round of every verdict.md under <evidence dir>/<ticket>/<sha>/, and the bundle
 * folders with no verdict.md yet. Throws when a verdict's round can't be read, so a
 * broken verdict never hides a round.
 */
export function ticketVerdicts(evidenceDir, ticket, runLogText) {
  checkEvidenceRoot(evidenceDir);
  const dir = path.join(evidenceDir, ticket);
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`cannot read ${dir}: ${err.message}`);
    // No folder means no verdicts only when the run log never sent the ticket to a verifier.
    const seen = runLogText === undefined ? undefined : verificationLine(runLogText, ticket);
    if (seen) throw new Error(`${ticket} has no folder in ${evidenceDir}, but the run log has a verification of it (line ${seen}); is --evidence the run folder's evidence/ folder?`);
    return { verdicts: [] };
  }
  if (st.isSymbolicLink()) throw new Error(`${dir} is a symbolic link; a ticket folder must be a real folder`);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder`);
  const verdicts = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const bundle = path.join(dir, e.name);
    // Every entry counts: anything that is not a plain <sha> folder holding verdict.md is
    // refused, so nothing unknown is ever read as "no verdict".
    if (e.isSymbolicLink()) throw new Error(`${bundle} is a symbolic link; a bundle must be a real <full commit SHA> folder`);
    if (!e.isDirectory() || !SHA_RE.test(e.name)) throw new Error(`${bundle} is not a bundle folder (a folder named by the full 40-character commit SHA)`);
    const names = fs.readdirSync(bundle);
    const file = path.join(bundle, 'verdict.md');
    if (!names.includes('verdict.md')) throw new Error(`${bundle} has no verdict.md; a verification may still be running, or the bundle is broken`);
    const fst = fs.lstatSync(file);
    if (fst.isSymbolicLink()) throw new Error(`${file} is a symbolic link; verdict.md must be a real file`);
    if (!fst.isFile()) throw new Error(`${file} is not a file`);
    let round;
    try {
      round = parseFrontmatter(fs.readFileSync(file, 'utf8')).data.round;
    } catch (err) {
      throw new Error(`cannot read the round of ${file}: ${err.reason || err.message}`);
    }
    if (!isRound(round)) throw new Error(`${file} has no valid round (round: ${JSON.stringify(round)}); fix it before counting rounds`);
    verdicts.push({ file, round });
  }
  return { verdicts };
}

const VERIFICATION_EVENTS = new Set(['verifying', 'verified', 'failed']);

/** The line number of the run log's first verifying, verified or failed line for a ticket, or 0. */
export function verificationLine(runLogText, ticket) {
  const lines = String(runLogText).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ev = EVENT_RE.exec(lines[i]);
    if (ev && VERIFICATION_EVENTS.has(ev[2]) && ev[3] === ticket) return i + 1;
  }
  return 0;
}

/**
 * Throws unless `dir` is an evidence root: a real folder named `evidence` whose entries
 * are all real folders named by a ticket id. The run folder (it holds run-log.md) and a
 * ticket folder (it holds SHA folders) are refused, so a wrong path never reads as "no
 * verdicts".
 */
export function checkEvidenceRoot(dir) {
  let st;
  try {
    st = fs.statSync(dir);
  } catch (err) {
    throw new Error(`the evidence folder ${dir} does not exist (${err.code || err.message})`);
  }
  if (!st.isDirectory() || path.basename(fs.realpathSync(dir)) !== 'evidence') {
    throw new Error(`${dir} is not an evidence root; pass the run folder's evidence/ folder (<run folder>/evidence), which holds one folder per ticket`);
  }
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`${p} is a symbolic link; the evidence root holds only real ticket folders`);
    if (!e.isDirectory() || !TICKET_RE.test(e.name) || SHA_RE.test(e.name)) {
      throw new Error(`${p} is not a ticket folder; is ${dir} really the run folder's evidence/ folder?`);
    }
  }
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
 * The next round of a ticket and the grant that allows it (the round gate). The next round
 * is one more than the highest round among the ticket's verdicts. Rounds 1 and 2 need no
 * grant; round 3 and up need an accepted grant in the run log that covers it.
 * @returns {{ ok: boolean, round: number, grant?: object, grantedBy?: string, malformed, mentions }}
 */
export function nextRound(ticket, runLogText, evidenceDir) {
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) throw new Error(`"${ticket}" is not a ticket id (letters, digits, ".", "_", "-")`);
  const grants = readGrants(runLogText);
  const { verdicts } = ticketVerdicts(evidenceDir, ticket, runLogText);
  const round = verdicts.reduce((m, v) => Math.max(m, v.round), 0) + 1;
  const out = { round, ...grantProblems(grants, ticket) };
  if (round <= 2) return { ok: true, ...out };
  const grant = grantFor(grants, ticket, round);
  if (!grant) return { ok: false, ...out };
  return { ok: true, grant, grantedBy: citation(grant), ...out };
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
      const self = fs.existsSync(verdictPath) ? fs.realpathSync(verdictPath) : path.resolve(verdictPath);
      opts.others = ticketVerdicts(evidenceDir, data.ticket, runLogText).verdicts.filter((o) => fs.realpathSync(o.file) !== self);
    } catch (err) {
      errors.push({ line, message: err.message });
    }
  }
  return { opts, errors };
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
  node scripts/evidence.mjs rounds <ticket> --run-log <run-log.md> --evidence <run folder>/evidence`;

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
    const errors = [...ctx.errors, ...v.errors];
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
      r = nextRound(ticket, runLog, opts.evidence);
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
