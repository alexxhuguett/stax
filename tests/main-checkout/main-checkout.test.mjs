// scripts/main-checkout.mjs: the main checkout (and with --tickets the tickets folder),
// asked of git from node, so skills can use it where the command hooks block git inside a
// command substitution (T46). It prints a path only when git names a non-bare main
// worktree that exists and agrees with itself, and refuses every other layout (T51).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../scripts/main-checkout.mjs');
const USAGE = 'usage: node scripts/main-checkout.mjs [--tickets]  (needs git 2.36 or later)';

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

// T51: layouts where the common dir is named .git but its parent is not the checkout.
// Each case is compared with git: the script prints git's own toplevel for the main
// worktree, or refuses where git names no non-bare main worktree that agrees with itself.
describe('main-checkout: layouts where the parent of the common dir is not the checkout (T51)', () => {
  const CLEAN = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const ask = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: CLEAN });
    return { code: r.status, out: r.stdout.replace(/\n$/, '') };
  };
  /** The first entry of `git worktree list --porcelain -z`: git's main worktree. */
  const mainEntry = (cwd) => {
    const r = ask(cwd, 'worktree', 'list', '--porcelain', '-z');
    assert.equal(r.code, 0);
    const lines = r.out.split('\0\0')[0].split('\0');
    return { path: lines[0].replace(/^worktree /, ''), bare: lines.includes('bare') };
  };
  const toplevel = (cwd) => ask(cwd, 'rev-parse', '--show-toplevel');
  const refuses = (cwd, re) => {
    for (const args of [[], ['--tickets']]) {
      const r = run(cwd, args);
      assert.equal(r.code, 1, `${cwd} ${args}: ${r.out}`);
      assert.equal(r.out, '');
      assert.match(r.err, re);
      assert.equal(r.err.split('\n').length, 2, r.err);
    }
  };
  const prints = (cwd, expected) => {
    const r = run(cwd);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${expected}\n`, cwd);
    assert.equal(r.err, '');
    const t = run(cwd, ['--tickets']);
    assert.equal(t.code, 0, t.err);
    assert.equal(t.out, `${path.join(expected, 'work', 'tickets')}\n`, cwd);
  };
  const commit = (cwd, file) => {
    fs.writeFileSync(path.join(cwd, file), 'x\n');
    git(cwd, 'add', file);
    git(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
  };

  test('a bare repo stored as proj/.git with linked worktrees is refused, as git marks it bare', () => {
    const src = repo();
    const proj = path.join(tmp('stax-mc-barewt-'), 'proj');
    git(path.dirname(proj), 'clone', '-q', '--bare', src.main, path.join(proj, '.git'));
    git(path.join(proj, '.git'), 'worktree', 'add', '-q', '../main', 'dev');
    const wt = path.join(proj, 'main');
    fs.mkdirSync(path.join(wt, 'deep'));
    assert.deepEqual(mainEntry(wt), { path: proj, bare: true });
    assert.notEqual(ask(proj, 'status').code, 0);
    for (const dir of [wt, path.join(wt, 'deep'), proj, path.join(proj, '.git')]) {
      refuses(dir, /^main-checkout: .*bare repository, which has no main checkout/);
    }
  });

  test('git init --separate-git-dir x/.git work: from work it prints work, as git --show-toplevel does', () => {
    const root = tmp('stax-mc-sepdot-');
    const store = path.join(root, 'store', 'x');
    fs.mkdirSync(store, { recursive: true });
    const work = path.join(root, 'work');
    git(root, 'init', '-q', '-b', 'dev', '--separate-git-dir', path.join(store, '.git'), work);
    commit(work, 'README.md');
    fs.mkdirSync(path.join(work, 'deep'));
    // git's worktree list names the parent of the common dir, which is not the checkout.
    assert.deepEqual(mainEntry(work), { path: store, bare: false });
    assert.deepEqual(toplevel(work), { code: 0, out: work });
    prints(work, work);
    prints(path.join(work, 'deep'), work);
  });

  test('git init --separate-git-dir x/.git work: from x, x/.git or a linked worktree it refuses', () => {
    const root = tmp('stax-mc-sepdot-');
    const store = path.join(root, 'store', 'x');
    fs.mkdirSync(store, { recursive: true });
    const work = path.join(root, 'work');
    git(root, 'init', '-q', '-b', 'dev', '--separate-git-dir', path.join(store, '.git'), work);
    commit(work, 'README.md');
    const wt = path.join(root, 'wt');
    git(work, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
    // From each of these git names x as the main worktree, but x holds none of the files
    // git tracks: the checkout is elsewhere, and git can't say where.
    for (const dir of [store, path.join(store, '.git'), wt]) {
      assert.deepEqual(mainEntry(dir), { path: store, bare: false }, dir);
      refuses(dir, /^main-checkout: .*holds none of the files git tracks/);
    }
    assert.notEqual(toplevel(path.join(store, '.git')).code, 0);
    assert.deepEqual(toplevel(store), { code: 0, out: store });
  });

  test('core.worktree set to a folder outside the git dir\'s parent: it prints that folder, as git --show-toplevel does', () => {
    const root = tmp('stax-mc-corewt-');
    const holder = path.join(root, 'holder');
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    git(root, 'init', '-q', '-b', 'dev', holder);
    git(holder, 'config', 'core.worktree', tree);
    assert.deepEqual(mainEntry(holder), { path: holder, bare: false });
    for (const dir of [holder, path.join(holder, '.git')]) {
      assert.deepEqual(toplevel(dir), { code: 0, out: tree });
      prints(dir, tree);
    }
  });

  test('core.worktree set to a subfolder: it prints that subfolder, and refuses from a linked worktree', () => {
    const root = tmp('stax-mc-corewt-');
    const holder = path.join(root, 'holder');
    const tree = path.join(holder, 'tree');
    git(root, 'init', '-q', '-b', 'dev', holder);
    fs.mkdirSync(path.join(tree, 'deep'), { recursive: true });
    git(holder, 'config', 'core.worktree', tree);
    commit(tree, 'README.md');
    const wt = path.join(root, 'wt');
    git(tree, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
    for (const dir of [tree, path.join(tree, 'deep'), holder]) {
      assert.deepEqual(toplevel(dir), { code: 0, out: tree });
      prints(dir, tree);
    }
    // From the linked worktree git names holder as the main worktree, but git run in
    // holder puts the checkout at holder/tree.
    assert.deepEqual(mainEntry(wt), { path: holder, bare: false });
    assert.deepEqual(toplevel(holder), { code: 0, out: tree });
    refuses(wt, /^main-checkout: git names .* as the main worktree, but its checkout is .*; run this from the main checkout/);
  });

  test('a linked worktree of a separate git dir not named .git is refused: git names the git dir itself', () => {
    const root = tmp('stax-mc-sepgit-');
    const work = path.join(root, 'work');
    const gd = path.join(root, 'store', 'repo.git');
    fs.mkdirSync(path.dirname(gd), { recursive: true });
    git(root, 'init', '-q', '-b', 'dev', '--separate-git-dir', gd, work);
    commit(work, 'README.md');
    const wt = path.join(root, 'wt');
    git(work, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
    assert.deepEqual(mainEntry(wt), { path: gd, bare: false });
    assert.notEqual(toplevel(gd).code, 0);
    refuses(wt, /^main-checkout: git names .*repo\.git as the main worktree, but it is not a checkout/);
    refuses(gd, /^main-checkout: git names .*repo\.git as the main worktree, but it is not a checkout/);
    prints(work, work);
  });

  test('from inside .git or a worktree admin folder it prints the main checkout, as git names it', () => {
    const { main: m } = repo();
    for (const dir of [path.join(m, '.git'), path.join(m, '.git', 'objects'), path.join(m, '.git', 'worktrees', 't1')]) {
      assert.equal(mainEntry(dir).path, m);
      prints(dir, m);
    }
  });

  test('a main checkout whose tracked files are all gone is refused', () => {
    const { root, main: m } = repo();
    const w = path.join(root, 'wt-out');
    git(m, 'worktree', 'add', '-q', '-b', 't/T2-y', w);
    for (const e of ['README.md', 'src', '.claude']) fs.rmSync(path.join(m, e), { recursive: true });
    assert.deepEqual(fs.readdirSync(m), ['.git']);
    refuses(m, /^main-checkout: .*holds none of the files git tracks/);
    refuses(w, /^main-checkout: .*holds none of the files git tracks/);
  });

  test('a repo with no tracked files yet is still a main checkout', () => {
    const root = tmp('stax-mc-empty-');
    const m = path.join(root, 'app');
    git(root, 'init', '-q', '-b', 'dev', m);
    assert.deepEqual(mainEntry(m), { path: m, bare: false });
    prints(m, m);
  });

  // Fix round 1: the "holds only .git" check let these through with exit 0.
  const sepDot = () => {
    const root = tmp('stax-mc-sepdot-');
    const store = path.join(root, 'store', 'x');
    fs.mkdirSync(store, { recursive: true });
    const work = path.join(root, 'work');
    git(root, 'init', '-q', '-b', 'dev', '--separate-git-dir', path.join(store, '.git'), work);
    return { root, store, work };
  };

  for (const extra of ['.DS_Store', 'notes.txt', 'README.md']) {
    test(`--separate-git-dir x/.git work with a stray ${extra} in x: refuses from x, x/.git and a linked worktree`, () => {
      const { root, store, work } = sepDot();
      commit(work, 'README.md');
      fs.mkdirSync(path.join(work, 'src'));
      fs.writeFileSync(path.join(work, 'src', 'a.txt'), 'a\n');
      git(work, 'add', 'src');
      git(work, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'src');
      const wt = path.join(root, 'wt');
      git(work, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
      // The stray file, plus a stray file named like a tracked folder (it is not one).
      fs.writeFileSync(path.join(store, extra), 'x\n');
      fs.writeFileSync(path.join(store, 'src'), 'not a folder\n');
      // A stray copy of a tracked top-level file is still not the checkout: src is missing.
      const re = extra === 'README.md'
        ? /^main-checkout: .*lacks tracked src, so it can't be confirmed as the checkout/
        : /^main-checkout: .*holds none of the files git tracks/;
      for (const dir of [store, path.join(store, '.git'), wt]) {
        assert.deepEqual(mainEntry(dir), { path: store, bare: false }, dir);
        refuses(dir, re);
      }
      // git's own state shows x is not the checkout: every tracked file is deleted there.
      assert.match(ask(store, 'status', '--porcelain').out, /^ D src\/a\.txt$/m);
      prints(work, work);
    });
  }

  test('a bare clone at proj/.git switched to core.bare=false, with worktrees, is refused', () => {
    const src = repo();
    const proj = path.join(tmp('stax-mc-unbare-'), 'proj');
    git(path.dirname(proj), 'clone', '-q', '--bare', src.main, path.join(proj, '.git'));
    git(path.join(proj, '.git'), 'config', 'core.bare', 'false');
    git(proj, 'worktree', 'add', '-q', '-b', 't/T9-z', 'main', 'dev');
    const wt = path.join(proj, 'main');
    fs.writeFileSync(path.join(proj, '.DS_Store'), 'x\n');
    // git now calls proj a non-bare main worktree, though it holds none of HEAD's files.
    assert.deepEqual(mainEntry(wt), { path: proj, bare: false });
    assert.deepEqual(toplevel(proj), { code: 0, out: proj });
    // With no index, git sees every file in HEAD as deleted there.
    assert.match(ask(proj, 'status', '--porcelain').out, /^D {2}README\.md$/m);
    for (const dir of [proj, path.join(proj, '.git'), wt, path.join(wt, 'src')]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir);
      refuses(dir, /^main-checkout: .*holds none of the files git tracks/);
    }
  });

  test('a bare clone switched to core.bare=false whose worktree is named like a tracked folder is refused', () => {
    const r = repo();
    fs.writeFileSync(path.join(r.main, 'src', 'deep', 'k.txt'), 'k\n');
    git(r.main, 'add', 'src');
    git(r.main, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'src');
    const proj = path.join(tmp('stax-mc-unbare-'), 'proj');
    git(path.dirname(proj), 'clone', '-q', '--bare', r.main, path.join(proj, '.git'));
    git(path.join(proj, '.git'), 'config', 'core.bare', 'false');
    // proj/src exists and src is a tracked folder, but proj/src is a linked worktree.
    git(proj, 'worktree', 'add', '-q', '-b', 't/T9-z', 'src', 'dev');
    assert.deepEqual(ask(proj, 'ls-tree', '--name-only', 'HEAD').out.split('\n').sort(), ['README.md', 'src']);
    for (const dir of [proj, path.join(proj, 'src')]) {
      refuses(dir, /^main-checkout: .*holds none of the files git tracks/);
    }
  });

  test('a .bare git dir behind a .git file, switched to core.bare=false, is refused from the folder and its worktree', () => {
    const src = repo();
    const proj = path.join(tmp('stax-mc-dotbare-'), 'proj');
    git(path.dirname(proj), 'clone', '-q', '--bare', src.main, path.join(proj, '.bare'));
    fs.writeFileSync(path.join(proj, '.git'), 'gitdir: ./.bare\n');
    git(proj, 'config', 'core.bare', 'false');
    git(proj, 'worktree', 'add', '-q', '-b', 't/T9-z', 'main', 'dev');
    const wt = path.join(proj, 'main');
    assert.deepEqual(toplevel(proj), { code: 0, out: proj });
    for (const dir of [proj, wt]) refuses(dir, /^main-checkout: /);
  });

  test('--separate-git-dir x/.git with nothing tracked yet: refuses from x/.git and a linked worktree, prints work from work', () => {
    const { root, store, work } = sepDot();
    git(work, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = path.join(root, 'wt');
    git(work, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
    fs.writeFileSync(path.join(store, '.DS_Store'), 'x\n');
    for (const dir of [path.join(store, '.git'), wt]) {
      assert.deepEqual(mainEntry(dir), { path: store, bare: false }, dir);
      refuses(dir, /^main-checkout: git tracks no files yet, so .* can't be confirmed as the main checkout/);
    }
    prints(work, work);
  });

  test('a repo with nothing tracked yet is refused from its linked worktree: git cannot prove the main checkout', () => {
    const root = tmp('stax-mc-empty-');
    const m = path.join(root, 'app');
    git(root, 'init', '-q', '-b', 'dev', m);
    git(m, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = path.join(root, 'wt');
    git(m, 'worktree', 'add', '-q', '-b', 't/T1-x', wt);
    prints(m, m);
    refuses(wt, /^main-checkout: git tracks no files yet/);
  });

  test('a sparse checkout that leaves out a top-level folder is still the main checkout', () => {
    const { main: m, wt: w } = repo();
    fs.mkdirSync(path.join(m, 'docs'));
    fs.writeFileSync(path.join(m, 'docs', 'a.md'), 'a\n');
    fs.mkdirSync(path.join(m, 'lib'));
    fs.writeFileSync(path.join(m, 'lib', 'b.txt'), 'b\n');
    git(m, 'add', 'docs', 'lib');
    git(m, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'more');
    git(m, 'sparse-checkout', 'set', '--cone', 'lib');
    assert.equal(fs.existsSync(path.join(m, 'docs')), false);
    prints(m, m);
    prints(w, m);
  });

  test('files staged but not yet committed count as tracked', () => {
    const root = tmp('stax-mc-staged-');
    const m = path.join(root, 'app');
    git(root, 'init', '-q', '-b', 'dev', m);
    fs.mkdirSync(path.join(m, 'lib'));
    fs.writeFileSync(path.join(m, 'lib', 'a.txt'), 'a\n');
    git(m, 'add', 'lib');
    prints(m, m);
    prints(path.join(m, '.git'), m);
    fs.rmSync(path.join(m, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(m, '.DS_Store'), 'x\n');
    refuses(m, /^main-checkout: .*holds none of the files git tracks/);
  });
});

describe('main-checkout: git version', () => {
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  /** A folder with a `git` that reports `version` and passes everything else to real git. */
  const fakeGit = (version) => {
    const bin = tmp('stax-mc-bin-');
    const file = path.join(bin, 'git');
    fs.writeFileSync(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${version}'; exit 0; fi\nexec '${realGit}' "$@"\n`);
    fs.chmodSync(file, 0o755);
    return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  };
  const { main } = repo();

  test('the usage names the minimum git version', () => {
    const r = run(main, ['--help']);
    assert.equal(r.code, 2);
    assert.match(r.err, /needs git 2\.36 or later/);
  });

  for (const v of ['git version 2.35.9', 'git version 2.9.5', 'git version 1.99.0', 'git version x', '']) {
    test(`refuses git reporting ${JSON.stringify(v)}`, () => {
      for (const args of [[], ['--tickets']]) {
        const r = run(main, args, fakeGit(v));
        assert.equal(r.code, 1);
        assert.equal(r.out, '');
        assert.match(r.err, /^main-checkout: needs git 2\.36 or later, found .*; update git\n$/);
      }
    });
  }

  for (const v of ['git version 2.36.0', 'git version 2.50.1 (Apple Git-155)', 'git version 2.39.2.windows.1', 'git version 3.0.0']) {
    test(`accepts git reporting ${JSON.stringify(v)}`, () => {
      const r = run(main, [], fakeGit(v));
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out, `${main}\n`);
    });
  }

  test('no git on PATH exits 1 and says so', () => {
    const r = run(main, [], { PATH: tmp('stax-mc-nobin-') });
    assert.equal(r.code, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /^main-checkout: git is not installed or not on PATH\n$/);
  });
});
