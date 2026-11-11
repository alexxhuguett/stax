// scripts/git-hooks/pre-push, installed by setup into a scratch clone with a bare remote.
// The check the hook runs is a stub scripts/check.mjs committed in the pushed commit.
// Each fail-open case from the T09 round-1 verdict has a test here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withWorld, git, gitRaw, PASS, FAIL_TESTS, FAIL_LINT } from './helpers.mjs';

const REFUSED = /pre-push: push refused: /;
const count = (text, re) => (text.match(re) || []).length;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test('a push with a passing check goes through', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /stub check passed in /);
  assert.match(r.stderr, /stub GIT_DIR=unset/, 'the hook must not pass GIT_DIR to the check');
  assert.match(r.stderr, /pre-push: check passed on 1 commit\(s\)/);
  assert.equal(git(w.remote, 'rev-parse', 'refs/heads/dev'), git(w.repo, 'rev-parse', 'HEAD'));
}));

test('a push with a failing check is refused, naming the failing step', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pre-push: push refused: node scripts\/check\.mjs failed on [0-9a-f]{12} \(HEAD -> refs\/heads\/dev\) at step tests\./);
  assert.match(r.stderr, /never use --no-verify/);
  assert.equal(w.remoteHas('dev'), false);

  w.setCheck(w.repo, FAIL_LINT);
  const lint = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(lint.status, 0);
  assert.match(lint.stderr, /at step lint\./);
  assert.equal(w.remoteHas('dev'), false);
}));

test('verdict (a): pushing another branch checks that branch, not the checked-out tree', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  git(w.repo, 'checkout', '-q', '-b', 'broken');
  w.setCheck(w.repo, FAIL_TESTS);
  git(w.repo, 'checkout', '-q', 'main'); // main's check passes
  const r = w.push(w.repo, 'broken:refs/heads/c1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /failed on [0-9a-f]{12} \(refs\/heads\/broken -> refs\/heads\/c1\) at step tests\./);
  assert.equal(w.remoteHas('c1'), false);
}));

test('verdict (a): an uncommitted passing check does not let a failing commit through', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  fs.writeFileSync(path.join(w.repo, 'scripts', 'check.mjs'), PASS); // dirty tree, passing
  const r = w.push(w.repo, 'HEAD:refs/heads/b1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at step tests\./);
  assert.equal(w.remoteHas('b1'), false);
}));

test('verdict (a): GIT_WORK_TREE pointing at a passing tree does not let a failing HEAD through', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const other = path.join(w.base, 'other-tree');
  fs.mkdirSync(path.join(other, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(other, 'scripts', 'check.mjs'), PASS);
  w.setCheck(w.repo, FAIL_TESTS);
  const r = gitRaw({
    cwd: other,
    args: ['push', 'origin', 'HEAD:refs/heads/f10'],
    env: { GIT_DIR: path.join(w.repo, '.git'), GIT_WORK_TREE: other },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at step tests\./);
  assert.equal(w.remoteHas('f10'), false);
}));

test('verdict (b): a worktree on a commit without the hook files still runs the hook', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const wt = path.join(w.base, 'wt-old');
  git(w.repo, 'worktree', 'add', '-q', '-b', 'old', wt);
  git(wt, 'rm', '-q', '-r', 'scripts/git-hooks', 'scripts/setup.mjs');
  w.setCheck(wt, FAIL_TESTS, 'An old commit with no hook');
  assert.equal(fs.existsSync(path.join(wt, 'scripts', 'git-hooks')), false);
  const r = w.push(wt, 'HEAD:refs/heads/d1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at step tests\./);
  assert.equal(w.remoteHas('d1'), false);
  assert.equal(w.setup(['--check']).status, 0);
}));

test('verdict (c): GIT_DIR set with the cwd outside the work tree still runs the hook', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  const r = gitRaw({ cwd: w.base, args: ['push', 'origin', 'HEAD:refs/heads/f3b'], env: { GIT_DIR: path.join(w.repo, '.git') } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at step tests\./);
  assert.equal(w.remoteHas('f3b'), false);

  const root = gitRaw({ cwd: '/', args: ['push', 'origin', 'HEAD:refs/heads/f3c'], env: { GIT_DIR: path.join(w.repo, '.git') } });
  assert.notEqual(root.status, 0);
  assert.match(root.stderr, /at step tests\./);
  assert.equal(w.remoteHas('f3c'), false);
}));

