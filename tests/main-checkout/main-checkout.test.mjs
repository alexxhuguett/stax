// scripts/main-checkout.mjs: the main checkout (and with --tickets the tickets folder)
// found from git's files, with no git process, so skills can use it where the command
// hooks block git inside a command substitution (T46).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../scripts/main-checkout.mjs');
const USAGE = 'usage: node scripts/main-checkout.mjs [--tickets]';

const tmp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

// A config dir with nothing in it, so the owner's own settings never leak into a test.
const EMPTY_CFG = tmp('stax-mc-cfg-');

function run(cwd, args = [], env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: EMPTY_CFG, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A real repo with one commit and one linked worktree. */
function repo() {
  const root = tmp('stax-mc-');
  const main = path.join(root, 'app');
  fs.mkdirSync(path.join(main, 'src', 'deep'), { recursive: true });
  git(main, 'init', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
  git(main, 'add', 'README.md');
  git(main, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
  const wt = path.join(main, '.claude', 'worktrees', 't1');
  git(main, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
  fs.mkdirSync(path.join(wt, 'src', 'deep'), { recursive: true });
  return { root, main, wt };
}

describe('main-checkout: where it is run', () => {
  const { main, wt } = repo();
  const common = (cwd) => path.dirname(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));

  test('in the main checkout it prints the main checkout', () => {
    const r = run(main);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${main}\n`);
    assert.equal(r.err, '');
    assert.equal(r.out.trim(), common(main));
  });

  test('in a linked worktree it prints the main checkout, not the worktree', () => {
    const r = run(wt);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${main}\n`);
    assert.equal(r.out.trim(), common(wt));
  });

  test('in a nested folder of either it prints the main checkout', () => {
    for (const dir of [path.join(main, 'src', 'deep'), path.join(wt, 'src', 'deep')]) {
      const r = run(dir);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out, `${main}\n`, dir);
    }
  });

  // Every case below checks the script against git itself: the same path as the parent
  // of `git rev-parse --git-common-dir`, or a refusal where git refuses.
  const gitRefuses = (cwd) => {
    const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf8' });
    assert.notEqual(r.status, 0, `git accepted ${cwd}`);
  };
  const REFUSED = /^main-checkout: not in a repository \(git: .+\); run this from the project's repo\n$/;
  const failsLoud = (cwd, re = REFUSED) => {
    for (const args of [[], ['--tickets']]) {
      const r = run(cwd, args);
      assert.equal(r.code, 1, `${cwd} ${args}: ${r.out}`);
      assert.equal(r.out, '');
      assert.match(r.err, re);
    }
  };
  const agrees = (cwd, expected) => {
    const r = run(cwd);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${expected}\n`, cwd);
    return r;
  };

  test('a worktree added with relative paths gives the main checkout, as git does', () => {
    const { root, main: m } = repo();
    const w = path.join(root, 'rel-wt');
    git(m, 'worktree', 'add', '-q', '--relative-paths', '-b', 't/T3-z', w);
    assert.match(fs.readFileSync(path.join(w, '.git'), 'utf8'), /^gitdir: \.\./);
    assert.equal(common(w), m);
    agrees(w, m);
  });

  test('a separate git dir (a .git file with no commondir, as a submodule has) is its own checkout, as git says', () => {
    const root = tmp('stax-mc-sub-');
    const sub = path.join(root, 'super', 'lib');
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(path.join(root, 'super-git', 'modules'), { recursive: true });
    git(root, 'init', '-q', '--separate-git-dir', path.join(root, 'super-git', 'modules', 'lib'), sub);
    assert.equal(git(sub, 'rev-parse', '--show-toplevel'), sub);
    agrees(sub, sub);
  });

  test('a bare repository is refused: it has no main checkout', () => {
    const bare = path.join(tmp('stax-mc-bare-'), 'app.git');
    git(path.dirname(bare), 'init', '-q', '--bare', bare);
    for (const args of [[], ['--tickets']]) {
      const r = run(bare, args);
      assert.equal(r.code, 1);
      assert.equal(r.out, '');
      assert.match(r.err, /is a bare repository, which has no main checkout/);
    }
  });

  // Fix round 1: a worktree whose admin folder is gone must never pass for the main
  // checkout.
  test('a pruned worktree admin folder fails, as git does', () => {
    const { main: m, wt: w } = repo();
    fs.rmSync(path.join(m, '.git', 'worktrees', 't1'), { recursive: true });
    gitRefuses(w);
    failsLoud(w);
    failsLoud(path.join(w, 'src', 'deep'));
  });

  test('a main repo that was moved (stale absolute gitdir) fails, as git does', () => {
    const { root, main: m } = repo();
    const outside = path.join(root, 'wt-out');
    git(m, 'worktree', 'add', '-q', '-b', 't/T2-y', outside);
    fs.renameSync(m, path.join(root, 'moved'));
    gitRefuses(outside);
    failsLoud(outside);
  });

  test('a commondir that names a missing folder fails, as git does', () => {
    const { main: m, wt: w } = repo();
    fs.writeFileSync(path.join(m, '.git', 'worktrees', 't1', 'commondir'), '../../../gone/.git\n');
    gitRefuses(w);
    failsLoud(w);
  });

  test('a gitdir with no HEAD file fails, as git does', () => {
    const dir = tmp('stax-mc-nohead-');
    const gd = path.join(dir, 'admin');
    fs.mkdirSync(gd);
    const w = path.join(dir, 'w');
    fs.mkdirSync(w);
    fs.writeFileSync(path.join(w, '.git'), `gitdir: ${gd}\n`);
    gitRefuses(w);
    failsLoud(w);
  });

  // Fix round 2: the two triggers that printed a wrong path with exit 0.
  test('(a) a worktree admin folder with no commondir file fails, as git does', () => {
    const { main: m, wt: w } = repo();
    fs.rmSync(path.join(m, '.git', 'worktrees', 't1', 'commondir'));
    gitRefuses(w);
    failsLoud(w);
    failsLoud(path.join(w, 'src', 'deep'));
  });

  test('(b) an empty .git folder in a subfolder gives the enclosing repo, as git does', () => {
    const { main: m, wt: w } = repo();
    for (const top of [m, w]) {
      const inner = path.join(top, 'inner');
      fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
      fs.mkdirSync(path.join(inner, 'deep'));
      assert.equal(common(inner), m);
      agrees(inner, m);
      agrees(path.join(inner, 'deep'), m);
      const t = run(inner, ['--tickets']);
      assert.equal(t.out, `${path.join(m, 'work', 'tickets')}\n`);
    }
  });

  test('outside a repository it exits 1 with a clear message and prints nothing', () => {
    const dir = tmp('stax-mc-none-');
    gitRefuses(dir);
    failsLoud(dir);
  });

  test('a malformed .git file exits 1 and names it, as git does', () => {
    const dir = tmp('stax-mc-bad-');
    fs.writeFileSync(path.join(dir, '.git'), 'not a pointer\n');
    gitRefuses(dir);
    failsLoud(dir, /^main-checkout: not in a repository \(git: .*\.git.*\)/);
  });

  test('git variables that point elsewhere are ignored: the folder decides', () => {
    const other = repo();
    const r = run(wt, [], { GIT_DIR: path.join(other.main, '.git'), GIT_WORK_TREE: other.main });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${main}\n`);
  });
});

