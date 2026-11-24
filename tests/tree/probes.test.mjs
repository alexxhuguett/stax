// T54 done-when 1 and 2: every verifier probe of T36 (rounds 3 and 4) and T37 (round 3),
// and the two evasion forms of T53 round 3, run through both /ax:ship's gate and
// /ax:status on the same tickets folder. Ship must block; status must never say
// "Needs you: nothing" in the overview or the roll-up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gates, readFolder, readJson, formatGates } from '../../skills/ship/scripts/ship.mjs';
import { show } from '../../skills/status/scripts/status.mjs';
import { scratch, tk, merged, parent, statusOpts, NOW } from './fixtures.mjs';

async function both(s, rolls = ['P1']) {
  const r = gates(readFolder(s.dir));
  const opts = statusOpts(s);
  return { clear: r.clear, ship: formatGates(r), over: await show('', opts), rolls: await Promise.all(rolls.map((id) => show(id, opts))) };
}

async function blocks(name, build, { expect = null, rolls = ['P1'], log = null } = {}) {
  const s = scratch();
  build(s.dir);
  if (log) fs.writeFileSync(path.join(s.runFolder, 'run-log.md'), log);
  const r = await both(s, rolls);
  assert.equal(r.clear, false, `ship: ${name}\n${r.ship}`);
  for (const view of [r.over, ...r.rolls]) {
    assert.ok(!view.includes('Needs you: nothing'), `status: ${name}\n${view}`);
    assert.match(view, /\nNeeds you(\n|: (?!nothing))/, `status: ${name}\n${view}`);
  }
  if (expect) {
    assert.match(r.ship, expect, `ship: ${name}\n${r.ship}`);
    assert.match(r.over, expect, `status overview: ${name}\n${r.over}`);
    for (const v of r.rolls) assert.match(v, expect, `status roll-up: ${name}\n${v}`);
  }
  return r;
}

