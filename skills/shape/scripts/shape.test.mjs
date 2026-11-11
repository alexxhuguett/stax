// Tests for shape.mjs. Run: node --test skills/shape/scripts/shape.test.mjs
// It sits next to the script because this skill's ticket owns only skills/shape/;
// moving it to tests/shape/ (so that scripts/check.mjs runs it) is a follow-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkInput, checkPlanFolder, doneWhenProblems } from './shape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'shape.mjs');
const TP = path.resolve(HERE, '../../../scripts/tickets-plain.mjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'shape-test-'));
const run = (args, cwd) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });

function scratchRepo() {
  const dir = tmp();
  const g = (...a) => {
    const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  g('init', '-q', '-b', 'dev');
  g('-c', 'user.name=Example', '-c', 'user.email=dev@example.org', 'commit', '-q', '--allow-empty', '-m', 'start');
  g('branch', 'proto/search-a');
  fs.mkdirSync(path.join(dir, 'notes'));
  fs.writeFileSync(path.join(dir, 'notes', 'search-a.md'), '# Prototype A\n');
  return { dir, sha: g('rev-parse', 'proto/search-a') };
}

// ---- Input grammar: one valid and one invalid input, and the edges ----

test('a valid branch reference is accepted and echoed with its commit', () => {
  const { dir, sha } = scratchRepo();
  const r = run(['input', 'proto/search-a'], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `input: branch proto/search-a ${sha}\n`);
  assert.equal(r.stderr, '');
});

test('an invalid reference prints one usage line and exits 2', () => {
  const { dir } = scratchRepo();
  const r = run(['input', 'proto/search-b'], dir);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^shape: no local or remote-tracking branch "proto\/search-b"; nothing was done\. usage: \/ax:shape /);
});

test('no argument and an all-spaces argument mean none', () => {
  const { dir } = scratchRepo();
  for (const args of [['input'], ['input', ''], ['input', '   ']]) {
    const r = run(args, dir);
    assert.equal(r.status, 0, JSON.stringify(args));
    assert.equal(r.stdout, 'input: none\n');
  }
});

test('an existing note path is accepted as an absolute path', () => {
  const { dir } = scratchRepo();
  const r = run(['input', 'notes/search-a.md'], dir);
  assert.equal(r.status, 0, r.stderr);
  const m = /^input: note (\/.+)\n$/.exec(r.stdout);
  assert.ok(m, r.stdout);
  assert.equal(fs.realpathSync(m[1]), fs.realpathSync(path.join(dir, 'notes', 'search-a.md')));
});

test('everything outside the grammar is refused in one line', () => {
  const { dir } = scratchRepo();
  const refused = [
    ['input', 'notes/missing.md'],
    ['input', 'notes'],
    ['input', 'proto/search-a', 'extra'],
    ['input', 'proto/search-a extra'],
    ['input', '-x'],
    ['input', '--help'],
    ['input', 'proto..x'],
    ['input', 'a\nb'],
    ['input', 'notes/a\u2028b.md'],
    ['input', 'HEAD~1'],
    ['input', 'refs/heads/dev'],
    ['input', `${'x'.repeat(300)}!`],
  ];
  for (const args of refused) {
    const r = run(args, dir);
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.equal(r.stdout, '', JSON.stringify(args));
    assert.equal(r.stderr.trimEnd().split('\n').length, 1, JSON.stringify(args));
    assert.match(r.stderr, /nothing was done\. usage: /);
  }
});

test('a folder ending in .md is not a note', () => {
  const { dir } = scratchRepo();
  fs.mkdirSync(path.join(dir, 'odd.md'));
  assert.deepEqual(checkInput(['odd.md'], dir), { ok: false, reason: '"odd.md" is not a file' });
});

// ---- Plan checks ----

const childBody = (o) => `## Goal
${o.goal ?? 'Do the thing.'}

## Scope
1. Build it.

## Done when
${o.done ?? '1. `npm test -- thing` passes.'}

## Owns
${o.owns.map((p) => `- \`${p}\``).join('\n')}

## Blocked by
${o.blocked.length ? o.blocked.join(', ') : 'None.'}

## Out of scope
Everything else.

## References
The design note.

## Risk
normal

