// Minimal checks of the two "no finish without evidence" files:
// - the hand-off note (docs/contracts/handoff.md);
// - verdict.md (docs/contracts/evidence.md).
// Each returns a list of problems; an empty list means the file passes. They check the
// frontmatter keys and types and the section headings the contracts require, not the
// quality of what is written. scripts/evidence.mjs (T12) validates verdict.md in full;
// these could later share code with it.

import { parseFrontmatter } from '../../scripts/lib/frontmatter.mjs';

export const HANDOFF_SECTIONS = ['Built', 'How to check it', 'Not built', 'Follow-ups', 'Docs to update'];
export const HANDOFF_OPTIONAL_SECTION = "Decisions that can't be built as written";
export const VERDICT_SECTIONS = ['Header', 'Done when', 'Formal checks', 'Tampering check', 'Not verified', 'For the owner'];

const TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z$/;
const SHORT_SHA_RE = /^[0-9a-f]{7,40}$/;
const FULL_SHA_RE = /^[0-9a-f]{40}$/;
const ID_RE = /^[A-Za-z0-9_-]+$/;

function parse(text, problems) {
  try {
    return parseFrontmatter(text);
  } catch (err) {
    problems.push(`frontmatter: ${err.message}`);
    return null;
  }
}

function checkKeys(data, allowed, problems) {
  for (const key of allowed) {
    if (!Object.hasOwn(data, key)) problems.push(`frontmatter: missing "${key}"`);
  }
  for (const key of Object.keys(data)) {
    if (!allowed.includes(key)) problems.push(`frontmatter: unknown key "${key}"`);
  }
}

/** `## ` sections of a Markdown body, outside code fences: [{ title, lines }]. */
export function sections(body) {
  const out = [];
  let fence = null;
  let cur = null;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      if (cur) cur.lines.push(line);
      continue;
    }
    const h = fence === null ? /^## +(.*?)\s*#*\s*$/.exec(line) : null;
    if (h) {
      cur = { title: h[1], lines: [] };
      out.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  return out;
}

function checkSections(body, required, optional, problems) {
  const found = sections(body);
  const titles = found.map((s) => s.title);
  const expected = [...required];
  if (optional && titles.length === required.length + 1) expected.push(optional);
  if (titles.length !== expected.length || titles.some((t, i) => t !== expected[i])) {
    problems.push(
      `sections: expected ${expected.map((t) => `"## ${t}"`).join(', ')} in that order${optional ? ` (then optionally "## ${optional}")` : ''}; found ${titles.length ? titles.map((t) => `"## ${t}"`).join(', ') : 'none'}`,
    );
    return found;
  }
  for (const s of found) {
    if (!s.lines.some((l) => l.trim() !== '')) problems.push(`section "## ${s.title}" is empty (write "None." when there is nothing to say)`);
  }
  return found;
}

/**
 * @param {string} text the hand-off note
 * @param {{ ticket?: string, branch?: string }} expect values the frontmatter must have
 */
export function validateHandoff(text, expect = {}) {
  const problems = [];
  const parsed = parse(text, problems);
  if (!parsed) return problems;
  const d = parsed.data;
  checkKeys(d, ['ticket', 'branch', 'base', 'date'], problems);
  if (Object.hasOwn(d, 'ticket') && (typeof d.ticket !== 'string' || !ID_RE.test(d.ticket))) problems.push('frontmatter: "ticket" must be a ticket id string');
  if (Object.hasOwn(d, 'branch') && (typeof d.branch !== 'string' || d.branch === '')) problems.push('frontmatter: "branch" must be the ticket branch');
  if (Object.hasOwn(d, 'base') && (typeof d.base !== 'string' || !SHORT_SHA_RE.test(d.base))) problems.push('frontmatter: "base" must be a quoted commit SHA');
  if (Object.hasOwn(d, 'date') && (typeof d.date !== 'string' || !TIMESTAMP_RE.test(d.date))) problems.push('frontmatter: "date" must be a quoted UTC timestamp such as "2026-11-10T11:40Z"');
  if (expect.ticket !== undefined && d.ticket !== expect.ticket) problems.push(`frontmatter: "ticket" is ${JSON.stringify(d.ticket)}, expected "${expect.ticket}"`);
  if (expect.branch !== undefined && d.branch !== expect.branch) problems.push(`frontmatter: "branch" is ${JSON.stringify(d.branch)}, expected "${expect.branch}"`);
  checkSections(parsed.body, HANDOFF_SECTIONS, HANDOFF_OPTIONAL_SECTION, problems);
  return problems;
}

