// Tests for ship.mjs. Run: node --test skills/ship/scripts/ship.test.mjs
// It sits next to the script because this skill's ticket owns only skills/ship/;
// moving it to tests/ship/ (so that scripts/check.mjs runs it) is a follow-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkArgs, gates, formatGates, readJson, readFolder, changelog, toMs, childIds } from './ship.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ship.mjs');
const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
const g = (list, o) => gates(readJson(JSON.stringify(list), 'test'), o);
const t = (id, state, body = '') => ({ id, state, body: `# ${id}\n\n## Goal\nx\n${body.includes('## Milestone log') ? body : `${body}\n## Milestone log\n- 2026-11-10 approved\n`}` });

test('one valid input: no arguments is accepted', () => {
  for (const args of [['args'], ['args', ''], ['args', '\n'], ['args', '   \n']]) {
    const r = run(args);
    assert.equal(r.status, 0, JSON.stringify(args));
    assert.equal(r.stdout, 'args: ok\n');
    assert.equal(r.stderr, '');
  }
});

test('one invalid input: any argument prints the usage on one line and stops', () => {
  const r = run(['args', 'v1.0.0\n']);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ship: it takes no arguments, got "v1\.0\.0"\. usage: \/ax:ship /);
  for (const bad of ['--force', 'main', '\t', 'yes', 'x\ny']) assert.ok(checkArgs(bad).reason, bad);
  assert.equal(run(['args', 'extra']).status, 2);
});

// T53 round 1: the typed text never reaches a shell. SKILL.md step 1 checks it with no
// command; `$ARGUMENTS` (substituted as plain text by Claude Code) is in no shell block.
const SHIP_DIR = path.join(path.dirname(SCRIPT), '..');
const SKILL = fs.readFileSync(path.join(SHIP_DIR, 'SKILL.md'), 'utf8');
const shipMarkdown = () => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.md')) out.push(f);
    }
  };
  walk(SHIP_DIR);
  return out.sort();
};
/** Every fenced block of a Markdown text (any info string), with its body. */
const fencedBlocks = (text) => [...text.matchAll(/^ *(```|~~~)([^\n]*)\n([\s\S]*?)^ *\1 *$/gm)].map((m) => ({ info: m[2].trim(), body: m[3] }));
const step1Text = () => SKILL.slice(SKILL.indexOf('1. **Check the argument'), SKILL.indexOf('2. **Context.**'));
// The four T53 round-1 probes that ran a command and still printed "args: ok".
const ARG_PROBES = ["'$(touch PWNED4)'", "'`touch PWNED5`'", "'; touch PWNED8 #", "' ; touch PWNED13 ; true '"];

test('T53 round 1: no shell block in skills/ship/ contains $ARGUMENTS', () => {
  const files = shipMarkdown();
  assert.ok(files.length >= 3, 'SKILL.md, commands.md and eval-cases.md are scanned');
  for (const f of files) {
    for (const b of fencedBlocks(fs.readFileSync(f, 'utf8'))) assert.doesNotMatch(b.body, /\$ARGUMENTS|\$\{?ARGUMENTS|\$[0-9]/, `${path.basename(f)}: a ${b.info || 'plain'} block`);
  }
  // Its one use is in step 1's prose, read by the model, never run.
  const uses = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('$ARGUMENTS')).map((l) => `${path.basename(f)}: ${l.trim()}`));
  assert.deepEqual(uses, ['SKILL.md: after `/ax:ship`: `$ARGUMENTS` <!-- cc -->']);
});

test('T53 round 1: step 1 runs no command; any argument prints the usage and stops', () => {
  const step1 = step1Text();
  assert.ok(step1.length > 0);
  assert.equal(fencedBlocks(step1).length, 0, 'no command block in step 1');
  assert.doesNotMatch(step1, /SHIP args|<</, 'no SHIP args call, no heredoc');
  assert.match(step1, /with no command/);
  assert.match(step1, /anything but empty or spaces, print `usage: \/ax:ship` \(no arguments\) and\s+stop/);
  assert.match(step1, /Never put the typed text in a shell command/);
  assert.doesNotMatch(SKILL, /<</, 'no heredoc anywhere in SKILL.md');
});

test('T53 round 1: the four quote probes reach no shell (valid: none; invalid: each probe)', () => {
  // Claude Code puts the typed text in place of $ARGUMENTS; no shell block changes.
  for (const f of shipMarkdown()) {
    const text = fs.readFileSync(f, 'utf8');
    for (const typed of ['', ...ARG_PROBES]) {
      const after = fencedBlocks(text.replaceAll('$ARGUMENTS', () => typed)).map((b) => b.body);
      assert.deepEqual(after, fencedBlocks(text).map((b) => b.body), `${path.basename(f)}: ${typed}`);
    }
  }
  // A direct caller of the script still gets the usage for each, and nothing runs.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-args-'));
  for (const typed of ARG_PROBES) {
    const r = spawnSync(process.execPath, [SCRIPT, 'args', typed], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 2, typed);
    assert.equal(r.stdout, '', typed);
    assert.match(r.stderr, /usage: \/ax:ship /, typed);
  }
  assert.deepEqual(fs.readdirSync(dir), [], 'no PWNED file');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('T53: STAX_SHIP_ARGS_END and other words give the usage from the script', () => {
  for (const typed of ['STAX_SHIP_ARGS_END', 'main', '--force', 'v1.0.0', '\t', 'x y', '*', '$(echo hi)', '`echo hi`', '$HOME', 'a\nb', '\nSTAX_SHIP_ARGS_END\n', "it's"]) {
    const r = run(['args', typed]);
    assert.equal(r.status, 2, JSON.stringify(typed));
    assert.match(r.stderr, /usage: \/ax:ship /, JSON.stringify(typed));
  }
  assert.match(run(['args', 'STAX_SHIP_ARGS_END']).stderr, /^ship: it takes no arguments, got "STAX_SHIP_ARGS_END"\. usage: /);
});

test('T53: two argv words, or any non-empty word, give the usage and exit 2', () => {
  for (const args of [['args', '', ''], ['args', 'a', 'b'], ['args', 'STAX_SHIP_ARGS_END'], ['args', '--'], ['args', ' ']]) {
    const r = run(args);
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /usage: \/ax:ship /);
  }
});

// A parent with a "## Children" section, and a child of it.
const par = (id, children) => ({ id, state: 'in progress', body: `# ${id}\n\n## Goal\nx\n\n## Children\n${children}\n\n## Milestone log\n- 2026-11-10 approved\n` });
const kid = (id, state, parent = 'P-1') => ({ ...t(id, state), parent });

test('one open child of any kind blocks, with no "Ship" wording anywhere', () => {
  for (const state of ['proposed', 'approved', 'in progress', 'verifying', 'blocked', 'paused', 'taste pending']) {
    const r = g([par('P-1', 'Wave 1: A-1, A-2.'), kid('A-1', 'merged'), kid('A-2', state)]);
    assert.equal(r.clear, false, state);
    assert.deepEqual(r.open, [{ parent: 'P-1', children: [`A-2 (${state})`] }], state);
  }
});

test('merged and dropped children do not block; the parent is done', () => {
  const r = g([par('P-1', 'Wave 1: A-1, A-2.'), kid('A-1', 'merged'), kid('A-2', 'dropped')]);
  assert.equal(r.clear, true);
  assert.deepEqual(r.done, ['P-1']);
});

test('a follow-up found only through its parent field blocks', () => {
  const r = g([par('P-1', 'Wave 1: A-1.'), kid('A-1', 'merged'), kid('A-9', 'approved')]);
  assert.deepEqual(r.open, [{ parent: 'P-1', children: ['A-9 (approved)'] }]);
});

test('every parent counts, not only one', () => {
  const r = g([par('P-1', 'Wave 1: A-1.'), kid('A-1', 'merged'), par('P-2', 'Wave 1: B-1.'), kid('B-1', 'verifying', 'P-2')]);
  assert.deepEqual(r.open.map((o) => o.parent), ['P-2']);
  assert.deepEqual(r.done, ['P-1']);
});

test('an unreadable child blocks: listed with no ticket, a bad item, a bad file', () => {
  assert.deepEqual(g([par('P-1', 'Wave 0: A-1. Wave 1: A-2.'), kid('A-1', 'merged')]).open, [{ parent: 'P-1', children: ["A-2 (listed in P-1's ## Children, no readable ticket)"] }]);
  const bad = gates(readJson(JSON.stringify([par('P-1', 'Wave 1: A-1.'), kid('A-1', 'merged'), { id: 'A-2', state: 'shipped', parent: 'P-1', body: '' }]), 'test'));
  assert.equal(bad.clear, false);
  assert.match(bad.problems[0], /unreadable ticket test: item 2/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-gates-'));
  fs.writeFileSync(path.join(dir, 'A-1.md'), '---\nid: A-1\nstate: merged\nparent: P-1\n---\n# A-1\n');
  fs.writeFileSync(path.join(dir, 'A-2.md'), '---\nid: A-2\nstate: [merged]\n---\n');
  const r = run(['gates', '--tickets', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /blocked: unreadable ticket .*A-2\.md/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a ticket with no parent key and no ## Children blocks (it may be a child missing its parent)', () => {
  const r = g([par('P-1', 'A-1'), kid('A-1', 'merged'), t('A-2', 'approved')]);
  assert.equal(r.clear, false);
  assert.match(r.problems[0], /^A-2 has no `parent` and no "## Children"/);
});

// Every listed child gets a merged ticket: the gate is clear only if the form is read in full.
const allMerged = (children, ids) => g([par('P-1', children), ...ids.map((id) => kid(id, 'merged'))]);
const range = (prefix, a, b, w = 0) => Array.from({ length: b - a + 1 }, (_, i) => `${prefix}${String(a + i).padStart(w, '0')}`);

test('## Children accepted forms: each one is clear when every child is merged', () => {
  const cases = [
    // the v1 parent's line, word for word
    ['Wave 0: T00, T01. Wave 1: T10–T25. Wave 2: T30–T39. Wave 3: T40, T41, T42.', ['T00', 'T01', ...range('T', 10, 25), ...range('T', 30, 39), 'T40', 'T41', 'T42']],
    ['Wave 1: A-1, A-2.\nWave 2: A-3.', ['A-1', 'A-2', 'A-3']], // one wave per line
    ['Wave 1: A-1, A-2', ['A-1', 'A-2']], // last wave with no period
    ['A-1, A-2', ['A-1', 'A-2']], // a plain list
    ['A-1, A-2.', ['A-1', 'A-2']], // a plain list with a period
    ['ACME-1–ACME-3', ['ACME-1', 'ACME-2', 'ACME-3']], // a range with a hyphenated prefix
    ['C08–C10', ['C08', 'C09', 'C10']], // zero padding kept
    ['ALPHA, C1', ['ALPHA', 'C1']], // an id with no digit is still an id
    ['\nA-1\n\n', ['A-1']], // blank lines around
  ];
  for (const [text, ids] of cases) {
    assert.deepEqual(childIds(text), { ids, errors: [] }, text);
    const r = allMerged(text, ids);
    assert.equal(r.clear, true, `${text}: ${r.problems.join('; ')}`);
  }
});

test('## Children rejected forms block and name the line', () => {
  const cases = [
    ['Wave 1: C10—C12.', /line \d+: .*outside the accepted grammar/], // em dash
    ['Wave 1: C10 to C12.', /outside the accepted grammar/],
    ['Wave 1: C10–C12, the rest later.', /outside the accepted grammar/], // prose
    ['- C10', /outside the accepted grammar/], // a bullet
    ['C10, C11 ', /outside the accepted grammar/], // trailing space
    ['Wave 1: C12–C10.', /runs backwards/],
    ['Wave 1: A-1–B-3.', /different prefixes/],
    ['Wave 1: C001–C900.', /more than 500/],
    ['Wave 1: C1–C900.', /different digit widths/],
  ];
  for (const [text, re] of cases) {
    const r = allMerged(text, ['C10', 'C11', 'C12']);
    assert.equal(r.clear, false, text);
    assert.match(r.problems.join('\n'), re, text);
  }
});

test('a listed id with no ticket blocks, digits or not', () => {
  const r = allMerged('C1, ALPHA', ['C1']);
  assert.deepEqual(r.open, [{ parent: 'P-1', children: ["ALPHA (listed in P-1's ## Children, no readable ticket)"] }]);
});

test('a second ## Children heading blocks, and its ids are not dropped silently', () => {
  const p = par('P-1', 'C1');
  p.body = p.body.replace('## Milestone log', '## Children\nC2\n\n## Milestone log');
  const r = g([p, kid('C1', 'merged')]);
  assert.equal(r.clear, false);
  assert.match(r.problems.join('\n'), /P-1 has 2 "## Children" headings/);
});

// Round-3 probes: each one reported clear with a child missing; each must now block.
test('round 3: a range whose ends differ in width blocks (C1–C010, C010 missing)', () => {
  const r = allMerged('C1–C010', ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10']);
  assert.equal(r.clear, false);
  assert.match(r.problems.join('\n'), /"C1\\u\{2013\}C010" is not a range: the ends have different digit widths/);
});

test('round 3: a near-miss Children heading blocks (## Children (more), ## children)', () => {
  for (const h of ['## Children (more)', '## children', '### Children', '#Children:']) {
    const p = par('P-1', 'C1');
    p.body = p.body.replace('## Milestone log', `${h}\nC2\n\n## Milestone log`);
    const r = g([p, kid('C1', 'merged')]);
    assert.equal(r.clear, false, h);
    assert.match(r.problems.join('\n'), /P-1 line \d+: heading ".*" is not exactly "## Children"/, h);
  }
});

test('round 3: a Children section out of place blocks', () => {
  const p = par('P-1', 'C1');
  p.body = p.body.replace(/## Children\nC1\n\n/, '').replace('## Milestone log\n- 2026-11-10 approved\n', '## Milestone log\n- 2026-11-10 approved\n\n## Children\nC1\n');
  const r = g([p, kid('C1', 'merged')]);
  assert.equal(r.clear, false);
  assert.match(r.problems.join('\n'), /"## Children" is out of place/);
});

test('round 3: a grandchild counts, by ## Children or by parent, at any depth', () => {
  const e1 = { ...par('E1', 'X1'), parent: 'P-1' }; // a child with its own ## Children
  assert.equal(g([par('P-1', 'E1'), { ...e1, state: 'merged' }]).clear, false, 'X1 is missing');
  const listed = g([par('P-1', 'E1'), { ...e1, state: 'merged' }, kid('X1', 'approved', 'E1')]);
  assert.deepEqual(listed.open, [{ parent: 'E1', children: ['X1 (approved)'] }]);
  const deep = g([par('P-1', 'E1'), kid('E1', 'merged'), kid('G1', 'merged', 'E1'), kid('H1', 'in progress', 'G1')]);
  assert.deepEqual(deep.open, [{ parent: 'G1', children: ['H1 (in progress)'] }]);
  assert.match(g([par('P-1', 'E1'), { ...e1, state: 'merged', body: e1.body.replace('X1', 'X1 to X3') }]).problems.join('\n'), /outside the accepted grammar/);
});

test('round 3: the whole tree all merged or dropped is clear; a cycle blocks', () => {
  const tree = [par('P-1', 'E1, E2'), kid('E1', 'merged'), kid('E2', 'dropped'), { ...par('E3', 'X1'), parent: 'E1', state: 'merged' }, kid('X1', 'merged', 'E3'), kid('G1', 'merged', 'E1')];
  const r = g(tree);
  assert.equal(r.clear, true, r.problems.join('; '));
  assert.deepEqual(r.done, ['P-1']);
  const cyc = g([par('P-1', 'A-1'), kid('A-1', 'merged', 'B-1'), kid('B-1', 'merged', 'A-1')]);
  assert.equal(cyc.clear, false);
  assert.match(cyc.problems.join('\n'), /cycle in the ticket tree: (A-1 -> B-1 -> A-1|B-1 -> A-1 -> B-1)/);
});

test('round 3: every folder entry is read: C2.MD, stray files, folders and lock files block', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-entries-'));
  const write = (name, o) => fs.writeFileSync(path.join(dir, name), `---\nid: ${o.id}\ntitle: x\nstate: ${o.state}\n${o.parent ? `parent: ${o.parent}\n` : ''}---\n${o.body}`);
  write('P-1.md', par('P-1', 'C1'));
  write('C1.md', kid('C1', 'merged'));
  assert.equal(run(['gates', '--tickets', dir]).status, 0);
  for (const [make, name] of [
    [() => write('C2.MD', kid('C2', 'approved')), 'C2.MD'],
    [() => fs.writeFileSync(path.join(dir, 'notes.txt'), 'x'), 'notes.txt'],
    [() => fs.mkdirSync(path.join(dir, 'old')), 'old'],
    [() => fs.mkdirSync(path.join(dir, 'C3.md')), 'C3.md'],
    [() => fs.writeFileSync(path.join(dir, 'C1.lock'), 'coordinator 2026-11-11T10:00:00Z\n'), 'C1.lock'],
  ]) {
    make();
    const r = run(['gates', '--tickets', dir]);
    assert.equal(r.status, 1, name);
    assert.match(r.stdout, new RegExp(`blocked: unreadable ticket .*${name.replace('.', '\\.')}`), name);
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
  assert.equal(run(['gates', '--tickets', dir]).status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('round 3: a huge range is refused at once, never looped (no 2^53 problem)', () => {
  for (const text of ['C9007199254740992–C9007199254740994', 'C10000000000000000000–C10000000000000000001', 'C0000000000000000–C0000000000000001']) {
    const started = process.hrtime.bigint();
    const r = allMerged(text, []);
    assert.equal(r.clear, false, text);
    assert.match(r.problems.join('\n'), /more than 15 digits/, text);
    assert.ok(process.hrtime.bigint() - started < 1_000_000_000n, `${text} took over a second`);
  }
});

test('an empty children set blocks: empty folder, [] on stdin, a parent with no children', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-empty-'));
  const r1 = run(['gates', '--tickets', dir]);
  assert.equal(r1.status, 1);
  assert.match(r1.stdout, /no tickets found/);
  const r2 = run(['gates', '--from', '-'], '[]');
  assert.equal(r2.status, 1);
  assert.match(r2.stdout, /no tickets found/);
  fs.rmSync(dir, { recursive: true, force: true });
  const r3 = g([par('P-1', ''), par('P-2', 'B-1'), kid('B-1', 'merged', 'P-2')]);
  assert.equal(r3.clear, false);
  assert.match(r3.problems.join('\n'), /P-1 has no children/);
  assert.match(g([par('P-1', '')]).problems.join('\n'), /no child tickets found/);
});

test('a taste-pending ticket blocks, whatever its parent', () => {
  const r = g([par('P-1', 'A-1'), kid('A-1', 'taste pending')]);
  assert.equal(r.clear, false);
  assert.deepEqual(r.taste, ['A-1']);
});

test('gates exit codes from the command line, plain-files folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-gates-'));
  const write = (o) => fs.writeFileSync(path.join(dir, `${o.id}.md`), `---\nid: ${o.id}\ntitle: x\nstate: ${o.state}\n${o.parent ? `parent: ${o.parent}\n` : ''}---\n${o.body}`);
  write(par('P-1', 'Wave 1: A-1.'));
  write(kid('A-1', 'merged'));
  assert.equal(run(['gates', '--tickets', dir]).status, 0);
  write(kid('A-1', 'taste pending'));
  const r = run(['gates', '--tickets', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^gates: blocked\ntaste pending: A-1/);
  assert.equal(run(['gates']).status, 2);
  assert.equal(run(['gates', '--tickets', path.join(dir, 'missing')]).status, 2);
  assert.equal(run(['gates', '--tickets', dir, '--run-log', 'x']).status, 2, 'the run log is no longer read');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('shipping lists tickets merged since the last tag', () => {
  const list = [
    t('A-1', 'merged', '## Milestone log\n- 2026-11-09T10:00Z merged: abc on dev (by coordinator)\n'),
    t('A-2', 'merged', '## Milestone log\n- 2026-11-11T10:00Z merged: def on dev (by coordinator)\n'),
    t('A-3', 'merged', '## Milestone log\n- 2026-11-10 merged\n'),
  ];
  assert.deepEqual(g(list, { sinceMs: toMs('2026-11-10T12:00:00+01:00') }).shipping, ['A-2', 'A-3']);
});

test('changelog: newest released entry, untagged, not empty', () => {
  const head = '# Changelog\n\n## [Unreleased]\n\n';
  assert.deepEqual(changelog(`${head}## [0.2.0] - 2026-11-11\n### Added\n- x\n\n## [0.1.0]\n- y\n`, ['v0.1.0']), { version: '0.2.0', tag: 'v0.2.0', line: 5 });
  assert.match(changelog(`${head}### Added\n- x\n`).reason, /no released entry/);
  assert.match(changelog(`${head}## [0.1.0]\n- y\n`, ['v0.1.0']).reason, /already tagged v0\.1\.0/);
  assert.match(changelog(`${head}## [0.1.0]\n\n## [0.0.1]\n- y\n`).reason, /is empty/);
  assert.match(changelog(`${head}## [1.2]\n- y\n`).reason, /not a version/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-cl-'));
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), `${head}## [0.1.0] - 2026-11-11\n- y\n`);
  fs.writeFileSync(path.join(dir, 'tags.txt'), 'v0.0.9\n');
  const r = run(['changelog', '--file', path.join(dir, 'CHANGELOG.md'), '--tags', path.join(dir, 'tags.txt')]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^version: 0\.1\.0 tag: v0\.1\.0 /);
  fs.rmSync(dir, { recursive: true, force: true });
});

// T53: round-4 probes (evidence T36/330b136, item 4). Each reported "gates: clear" with a
// child named only under a heading the gate did not recognise; each must now block.
const P1 = (extra) => ({ id: 'P1', state: 'in progress', body: `# P1\n\n## Goal\nx\n\n## Children\nC1\n\n## References\nsome notes\n\n${extra}\n\n## Milestone log\n- 2026-11-10 approved\n` });
const E1 = (extra) => ({ id: 'E1', state: 'merged', parent: 'P1', body: `# E1\n\n## Goal\nx\n\n## References\nsome notes\n\n${extra}\n\n## Milestone log\n- 2026-11-10 merged\n` });
const ROUND4 = [
  ['1 leading space', ' ## Children'],
  ['3 leading spaces', '   ## Children'],
  ['a tab', '\t## Children'],
  ['setext dashes', 'Children\n--------'],
  ['setext equals', 'Children\n========'],
  ['setext, second line of the paragraph', 'Notes and\nChildren\n---'],
  ['one-dash setext', 'Children\n-'],
  ['indented setext', 'Children\n   ---'],
  ['quoted twice', '> > ## Children'],
  ['seven hashes', '####### Children'],
  ['4 leading spaces', '    ## Children'],
  ['emphasis', '## **Children**'],
  ['underscores', '## __Children__'],
  ['Cyrillic С', '## Сhildren'],
  ['Cyrillic і and е', '## Chіldrеn'],
  ['Greek ι', '## Chιldren'],
  ['NBSP', '## Children'],
  ['NBSP after the space', '##  Children'],
  ['ZWSP', '## ​Children'],
  ['ZWJ inside', '## Chil‍dren'],
  ['fullwidth', '## Ｃhildren'],
  ['mathematical bold', '## \u{1d402}hildren'],
  ['accent', '## Chíldren'],
  ['small capitals', '## ᴄʜɪʟᴅʀᴇɴ'],
  ['digit one for l', '## Chi1dren'],
  ['ideographic space', '##　Children'],
  ['quoted', '> ## Children'],
  ['in a list', '- ## Children'],
  ['HTML', '<h2>Children</h2>'],
  ['no space', '##Children'],
  ['closing hashes', '## Children ##'],
  ['a level-3 heading', '### Children'],
];

test('T53 round 4: a heading that reads as Children on the parent blocks (C2 missing)', () => {
  for (const [name, heading] of ROUND4) {
    const r = g([P1(`${heading}\nC2`), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, false, name);
    assert.match(r.problems.join('\n'), /P1 line \d+: heading ".*" is not exactly "## Children"/, name);
  }
});

test('T53 round 4: the same heading on a merged child blocks (X1 missing)', () => {
  for (const [name, heading] of ROUND4) {
    const r = g([P1(''), kid('C1', 'merged', 'P1'), E1(`${heading}\nX1`)]);
    assert.equal(r.clear, false, name);
    assert.match(r.problems.join('\n'), /E1 line \d+: heading ".*" is not exactly "## Children"/, name);
  }
});

test('T53 round 4: control cases stay clear (contract headings, prose, a thematic break)', () => {
  assert.equal(g([P1(''), kid('C1', 'merged', 'P1')]).clear, true);
  assert.equal(g([P1(''), kid('C1', 'merged', 'P1'), E1('')]).clear, true);
  for (const ok of ['Children are listed above.', '---', 'Some text.\n\n---', '- 2026-11-10 see #12', 'C# and F# notes']) {
    const r = g([P1(ok), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, true, `${ok}: ${r.problems.join('; ')}`);
  }
  const titled = { ...P1(''), body: P1('').body.replace('# P1\n', '# P1: A plain ASCII title\n') };
  assert.equal(g([titled, kid('C1', 'merged', 'P1')]).clear, true);
});

test('T53 round 1: a heading outside the ticket contract blocks and is named (allow-list)', () => {
  for (const bad of ['## Childhood notes', '## Child tickets', '## Notes', '### The stax YAML subset', 'Notes about the children\n---', '# P2: someone else', '# P1: café', '# P1: x\u0007', '## Goal ', '## goal']) {
    const r = g([P1(bad), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, false, bad);
    assert.match(r.problems.join('\n'), /P1 line \d+: heading ".*" is not exactly "## Children" or another heading of the ticket contract/, bad);
  }
});

// T53 round 1: the 17 heading probes that still cleared at 30431e5 (evidence T53/30431e5,
// item 1). Each runs three ways: on the parent (C2 missing), on a merged child (X1
// missing) and through `--from -` JSON on the command line.
const ROUND1 = [
  ['Hangul filler U+3164', '## ㅤChildren'],
  ['Hangul filler U+115F', '## ᅟChildren'],
  ['Hangul filler U+1160', '## ᅠChildren'],
  ['Hangul filler U+FFA0', '## ﾠChildren'],
  ['setext over a ZWSP-only line', 'Children\n​\n---'],
  ['setext over an NBSP-only line', 'Children\n \n---'],
  ['split <h2>', '<h2>\nChildren\n</h2>'],
  ['split <h2> with blank lines', '<h2>\n\nChildren\n\n</h2>'],
  ['l with stroke', '## Chiłdren'],
  ['l with middle tilde', '## Chiɫdren'],
  ['l with retroflex hook', '## Chiɭdren'],
  ['d with stroke', '## Chilđren'],
  ['Lisu C', '## ꓚhildren'],
  ['Lisu L', '## Chiꓡdren'],
  ['estimated sign', '## Childr℮n'],
  ['digit one for i', '## Ch1ldren'],
  ['digit ones for i and l', '## Ch11dren'],
];

test('T53 round 1: the 17 probes block on the parent, on a merged child and through JSON', () => {
  assert.equal(ROUND1.length, 17);
  for (const [name, heading] of ROUND1) {
    const onParent = g([P1(`${heading}\nC2`), kid('C1', 'merged', 'P1')]);
    assert.equal(onParent.clear, false, `parent: ${name}`);
    assert.match(onParent.problems.join('\n'), /P1 line \d+: heading ".*" is not exactly "## Children"/, `parent: ${name}`);
    const onChild = g([P1(''), kid('C1', 'merged', 'P1'), E1(`${heading}\nX1`)]);
    assert.equal(onChild.clear, false, `child: ${name}`);
    assert.match(onChild.problems.join('\n'), /E1 line \d+: heading ".*" is not exactly "## Children"/, `child: ${name}`);
    const cli = run(['gates', '--from', '-'], JSON.stringify([P1(`${heading}\nC2`), kid('C1', 'merged', 'P1')]));
    assert.equal(cli.status, 1, `json: ${name}`);
    assert.doesNotMatch(cli.stdout, /gates: clear/, `json: ${name}`);
  }
});

test('T53 round 4: from a tickets folder, the V1 shape with a hidden heading exits 1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-round4-'));
  const write = (o) => fs.writeFileSync(path.join(dir, `${o.id}.md`), `---\nid: ${o.id}\ntitle: x\nstate: ${o.state}\n${o.parent ? `parent: ${o.parent}\n` : ''}---\n${o.body}`);
  write({ id: 'V1', state: 'in progress', body: '# V1\n\n## Goal\nx\n\n## Children\nWave 0: T00.\n\n## Milestone log\n- 2026-11-10 approved\n\n ## Children\nT99\n' });
  write(kid('T00', 'merged', 'V1'));
  const r = run(['gates', '--tickets', dir]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /gates: clear/);
  assert.match(r.stdout, /blocked: V1 line \d+: heading " ## Children" is not exactly "## Children"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('T53: an unlistable tickets folder blocks with a named message, no stack trace', () => {
  // Through the module: readdir fails as it does on a folder with no read permission.
  const real = fs.readdirSync;
  fs.readdirSync = () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  };
  let read;
  try {
    read = readFolder(os.tmpdir());
  } finally {
    fs.readdirSync = real;
  }
  const r = gates(read);
  assert.equal(r.clear, false);
  assert.deepEqual(r.problems, [`tickets folder "${os.tmpdir()}" cannot be listed (EACCES): check that it exists and you may read it, then run the gate again`]);
  assert.match(formatGates(r), /^gates: blocked\n/);
  // Through the command line, with a real folder that can't be read (when the user is not root).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-unlistable-'));
  const locked = path.join(dir, 'tickets');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  try {
    let listable = true;
    try {
      fs.readdirSync(locked);
    } catch {
      listable = false;
    }
    const c = run(['gates', '--tickets', locked]);
    if (!listable) {
      assert.equal(c.status, 1);
      assert.match(c.stdout, /^gates: blocked\n/);
      assert.match(c.stdout, /blocked: tickets folder ".*tickets" cannot be listed \(EACCES\)/);
      assert.equal(c.stderr, '');
    }
    assert.doesNotMatch(c.stderr, /\n\s+at /, 'no stack trace');
  } finally {
    fs.chmodSync(locked, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// T53 round 2 (evidence T53/853d8f0, item 1; extra round 3 granted as
// "decided-for-you T53-dfy"). Each probe cleared with the listed child missing.
const ROUND2 = [
  ['lone CR before a heading', 'see notes\r## Children\rC2'],
  ['lone-CR setext', 'text\r\rChildren\r---\rC2'],
  ['setext in a blockquote', '> Children\n> ---\n> C2'],
  ['setext === in a blockquote', '> Children\n> ===\n> C2'],
  ['setext in a blockquote, no spaces', '>Children\n>---\n>C2'],
  ['setext in a list in a blockquote', '> - Children\n>   ---\n> C2'],
  ['setext in a blockquote in a list', '- > Children\n  > ---\n  > C2'],
  ['title heading mid-body', '# P1: Children\nC2'],
  ['bare title repeated mid-body', '# P1\nC2'],
];

test('T53 round 2: each verdict probe blocks on the parent, on a merged child and through JSON', () => {
  for (const [name, extra] of ROUND2) {
    const onParent = g([P1(extra), kid('C1', 'merged', 'P1')]);
    assert.equal(onParent.clear, false, `parent: ${name}`);
    const onChild = g([P1(''), kid('C1', 'merged', 'P1'), E1(extra.replace(/C2/g, 'X1').replace(/P1/g, 'E1'))]);
    assert.equal(onChild.clear, false, `child: ${name}`);
    const cli = run(['gates', '--from', '-'], JSON.stringify([P1(extra), kid('C1', 'merged', 'P1')]));
    assert.equal(cli.status, 1, `json: ${name}`);
    assert.doesNotMatch(cli.stdout, /gates: clear/, `json: ${name}`);
  }
});

test('T53 rule 1: any line terminator other than LF or CRLF blocks and names the ticket', () => {
  for (const [name, ch] of [['CR', '\r'], ['U+2028', ' '], ['U+2029', ' '], ['NEL', '\u0085'], ['VT', '\v'], ['FF', '\f']]) {
    const r = g([P1(`x${ch}## Children${ch}C2`), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, false, name);
    assert.match(r.problems.join('\n'), /unreadable ticket test: item 0: line \d+: a line terminator other than LF or CRLF/, name);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-eol-'));
  const write = (o) => fs.writeFileSync(path.join(dir, `${o.id}.md`), `---\nid: ${o.id}\ntitle: x\nstate: ${o.state}\n${o.parent ? `parent: ${o.parent}\n` : ''}---\n${o.body}`);
  write(P1(''));
  write(kid('C1', 'merged', 'P1'));
  assert.equal(run(['gates', '--tickets', dir]).status, 0, 'LF only is clear');
  fs.writeFileSync(path.join(dir, 'P1.md'), fs.readFileSync(path.join(dir, 'P1.md'), 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(run(['gates', '--tickets', dir]).status, 0, 'CRLF is clear');
  write(P1('see notes\r## Children\rC2'));
  const r = run(['gates', '--tickets', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /blocked: unreadable ticket .*P1\.md: line \d+: a line terminator other than LF or CRLF \(\\u\{d\}\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('T53 rule 2: a heading-like line in a blockquote or list blocks, even an allowed one', () => {
  for (const extra of ['> ## Goal', '- ## References', '1. ## Risk', '> > ## Size', '- > ## Owns', '> Goal\n> ---']) {
    const r = g([P1(extra), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, false, extra);
    assert.match(r.problems.join('\n'), /P1 line \d+: heading ".*" is not exactly "## Children"/, extra);
  }
  for (const ok of ['> a quote\n> more', '- a list item\n- another', '> a quote\n>\n> ---']) {
    const r = g([P1(ok), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, true, `${ok}: ${r.problems.join('; ')}`);
  }
});

test('T53 rule 3: the title heading is accepted only as the first heading, once', () => {
  assert.equal(g([P1(''), kid('C1', 'merged', 'P1')]).clear, true);
  const late = { ...P1(''), body: P1('').body.replace('# P1\n\n## Goal\nx\n', '## Goal\nx\n\n# P1: title\n') };
  const r = g([late, kid('C1', 'merged', 'P1')]);
  assert.equal(r.clear, false);
  assert.match(r.problems.join('\n'), /heading "# P1: title" is not exactly "## Children" .*only the first heading, once/);
  assert.equal(g([P1('# P1: again'), kid('C1', 'merged', 'P1')]).clear, false);
});

test('T53 rule 4: each allowed heading appears at most once', () => {
  for (const h of ['## Goal', '## References', '## Scope', '## Done when', '## Milestone log']) {
    const r = g([P1(`${h}\nC2\n\n${h}\nC3`), kid('C1', 'merged', 'P1')]);
    assert.equal(r.clear, false, h);
    assert.match(r.problems.join('\n'), new RegExp(`P1 line \\d+: heading "${h}" repeats line \\d+; each heading appears at most once`), h);
  }
});
