// scripts/setup.mjs on a scratch clone with a bare remote: install, idempotence, --check,
// accepted arguments, foreign settings, repair of a lost executable bit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withWorld, git, gitRun, FAIL_TESTS } from './helpers.mjs';

const hooksPath = (dir) => gitRun(dir, 'config', '--get', 'core.hooksPath').stdout.trim();

const snapshot = (w) => {
  const files = fs.existsSync(w.installDir) ? fs.readdirSync(w.installDir).sort() : [];
  return {
    config: fs.readFileSync(path.join(w.repo, '.git', 'config'), 'utf8'),
    files: files.map((f) => {
      const st = fs.statSync(path.join(w.installDir, f));
      return [f, fs.readFileSync(path.join(w.installDir, f), 'utf8'), st.mode, st.mtimeMs];
    }),
  };
};

test('setup installs the hook as an absolute path in the git common dir; --check reports it', withWorld((w) => {
  const before = w.setup(['--check']);
  assert.equal(before.status, 1);
  assert.match(before.stdout, /not installed: core\.hooksPath is not set/);

  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /set core\.hooksPath to "/);
  assert.equal(git(w.repo, 'config', '--local', '--get', 'core.hooksPath'), w.installDir);
  assert.ok(path.isAbsolute(w.installDir));
  for (const f of ['pre-push', 'pre-push.mjs']) {
    const p = path.join(w.installDir, f);
    assert.equal(fs.readFileSync(p, 'utf8'), fs.readFileSync(path.join(w.repo, 'scripts', 'git-hooks', f), 'utf8'));
    assert.equal(fs.statSync(p).mode & 0o777, 0o755);
  }

  const after = w.setup(['--check']);
  assert.equal(after.status, 0, after.stdout + after.stderr);
  assert.match(after.stdout, /^setup: installed/);
}));

test('setup run twice changes nothing the second time', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const first = snapshot(w);
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already installed: .*nothing changed/);
  assert.deepEqual(snapshot(w), first);
}));

test('any other argument prints the usage and changes nothing', withWorld((w) => {
  const original = snapshot(w);
  for (const args of [['--bogus'], ['check'], ['--check', '--check'], ['--check', 'x'], ['-h'], [''], ['--check=1'], ['--CHECK']]) {
    const r = w.setup(args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`);
    assert.match(r.stderr, /usage: node scripts\/setup\.mjs \[--check\]/);
    assert.equal(r.stdout, '');
    assert.deepEqual(snapshot(w), original, `args ${JSON.stringify(args)} changed something`);
  }
}));

test('setup refuses to replace a foreign core.hooksPath', withWorld((w) => {
  git(w.repo, 'config', '--local', 'core.hooksPath', '.other-hooks');
  const r = w.setup();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already set to "\.other-hooks"/);
  assert.equal(hooksPath(w.repo), '.other-hooks');
  assert.equal(fs.existsSync(w.installDir), false);
}));

test('setup replaces the relative path an earlier version installed', withWorld((w) => {
  git(w.repo, 'config', '--local', 'core.hooksPath', 'scripts/git-hooks');
  assert.equal(w.setup(['--check']).status, 1);
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\(was "scripts\/git-hooks"\)/);
  assert.equal(hooksPath(w.repo), w.installDir);
}));

test('a lost executable bit is reported by --check and restored by setup', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const hook = path.join(w.installDir, 'pre-push');
  fs.chmodSync(hook, 0o644);
  const c = w.setup(['--check']);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /pre-push is not executable/);
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /made pre-push executable/);
  assert.equal(w.setup(['--check']).status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);
  assert.equal(w.remoteHas('dev'), false);
}));

test('the repo copy of the hook needs no executable bit; the installed copy has it', withWorld((w) => {
  fs.chmodSync(path.join(w.repo, 'scripts', 'git-hooks', 'pre-push'), 0o644);
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);
  assert.equal(w.remoteHas('dev'), false);
}));

test('a stale or missing installed copy is reported by --check and updated by setup', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  fs.appendFileSync(path.join(w.installDir, 'pre-push.mjs'), '// edited\n');
  const c = w.setup(['--check']);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /pre-push\.mjs is out of date/);
  fs.rmSync(path.join(w.installDir, 'pre-push'));
  assert.match(w.setup(['--check']).stdout, /pre-push is missing/);
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /copied pre-push to/);
  assert.match(r.stdout, /copied pre-push\.mjs to/);
  assert.equal(w.setup(['--check']).status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);
  assert.equal(w.remoteHas('dev'), false);
}));

test('round 3: a moved clone is reported as drift, setup repairs it, and pushes are checked again', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const oldDir = w.installDir;
  const moved = path.join(w.base, 'clone-moved');
  fs.renameSync(w.repo, moved);
  const newDir = path.join(fs.realpathSync(path.join(moved, '.git')), 'stax-hooks');
  assert.equal(hooksPath(moved), oldDir, 'git keeps the old absolute path after a move');

  const c = w.setup(['--check'], moved);
  assert.equal(c.status, 1);
  assert.ok(c.stdout.includes(`core.hooksPath is "${oldDir}", expected "${newDir}"`), c.stdout);

  const r = w.setup([], moved);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`(was "${oldDir}", a stale install)`), r.stdout);
  assert.equal(hooksPath(moved), newDir);
  assert.equal(w.setup(['--check'], moved).status, 0);

  w.setCheck(moved, FAIL_TESTS);
  const push = gitRun(moved, 'push', 'origin', 'HEAD:refs/heads/mv1');
  assert.notEqual(push.status, 0);
  assert.match(push.stderr, /at step tests\./);
  assert.equal(w.remoteHas('mv1'), false);
}));

test('round 3: a stax-hooks path into another clone is repaired, not refused', withWorld((w) => {
  git(w.repo, 'config', '--local', 'core.hooksPath', path.join(w.base, 'elsewhere', '.git', 'stax-hooks') + '/');
  assert.equal(w.setup(['--check']).status, 1);
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /a stale install\)/);
  assert.equal(hooksPath(w.repo), w.installDir);
}));

test('round 3: a deleted install folder is reported and restored', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  fs.rmSync(w.installDir, { recursive: true, force: true });
  const c = w.setup(['--check']);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /pre-push is missing; .*pre-push\.mjs is missing/);
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /copied pre-push to/);
  assert.equal(w.setup(['--check']).status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);
  assert.equal(w.remoteHas('dev'), false);
}));

test('setup run from a linked worktree installs it for the whole clone', withWorld((w) => {
  const wt = path.join(w.base, 'wt-ACME-13');
  git(w.repo, 'worktree', 'add', '-q', '-b', 't/ACME-13', wt);
  const r = w.setup([], wt);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(hooksPath(w.repo), w.installDir);
  assert.equal(w.setup(['--check']).status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);
  assert.equal(w.remoteHas('dev'), false);
}));