const VERDICT_KEYS = [
  'ticket', 'commit', 'round', 'date', 'duration_min', 'tokens', 'cost_usd', 'doctor', 'verdict',
  'items_total', 'items_pass', 'items_fail', 'items_not_verified', 'items_taste',
  'formal_pass', 'formal_fail', 'tampering',
];

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * @param {string} text verdict.md
 * @param {{ ticket?: string, commit?: string }} expect values the frontmatter must have
 */
export function validateVerdict(text, expect = {}) {
  const problems = [];
  const parsed = parse(text, problems);
  if (!parsed) return problems;
  const d = parsed.data;
  checkKeys(d, VERDICT_KEYS, problems);
  const has = (k) => Object.hasOwn(d, k);
  const bad = (k, what) => problems.push(`frontmatter: "${k}" must be ${what}`);
  if (has('ticket') && (typeof d.ticket !== 'string' || !ID_RE.test(d.ticket))) bad('ticket', 'a ticket id string');
  if (has('commit') && (typeof d.commit !== 'string' || !FULL_SHA_RE.test(d.commit))) bad('commit', 'the full 40-character commit SHA, quoted');
  if (has('round') && d.round !== 1 && d.round !== 2) bad('round', '1 or 2');
  if (has('date') && (typeof d.date !== 'string' || !TIMESTAMP_RE.test(d.date))) bad('date', 'a quoted UTC timestamp');
  if (has('duration_min') && !isCount(d.duration_min)) bad('duration_min', 'an integer');
  if (has('tokens') && d.tokens !== null && !isCount(d.tokens)) bad('tokens', 'an integer or null');
  if (has('cost_usd') && d.cost_usd !== null && (typeof d.cost_usd !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(d.cost_usd))) bad('cost_usd', 'a number as a string ("3.40") or null');
  if (has('doctor') && !['pass', 'fail', 'n/a'].includes(d.doctor)) bad('doctor', 'pass, fail or n/a');
  if (has('verdict') && !['pass', 'fail'].includes(d.verdict)) bad('verdict', 'pass or fail');
  if (has('tampering') && !['clean', 'found'].includes(d.tampering)) bad('tampering', 'clean or found');
  const counts = ['items_total', 'items_pass', 'items_fail', 'items_not_verified', 'items_taste', 'formal_pass', 'formal_fail'];
  for (const k of counts) if (has(k) && !isCount(d[k])) bad(k, 'an integer');
  const countsOk = counts.every((k) => isCount(d[k]));
  if (countsOk && d.items_pass + d.items_fail + d.items_not_verified + d.items_taste !== d.items_total) {
    problems.push('frontmatter: items_pass + items_fail + items_not_verified + items_taste must equal items_total');
  }
  if (d.verdict === 'pass') {
    if (d.doctor !== 'pass' && d.doctor !== 'n/a') problems.push('verdict: pass needs doctor: pass or n/a');
    if (d.items_fail !== 0) problems.push('verdict: pass needs items_fail: 0');
    if (d.formal_fail !== 0) problems.push('verdict: pass needs formal_fail: 0');
    if (d.tampering !== 'clean') problems.push('verdict: pass needs tampering: clean');
  }
  if (expect.ticket !== undefined && d.ticket !== expect.ticket) problems.push(`frontmatter: "ticket" is ${JSON.stringify(d.ticket)}, expected "${expect.ticket}" (the evidence folder's ticket)`);
  if (expect.commit !== undefined && d.commit !== expect.commit) problems.push(`frontmatter: "commit" is ${JSON.stringify(d.commit)}, expected "${expect.commit}" (the evidence folder's commit)`);

  const found = checkSections(parsed.body, VERDICT_SECTIONS, null, problems);
  const doneWhen = found.find((s) => s.title === 'Done when');
  if (doneWhen) {
    const items = doneWhen.lines.filter((l) => /^### +\S/.test(l)).length;
    if (countsOk && items !== d.items_total) problems.push(`section "## Done when" has ${items} "###" item(s), but items_total is ${d.items_total}`);
    if (d.doctor === 'n/a' && doneWhen.lines.some((l) => /\bL2\b/.test(l))) problems.push('doctor: n/a is not allowed when a "done when" item is checked at layer L2');
  }
  return problems;
}
