// The code-host `merge` verb of tickets-gh.mjs (verbs.md, decision W8) against the fake
// `gh` and fake `git` in fixtures/bin. No test touches the network or a real repository.
//
// Accepted grammar, and nothing else:
//   merge <ticket id> <full 40-hex commit SHA> --target <branch> --repo <owner/repo> --trust <login>

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, issue, event, BOT } from './helpers.mjs';

const BASE = '8be41d0c2a7f4e9b1d3c5a6f7e8d9c0b1a2f3e4d';
const R = 'a71be04f6c2d3e4b5a69788796a5b4c3d2e1f0a9'; // the verified commit, rebased onto BASE
const OTHER = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00'; // a commit on another line of history
const WORKER = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a'; // the worker's own, unrebased commit
const BRANCH = 't/ACME-12-search-box'; // the worker's branch, which merge never touches
const claimed = [event(1, '2026-11-10T08:00:00Z', { kind: 'claim', holder: BRANCH }, `claimed: ${BRANCH}`)];

function world({ state = 'verifying', git = {}, refs = { dev: BASE } } = {}) {
  return setup({
    issues: { 1: issue(1, { parent: null, state: 'in progress' }), 5: issue(5, { state, comments: claimed }) },
    refs,
    git: {
      remote_url: 'git@github.com:example-org/example-repo.git',
      commits: { [BASE]: [], [R]: [BASE], [OTHER]: [], [WORKER]: [] },
      ...git,
    },
  });
}

const gitCalls = (w) => w.read().calls.filter((c) => c[0] === 'git');

test('merge fast-forwards the target to the given commit and touches nothing else', (t) => {
  const w = world();
  t.after(w.cleanup);
  const r = w.run(['merge', '5', R, '--target', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { id: '5', target: 'dev', commit: R, previous: BASE });
  const s = w.read();
  assert.equal(s.refs.dev, R, 'the target now points at exactly the given commit');
  const pushes = gitCalls(w).filter((c) => c[1] === 'push');
  assert.deepEqual(pushes, [['git', 'push', 'origin', `${R}:refs/heads/dev`]], 'one plain push, never forced');
  assert.ok(s.calls.every((c) => !c.join(' ').includes(BRANCH)), 'no call names the worker branch');
  assert.ok(gitCalls(w).every((c) => !['rebase', 'merge', 'checkout', 'switch', 'reset'].includes(c[1])), 'merge never rebases or merges');
  assert.deepEqual(s.issues['5'].labels, ['ax:verifying'], 'the ticket state is left to set state');
});

test('merge refuses any input outside its grammar with one usage line and no call', (t) => {
  const w = world();
  t.after(w.cleanup);
  const bad = [
    ['merge', '5', R.slice(0, 7), '--target', 'dev'], // short SHA
    ['merge', '5', R.toUpperCase(), '--target', 'dev'], // not lowercase hex
    ['merge', '5', `${R}0`, '--target', 'dev'], // 41 characters
    ['merge', '5', '--target', 'dev'], // no SHA
    ['merge', '5', R, 'extra', '--target', 'dev'], // an extra argument
    ['merge', 'ACME-12', R, '--target', 'dev'], // not an issue number
    ['merge', '5', R], // no target
    ['merge', '5', R, '--target', '-f'], // not a branch name
    ['merge', '5', R, '--target', 'a..b'],
    ['merge', '5', R, '--target', 'dev', '--target', 'main'], // repeated option
    ['merge', '5', R, '--target', 'dev', '--force', 'yes'], // unknown option
    ['merge', 't/ACME-12-search-box', R, '--target', 'dev'], // a branch instead of a ticket
  ];
  for (const argv of bad) {
    const r = w.run(argv);
    assert.equal(r.status, 2, `${argv.join(' ')}: ${r.stderr}`);
    const lines = r.stderr.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `${argv.join(' ')}: one line, got ${JSON.stringify(r.stderr)}`);
    assert.match(lines[0], /usage: tickets-gh\.mjs merge <ticket id> <40-hex commit SHA> --target <branch>/);
  }
  const noTrust = w.run(['merge', '5', R, '--target', 'dev'], { trust: false });
  assert.equal(noTrust.status, 2);
  assert.equal(noTrust.stderr.split('\n').filter(Boolean).length, 1);
  assert.deepEqual(w.read().calls, [], 'a refused call reaches neither gh nor git');
  assert.equal(w.read().refs.dev, BASE);
});

test('merge refuses a commit not rebased on the latest target, before any push', (t) => {
  const w = world();
  t.after(w.cleanup);
  const r = w.run(['merge', '5', WORKER, '--target', 'dev']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /3f2a9c1 is not rebased on the latest dev \(8be41d0\).*scratch worktree.*W8/);
  assert.equal(gitCalls(w).filter((c) => c[1] === 'push').length, 0);
  assert.equal(w.read().refs.dev, BASE);
});

test('merge tells a target that moved apart from a host that refuses direct pushes', (t) => {
  const moved = world({ git: { move_before_push: OTHER } });
  t.after(moved.cleanup);
  const a = moved.run(['merge', '5', R, '--target', 'dev']);
  assert.equal(a.status, 1);
  assert.match(a.stderr, /dev moved to c0ffee0 while merging; sync it and rebase again/);
  assert.equal(moved.read().refs.dev, OTHER, 'the other merge is kept, never overwritten');

  const refused = world({ git: { refuse_push: 'GH006: Protected branch update failed for refs/heads/dev.' } });
  t.after(refused.cleanup);
  const b = refused.run(['merge', '5', R, '--target', 'dev']);
  assert.equal(b.status, 1);
  assert.match(b.stderr, /the host refused a direct push to dev/);
  assert.match(b.stderr, /GH006/);
  assert.equal(refused.read().refs.dev, BASE);
});

