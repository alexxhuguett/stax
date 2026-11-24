#!/usr/bin/env node
// Shape's deterministic parts: the accepted input grammar (W9) and the plan checks that
// scripts/parallel-safety.mjs does not make (W2 brief fields, W4 waves and sequencing).
//
// Command line (run from the project's repo root):
//   node shape.mjs input [<argument>]
//       Checks the /ax:shape argument against the accepted grammar below. Prints one line
//       on stdout and exits 0 when accepted:
//         input: none
//         input: note <absolute path>
//         input: branch <name> <full commit sha>
//       Otherwise one line on stderr starting "shape:", ending with the usage, exit 2.
//       Nothing is read or changed apart from the file or branch named.
//   node shape.mjs cap <approved children> [--extra-pct <n>]
//       The parent's hard cap (tickets.md, "Hard cap per parent"; --extra-pct is
//       tickets.cap_extra_pct, default 10): prints "cap <n>: <approved> approved + <pct>%",
//       the detail of the parent's `decision` milestone. Exit 2 on anything else.
//   node shape.mjs plan <staging folder> [--parent <id>]
//       Checks a staged plain-files plan (the drafts plus copies of the project's other
//       tickets, so that overlaps with open work are found): one line per problem, then
//       "plan: OK, ..." (exit 0) or "plan: <n> problem(s)" (exit 1). Exit 2 on bad usage or
//       a folder that can't be read.
//
// Accepted input grammar (the whole argument; only U+0020 spaces around it are ignored):
//   none     no argument, or an argument of spaces only
//   note     ends in ".md", holds no control or line-break character (NOTE_RE), and names
//            an existing regular file, relative to the current folder or absolute
//   branch   anything else: matches BRANCH_RE, passes `git check-ref-format --branch`,
//            and resolves to a commit as refs/heads/<name> or refs/remotes/<name>
//   Anything else, including more than one argument, is refused with the usage line.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseFrontmatter } from '../../../scripts/lib/frontmatter.mjs';
import { ownsOverlaps, compareIds } from '../../../scripts/parallel-safety.mjs';

export const USAGE =
  'usage: /ax:shape [<prototype branch> | <path to the prototype note, ending in .md>], for example: /ax:shape proto/search-a';
export const NOTE_RE = /^[^\x00-\x1F\x7F-\x9F\u2028\u2029]+\.md$/u;
export const BRANCH_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;
export const BRIEF_SECTIONS = ['Goal', 'Scope', 'Done when', 'Owns', 'Blocked by', 'Out of scope', 'References', 'Risk', 'Size', 'Milestone log'];
export const PARENT_SECTIONS = ['Goal', 'Children', 'Done when', 'Milestone log'];
const ID_RE = /^[A-Za-z0-9_-]+$/;
// An id-shaped word in a parent's Children: the tickets.md id grammar ([A-Za-z0-9_-]+)
// with at least one letter and one digit, so "AB2-9" counts and "Wave" or "0" do not.
export const CHILD_REF_RE = /^(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]+$/;
const CLOSED_STATES = new Set(['merged', 'dropped']);

/** A rejected value as the one-line message shows it: printable ASCII only, at most 60 characters. */
export function shown(v) {
  const safe = [...String(v)].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join('');
  return safe.length > 60 ? `${safe.slice(0, 57)}...` : safe;
}

function git(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

/**
 * Checks the /ax:shape argument. Returns { ok: true, kind, value, commit? } or { ok: false, reason }.
 * @param {string[]} args the arguments after "input"
 * @param {string} cwd the folder relative paths and git run from
 */
export function checkInput(args, cwd = process.cwd()) {
  if (!Array.isArray(args) || args.length > 1) {
    return { ok: false, reason: `expected none or one argument, got ${Array.isArray(args) ? args.length : 0}` };
  }
  const raw = args.length === 0 ? '' : String(args[0]);
  const arg = raw.replace(/^ +| +$/g, '');
  if (arg === '') return { ok: true, kind: 'none' };
  if (arg.endsWith('.md')) {
    if (!NOTE_RE.test(arg)) return { ok: false, reason: `"${shown(arg)}" holds a control or line-break character` };
    const abs = path.resolve(cwd, arg);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      return { ok: false, reason: `no prototype note at "${shown(arg)}"` };
    }
    if (!st.isFile()) return { ok: false, reason: `"${shown(arg)}" is not a file` };
    return { ok: true, kind: 'note', value: abs };
  }
  if (!BRANCH_RE.test(arg)) {
    return { ok: false, reason: `"${shown(arg)}" is neither a note path ending in .md nor a branch name` };
  }
  const fmt = git(['check-ref-format', '--branch', arg], cwd);
  if (fmt.error) return { ok: false, reason: 'git is not available to look up the branch' };
  if (fmt.status !== 0) return { ok: false, reason: `"${shown(arg)}" is not a valid branch name` };
  for (const ref of [`refs/heads/${arg}`, `refs/remotes/${arg}`]) {
    const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
    if (r.status === 0) return { ok: true, kind: 'branch', value: arg, commit: r.stdout.trim() };
  }
  return { ok: false, reason: `no local or remote-tracking branch "${shown(arg)}"` };
}

