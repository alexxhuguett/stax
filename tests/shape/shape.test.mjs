// Tests for skills/shape/scripts/shape.mjs. Run: node --test tests/shape/shape.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkInput, checkPlanFolder, doneWhenProblems, CHILD_REF_RE, ticketCap, capLine } from '../../skills/shape/scripts/shape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../../skills/shape/scripts/shape.mjs');
const TP = path.resolve(HERE, '../../scripts/tickets-plain.mjs');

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

const tp = (args) => {
  const r = spawnSync(process.execPath, [TP, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r;
};

// An earlier plan already in the project: parent ACME-1 and its child ACME-5, which owns
// src/ui/ on the surface "orders page", in the given state.
function existingPlan(work, dir, state) {
  const pb = path.join(work, 'ACME-1.body.md');
  fs.writeFileSync(pb, '## Goal\nOrders page.\n\n## Children\nWave 1: ACME-5.\n\n## Done when\n1. Merged.\n');
  tp(['create', '--id', 'ACME-1', '--parent-ticket', '--title', 'Orders page', '--wave', '0', '--size', 'L', '--risk', 'normal', '--taste', 'true', '--body-file', pb, '--dir', dir]);
  const cb = path.join(work, 'ACME-5.body.md');
  fs.writeFileSync(cb, childBody({ owns: ['src/ui/'], blocked: [] }));
  tp(['create', '--id', 'ACME-5', '--parent', 'ACME-1', '--title', 'Orders table', '--wave', '1', '--size', 'S', '--risk', 'normal', '--taste', 'true', '--owns', 'src/ui/', '--surface', 'orders page', '--body-file', cb, '--dir', dir]);
  tp(['set-state', 'ACME-1', 'approved', '--actor', 'owner', '--dir', dir]);
  tp(['set-state', 'ACME-5', 'approved', '--actor', 'owner', '--dir', dir]);
  if (state === 'merged') {
    tp(['claim', 'ACME-5', '--holder', 't/ACME-5-table', '--dir', dir]);
    tp(['set-state', 'ACME-5', 'verifying', '--actor', 't/ACME-5-table', '--dir', dir]);
    tp(['close', 'ACME-5', 'merged', '--actor', 'coordinator', '--dir', dir]);
  }
}

function stage(children, { parentBody, existing } = {}) {
  const work = tmp();
  const dir = path.join(work, 'tickets');
  fs.mkdirSync(dir);
  if (existing) existingPlan(work, dir, existing);
  const create = (id, args, body) => {
    const file = path.join(work, `${id}.body.md`);
    fs.writeFileSync(file, body);
    tp(['create', '--id', id, '--size', 'S', '--risk', 'normal', '--taste', 'false', '--body-file', file, '--dir', dir, ...args]);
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

// ---- The project's open tickets are checked with the drafts (fix round 1) ----

const OVERLAPPING = [
  GOOD[0],
  { id: 'ACME-22', wave: 1, owns: ['src/ui/search/'], blocked: ['ACME-21'], surface: 'orders page' },
];

test('a draft overlapping an existing approved ticket is caught before it is shown', () => {
  const dir = stage(OVERLAPPING, { existing: 'approved' });
  const r = run(['plan', dir, '--parent', 'ACME-20']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^plan: ACME-22: owns src\/ui\/search\/, overlapping open ticket ACME-5 \(approved\); add ACME-5 to blocked_by or change owns$/m);
  assert.match(r.stdout, /^plan: ACME-22: has the surface "orders page" of open ticket ACME-5 \(approved\); add ACME-5 to blocked_by \(W4\)$/m);
});

test('ordering the draft after the open ticket resolves it', () => {
  const fixed = [GOOD[0], { ...OVERLAPPING[1], blocked: ['ACME-21', 'ACME-5'] }];
  const dir = stage(fixed, { existing: 'approved' });
  const r = run(['plan', dir, '--parent', 'ACME-20']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a merged ticket on the same files is not open work', () => {
  const dir = stage(OVERLAPPING, { existing: 'merged' });
  const { problems } = checkPlanFolder(dir, 'ACME-20');
  assert.deepEqual(problems.filter((p) => p.includes('ACME-5')), []);
});

test('the parent may only list ids of its own children', () => {
  const dir = stage([GOOD[0]], { parentBody: '## Goal\nSearch.\n\n## Children\nWave 0: ACME-21. Wave 1: ACME-29.\n\n## Done when\n1. Merged.\n' });
  const { problems } = checkPlanFolder(dir);
  assert.deepEqual(problems, ['ACME-20: "Children" names ACME-29, which is not a child ticket of ACME-20 in this folder']);
});

// ---- Round 3: the re-check after creation, and the Children id pattern ----

test('R1: an open ticket in another wave that lands before approval is caught on the real folder', () => {
  // The plan is created (still proposed) in the project's folder; meanwhile another plan's
  // approved ticket in wave 0 took src/reports/ and the surface "reports page".
  const work = tmp();
  const dir = path.join(work, 'tickets');
  fs.mkdirSync(dir);
  const pb = path.join(work, 'p.md');
  fs.writeFileSync(pb, '## Goal\nReports.\n\n## Children\nWave 0: ACME-31.\n\n## Done when\n1. Merged.\n');
  tp(['create', '--id', 'ACME-30', '--parent-ticket', '--title', 'Reports', '--wave', '0', '--size', 'L', '--risk', 'normal', '--taste', 'false', '--body-file', pb, '--dir', dir]);
  const ob = path.join(work, 'o.md');
  fs.writeFileSync(ob, childBody({ owns: ['src/reports/'], blocked: [] }));
  tp(['create', '--id', 'ACME-31', '--parent', 'ACME-30', '--title', 'Reports table', '--wave', '0', '--size', 'S', '--risk', 'normal', '--taste', 'false', '--owns', 'src/reports/', '--surface', 'reports page', '--body-file', ob, '--dir', dir]);
  tp(['set-state', 'ACME-30', 'approved', '--actor', 'owner', '--dir', dir]);
  tp(['set-state', 'ACME-31', 'approved', '--actor', 'owner', '--dir', dir]);
  const nb = path.join(work, 'n.md');
  fs.writeFileSync(nb, '## Goal\nExport.\n\n## Children\nWave 1: ACME-41.\n\n## Done when\n1. Merged.\n');
  tp(['create', '--id', 'ACME-40', '--parent-ticket', '--title', 'Export', '--wave', '0', '--size', 'L', '--risk', 'normal', '--taste', 'false', '--body-file', nb, '--dir', dir]);
  const cb = path.join(work, 'c.md');
  fs.writeFileSync(cb, childBody({ owns: ['src/reports/export/'], blocked: [] }));
  tp(['create', '--id', 'ACME-41', '--parent', 'ACME-40', '--title', 'Export button', '--wave', '1', '--size', 'S', '--risk', 'normal', '--taste', 'false', '--owns', 'src/reports/export/', '--surface', 'reports page', '--body-file', cb, '--dir', dir]);
  // parallel-safety alone (different waves) passes it ...
  const ps = spawnSync(process.execPath, [path.resolve(HERE, '../../scripts/parallel-safety.mjs'), '--tickets', dir], { encoding: 'utf8' });
  assert.equal(ps.status, 0, ps.stdout + ps.stderr);
  // ... and the plan check on the real folder stops it.
  const r = run(['plan', dir, '--parent', 'ACME-40']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^plan: ACME-41: owns src\/reports\/export\/, overlapping open ticket ACME-31 \(approved\)/m);
  assert.match(r.stdout, /^plan: ACME-41: has the surface "reports page" of open ticket ACME-31 \(approved\)/m);
});

test('the Children id pattern follows the tickets.md id grammar', () => {
  for (const id of ['T2', 'ACME-12', 'AB2-9', 'A1B', 'x_1', '2A', 'ab-2-c']) assert.ok(CHILD_REF_RE.test(id), id);
  for (const w of ['Wave', '0', '12', 'and', 'a.1', '']) assert.ok(!CHILD_REF_RE.test(w), w);
  const dir = stage([GOOD[0]], { parentBody: '## Goal\nSearch.\n\n## Children\nWave 0: ACME-21. Wave 1: AB2-9.\n\n## Done when\n1. Merged.\n' });
  assert.deepEqual(checkPlanFolder(dir).problems, ['ACME-20: "Children" names AB2-9, which is not a child ticket of ACME-20 in this folder']);
});

// ---------------------------------------------------------------------------
// The hard cap per parent (tickets.md, "Hard cap per parent")

test('cap: the approved set plus the extra percentage, rounded up', () => {
  assert.equal(ticketCap(20, 10), 22);
  assert.equal(ticketCap(11, 10), 13);
  assert.equal(ticketCap(10, 0), 10);
  assert.equal(ticketCap(1), 2);
  assert.equal(capLine(20, 10), 'cap 22: 20 approved + 10%');
  assert.throws(() => ticketCap(0), /at least one child/);
  assert.throws(() => ticketCap(5, -1), /cap_extra_pct/);
});

test('cap command line: one valid and one invalid input', () => {
  let r = run(['cap', '11']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'cap 13: 11 approved + 10%\n');
  r = run(['cap', '20', '--extra-pct', '25']);
  assert.equal(r.stdout, 'cap 25: 20 approved + 25%\n');
  for (const bad of [[], ['0'], ['x'], ['5', '--extra-pct'], ['5', '--extra-pct', '-1'], ['5', '6'], ['05']]) {
    r = run(['cap', ...bad]);
    assert.equal(r.status, 2, bad.join(' '));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^shape: cap: /);
  }
});
