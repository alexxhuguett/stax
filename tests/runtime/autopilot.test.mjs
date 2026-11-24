import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, mayMergeAsIs, isRisky, ciState, ticketsOf } from '../../scripts/lib/runtime/autopilot.mjs';

const ME = 'builder';
const pr = (n, extra = {}) => ({ number: n, title: `ACME-${n}: thing`, branch: `t/acme-${n}`, isDraft: false, author: ME, mergeable: 'MERGEABLE', ci: 'green', head: `h${n}`, tickets: [`ACME-${n}`], ...extra });
const job = (id, kind, extra = {}) => ({ id, kind, pr: 1, branch: 't/acme-1', state: 'finished', outcome: 'ok', created: '2026-11-20T10:00:00Z', ended: '2026-11-20T10:10:00Z', verdict: null, ...extra });
const disjoint = () => ({ containsDev: false, mine: ['a.go'], theirs: ['b.go'] });
const run = (prs, jobs, extra = {}) => decide({ prs, jobs, devCi: 'green', branchInfo: disjoint, identity: ME, riskyPaths: ['.github/', 'migrations', 'store'], alerted: new Set(), ...extra });

test('green CI and no review queues a review', () => {
  assert.deepEqual(run([pr(1)], []).map((a) => a.type), ['review']);
});

test('a draft batch PR is skipped until it is marked ready', () => {
  assert.deepEqual(run([pr(1, { isDraft: true })], []), []);
});

test('a review in flight is not queued twice', () => {
  assert.deepEqual(run([pr(1)], [job('review-1', 'review', { state: 'running', outcome: null, ended: null })]), []);
});

test('merge verdict, green CI and green dev merges', () => {
  const a = run([pr(1)], [job('review-1', 'review', { verdict: 'merge' })]);
  assert.deepEqual(a.map((x) => x.type), ['merge']);
});

test('only one merge per pass', () => {
  const jobs = [job('review-1', 'review', { verdict: 'merge' }), job('review-2', 'review', { verdict: 'merge', pr: 2, branch: 't/acme-2' })];
  assert.equal(run([pr(1), pr(2)], jobs).filter((a) => a.type === 'merge').length, 1);
});

test('fix first queues a fix round', () => {
  const a = run([pr(1)], [job('review-1', 'review', { verdict: 'fix' })]);
  assert.deepEqual(a.map((x) => x.type), ['fix']);
  assert.equal(a[0].review, 'review-1');
});

test('bug 1: a resumed builder after the review is not the fix round', () => {
  const jobs = [
    job('review-1', 'review', { verdict: 'fix' }),
    job('build-acme-1-r1', 'build', { created: '2026-11-20T10:20:00Z', ended: '2026-11-20T10:40:00Z' }),
  ];
  assert.deepEqual(run([pr(1)], jobs).map((x) => x.type), ['fix']);
});

test('bug 2: no fix round while another job runs on the same branch', () => {
  const jobs = [job('review-1', 'review', { verdict: 'fix' }), job('batch-a', 'batch', { pr: null, state: 'running', outcome: null, ended: null })];
  assert.deepEqual(run([pr(1)], jobs), []);
});

test('bug 3: a change to a risky path needs the branch to contain dev', () => {
  const jobs = [job('review-1', 'review', { verdict: 'merge' })];
  const risky = () => ({ containsDev: false, mine: ['app/store/repo.go'], theirs: ['.github/workflows/ci.yml'] });
  assert.deepEqual(run([pr(1)], jobs, { branchInfo: risky }).map((x) => x.type), ['catchup']);
  const contains = () => ({ containsDev: true, mine: [], theirs: [] });
  assert.deepEqual(run([pr(1)], jobs, { branchInfo: contains }).map((x) => x.type), ['merge']);
});

test('bug 4: an API-error fix round does not count as finished', () => {
  const jobs = [
    job('review-1', 'review', { verdict: 'fix' }),
    job('fix-1', 'fix', { created: '2026-11-20T10:20:00Z', ended: '2026-11-20T10:30:00Z', state: 'failed', outcome: 'network' }),
  ];
  assert.deepEqual(run([pr(1)], jobs).map((x) => x.type), ['fix']);
});

test('a fix round that ended ok and moved the head lets the PR merge', () => {
  const jobs = [job('review-1', 'review', { verdict: 'fix', head: 'h0' }), job('fix-1', 'fix', { head: 'h0', left_head: 'h1', created: '2026-11-20T10:20:00Z', ended: '2026-11-20T10:30:00Z' })];
  assert.deepEqual(run([pr(1)], jobs).map((x) => x.type), ['merge']);
});

test('behind dev with overlapping files queues one catch-up, never twice', () => {
  const jobs = [job('review-1', 'review', { verdict: 'merge' })];
  const overlap = () => ({ containsDev: false, mine: ['a.go'], theirs: ['a.go'] });
  assert.deepEqual(run([pr(1)], jobs, { branchInfo: overlap }).map((x) => x.type), ['catchup']);
  jobs.push(job('catchup-1', 'catchup', { state: 'queued', outcome: null, ended: null }));
  assert.deepEqual(run([pr(1)], jobs, { branchInfo: overlap }), []);
});

test('a conflict queues a catch-up', () => {
  const jobs = [job('review-1', 'review', { verdict: 'merge' })];
  assert.deepEqual(run([pr(1, { mergeable: 'CONFLICTING' })], jobs).map((x) => x.type), ['catchup']);
});

test('dev red: alert once and no merges', () => {
  const jobs = [job('review-1', 'review', { verdict: 'merge' })];
  const a = run([pr(1)], jobs, { devCi: 'red' });
  assert.deepEqual(a.map((x) => x.type), ['alert']);
  assert.deepEqual(run([pr(1)], jobs, { devCi: 'red', devRun: '77', alerted: new Set(['dev-red-77']) }), []);
  assert.deepEqual(run([pr(1)], jobs, { devCi: 'red', devRun: '78', alerted: new Set(['dev-red-77']) }).map((x) => x.type), ['alert'], 'a new red run alerts again');
});

test('PR CI red alerts and skips', () => {
  const a = run([pr(1, { ci: 'red' })], []);
  assert.deepEqual(a.map((x) => x.type), ['alert']);
});

test("other people's PRs and reverts are left to the coordinator", () => {
  assert.deepEqual(run([pr(1, { author: 'teammate' }), pr(2, { title: 'Revert "x"' })], []), []);
});

test('mayMergeAsIs and isRisky', () => {
  assert.equal(mayMergeAsIs({ containsDev: false, mine: ['a'], theirs: ['b'] }, []), true);
  assert.equal(mayMergeAsIs({ containsDev: false, mine: ['a'], theirs: ['a'] }, []), false);
  assert.equal(isRisky('db/migrations/001.sql', ['migrations']), true);
  assert.equal(isRisky('.github/workflows/x.yml', ['.github/']), true);
  assert.equal(isRisky('src/storefront.ts', ['store']), false);
});

test('ciState and ticketsOf', () => {
  assert.equal(ciState([]), 'none');
  assert.equal(ciState([{ conclusion: 'SUCCESS' }, { conclusion: 'SKIPPED' }]), 'green');
  assert.equal(ciState([{ status: 'IN_PROGRESS' }]), 'running');
  assert.equal(ciState([{ conclusion: 'FAILURE' }]), 'red');
  assert.deepEqual(ticketsOf({ title: 'batch: ACME-3, ACME-4', branch: 'b/x' }), ['ACME-3', 'ACME-4']);
  assert.deepEqual(ticketsOf({ title: 'no ids', branch: 'feat/acme-12-thing' }), ['ACME-12']);
});