// ---- Plan checks ----

/** Level-2 headings outside fenced code, with their line index. */
export function sections(body) {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''));
  const out = [];
  let fence = null;
  lines.forEach((l, i) => {
    const f = /^(```|~~~)/.exec(l);
    if (f) fence = fence === null ? f[1] : fence === f[1] ? null : fence;
    else if (fence === null) {
      const m = /^## +(.+?) *$/.exec(l);
      if (m) out.push({ name: m[1], line: i });
    }
  });
  return { lines, heads: out };
}

/** The text of one section, without its heading. */
function sectionText(parsed, name) {
  const { lines, heads } = parsed;
  const i = heads.findIndex((h) => h.name === name);
  if (i === -1) return null;
  const end = i + 1 < heads.length ? heads[i + 1].line : lines.length;
  return lines.slice(heads[i].line + 1, end).join('\n').trim();
}

/** Problems with a "Done when" section: a numbered list 1, 2, 3... of non-empty items. */
export function doneWhenProblems(text) {
  if (!text) return ['"Done when" is empty'];
  const problems = [];
  let n = 0;
  for (const line of text.split('\n')) {
    const m = /^([0-9]+)\. *(.*)$/.exec(line);
    if (m) {
      n += 1;
      if (Number(m[1]) !== n) problems.push(`"Done when" item ${m[1]} should be numbered ${n}`);
      if (m[2].trim() === '') problems.push(`"Done when" item ${m[1]} is empty`);
    } else if (n === 0 && line.trim() !== '') {
      problems.push('"Done when" must be a numbered list starting at 1');
      break;
    }
  }
  if (n === 0 && problems.length === 0) problems.push('"Done when" must be a numbered list starting at 1');
  return problems;
}

function readPlan(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new UsageError(`staging folder "${dir}" does not exist`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(compareIds);
  return files.map((f) => {
    const file = path.join(dir, f);
    let fm;
    try {
      fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      throw new UsageError(`${file}: ${e.message}`);
    }
    const d = fm.data;
    return {
      file,
      id: typeof d.id === 'string' ? d.id : f.slice(0, -3),
      data: d,
      parent: Object.hasOwn(d, 'parent') && d.parent !== null ? d.parent : null,
      owns: Array.isArray(d.owns) ? d.owns : [],
      blocked_by: Array.isArray(d.blocked_by) ? d.blocked_by : [],
      wave: d.wave,
      surface: Object.hasOwn(d, 'surface') && d.surface !== null ? d.surface : null,
      parsed: sections(fm.body),
    };
  });
}

class UsageError extends Error {}

/**
 * Checks a staged plan. Returns { problems: string[], parent, children, waves }.
 * @param {string} dir the staging folder (plain-files tickets)
 * @param {string|null} parentId the plan's parent; null to take the only parent in the folder
 */
export function checkPlanFolder(dir, parentId = null) {
  const all = readPlan(dir);
  const byId = new Map(all.map((t) => [t.id, t]));
  const parents = all.filter((t) => t.parent === null);
  let parent;
  if (parentId !== null) {
    parent = byId.get(parentId);
    if (!parent || parent.parent !== null) throw new UsageError(`"${shown(parentId)}" is not a parent ticket in ${dir}`);
  } else {
    if (parents.length !== 1) throw new UsageError(`${dir} holds ${parents.length} parent tickets; pass --parent <id>`);
    [parent] = parents;
  }
  const children = all.filter((t) => t.parent === parent.id);
  const problems = [];
  const say = (id, msg) => problems.push(`${id}: ${msg}`);

  // Parent: its sections, and Children naming every child.
  const pHeads = parent.parsed.heads.map((h) => h.name);
  for (const s of PARENT_SECTIONS) if (!pHeads.includes(s)) say(parent.id, `parent has no "## ${s}" section`);
  const childrenText = sectionText(parent.parsed, 'Children') ?? '';
  const named = new Set(childrenText.match(/[A-Za-z0-9_-]+/g) ?? []);
  for (const c of children) if (!named.has(c.id)) say(parent.id, `"Children" does not name ${c.id}`);
  // Every id-shaped word in Children (letters, then digits) must be a child of this plan.
  const childIds = new Set(children.map((c) => c.id));
  for (const w of [...named].filter((x) => CHILD_REF_RE.test(x)).sort(compareIds)) {
    if (!childIds.has(w)) say(parent.id, `"Children" names ${w}, which is not a child ticket of ${parent.id} in this folder`);
  }
  if (children.length === 0) say(parent.id, 'the plan has no child tickets');

  // Blockers: memoised transitive sets, within the folder.
  const memo = new Map();
  const blockersOf = (id, stack = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    const set = new Set();
    if (stack.has(id)) return set; // a cycle; reported below
    stack.add(id);
    for (const b of byId.get(id)?.blocked_by ?? []) {
      set.add(b);
      if (byId.has(b)) for (const x of blockersOf(b, stack)) set.add(x);
    }
    stack.delete(id);
    memo.set(id, set);
    return set;
  };

  for (const c of children) {
    const heads = c.parsed.heads.map((h) => h.name);
    // W2: every brief field, in order.
    const missing = BRIEF_SECTIONS.filter((s) => !heads.includes(s));
    for (const s of missing) say(c.id, `brief has no "## ${s}" section (W2)`);
    if (missing.length === 0) {
      const order = heads.filter((h) => BRIEF_SECTIONS.includes(h));
      if (order.join('|') !== BRIEF_SECTIONS.join('|')) say(c.id, `brief sections are out of order; expected ${BRIEF_SECTIONS.join(', ')}`);
    }
    for (const p of doneWhenProblems(sectionText(c.parsed, 'Done when'))) say(c.id, p);
    if (c.owns.length === 0) say(c.id, '"owns" is empty; every child owns at least one path (W4)');

    // The Owns and Blocked by sections match the frontmatter.
    const ownsText = sectionText(c.parsed, 'Owns');
    if (ownsText !== null) {
      const listed = new Set([...ownsText.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
      const fmOwns = new Set(c.owns);
      if (listed.size !== fmOwns.size || [...fmOwns].some((p) => !listed.has(p))) {
        say(c.id, `"## Owns" lists ${[...listed].join(', ') || 'nothing'}; frontmatter owns ${c.owns.join(', ') || 'nothing'}`);
      }
    }
    const blockedText = sectionText(c.parsed, 'Blocked by');
    if (blockedText !== null) {
      const ids = blockedText === 'None.' ? [] : (blockedText.match(/[A-Za-z0-9_-]+/g) ?? []).filter((w) => byId.has(w));
      const a = [...new Set(ids)].sort(compareIds).join(', ');
      const b = [...new Set(c.blocked_by)].sort(compareIds).join(', ');
      if (a !== b) say(c.id, `"## Blocked by" says ${a || 'None.'}; frontmatter blocked_by is ${b || '[]'} (write "None." when empty)`);
    }
    const riskText = sectionText(c.parsed, 'Risk');
    if (riskText !== null && riskText.split(/\s/)[0] !== c.data.risk) say(c.id, `"## Risk" does not start with the frontmatter risk "${c.data.risk}"`);
    const sizeText = sectionText(c.parsed, 'Size');
    if (sizeText !== null && sizeText.split(/\s/)[0] !== c.data.size) say(c.id, `"## Size" does not start with the frontmatter size "${c.data.size}"`);

    // Blockers exist and come from the same or an earlier wave.
    for (const b of c.blocked_by) {
      const bt = byId.get(b);
      if (!bt) say(c.id, `blocked_by names ${b}, which is not in this folder`);
      else if (bt.parent === parent.id && bt.wave > c.wave) say(c.id, `blocked by ${b} of wave ${bt.wave}, a later wave than its own ${c.wave}`);
    }
    if (blockersOf(c.id).has(c.id)) say(c.id, 'blocked_by has a cycle through this ticket');
  }

  // W4: waves run in order, but the coordinator starts by readiness, so every child must
  // wait (through blocked_by) for every child of the earlier waves.
  for (const c of children) {
    const earlier = children.filter((o) => o.wave < c.wave && !blockersOf(c.id).has(o.id)).map((o) => o.id).sort(compareIds);
    if (earlier.length) say(c.id, `wave ${c.wave} does not wait for ${earlier.join(', ')} of an earlier wave; add them (or a ticket that waits for them) to blocked_by`);
  }

  // Overlapping owns or an equal surface, in any wave, must be ordered by blocked_by.
  const sorted = [...children].sort((a, b) => a.wave - b.wave || compareIds(a.id, b.id));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      if (blockersOf(a.id).has(b.id) || blockersOf(b.id).has(a.id)) continue;
      let paths = [];
      try {
        paths = ownsOverlaps(a.owns, b.owns);
      } catch (e) {
        say(`${a.id}/${b.id}`, e.message);
        continue;
      }
      if (paths.length) say(b.id, `owns ${paths.map((p) => p[1]).join(', ')}, overlapping ${a.id}; add ${a.id} to blocked_by or split the files`);
      if (a.surface !== null && a.surface === b.surface) say(b.id, `has the surface "${a.surface}" of ${a.id}; add ${a.id} to blocked_by (W4)`);
    }
  }

  // The project's other open tickets (copied into staging): a draft that overlaps one, or
  // shares its surface, must wait for it, in any wave, or both could run at once.
  const open = all.filter((t) => t.parent !== null && t.parent !== parent.id && !CLOSED_STATES.has(t.data.state));
  for (const c of children) {
    for (const o of open) {
      if (blockersOf(c.id).has(o.id)) continue;
      let paths = [];
      try {
        paths = ownsOverlaps(o.owns, c.owns);
      } catch (e) {
        say(`${o.id}/${c.id}`, e.message);
        continue;
      }
      if (paths.length) say(c.id, `owns ${paths.map((p) => p[1]).join(', ')}, overlapping open ticket ${o.id} (${o.data.state}); add ${o.id} to blocked_by or change owns`);
      if (o.surface !== null && o.surface === c.surface) say(c.id, `has the surface "${o.surface}" of open ticket ${o.id} (${o.data.state}); add ${o.id} to blocked_by (W4)`);
    }
  }

  const waves = [...new Set(children.map((c) => c.wave))].sort((x, y) => x - y);
  return { problems, parent: parent.id, children: children.map((c) => c.id), waves };
}

/**
 * The hard cap per parent (tickets.md, "Hard cap per parent"): the approved set plus
 * `pct` percent of it, the extra rounded up, so 20 at 10% is 22 and 11 is 13.
 */
export function ticketCap(approved, pct = 10) {
  if (!Number.isSafeInteger(approved) || approved < 1) throw new UsageError('the approved set needs at least one child ticket');
  if (!Number.isSafeInteger(pct) || pct < 0) throw new UsageError('tickets.cap_extra_pct must be an integer >= 0');
  return approved + Math.ceil((approved * pct) / 100);
}

/** The parent's `decision` milestone detail that records the cap. */
export function capLine(approved, pct = 10) {
  return `cap ${ticketCap(approved, pct)}: ${approved} approved + ${pct}%`;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'cap') {
    const usage = 'usage: node shape.mjs cap <approved children> [--extra-pct <n>]';
    const n = /^[1-9][0-9]{0,5}$/.test(rest[0] ?? '') ? Number(rest[0]) : null;
    const withPct = rest.length === 3 && rest[1] === '--extra-pct' && /^(0|[1-9][0-9]{0,3})$/.test(rest[2]);
    const pct = withPct ? Number(rest[2]) : 10;
    if (n === null || !(rest.length === 1 || withPct)) {
      process.stderr.write(`shape: cap: give the number of children in the approved set (1 or more) and, optionally, --extra-pct with an integer >= 0. ${usage}\n`);
      return 2;
    }
    process.stdout.write(`${capLine(n, pct)}\n`);
    return 0;
  }
  if (cmd === 'input') {
    const r = checkInput(rest);
    if (!r.ok) {
      process.stderr.write(`shape: ${r.reason}; nothing was done. ${USAGE}\n`);
      return 2;
    }
    const line = r.kind === 'none' ? 'input: none' : r.kind === 'note' ? `input: note ${r.value}` : `input: branch ${r.value} ${r.commit}`;
    process.stdout.write(`${line}\n`);
    return 0;
  }
  if (cmd === 'plan') {
    let dir = null;
    let parentId = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--parent' && i + 1 < rest.length && ID_RE.test(rest[i + 1])) parentId = rest[++i];
      else if (dir === null && !rest[i].startsWith('-')) dir = rest[i];
      else {
        process.stderr.write(`shape: plan: unexpected argument "${shown(rest[i])}". usage: node shape.mjs plan <staging folder> [--parent <id>]\n`);
        return 2;
      }
    }
    if (dir === null) {
      process.stderr.write('shape: plan: no staging folder given. usage: node shape.mjs plan <staging folder> [--parent <id>]\n');
      return 2;
    }
    let r;
    try {
      r = checkPlanFolder(path.resolve(dir), parentId);
    } catch (e) {
      if (e instanceof UsageError) {
        process.stderr.write(`shape: plan: ${e.message}\n`);
        return 2;
      }
      throw e;
    }
    for (const p of r.problems) process.stdout.write(`plan: ${p}\n`);
    if (r.problems.length) {
      process.stdout.write(`plan: ${r.problems.length} problem(s)\n`);
      return 1;
    }
    process.stdout.write(`plan: OK, parent ${r.parent}, ${r.children.length} children in waves ${r.waves.join(', ')}\n`);
    return 0;
  }
  process.stderr.write('shape: usage: node shape.mjs input [<argument>] | plan <staging folder> [--parent <id>] | cap <approved children> [--extra-pct <n>]\n');
  return 2;
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(`shape: ${e.message}\n`);
    process.exit(1);
  }
}
