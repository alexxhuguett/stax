// scripts/setup.mjs and scripts/git-hooks/pre-push, on a scratch clone with a bare remote.
// The check the hook runs is a stub scripts/check.mjs committed in the scratch clone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorld, git, gitRun, PASS, FAIL_TESTS, FAIL_LINT } from './helpers.mjs';

const HOOKS_PATH = 'scripts/git-hooks';
const hooksPath = (dir) => gitRun(dir, 'config', '--get', 'core.hooksPath').stdout.trim();

function withWorld(fn) {
  return () => {
    const w = makeWorld();
    try {
      fn(w);
    } finally {
      w.cleanup();
    }
  };
}

test('setup installs the hook and --check reports it', withWorld((w) => {
  const before = w.setup(['--check']);
  assert.equal(before.status, 1);
  assert.match(before.stdout, /not installed: core\.hooksPath is not set/);

  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /set core\.hooksPath to "scripts\/git-hooks"/);
  assert.equal(git(w.repo, 'config', '--local', '--get', 'core.hooksPath'), HOOKS_PATH);

  const after = w.setup(['--check']);
  assert.equal(after.status, 0, after.stdout + after.stderr);
  assert.match(after.stdout, /^setup: installed/);
}));

test('--check reports a hook that is not executable', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  fs.chmodSync(path.join(w.repo, HOOKS_PATH, 'pre-push'), 0o644);
  const r = w.setup(['--check']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /not installed: .*pre-push is missing or not executable/);
}));

test('setup run twice changes nothing the second time', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const config = path.join(w.repo, '.git', 'config');
  const first = fs.readFileSync(config, 'utf8');
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already installed: .*nothing changed/);
  assert.equal(fs.readFileSync(config, 'utf8'), first);
}));

test('any other argument prints the usage and changes nothing', withWorld((w) => {
  const config = path.join(w.repo, '.git', 'config');
  const original = fs.readFileSync(config, 'utf8');
  for (const args of [['--bogus'], ['check'], ['--check', '--check'], ['--check', 'x'], ['-h'], ['']]) {
    const r = w.setup(args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`);
    assert.match(r.stderr, /usage: node scripts\/setup\.mjs \[--check\]/);
    assert.equal(r.stdout, '');
    assert.equal(fs.readFileSync(config, 'utf8'), original, `args ${JSON.stringify(args)} changed the config`);
  }
}));

test('setup refuses to replace another core.hooksPath', withWorld((w) => {
  git(w.repo, 'config', '--local', 'core.hooksPath', '.other-hooks');
  const r = w.setup();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already set to "\.other-hooks"/);
  assert.equal(hooksPath(w.repo), '.other-hooks');
}));

test('a push with a passing check goes through', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`stub check ran in ${w.repo}`));
  assert.match(r.stderr, /stub GIT_DIR=unset/, 'the hook must not pass GIT_DIR to the check');
  assert.match(r.stderr, /pre-push: check passed/);
  assert.equal(git(w.remote, 'rev-parse', 'refs/heads/dev'), git(w.repo, 'rev-parse', 'HEAD'));
}));

test('a push with a failing check is refused, naming the failing step', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pre-push: push refused: node scripts\/check\.mjs failed at step tests\./);
  assert.match(r.stderr, /never use --no-verify/);
  assert.equal(w.remoteHas('dev'), false);

  w.setCheck(w.repo, FAIL_LINT);
  const lint = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(lint.status, 0);
  assert.match(lint.stderr, /failed at step lint\./);
  assert.equal(w.remoteHas('dev'), false);
}));

test('a failure with no summary line is still refused', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, "throw new Error('boom');\n");
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /failed at step check\.mjs \(exit 1, no step named in its output\)/);
  assert.equal(w.remoteHas('dev'), false);
}));

test('a large check output is not cut off before the refusal line', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, [
    "process.stdout.write(('x'.repeat(199) + '\\n').repeat(10000));",
    "process.stdout.write('tests: 1 file(s), FAILED\\ncheck: FAILED\\n', () => process.exit(1));",
    '',
  ].join('\n'));
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.equal((r.stderr.match(/x{199}\n/g) || []).length, 10000);
  assert.match(r.stderr, /pre-push: push refused: node scripts\/check\.mjs failed at step tests\./);
  assert.equal(w.remoteHas('dev'), false);
}));

test('the hook fails closed when scripts/check.mjs is missing', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  git(w.repo, 'rm', '-q', 'scripts/check.mjs');
  git(w.repo, 'commit', '-q', '-m', 'Remove the check');
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pre-push: push refused: .*check\.mjs not found/);
  assert.equal(w.remoteHas('dev'), false);
}));

test('a push that only deletes a remote branch is not checked', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  assert.equal(w.push(w.repo, 'HEAD:refs/heads/old').status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  const r = w.push(w.repo, '--delete', 'old');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.remoteHas('old'), false);
}));

test('it works from a linked worktree, each checkout running its own check', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const wt = path.join(w.base, 'wt-ACME-12');
  git(w.repo, 'worktree', 'add', '-q', '-b', 't/ACME-12', wt);
  assert.equal(hooksPath(wt), HOOKS_PATH);
  assert.equal(w.setup(['--check'], wt).status, 0);

  w.setCheck(wt, FAIL_TESTS);
  const refused = w.push(wt, 'HEAD:refs/heads/t/ACME-12');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, new RegExp(`stub check ran in ${wt}`));
  assert.match(refused.stderr, /failed at step tests\./);
  assert.equal(w.remoteHas('t/ACME-12'), false);

  // The main checkout still has a passing check, so it can push.
  assert.equal(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);

  w.setCheck(wt, PASS);
  const ok = w.push(wt, 'HEAD:refs/heads/t/ACME-12');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(git(w.remote, 'rev-parse', 'refs/heads/t/ACME-12'), git(wt, 'rev-parse', 'HEAD'));
}));

test('setup run from a linked worktree installs it for the main checkout too', withWorld((w) => {
  const wt = path.join(w.base, 'wt-ACME-13');
  git(w.repo, 'worktree', 'add', '-q', '-b', 't/ACME-13', wt);
  const r = w.setup([], wt);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(hooksPath(w.repo), HOOKS_PATH);
  assert.equal(w.setup(['--check']).status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);
  assert.equal(w.remoteHas('dev'), false);
}));
