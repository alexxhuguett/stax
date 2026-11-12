// T50: the scripts that skills and adapters run work through a symlinked plugin folder
// (T54 verifier: ship.mjs and status.mjs printed nothing and exited 0 that way, which
// read as "nothing to report"), and onboard's stage.mjs, which replaces the shell
// function and loops that the command hooks block.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stagedFiles } from '../../skills/onboard/scripts/stage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Every runnable script of skills/ and adapters/: a .mjs file, not a test, with a
// command-line entry (it reads process.argv[1]).
function runnableScripts() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.mjs') && !e.name.endsWith('.test.mjs') && fs.readFileSync(p, 'utf8').includes('process.argv[1]')) out.push(path.relative(root, p));
    }
  };
  walk(path.join(root, 'skills'));
  walk(path.join(root, 'adapters'));
  return out.sort();
}

describe('every skill and adapter script runs through a symlinked plugin folder', () => {
  const scripts = runnableScripts();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-link-'));
  const link = path.join(tmp, 'plugin');
  fs.symlinkSync(root, link, 'dir');

  test('the scripts are found, ship.mjs and status.mjs among them', () => {
    assert.ok(scripts.includes('skills/ship/scripts/ship.mjs'));
    assert.ok(scripts.includes('skills/status/scripts/status.mjs'));
    assert.ok(scripts.length >= 10, scripts.join(', '));
  });

  for (const rel of scripts) {
    test(`${rel}: no arguments through the link prints its usage and fails`, () => {
      const r = spawnSync(process.execPath, [path.join(link, rel)], { cwd: tmp, input: '', encoding: 'utf8', timeout: 15000 });
      assert.notEqual(`${r.stdout}${r.stderr}`.trim(), '', 'printed nothing: main() never ran');
      assert.notEqual(r.status, 0);
    });
  }

  test('ship.mjs gates through the link prints exactly "gates: clear" on a done tree', () => {
    const tickets = path.join(tmp, 'tickets');
    fs.mkdirSync(tickets);
    fs.writeFileSync(path.join(tickets, 'P-1.md'), '---\nid: P-1\nstate: merged\n---\n\n# P-1\n\n## Children\nC-1\n');
    fs.writeFileSync(path.join(tickets, 'C-1.md'), '---\nid: C-1\nstate: merged\nparent: P-1\n---\n\n# C-1\n');
    const r = spawnSync(process.execPath, [path.join(link, 'skills/ship/scripts/ship.mjs'), 'gates', '--tickets', tickets], { encoding: 'utf8' });
    assert.equal(r.stdout.split('\n')[0], 'gates: clear', r.stdout + r.stderr);
    assert.equal(r.status, 0);
  });

  test('cleanup', () => fs.rmSync(tmp, { recursive: true, force: true }));
});

describe('onboard stage.mjs', () => {
  const STAGE = path.join(root, 'skills/onboard/scripts/stage.mjs');
  const run = (...args) => spawnSync(process.execPath, [STAGE, ...args], { encoding: 'utf8' });
  const tree = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-stage-'));
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };

  test('stagedFiles lists regular files in sorted relative order', () => {
    const d = tree({ 'b.md': 'b', '.stax/config.yml': 'x', 'a/z.yml': 'z' });
    assert.deepEqual(stagedFiles(d), ['.stax/config.yml', 'a/z.yml', 'b.md']);
  });

  test('diff: a changed file gets diff -u, a new one "new file:", an unchanged one nothing', () => {
    const staged = tree({ 'same.md': 'x\n', 'changed.md': 'new\n', 'sub/new.yml': 'version: 1\n' });
    const target = tree({ 'same.md': 'x\n', 'changed.md': 'old\n', 'other.md': 'kept\n' });
    const r = run('diff', staged, target);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^--- ${target}/changed\\.md`, 'm'));
    assert.match(r.stdout, /^-old$/m);
    assert.match(r.stdout, /^\+new$/m);
    assert.match(r.stdout, new RegExp(`^new file: ${target}/sub/new\\.yml$`, 'm'));
    assert.match(r.stdout, /^\+version: 1$/m);
    assert.doesNotMatch(r.stdout, /same\.md|other\.md/);
  });

  test('diff: nothing to change prints nothing', () => {
    const staged = tree({ 'a.md': 'x\n' });
    const target = tree({ 'a.md': 'x\n' });
    const r = run('diff', staged, target);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  test('install: copies every staged file, creating folders, and leaves others alone', () => {
    const staged = tree({ '.stax/config.yml': 'version: 1\n', 'CLAUDE.md': 'new\n' });
    const target = tree({ 'CLAUDE.md': 'old\n', 'keep.md': 'k\n' });
    const r = run('install', staged, target);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(target, '.stax/config.yml'), 'utf8'), 'version: 1\n');
    assert.equal(fs.readFileSync(path.join(target, 'CLAUDE.md'), 'utf8'), 'new\n');
    assert.equal(fs.readFileSync(path.join(target, 'keep.md'), 'utf8'), 'k\n');
    assert.match(r.stdout, /^installed .*CLAUDE\.md$/m);
    assert.equal(run('diff', staged, target).stdout, '', 'after install, no difference');
  });

  test('bad usage exits 2; a missing staged folder exits 1 and says so', () => {
    for (const args of [[], ['diff'], ['diff', 'a'], ['copy', 'a', 'b'], ['diff', 'a', 'b', 'c']]) {
      const r = run(...args);
      assert.equal(r.status, 2, JSON.stringify(args));
      assert.match(r.stderr, /usage: stage\.mjs/);
    }
    const r = run('diff', path.join(os.tmpdir(), 'stax-no-such-stage-folder'), os.tmpdir());
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is not a folder/);
  });
});