test('merge is idempotent when the target already points at the commit', (t) => {
  const w = world({ refs: { dev: R } });
  t.after(w.cleanup);
  const r = w.run(['merge', '5', R, '--target', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { id: '5', target: 'dev', commit: R, previous: R });
  assert.equal(gitCalls(w).filter((c) => c[1] === 'push').length, 0);
});

test('merge fails loudly on a wrong ticket, remote, commit or branch', (t) => {
  const notVerifying = world({ state: 'in progress' });
  t.after(notVerifying.cleanup);
  assert.match(notVerifying.run(['merge', '5', R, '--target', 'dev']).stderr, /ticket 5 is "in progress"; only a ticket in verifying is merged/);

  const parent = world();
  t.after(parent.cleanup);
  assert.match(parent.run(['merge', '1', R, '--target', 'dev']).stderr, /ticket 1 is a parent ticket/);

  const otherRepo = world({ git: { remote_url: 'https://github.com/example-org/another-repo.git' } });
  t.after(otherRepo.cleanup);
  const o = otherRepo.run(['merge', '5', R, '--target', 'dev']);
  assert.equal(o.status, 1);
  assert.match(o.stderr, /origin is .*another-repo.*not example-org\/example-repo/);

  const missing = world({ git: { commits: { [BASE]: [] } } });
  t.after(missing.cleanup);
  assert.match(missing.run(['merge', '5', R, '--target', 'dev']).stderr, /commit a71be04 is not in this clone/);

  const noBranch = world({ refs: {} });
  t.after(noBranch.cleanup);
  assert.match(noBranch.run(['merge', '5', R, '--target', 'dev']).stderr, /target branch dev not found on example-org\/example-repo/);

  for (const w of [notVerifying, parent, otherRepo, missing, noBranch]) {
    assert.equal(w.read().calls.filter((c) => c[0] === 'git' && c[1] === 'push').length, 0);
  }
});

test('merge echoes a bad value on one line, whatever it contains', (t) => {
  const w = world();
  t.after(w.cleanup);
  const cases = [
    ['merge', '5', `${R}\n`, '--target', 'dev'],
    ['merge', '5\nx', R, '--target', 'dev'],
    ['merge', '5', R, '--target', 'dev\nmain'],
    ['merge', '5', R, '--target', 'dev', '--x\ny', 'z'],
    ['merge', '5', `${'a'.repeat(500)}\r\n${'b'.repeat(10)}`, '--target', 'dev'],
    ['merge', '5', `${R}\u2028`, '--target', 'dev'],
  ];
  for (const argv of cases) {
    const r = w.run(argv);
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.endsWith('\n'), 'newline-terminated');
    assert.equal(r.stderr.slice(0, -1).split(/\r|\n|\u2028|\u2029/).length, 1, `exactly one line: ${JSON.stringify(r.stderr)}`);
    assert.match(r.stderr, /usage: tickets-gh\.mjs merge <ticket id> <40-hex commit SHA>/);
    assert.ok(r.stderr.length < 400, 'a long value is truncated');
  }
  assert.deepEqual(w.read().calls, []);
});

test('merge checks every option against its grammar, --trust and --repo included', (t) => {
  const w = world();
  t.after(w.cleanup);
  const R40 = R;
  const call = (extra) => w.runRaw('tickets-gh.mjs', ['merge', '5', R40, ...extra]);
  const ok = ['--target', 'dev', '--repo', 'example-org/example-repo'];
  const bad = [
    [...ok, '--trust', 'a\nb'],
    [...ok, '--trust', ''],
    [...ok, '--trust', 'a b'],
    [...ok, '--trust', 'a,,b'],
    [...ok, '--trust', '-a'],
    [...ok, '--trust', 'a-'],
    [...ok, '--trust', 'x'.repeat(40)],
    [...ok, '--trust', 'a\u2028'],
    ['--target', 'dev', '--repo', `example-org/${'r'.repeat(101)}`, '--trust', BOT],
    ['--target', 'dev', '--repo', 'example-org/repo\n', '--trust', BOT],
    ['--target', 'd'.repeat(5000), '--repo', 'example-org/example-repo', '--trust', BOT],
    ['--target', 'dev\u0085', '--repo', 'example-org/example-repo', '--trust', BOT],
  ];
  for (const argv of bad) {
    const r = call(argv);
    assert.equal(r.status, 2, `${JSON.stringify(argv)}: ${r.stderr}`);
    assert.equal(r.stderr.slice(0, -1).split(/\r|\n|\u0085|\u2028|\u2029/).length, 1, `one line: ${JSON.stringify(r.stderr)}`);
    assert.ok(r.stderr.length < 400, `short: ${r.stderr.length}`);
    assert.match(r.stderr, /usage: tickets-gh\.mjs merge /);
  }
  const nel = call(['--target', 'dev', '--repo', 'example-org/example-repo', '--trust', BOT]).stderr;
  assert.equal(nel, '', 'the valid call prints nothing on stderr');
  assert.match(w.runRaw('tickets-gh.mjs', ['merge', '5', `${R40.slice(0, 39)}\u0085`, ...ok, '--trust', BOT]).stderr, /\\u0085/);
  const calls = w.read().calls;
  assert.equal(calls.filter((c) => c[0] === 'git' && c[1] === 'push').length, 1, 'only the valid call pushed');
});

test('merge accepts several trusted logins and a bot login', (t) => {
  const w = world();
  t.after(w.cleanup);
  const r = w.runRaw('tickets-gh.mjs', ['merge', '5', R, '--target', 'dev', '--repo', 'example-org/example-repo', '--trust', `someone,${BOT},ax-helper[bot]`]);
  assert.equal(r.status, 0, r.stderr);
});