describe('main-checkout --tickets', () => {
  test('defaults to work/tickets in the main checkout, also from a worktree', () => {
    const { main, wt } = repo();
    for (const dir of [main, wt, path.join(wt, 'src', 'deep')]) {
      const r = run(dir, ['--tickets']);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out, `${path.join(main, 'work', 'tickets')}\n`);
    }
  });

  test('reads tracker.tickets_folder from the repo settings file first', () => {
    const { main, wt } = repo();
    fs.mkdirSync(path.join(main, '.stax'));
    fs.writeFileSync(path.join(main, '.stax', 'config.yml'), 'version: 1\ntracker:\n  tickets_folder: plan/tickets/\n');
    const cfg = tmp('stax-mc-home-');
    fs.mkdirSync(path.join(cfg, 'stax', 'projects'), { recursive: true });
    fs.writeFileSync(path.join(cfg, 'stax', 'projects', 'app.yml'), 'version: 1\ntracker:\n  tickets_folder: other\n');
    const r = run(wt, ['--tickets'], { CLAUDE_CONFIG_DIR: cfg });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${path.join(main, 'plan', 'tickets')}\n`);
  });

  test('falls back to <config dir>/stax/projects/<main folder>.yml; null means the default', () => {
    const { main, wt } = repo();
    const cfg = tmp('stax-mc-home-');
    fs.mkdirSync(path.join(cfg, 'stax', 'projects'), { recursive: true });
    const file = path.join(cfg, 'stax', 'projects', 'app.yml');
    fs.writeFileSync(file, 'version: 1\ntracker:\n  tickets_folder: board\n');
    assert.equal(run(wt, ['--tickets'], { CLAUDE_CONFIG_DIR: cfg }).out, `${path.join(main, 'board')}\n`);
    fs.writeFileSync(file, 'version: 1\ntracker:\n  tickets_folder: null\n');
    assert.equal(run(wt, ['--tickets'], { CLAUDE_CONFIG_DIR: cfg }).out, `${path.join(main, 'work', 'tickets')}\n`);
  });

  test('a folder outside the repo or a settings file that does not parse exits 1 and names the file', () => {
    const { main } = repo();
    fs.mkdirSync(path.join(main, '.stax'));
    const file = path.join(main, '.stax', 'config.yml');
    for (const bad of ['/abs/tickets', '../up', 'a/../../b']) {
      fs.writeFileSync(file, `version: 1\ntracker:\n  tickets_folder: "${bad}"\n`);
      const r = run(main, ['--tickets']);
      assert.equal(r.code, 1, bad);
      assert.equal(r.out, '');
      assert.match(r.err, /config\.yml: tracker\.tickets_folder is .*expected a path inside the repo/);
    }
    fs.writeFileSync(file, 'tracker: [\n');
    const r = run(main, ['--tickets']);
    assert.equal(r.code, 1);
    assert.match(r.err, /^main-checkout: .*config\.yml: /);
  });

  test('outside a repository it exits 1', () => {
    const r = run(tmp('stax-mc-none-'), ['--tickets']);
    assert.equal(r.code, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /not in a repository/);
  });
});

describe('main-checkout: accepted input grammar (no argument or exactly --tickets)', () => {
  const { main } = repo();
  const bad = [
    ['--ticket'], ['--tickets', '--tickets'], ['--tickets', 'x'], ['x'], ['-t'], ['--help'], [''],
    ['--tickets=work'], ['--TICKETS'], ['tickets'], ['--'],
  ];
  for (const args of bad) {
    test(`usage for ${JSON.stringify(args)}`, () => {
      const r = run(main, args);
      assert.equal(r.code, 2);
      assert.equal(r.out, '');
      assert.ok(r.err.endsWith(`${USAGE}\n`), r.err);
      assert.match(r.err, /^main-checkout: unexpected argument/);
    });
  }
});
