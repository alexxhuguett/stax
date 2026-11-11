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
import { checkArgs, gates, readJson, changelog, toMs, childIds } from './ship.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ship.mjs');
const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
const g = (list, o) => gates(readJson(JSON.stringify(list), 'test'), o);
const t = (id, state, body = '') => ({ id, state, body: `# ${id}\n\n## Goal\nx\n${body.includes('## Milestone log') ? body : `${body}\n## Milestone log\n- 2026-11-10 approved\n`}` });

test('one valid input: no arguments is accepted', () => {
  for (const input of ['', '\n', '   \n']) {
    const r = run(['args'], input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'args: ok\n');
    assert.equal(r.stderr, '');
  }
});

test('one invalid input: any argument prints the usage on one line and stops', () => {
  const r = run(['args'], 'v1.0.0\n');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ship: it takes no arguments, got "v1\.0\.0"\. usage: \/ax:ship /);
  for (const bad of ['--force', 'main', '\t', 'yes', 'x\ny']) assert.ok(checkArgs(bad).reason, bad);
  assert.equal(run(['args', 'extra']).status, 2);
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