## Size
S
`;

function stage(children, { parentBody } = {}) {
  const work = tmp();
  const dir = path.join(work, 'tickets');
  fs.mkdirSync(dir);
  const create = (id, args, body) => {
    const file = path.join(work, `${id}.body.md`);
    fs.writeFileSync(file, body);
    const r = spawnSync(process.execPath, [TP, 'create', '--id', id, '--size', 'S', '--risk', 'normal', '--taste', 'false', '--body-file', file, '--dir', dir, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const ids = children.map((c) => c.id).join(', ');
  create('ACME-20', ['--parent-ticket', '--title', 'Order search', '--wave', '0'],
    parentBody ?? `## Goal\nSearch.\n\n## Children\nAll: ${ids}.\n\n## Done when\n1. Every child merged.\n`);
  for (const c of children) {
    const args = ['--parent', 'ACME-20', '--title', c.title ?? `Ticket ${c.id}`, '--wave', String(c.wave)];
    for (const p of c.owns) args.push('--owns', p);
    for (const b of c.blocked) args.push('--blocked-by', b);
    if (c.surface) args.push('--surface', c.surface);
    create(c.id, args, c.body ?? childBody(c));
  }
  return dir;
}

const GOOD = [
  { id: 'ACME-21', wave: 0, owns: ['src/api/orders/'], blocked: [], title: 'Orders API: search, filter' },
  { id: 'ACME-22', wave: 1, owns: ['src/web/search/'], blocked: ['ACME-21'], surface: 'orders page' },
  { id: 'ACME-23', wave: 1, owns: ['src/web/empty/'], blocked: ['ACME-21', 'ACME-22'], surface: 'orders page' },
];

test('a complete plan passes', () => {
  const dir = stage(GOOD);
  const r = run(['plan', dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'plan: OK, parent ACME-20, 3 children in waves 0, 1\n');
});

test('a later ticket taking over files without blocked_by is refused, in any wave', () => {
  const dir = stage([
    GOOD[0],
    { id: 'ACME-22', wave: 1, owns: ['src/web/'], blocked: ['ACME-21'] },
    { id: 'ACME-24', wave: 2, owns: ['src/web/search/x.ts'], blocked: ['ACME-21'] },
  ]);
  const { problems } = checkPlanFolder(dir);
  assert.ok(problems.some((p) => /^ACME-24: owns src\/web\/search\/x\.ts, overlapping ACME-22; add ACME-22 to blocked_by/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /^ACME-24: wave 2 does not wait for ACME-22/.test(p)), problems.join('\n'));
});

test('a shared surface must be ordered, and a missing brief field is named', () => {
  const dir = stage([
    GOOD[0],
    { id: 'ACME-22', wave: 1, owns: ['src/web/a/'], blocked: ['ACME-21'], surface: 'orders page' },
    { id: 'ACME-23', wave: 1, owns: ['src/web/b/'], blocked: ['ACME-21'], surface: 'orders page', body: '## Goal\nX.\n\n## Done when\n1. A test.\n' },
  ]);
  const { problems } = checkPlanFolder(dir);
  assert.ok(problems.includes('ACME-23: has the surface "orders page" of ACME-22; add ACME-22 to blocked_by (W4)'), problems.join('\n'));
  assert.ok(problems.includes('ACME-23: brief has no "## Out of scope" section (W2)'), problems.join('\n'));
});

test('Owns and Blocked by sections must match the frontmatter; the parent names every child', () => {
  const dir = stage([
    GOOD[0],
    { id: 'ACME-22', wave: 1, owns: ['src/web/a/'], blocked: ['ACME-21'], body: childBody({ owns: ['src/web/z/'], blocked: [] }) },
  ], { parentBody: '## Goal\nSearch.\n\n## Children\nWave 0: ACME-21.\n\n## Done when\n1. Merged.\n' });
  const { problems } = checkPlanFolder(dir);
  assert.ok(problems.some((p) => p.startsWith('ACME-22: "## Owns" lists src/web/z/')), problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('ACME-22: "## Blocked by" says None.')), problems.join('\n'));
  assert.ok(problems.includes('ACME-20: "Children" does not name ACME-22'), problems.join('\n'));
});

test('"Done when" must be a numbered list from 1', () => {
  assert.deepEqual(doneWhenProblems('1. a\n2. b\n   more text'), []);
  assert.deepEqual(doneWhenProblems('- a'), ['"Done when" must be a numbered list starting at 1']);
  assert.deepEqual(doneWhenProblems('1. a\n3. b'), ['"Done when" item 3 should be numbered 2']);
  assert.deepEqual(doneWhenProblems(''), ['"Done when" is empty']);
});

test('plan usage errors exit 2', () => {
  assert.equal(run(['plan']).status, 2);
  assert.equal(run(['plan', path.join(tmp(), 'missing')]).status, 2);
  assert.equal(run(['nope']).status, 2);
});
