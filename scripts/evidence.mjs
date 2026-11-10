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
//   node scripts/evidence.mjs validate <verdict.md>
//       Prints one "path:line: error: message" per problem (exit 1), or the summary (exit 0).
//   node scripts/evidence.mjs finish <bundle folder>
//       Scrubs every text file in the bundle in place (report on stderr, never the
//       secret), then validates verdict.md and checks it names the folder's ticket and
//       commit. Prints the summary (exit 0) or the problems (exit 1).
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
const isCount = (v) => Number.isInteger(v) && v >= 0;

// Frontmatter keys from the contract: key -> [check, what it must be].
const KEYS = {
  ticket: [(v) => typeof v === 'string' && TICKET_RE.test(v), 'a ticket id'],
  commit: [(v) => typeof v === 'string' && SHA_RE.test(v), 'the full 40-character lowercase commit SHA, quoted'],
  round: [(v) => v === 1 || v === 2, '1 or 2'],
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
 * @returns {{ ok: boolean, errors: Array<{ line: number, message: string }>, data?: object, items?: Array, sections?: Array }}
 */
export function validateVerdict(text) {
  const errors = [];
  let fm;
  try {
    fm = parseFrontmatter(text);
  } catch (err) {
    return { ok: false, errors: [{ line: err.line || 1, message: err.reason || err.message }] };
  }
  const { data, body, bodyLine } = fm;

  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(KEYS, key)) errors.push({ line: frontmatterLine(text, key), message: `unknown frontmatter key "${key}"` });
  }
  for (const [key, [check, want]] of Object.entries(KEYS)) {
    if (!Object.hasOwn(data, key)) errors.push({ line: 1, message: `frontmatter key "${key}" is missing` });
    else if (!check(data[key])) errors.push({ line: frontmatterLine(text, key), message: `"${key}" must be ${want}` });
  }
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
  const v = validateVerdict(fs.readFileSync(verdictPath, 'utf8'));
  for (const e of v.errors) errors.push({ file: 'verdict.md', ...e });
  if (v.data && v.data.ticket !== ticket) errors.push({ file: 'verdict.md', line: 1, message: `ticket is "${v.data.ticket}" but the folder is for ${ticket}` });
  if (v.data && v.data.commit !== commit) errors.push({ file: 'verdict.md', line: 1, message: 'commit does not match the folder name' });
  const ok = errors.length === 0;
  return { ok, redactions, errors, summary: ok ? summarize(v) : undefined };
}

// ---- Command line ----

const USAGE = `usage:
  node scripts/evidence.mjs create --run-folder <dir> --ticket <id> --commit <full sha> [--replace]
  node scripts/evidence.mjs validate <verdict.md>
  node scripts/evidence.mjs finish <bundle folder>`;

function usage(message) {
  process.stderr.write(`evidence: ${message}\n${USAGE}\n`);
  process.exit(2);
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
    if (rest.length !== 1) usage('validate takes one verdict.md path');
    let text;
    try {
      text = fs.readFileSync(rest[0], 'utf8');
    } catch (err) {
      fail(`cannot read ${rest[0]}: ${err.message}`);
    }
    const v = validateVerdict(text);
    if (!v.ok) {
      for (const e of v.errors) process.stdout.write(`${rest[0]}:${e.line}: error: ${e.message}\n`);
      process.exit(1);
    }
    process.stdout.write(`${summarize(v)}\n`);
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