const tenMerged = (d) => merged(d, ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10']);

// T36 round 3 (evidence T36/ad9742b, item 4) and T37 round 3 (evidence T37/2c21b42, item 1).
const ROUND3 = [
  ['mixed width C1–C010, C010 missing', (d) => { parent(d, '## Children\nWave 1: C1–C010.'); tenMerged(d); }, /different digit widths/],
  ['mixed width C001–C3, C001 missing', (d) => { parent(d, '## Children\nC001–C3.'); merged(d, ['C1', 'C2', 'C3']); }, /different digit widths/],
  ['second heading ## children, C2 missing', (d) => { parent(d, '## Children\nC1.\n\n## children\nC2.'); merged(d, ['C1']); }, /heading "## children" is not exactly "## Children"/],
  ['second heading ## Children (more), C2 missing', (d) => { parent(d, '## Children\nC1.\n\n## Children (more)\nC2.'); merged(d, ['C1']); }, /heading "## Children \(more\)" is not exactly/],
  ['second heading ## Children (more), C2 blocked', (d) => { parent(d, '## Children\nC1.\n\n## Children (more)\nC2.'); merged(d, ['C1']); tk(d, 'C2', { state: 'blocked', parent: 'P1', reason: 'hidden?' }); }, /C2 \(blocked\)|C2 T C2: blocked/],
  ['only heading ## children', (d) => { parent(d, '## children\nC1, C2.'); merged(d, ['C1']); }, /heading "## children" is not exactly/],
  ['### Children inside the section', (d) => { parent(d, '## Children\nC1.\n### Children\nC2.'); merged(d, ['C1']); }, /### Children/],
  ['exact second ## Children heading, C2 missing', (d) => { parent(d, '## Children\nC1.\n\n## Children\nC2.'); merged(d, ['C1']); }, /has 2 "## Children" headings/],
  ['em dash and "to" lines', (d) => { parent(d, '## Children\nWave 1: C1.\nC10—C12\nC10 to C12'); merged(d, ['C1', 'C10', 'C12']); }, /outside the accepted grammar/],
  ['trailing space, bullet, prose', (d) => { parent(d, '## Children\nC1. \n- C2\nSee C3 later.'); merged(d, ['C1']); }, /outside the accepted grammar/],
  ['NBSP and fullwidth comma', (d) => { parent(d, '## Children\nC1,\u00a0C2\nC3， C4'); merged(d, ['C1']); }, /outside the accepted grammar/],
  ['id with no digit, ALPHA missing', (d) => { parent(d, '## Children\nC1, ALPHA.'); merged(d, ['C1']); }, /ALPHA/],
  ['empty Children section', (d) => { parent(d, '## Children\n'); }, /P1 has no children/],
  ['grandchild: E1 lists X1 missing and X2 blocked', (d) => { parent(d, '## Children\nE1.'); tk(d, 'E1', { state: 'merged', parent: 'P1', children: '## Children\nX1, X2.' }); tk(d, 'X2', { state: 'blocked', parent: 'E1', reason: 'grandchild' }); }, /X1/],
  ['grandchild: E1 Children line outside the grammar', (d) => { parent(d, '## Children\nE1.'); tk(d, 'E1', { state: 'merged', parent: 'P1', children: '## Children\nX1 to X3' }); }, /E1 ## Children, line \d+: "X1 to X3" is outside the accepted grammar/],
  ['C2.MD linked only by parent, blocked', (d) => { parent(d, '## Children\nC1.'); merged(d, ['C1']); tk(d, 'C2', { state: 'blocked', parent: 'P1', reason: 'upper case' }, 'C2.MD'); }, /C2\.MD: not a ticket file/],
  ['C2.MD named in Children', (d) => { parent(d, '## Children\nC1, C2.'); merged(d, ['C1']); tk(d, 'C2', { state: 'blocked', parent: 'P1' }, 'C2.MD'); }, /C2\.MD: not a ticket file/],
  ['C2.md linked only by its parent field, blocked', (d) => { parent(d, '## Children\nC1.'); merged(d, ['C1']); tk(d, 'C2', { state: 'blocked', parent: 'P1', reason: 'parent only' }); }, /C2 \(blocked\)|C2 T C2: blocked/],
  ['named C2 with parent P9 (blocked)', (d) => { parent(d, '## Children\nC1, C2.'); merged(d, ['C1']); tk(d, 'C2', { state: 'blocked', parent: 'P9', reason: 'mismatch' }); parent(d, '## Children\nC2.', { id: 'P9', state: 'approved' }); }, /C2/],
  ['overview: a line outside the grammar, every readable child merged', (d) => { parent(d, '## Children\nC1.\nC2 to C3'); merged(d, ['C1']); }, /"C2 to C3" is outside the accepted grammar/],
  ['range over 500 ids', (d) => { parent(d, '## Children\nC1–C502.'); merged(d, ['C1']); }, /different digit widths|more than 500/],
  ['range ends of 20 digits', (d) => { parent(d, '## Children\nC10000000000000000000–C10000000000000000001.'); merged(d, ['C1']); }, /more than 15 digits/],
  ['range ends above 2^53', (d) => { parent(d, '## Children\nC9007199254740992–C9007199254740994.'); merged(d, ['C1']); }, /more than 15 digits/],
  ['range ends of 23 digits', (d) => { parent(d, '## Children\nC10000000000000000000000–C10000000000000000000001.'); merged(d, ['C1']); }, /more than 15 digits/],
];

test('T36 and T37 round 3: each probe blocks in ship and is flagged in status (overview and roll-up)', async () => {
  for (const [name, build, expect] of ROUND3) await blocks(name, build, { expect });
});

test('T37 round 3 p15: _C2 named in Children and seen first in the run log is still flagged', async () => {
  await blocks('_C2', (d) => { parent(d, '## Children\nC1, _C2.'); merged(d, ['C1']); }, {
    expect: /_C2/,
    log: '# Run log\n2026-11-11T08:00Z run-start P1 go\n2026-11-11T08:01Z started _C2 worker\n',
  });
});

test('T37 round 3 p19: the grandchild shows in the middle ticket\'s roll-up too', async () => {
  await blocks('grandchild E1', (d) => { parent(d, '## Children\nE1.'); tk(d, 'E1', { state: 'merged', parent: 'P1', children: '## Children\nX1, X2.' }); tk(d, 'X2', { state: 'blocked', parent: 'E1', reason: 'grandchild' }); }, { rolls: ['P1', 'E1'] });
});

// T36 round 4 (evidence T36/330b136, item 4): headings the round-3 gate did not recognise.
const ROUND4 = [
  ['1 leading space', ' ## Children'],
  ['3 leading spaces', '   ## Children'],
  ['setext', 'Children\n--------'],
  ['emphasis', '## **Children**'],
  ['Cyrillic С', '## Сhildren'],
  ['NBSP', '##\u00a0Children'],
  ['ZWSP', '## \u200bChildren'],
];

// T53 round 3 (evidence T53/449b9be, item 1): done-when 2.
const SETEXT_MARK = [
  ['1.', 'Children\n1.\n---'],
  ['1)', 'Children\n1)\n---'],
  ['2.', 'Children\n2.\n---'],
  ['*', 'Children\n*\n---'],
  ['+', 'Children\n+\n---'],
  ['2. 1.', 'Children\n2. 1.\n---'],
  ['1. over ===', 'Children\n1.\n==='],
  ['1. with trailing spaces', 'Children\n1.   \n---'],
  ['in a blockquote', '> Children\n> 1.\n> ---'],
  ['* in a blockquote', '> Children\n> *\n> ---'],
  ['=== in a blockquote', '> Children\n> 1)\n> ==='],
];
const FOOTNOTE = [
  ['footnote ## Children', 'see[^n]\n\n[^n]: ## Children'],
  ['footnote ### Children', 'see[^note]\n\n[^note]: ### Children'],
  ['footnote, no space after the colon', 'see[^n]\n\n[^n]:## Children'],
];

const idLine = (heading, id) => (/^>/.test(heading) ? `> ${id}` : /^\[\^|\n\[\^/.test(heading) ? `    ${id}` : id);

test('T36 round 4 and T53 round 3: each heading form blocks on the parent (C2 missing) in ship and status', async () => {
  for (const [name, heading] of [...ROUND4, ...SETEXT_MARK, ...FOOTNOTE]) {
    await blocks(`parent: ${name}`, (d) => { parent(d, '## Children\nC1.', { after: `${heading}\n${idLine(heading, 'C2')}` }); merged(d, ['C1']); }, {
      expect: /P1 line \d+: heading ".*" is not exactly "## Children"/,
    });
  }
});

test('T36 round 4 and T53 round 3: the same forms on a merged child block (X1 missing)', async () => {
  for (const [name, heading] of [...ROUND4, ...SETEXT_MARK, ...FOOTNOTE]) {
    await blocks(`child: ${name}`, (d) => { parent(d, '## Children\nC1, E1.'); merged(d, ['C1']); tk(d, 'E1', { state: 'merged', parent: 'P1', after: `${heading}\n${idLine(heading, 'X1')}` }); }, {
      expect: /E1 line \d+: heading ".*" is not exactly "## Children"/,
      rolls: ['P1', 'E1'],
    });
  }
});

test('T53 round 3: the evasion forms block through ship\'s JSON path and status\'s adapter path', async () => {
  const body = (extra) => `# P1\n\n## Goal\nx\n\n## Children\nC1\n\n## Scope\ns\n\n${extra}\n\n## Milestone log\n- 2026-11-10 approved\n`;
  for (const [name, heading] of [...SETEXT_MARK, ...FOOTNOTE]) {
    const extra = `${heading}\n${idLine(heading, 'C2')}`;
    const list = [{ id: 'P1', state: 'in progress', body: body(extra) }, { id: 'C1', state: 'merged', parent: 'P1', body: '# C1\n' }];
    assert.equal(gates(readJson(JSON.stringify(list), 'stdin')).clear, false, `ship json: ${name}`);
    const records = {
      P1: { frontmatter: { id: 'P1', title: 'P', state: 'in progress', wave: 0 }, body: body(extra), milestones: [] },
      C1: { frontmatter: { id: 'C1', title: 'C', state: 'merged', wave: 1, parent: 'P1' }, body: '', milestones: [] },
    };
    const run = (cmd) => {
      if (cmd === 'READY') return { status: 0, stdout: '{"ready":[]}', stderr: '' };
      const id = cmd.replace(/^GET /, '');
      return records[id] ? { status: 0, stdout: JSON.stringify(records[id]), stderr: '' } : { status: 1, stdout: '', stderr: `${id}: ticket not found` };
    };
    const s = scratch();
    const opts = { now: NOW, get: 'GET {id}', findReady: 'READY', run, where: { main: s.root, run_folder: s.runFolder, budgets: { per_ticket_usd: null, per_ticket_tokens: null } } };
    for (const scope of ['', 'P1']) {
      const out = await show(scope, opts);
      assert.ok(!out.includes('Needs you: nothing'), `status adapter ${scope || 'overview'}: ${name}\n${out}`);
      assert.match(out, /P1 line \d+: heading ".*" is not exactly "## Children"/, `status adapter: ${name}`);
    }
  }
});

test('controls: a clean tree and forms that are not headings stay clear in both', async () => {
  for (const [name, after] of [
    ['no extra text', undefined],
    ['a blockquote line ends the paragraph', 'Children\n>\n---'],
    ['a thematic break after a blank line', 'Some text.\n\n---'],
    ['a quote with an empty quote line', '> a quote\n>\n> ---'],
    ['prose that mentions children', 'Children are listed above.'],
  ]) {
    const s = scratch();
    parent(s.dir, '## Children\nWave 1: C1–C3. Wave 2: E1.', { after });
    merged(s.dir, ['C1', 'C2', 'C3']);
    tk(s.dir, 'E1', { state: 'merged', parent: 'P1', children: '## Children\nX1.' });
    tk(s.dir, 'X1', { state: 'merged', parent: 'E1' });
    tk(s.dir, 'X2', { state: 'dropped', parent: 'E1' });
    const r = await both(s, ['P1', 'E1']);
    assert.equal(r.clear, true, `ship: ${name}\n${r.ship}`);
    for (const view of [r.over, ...r.rolls]) assert.match(view, /Needs you: nothing\./, `status: ${name}\n${view}`);
    assert.match(r.rolls[0], /^P1 T P1 \(in progress\): 5 of 5 done, 0 in progress, 0 in review, 0 built, 0 not started\./);
  }
});

test('line endings: a ticket with a line terminator other than LF or CRLF is named by both', async () => {
  for (const ch of ['\r', '\u2028', '\u2029', '\u0085', '\v', '\f']) {
    const s = scratch();
    parent(s.dir, '## Children\nC1.');
    merged(s.dir, ['C1']);
    const f = path.join(s.dir, 'P1.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('## Goal\nG', `## Goal\nG${ch}## Children${ch}C2`));
    const r = await both(s, []);
    const want = /P1\.md: line \d+: a line terminator other than LF or CRLF/;
    assert.equal(r.clear, false, JSON.stringify(ch));
    assert.match(r.ship, want);
    assert.match(r.over, want);
    assert.ok(!r.over.includes('Needs you: nothing'));
  }
  const s = scratch();
  parent(s.dir, '## Children\nC1.');
  merged(s.dir, ['C1']);
  const f = path.join(s.dir, 'P1.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\n/g, '\r\n'));
  const r = await both(s);
  assert.equal(r.clear, true, 'CRLF is clear');
  assert.match(r.over, /Needs you: nothing\./);
});
