// scripts/lib/tree.mjs: the ticket-tree rules shared by /ax:status and /ax:ship (T54).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as tree from '../../scripts/lib/tree.mjs';
import * as ship from '../../skills/ship/scripts/ship.mjs';
import * as status from '../../skills/status/scripts/status.mjs';
import { ROOT, scratch, tk } from './fixtures.mjs';

test('one implementation: status and ship use the tree module, not copies', () => {
  for (const name of ['childIds', 'expandRange', 'headingLines', 'shown']) {
    assert.equal(typeof tree[name], 'function', name);
    assert.equal(ship[name], tree[name], `ship.${name}`);
  }
  for (const name of ['childIds', 'expandRange']) assert.equal(status[name], tree[name], `status.${name}`);
  for (const name of ['WAVE_LINE_RE', 'LIST_LINE_RE', 'ALLOWED_HEADINGS', 'OTHER_EOL_RE', 'ID_RE']) assert.equal(ship[name], tree[name], `ship.${name}`);
  for (const file of ['skills/ship/scripts/ship.mjs', 'skills/status/scripts/status.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(src, /from '\.\.\/\.\.\/\.\.\/scripts\/lib\/tree\.mjs'/, file);
    for (const copy of ['function expandRange', 'function childIds', 'function headingLines', 'function findCycle', 'RANGE_END_RE =', 'ATX_LIKE_RE =', 'CHILDREN_LIKE_RE']) {
      assert.ok(!src.includes(copy), `${file} still has its own ${copy}`);
    }
  }
});

test('grammar: ids, waves and same-prefix, same-width en-dash ranges', () => {
  assert.deepEqual(tree.childIds('Wave 0: T00, T01. Wave 1: T10–T12.'), { ids: ['T00', 'T01', 'T10', 'T11', 'T12'], errors: [] });
  assert.deepEqual(tree.childIds('ACME-1–ACME-3\nC08–C10.').ids, ['ACME-1', 'ACME-2', 'ACME-3', 'C08', 'C09', 'C10']);
  assert.deepEqual(tree.childIds('C1, C1, C2').ids, ['C1', 'C2']);
});

test('ranges: different widths, prefixes, backwards, over 15 digits or 500 ids are refused at once', () => {
  const t0 = Date.now();
  assert.match(tree.expandRange('C1', 'C010').reason, /different digit widths/);
  assert.match(tree.expandRange('C001', 'C3').reason, /different digit widths/);
  assert.match(tree.expandRange('C5', 'D7').reason, /different prefixes/);
  assert.match(tree.expandRange('C12', 'C10').reason, /runs backwards/);
  assert.match(tree.expandRange('C9007199254740992', 'C9007199254740994').reason, /more than 15 digits/);
  assert.match(tree.expandRange('C10000000000000000000', 'C10000000000000000001').reason, /more than 15 digits/);
  assert.match(tree.expandRange('C001', 'C999').reason, /lists more than 500 ids/);
  assert.equal(tree.expandRange('C000', 'C499').ids.length, 500);
  assert.deepEqual(tree.expandRange('C999999999999998', 'C999999999999999').ids, ['C999999999999998', 'C999999999999999']);
  assert.ok(Date.now() - t0 < 1000);
});

test('grammar: every line outside it is an error naming its line, never skipped', () => {
  const r = tree.childIds(['C1.', 'C10—C12', 'C10 to C12', '- C13', 'C1. ', 'C1, C2', 'C3， C4', 'C1,C2'].join('\n'), 20);
  assert.deepEqual(r.ids, ['C1', 'C2']);
  assert.equal(r.errors.length, 6);
  assert.match(r.errors[0], /^line 21: "C10\\u\{2014\}C12" is outside the accepted grammar/);
});

const marks = (body) => tree.headingLines(body.split('\n'));

test('done-when 2: a setext heading whose last text line is only a list mark is heading-like, every line', () => {
  for (const [text, want] of [
    ['Children\n1.\n---', [0, 1]],
    ['Children\n1)\n---', [0, 1]],
    ['Children\n2.\n---', [0, 1]],
    ['Children\n*\n---', [0, 1]],
    ['Children\n+\n---', [0, 1]],
    ['Children\n2. 1.\n---', [0, 1]],
    ['Children\n1.\n===', [0, 1]],
    ['Children\n1.   \n---', [0, 1]],
    ['> Children\n> 1.\n> ---', [0, 1]],
    ['> Children\n> *\n> ---', [0, 1]],
    ['> Children\n> 1)\n> ===', [0, 1]],
  ]) assert.deepEqual(marks(text), want, JSON.stringify(text));
});

test('done-when 2: a heading on the first line of a footnote is heading-like', () => {
  for (const text of ['[^n]: ## Children', '[^note]: ### Children', ' [^1]: # Children', '[^n]:## Children', '> [^n]: ## Children']) {
    assert.deepEqual(marks(text), [0], JSON.stringify(text));
  }
});

test('setext walk-back: a blank line, or a blockquote line with nothing in it, ends the paragraph', () => {
  assert.deepEqual(marks('Children\n>\n---'), []);
  assert.deepEqual(marks('Children\n\n---'), []);
  assert.deepEqual(marks('> a quote\n>\n> ---'), []);
  assert.deepEqual(marks('Notes and\nChildren\n---'), [0, 1]);
});

test('parseBody: the two evasion forms block with a named heading line', () => {
  const body = (extra) => `# P1\n\n## Goal\nx\n\n## Children\nC1\n\n## Scope\ns\n\n${extra}\n\n## Done when\n1. x\n`;
  for (const extra of ['Children\n1.\n---\nC2', 'Children\n*\n---\nC2', '> Children\n> 1.\n> ---\n> C2', 'see[^n]\n\n[^n]: ## Children\n    C2']) {
    const p = tree.parseBody(body(extra), 1, 'P1');
    assert.ok(p.headingProblems.length > 0, extra);
    assert.match(p.headingProblems.join('\n'), /line \d+: heading ".*" is not exactly "## Children" or another heading of the ticket contract/, extra);
    assert.deepEqual(p.ids, ['C1'], extra);
  }
  const fn = tree.parseBody(body('[^n]: ## Children\n    C2'), 1, 'P1');
  assert.match(fn.headingProblems.join('\n'), /inside a footnote/);
});

test('parseBody: ids under a Children-like heading other than the one exact section are returned apart', () => {
  const p = tree.parseBody('## Goal\nx\n\n## Children\nC1.\n\n## children\nC2.\n\n## Done when\n1. x\n', 1, 'P1');
  assert.deepEqual(p.ids, ['C1']);
  assert.deepEqual(p.extraIds, ['C2']);
  const s = tree.parseBody('## Goal\nx\n\n## Children\nC1.\n\n## Scope\ns\n\nChildren\n1.\n---\nC3\n\n## Done when\n1. x\n', 1, 'P1');
  assert.deepEqual(s.extraIds, ['C3']);
});

test('walkTree: edges by Children and by parent, roots, descendants at any depth, a cycle', () => {
  const t = (id, parent, body) => ({ id, parent, parsed: tree.parseBody(body ?? '## Goal\nx\n', 1, id) });
  const w = tree.walkTree([t('P1', null, '## Goal\nx\n\n## Children\nE1.\n'), t('E1', 'P1', '## Goal\nx\n\n## Children\nX1.\n'), t('X2', 'E1')]);
  assert.deepEqual(w.roots, ['P1']);
  assert.deepEqual(tree.descendantsOf('P1', w.edges).sort(), ['E1', 'X1', 'X2']);
  assert.equal(w.cycle, null);
  const c = tree.walkTree([t('A', 'B', '## Goal\nx\n\n## Children\nB.\n'), t('B', 'A')]);
  assert.deepEqual(c.cycle, ['A', 'B', 'A']);
});

test('readTicketsFolder: every entry is read; other line endings, C2.MD, lock files and folders are named', () => {
  const s = scratch();
  tk(s.dir, 'P1', { state: 'in progress', children: '## Children\nC1.' });
  tk(s.dir, 'C1', { state: 'merged', parent: 'P1' });
  tk(s.dir, 'C2', { state: 'blocked', parent: 'P1' }, 'C2.MD');
  fs.writeFileSync(path.join(s.dir, 'C3.md'), fs.readFileSync(path.join(s.dir, 'C1.md'), 'utf8').replace('id: C1', 'id: C3').replace('## Goal\nG', '## Goal\nG\u2028## Children\u2028X'));
  fs.writeFileSync(path.join(s.dir, 'C4.md.lock'), '');
  fs.mkdirSync(path.join(s.dir, 'C5.md'));
  const r = tree.readTicketsFolder(s.dir);
  assert.deepEqual(r.files.map((f) => f.id), ['C1', 'P1']);
  const why = Object.fromEntries(r.unreadable.map((u) => [path.basename(u.where), u.reason]));
  assert.match(why['C2.MD'], /not a ticket file/);
  assert.match(why['C3.md'], /a line terminator other than LF or CRLF \(\\u\{2028\}\)/);
  assert.match(why['C4.md.lock'], /a lock file/);
  assert.match(why['C5.md'], /not a regular file/);
  assert.throws(() => tree.readTicketsFolder(path.join(s.root, 'nope')), (e) => e instanceof tree.TreeInputError && /does not exist/.test(e.message));
});

test('T46: no shell block in skills/status/ or skills/ship/ contains $ARGUMENTS or git inside a substitution', () => {
  for (const skill of ['status', 'ship']) {
    const d = path.join(ROOT, 'skills', skill);
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.md'))) {
      const text = fs.readFileSync(path.join(d, f), 'utf8');
      for (const block of text.match(/```(?:sh|bash|shell)?\n[\s\S]*?```/g) ?? []) {
        assert.ok(!block.includes('$ARGUMENTS'), `${skill}/${f}: $ARGUMENTS in a shell block`);
        assert.ok(!/\$\([^)]*\bgit\b/.test(block) && !/`[^`\n]*\bgit\b[^`\n]*`/.test(block.replace(/^```.*$/gm, '')), `${skill}/${f}: git inside a substitution`);
      }
    }
  }
});
