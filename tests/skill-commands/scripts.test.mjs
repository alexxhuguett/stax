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

describe('tickets worktree-copy.mjs', () => {
  const SCRIPT = path.join(root, 'skills/tickets/scripts/worktree-copy.mjs');
  const SECRET = 'API_TOKEN=fake-value-for-tests-7f3a';
  const setup = (settings, files = {}) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-wtcopy-'));
    const main = path.join(base, 'example-app');
    const wt = path.join(base, 'wt');
    const cfg = path.join(base, 'cfg');
    fs.mkdirSync(path.join(main, '.stax'), { recursive: true });
    fs.mkdirSync(wt);
    fs.mkdirSync(cfg);
    if (settings !== null) fs.writeFileSync(path.join(main, '.stax/config.yml'), settings);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(main, rel)), { recursive: true });
      fs.writeFileSync(path.join(main, rel), text);
    }
    const run = (...extra) => spawnSync(process.execPath, [SCRIPT, '--main', main, '--to', wt, '--config-dir', cfg, ...extra], { encoding: 'utf8' });
    return { base, main, wt, cfg, run };
  };

  test('copies each listed file, prints paths only, never the contents', () => {
    const s = setup('version: 1\nworktree:\n  copy:\n    - .env.test\n    - config/local.json\n', { '.env.test': `${SECRET}\n`, 'config/local.json': '{"a":1}\n' });
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'copied .env.test\ncopied config/local.json\n');
    assert.ok(!`${r.stdout}${r.stderr}`.includes(SECRET), 'the contents never reach the output');
    assert.equal(fs.readFileSync(path.join(s.wt, '.env.test'), 'utf8'), `${SECRET}\n`);
    assert.equal(fs.readFileSync(path.join(s.wt, 'config/local.json'), 'utf8'), '{"a":1}\n');
  });

  test('settings from the config dir when the repo has none; no list prints a line, never nothing', () => {
    const s = setup(null, { '.env.test': SECRET });
    fs.mkdirSync(path.join(s.cfg, 'stax/projects'), { recursive: true });
    fs.writeFileSync(path.join(s.cfg, 'stax/projects/example-app.yml'), 'version: 1\nworktree:\n  copy:\n    - .env.test\n');
    assert.equal(s.run().stdout, 'copied .env.test\n');
    const empty = setup('version: 1\n');
    const r = empty.run();
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'worktree-copy: nothing listed in worktree.copy\n');
  });

  test('a missing file, a path out of the repo or a bad list fails before copying anything', () => {
    const missing = setup('version: 1\nworktree:\n  copy:\n    - a.txt\n    - .env.test\n', { 'a.txt': 'a' });
    let r = missing.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /\.env\.test is listed in worktree\.copy but is not a file/);
    assert.ok(!fs.existsSync(path.join(missing.wt, 'a.txt')), 'nothing copied');
    for (const entry of ['../outside.txt', '/etc/hosts', 'a/../../b']) {
      r = setup(`version: 1\nworktree:\n  copy:\n    - "${entry}"\n`).run();
      assert.equal(r.status, 1, entry);
      assert.match(r.stderr, /is not a repo-relative path/, entry);
    }
    r = setup('version: 1\nworktree:\n  copy: x\n').run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /must be a list/);
    r = setup('version: 1\nworktree: [a\n').run();
    assert.equal(r.status, 1);
  });

  // T50 round 3: symlinks are refused on both sides; each case is one verdict probe.
  const ENV = 'version: 1\nworktree:\n  copy:\n    - .env.test\n';
  const refused = (s, r, re) => {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, re);
    assert.equal(r.stdout, '');
    assert.ok(!`${r.stdout}${r.stderr}`.includes(SECRET), 'no contents in any message');
  };
  const leftovers = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).includes('.stax-copy-'));

  test('destination: .env.test is a relative symlink in the worktree -> refused, its target untouched', () => {
    const s = setup(ENV, { '.env.test': SECRET });
    fs.mkdirSync(path.join(s.wt, 'docs'));
    fs.writeFileSync(path.join(s.wt, 'docs/leak.txt'), 'original\n');
    fs.symlinkSync('docs/leak.txt', path.join(s.wt, '.env.test'));
    refused(s, s.run(), /\.env\.test in .* is a symlink; refusing to write through it/);
    assert.equal(fs.readFileSync(path.join(s.wt, 'docs/leak.txt'), 'utf8'), 'original\n');
    assert.ok(fs.lstatSync(path.join(s.wt, '.env.test')).isSymbolicLink(), 'the link itself is left as it was');
    assert.deepEqual(leftovers(s.wt), []);
  });

  test('destination: .env.test is an absolute symlink out of every repo -> refused, its target untouched', () => {
    const s = setup(ENV, { '.env.test': SECRET });
    const outside = path.join(s.base, 'outside.txt');
    fs.writeFileSync(outside, 'original\n');
    fs.symlinkSync(outside, path.join(s.wt, '.env.test'));
    refused(s, s.run(), /is a symlink; refusing to write through it/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'original\n');
    // A dangling absolute link: nothing is created at its target either.
    const s2 = setup(ENV, { '.env.test': SECRET });
    const target = path.join(s2.base, 'created-by-link.txt');
    fs.symlinkSync(target, path.join(s2.wt, '.env.test'));
    refused(s2, s2.run(), /is a symlink/);
    assert.ok(!fs.existsSync(target));
  });

  test('destination: a parent folder is a symlink -> refused, nothing written through it', () => {
    const s = setup('version: 1\nworktree:\n  copy:\n    - config/.env.test\n', { 'config/.env.test': SECRET });
    const elsewhere = path.join(s.base, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(s.wt, 'config'));
    refused(s, s.run(), /^worktree-copy: config in .* is a symlink/);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  });

  test('destination: an existing folder in its place is refused; an existing regular file is replaced', () => {
    const s = setup(ENV, { '.env.test': SECRET });
    fs.mkdirSync(path.join(s.wt, '.env.test'));
    refused(s, s.run(), /exists and is not a regular file/);
    const s2 = setup(ENV, { '.env.test': SECRET });
    fs.writeFileSync(path.join(s2.wt, '.env.test'), 'old\n');
    assert.equal(s2.run().status, 0);
    assert.equal(fs.readFileSync(path.join(s2.wt, '.env.test'), 'utf8'), SECRET);
    assert.deepEqual(leftovers(s2.wt), []);
  });

  test('source: a symlink out of the main checkout is refused, and so is a file under a linked folder', () => {
    const s = setup(ENV);
    const outside = path.join(s.base, 'outside-secret.txt');
    fs.writeFileSync(outside, SECRET);
    fs.symlinkSync(outside, path.join(s.main, '.env.test'));
    refused(s, s.run(), /\.env\.test in .* is a symlink; worktree\.copy copies only regular files inside the main checkout/);
    assert.ok(!fs.existsSync(path.join(s.wt, '.env.test')));
    const s2 = setup('version: 1\nworktree:\n  copy:\n    - config/.env.test\n');
    const dir = path.join(s2.base, 'outside-dir');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.env.test'), SECRET);
    fs.symlinkSync(dir, path.join(s2.main, 'config'));
    refused(s2, s2.run(), /config in .* is a symlink/);
    assert.ok(!fs.existsSync(path.join(s2.wt, 'config')));
    // Even a link that stays inside main is refused: only regular files are copied.
    const s3 = setup(ENV, { 'real.txt': SECRET });
    fs.symlinkSync('real.txt', path.join(s3.main, '.env.test'));
    refused(s3, s3.run(), /is a symlink/);
  });

  test('a refused entry stops the whole run before anything is copied', () => {
    const s = setup('version: 1\nworktree:\n  copy:\n    - a.txt\n    - .env.test\n', { 'a.txt': 'a', '.env.test': SECRET });
    fs.symlinkSync('a.txt', path.join(s.wt, '.env.test'));
    refused(s, s.run(), /is a symlink/);
    assert.ok(!fs.existsSync(path.join(s.wt, 'a.txt')));
  });

  test('bad usage exits 2; --to the main checkout itself exits 1', () => {
    for (const args of [[], ['--main', 'x'], ['--to', 'x'], ['--main', 'x', '--to', 'y', '--other', 'z']]) {
      const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
      assert.equal(r.status, 2, JSON.stringify(args));
      assert.match(r.stderr, /usage: worktree-copy\.mjs/);
    }
    const s = setup('version: 1\n');
    const r = spawnSync(process.execPath, [SCRIPT, '--main', s.main, '--to', s.main, '--config-dir', s.cfg], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /main checkout itself/);
  });
});
