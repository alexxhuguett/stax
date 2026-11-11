// T54 done-when 4: status and ship's gate only read. Every input (tickets, run log, digests)
// is hashed (content, size, mode, mtime) before and after every scope, in-process and from
// the command line; the argument grammar is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gates, readFolder } from '../../skills/ship/scripts/ship.mjs';
import { show, parseScope } from '../../skills/status/scripts/status.mjs';
import { ROOT, scratch, tk, merged, parent, statusOpts, hashTree } from './fixtures.mjs';

const ST = path.join(ROOT, 'skills', 'status', 'scripts', 'status.mjs');
const SHIP = path.join(ROOT, 'skills', 'ship', 'scripts', 'ship.mjs');

function fixture() {
  const s = scratch();
  parent(s.dir, '## Children\nWave 1: C1–C3, E1.', { after: 'Children\n1.\n---\nC9' });
  merged(s.dir, ['C1', 'C2']);
  tk(s.dir, 'C3', { state: 'in progress', parent: 'P1', fm: ['claimed_by: t/x', 'claimed_at: "2026-11-11T09:00Z"', 'heartbeat_at: "2026-11-11T11:00Z"', 'lease_until: "2026-11-11T13:00Z"'] });
  tk(s.dir, 'E1', { state: 'merged', parent: 'P1', children: '## Children\nX1.', after: 'see[^n]\n\n[^n]: ## Children\n    X2' });
  tk(s.dir, 'X1', { state: 'blocked', parent: 'E1', reason: 'a question' });
  tk(s.dir, 'C4', { state: 'blocked', parent: 'P1' }, 'C4.MD');
  fs.mkdirSync(path.join(s.root, 'digests'));
  fs.writeFileSync(path.join(s.root, 'digests', '2026-11-11.md'), '# Digest\n');
  fs.writeFileSync(path.join(s.runFolder, 'budget.jsonl'), '{"ticket":"C3","tokens":10,"cost_usd":0.1}\n');
  return s;
}

test('in-process: every status scope and the ship gate leave every input unchanged', async () => {
  const s = fixture();
  const before = hashTree(s.root);
  const opts = statusOpts(s);
  for (const a of ['', 'agents', 'digest', 'P1', 'E1', 'C3', 'X1', 'wave 1']) await show(a, opts);
  gates(readFolder(s.dir));
  assert.equal(hashTree(s.root), before);
});

test('command line: status show and ship gates leave every input unchanged', () => {
  const s = fixture();
  const before = hashTree(s.root);
  for (const a of ['', 'agents', 'digest', 'P1', 'E1', 'C3', 'wave 1']) {
    const r = spawnSync(process.execPath, [ST, 'show', a, '--tickets', s.dir, '--run-folder', s.runFolder, '--digests', path.join(s.root, 'digests'), '--now', '2026-11-11T12:00Z'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 0, `${a}: ${r.stderr}`);
  }
  const g = spawnSync(process.execPath, [SHIP, 'gates', '--tickets', s.dir], { encoding: 'utf8' });
  assert.equal(g.status, 1);
  assert.match(g.stdout, /^gates: blocked\n/);
  assert.equal(hashTree(s.root), before);
});

test('argument grammar unchanged: one valid and one invalid input; invalid reads nothing', () => {
  assert.deepEqual(parseScope('wave 2'), { kind: 'wave', wave: 2 });
  assert.deepEqual(parseScope(' P1 '), { kind: 'id', id: 'P1' });
  for (const bad of ['wave x', 'T1 T2', '--json', 'wave', '_T1', "T1'"]) assert.equal(parseScope(bad), null, bad);
  const s = fixture();
  const marker = path.join(s.root, 'ran');
  const r = spawnSync(process.execPath, [ST, 'show', 'wave x', '--get', `touch '${marker}' {id}`, '--find-ready', `touch '${marker}'`], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /nothing was read/);
  assert.equal(fs.existsSync(marker), false);
  const ok = spawnSync(process.execPath, [SHIP, 'args', ''], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  const no = spawnSync(process.execPath, [SHIP, 'args', 'main'], { encoding: 'utf8' });
  assert.equal(no.status, 2);
});