test('a linked worktree runs its own commit\'s check', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const wt = path.join(w.base, 'wt-ACME-12');
  git(w.repo, 'worktree', 'add', '-q', '-b', 't/ACME-12', wt);
  assert.equal(w.setup(['--check'], wt).status, 0);

  w.setCheck(wt, FAIL_TESTS);
  const refused = w.push(wt, 'HEAD:refs/heads/t/ACME-12');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /at step tests\./);
  assert.equal(w.remoteHas('t/ACME-12'), false);

  assert.equal(w.push(w.repo, 'HEAD:refs/heads/dev').status, 0);

  w.setCheck(wt, PASS);
  const ok = w.push(wt, 'HEAD:refs/heads/t/ACME-12');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(git(w.remote, 'rev-parse', 'refs/heads/t/ACME-12'), git(wt, 'rev-parse', 'HEAD'));
}));

test('several refs: every pushed commit is checked, each commit once', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const twice = w.push(w.repo, 'HEAD:refs/heads/a', 'HEAD:refs/heads/b');
  assert.equal(twice.status, 0, twice.stderr);
  assert.equal(count(twice.stderr, /stub check passed in /g), 1);
  assert.match(twice.stderr, /check passed on 1 commit\(s\)/);

  git(w.repo, 'checkout', '-q', '-b', 'broken');
  w.setCheck(w.repo, FAIL_TESTS);
  git(w.repo, 'checkout', '-q', 'main');
  const mixed = w.push(w.repo, 'main:refs/heads/m', 'broken:refs/heads/x');
  assert.notEqual(mixed.status, 0);
  assert.match(mixed.stderr, /refs\/heads\/broken -> refs\/heads\/x\) at step tests\./);
  assert.equal(w.remoteHas('m'), false);
  assert.equal(w.remoteHas('x'), false);
}));

test('an annotated tag is checked on the commit it points to', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  git(w.repo, 'tag', '-a', '-m', 'A release', 'v1');
  const r = w.push(w.repo, 'refs/tags/v1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at step tests\./);
}));

test('temporary worktrees are removed after passing and failing pushes', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  assert.equal(w.push(w.repo, 'HEAD:refs/heads/ok').status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  assert.notEqual(w.push(w.repo, 'HEAD:refs/heads/no').status, 0);
  assert.deepEqual(w.worktrees(), [w.repo]);
}));

test('a failure with no summary line is still refused', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, "throw new Error('boom');\n");
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at step check\.mjs \(exit 1, no step named in its output\)/);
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
  assert.equal(count(r.stderr, /x{199}\n/g), 10000);
  assert.match(r.stderr, /pre-push: push refused: node scripts\/check\.mjs failed on .* at step tests\./);
  assert.equal(w.remoteHas('dev'), false);
}));

test('the hook fails closed when the pushed commit has no scripts/check.mjs', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  git(w.repo, 'rm', '-q', 'scripts/check.mjs');
  git(w.repo, 'commit', '-q', '-m', 'Remove the check');
  const r = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /push refused: .* has no scripts\/check\.mjs/);
  assert.equal(w.remoteHas('dev'), false);
}));

test('a hung check is killed with what it started, and the push is refused', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const pidFile = path.join(w.base, 'grandchild.pid');
  w.setCheck(w.repo, [
    "import { spawn } from 'node:child_process';",
    "import fs from 'node:fs';",
    "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    `fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`,
    "console.log('stub check hangs');",
    'setInterval(() => {}, 1000);',
    '',
  ].join('\n'));
  const started = Date.now();
  const r = gitRaw({ cwd: w.repo, args: ['push', 'origin', 'HEAD:refs/heads/hang'], env: { AX_PRE_PUSH_TIMEOUT_MS: '1500' } });
  assert.notEqual(r.status, 0);
  assert.ok(Date.now() - started < 30000, 'the push must not wait for the hung check');
  assert.match(r.stderr, /push refused: node scripts\/check\.mjs on .* timed out after 2 s and was stopped/);
  assert.equal(w.remoteHas('hang'), false);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    try {
      process.kill(pid, 0);
      sleep(50);
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, 'the process the check started must be killed');
  assert.deepEqual(w.worktrees(), [w.repo]);
}));

test('the timeout variable can only shorten the limit, never disable it', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  for (const value of ['0', '-1', 'abc', '99999999999', '']) {
    const r = gitRaw({ cwd: w.repo, args: ['push', 'origin', 'HEAD:refs/heads/t1'], env: { AX_PRE_PUSH_TIMEOUT_MS: value } });
    assert.notEqual(r.status, 0, `value ${JSON.stringify(value)}`);
    assert.match(r.stderr, /at step tests\./);
  }
  assert.equal(w.remoteHas('t1'), false);
}));

test('a push that only deletes a remote branch is not checked', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  assert.equal(w.push(w.repo, 'HEAD:refs/heads/old').status, 0);
  w.setCheck(w.repo, FAIL_TESTS);
  const r = w.push(w.repo, '--delete', 'old');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.remoteHas('old'), false);
}));
