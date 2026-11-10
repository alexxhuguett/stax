// ci-status.mjs against the fake `gh` in fixtures/bin. No test touches the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rollUp, bucketOfRun } from '../../adapters/github-issues/ci-status.mjs';
import { setup, REPO } from './helpers.mjs';

test('roll-up: any fail or cancel fails, then pending, then pass; nothing is none', () => {
  assert.deepEqual(rollUp([]), { status: 'none', failing: [] });
  assert.deepEqual(rollUp([{ name: 'unit', bucket: 'pass' }, { name: 'docs', bucket: 'skipping' }]), { status: 'pass', failing: [] });
  assert.deepEqual(rollUp([{ name: 'unit', bucket: 'pass' }, { name: 'e2e', bucket: 'pending' }]), { status: 'pending', failing: [] });
  assert.deepEqual(rollUp([{ name: 'unit', bucket: 'fail' }, { name: 'e2e', bucket: 'pending' }, { name: 'lint', bucket: 'cancel' }]), { status: 'fail', failing: ['unit', 'lint'] });
});

test('check runs map to buckets; an unknown conclusion is never a pass', () => {
  assert.equal(bucketOfRun({ status: 'in_progress', conclusion: null }), 'pending');
  assert.equal(bucketOfRun({ status: 'completed', conclusion: 'success' }), 'pass');
  assert.equal(bucketOfRun({ status: 'completed', conclusion: 'skipped' }), 'skipping');
  assert.equal(bucketOfRun({ status: 'completed', conclusion: 'timed_out' }), 'fail');
  assert.equal(bucketOfRun({ status: 'completed', conclusion: 'something_new' }), 'fail');
});

function withChecks(checks, extra = {}) {
  return setup({ checks, ...extra });
}

const json = (list) => JSON.stringify(list);

test('PR or branch: pass, pending (exit 8), fail, none', (t) => {
  const w = withChecks({
    't/ACME-12-a': { exit: 0, stdout: json([{ name: 'check', bucket: 'pass' }]) },
    't/ACME-12-b': { exit: 8, stdout: json([{ name: 'check', bucket: 'pending' }]) },
    34: { exit: 1, stdout: json([{ name: 'check', bucket: 'fail' }, { name: 'e2e', bucket: 'pass' }]) },
    't/ACME-12-c': { exit: 1, stderr: "no checks reported on the 't/ACME-12-c' branch\n" },
  });
  t.after(w.cleanup);
  const run = (target) => {
    const r = w.runRaw('ci-status.mjs', ['--repo', REPO, target]);
    return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
  };
  assert.deepEqual(run('t/ACME-12-a').out, { status: 'pass', failing: [] });
  assert.deepEqual(run('t/ACME-12-b').out, { status: 'pending', failing: [] });
  const failed = run('34');
  assert.equal(failed.status, 0, 'gh exits 1 when a check failed, which is not a gh error');
  assert.deepEqual(failed.out, { status: 'fail', failing: ['check'] });
  assert.deepEqual(run('t/ACME-12-c').out, { status: 'none', failing: [] });
});

test('an unreachable host or unknown PR fails loudly, never as none', (t) => {
  const w = withChecks({});
  t.after(w.cleanup);
  const r = w.runRaw('ci-status.mjs', ['--repo', REPO, 't/missing']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no pull requests found/);
  const usage = w.runRaw('ci-status.mjs', ['t/x']);
  assert.equal(usage.status, 2);
});

test('a commit reads its check runs', (t) => {
  const sha = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a';
  const w = setup({ check_runs: { [sha]: [
    { name: 'check', status: 'completed', conclusion: 'success' },
    { name: 'e2e', status: 'completed', conclusion: 'failure' },
  ] } });
  t.after(w.cleanup);
  const r = w.runRaw('ci-status.mjs', ['--repo', REPO, '--commit', sha]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { status: 'fail', failing: ['e2e'] });
});
