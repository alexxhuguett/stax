// Jobs launch with their agent definition; reviews are split by backend and frontend and run in
// a worktree the runtime makes (runtime.md, "Launching", "Autopilot").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs, newJob } from '../../scripts/lib/runtime/jobs.mjs';
import { decide, reviewersFor } from '../../scripts/lib/runtime/autopilot.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;
const ME = 'builder';
const pr = (extra = {}) => ({ number: 31, title: 'ACME-7', branch: 't/a', isDraft: false, author: ME, mergeable: 'MERGEABLE', ci: 'green', head: 'abc', tickets: ['ACME-7'], ...extra });
const job = (id, kind, extra = {}) => ({ id, kind, pr: 31, branch: 't/a', state: 'finished', outcome: 'ok', verdict: null, resume_of: null, head: 'abc', created: T('10:00'), ended: T('10:20'), ...extra });
const BE = 'ax:backend-verifier';
const FE = 'ax:frontend-verifier';
const run = (prs, jobs, extra = {}) => decide({ prs, jobs, devCi: 'green', branchInfo: () => ({ containsDev: true, mine: [], theirs: [] }), identity: ME, riskyPaths: [], alerted: new Set(), ...extra });

test('each kind has its agent; an explicit agent wins', () => {
  const a = (kind, extra = {}) => newJob({ id: `${kind}-x`, kind, pr: 1, ...extra }).agent;
  assert.equal(a('review'), BE);
  assert.equal(a('research'), 'ax:researcher');
  assert.equal(a('prototype'), 'ax:prototyper');
  for (const k of ['build', 'batch', 'fix', 'catchup']) assert.equal(a(k), 'ax:worker');
  assert.equal(a('review', { agent: FE }), FE);
});

test('the launch selects the job\'s agent', () => {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7');
  m.cli('tick');
  const args = m.spawned[0].args;
  assert.equal(args[args.indexOf('--agent') + 1], 'ax:worker');
});

test('reviewersFor: frontend paths decide; none configured = backend only', () => {
  assert.deepEqual(reviewersFor(['web/app.tsx', 'api/x.go'], []), ['backend']);
  assert.deepEqual(reviewersFor(['web/app.tsx', 'api/x.go'], ['web/']), ['backend', 'frontend']);
  assert.deepEqual(reviewersFor(['web/app.tsx'], ['web/']), ['frontend']);
  assert.deepEqual(reviewersFor([], ['web/']), ['backend']);
});

test('a PR touching both gets a backend review, then a frontend review; both must say merge', () => {
  const both = pr({ reviewers: ['backend', 'frontend'] });
  let a = run([both], []);
  assert.deepEqual(a.map((x) => [x.type, x.reviewer]), [['review', 'backend']]);
  const jobs = [job('review-31', 'review', { agent: BE, verdict: 'merge' })];
  a = run([both], jobs);
  assert.deepEqual(a.map((x) => [x.type, x.reviewer]), [['review', 'frontend']]);
  jobs.push(job('review-31-fe', 'review', { agent: FE, state: 'running', outcome: null, ended: null }));
  assert.deepEqual(run([both], jobs), []);
  jobs[1] = job('review-31-fe', 'review', { agent: FE, verdict: 'merge', ended: T('10:40') });
  assert.deepEqual(run([both], jobs).map((x) => x.type), ['merge']);
  jobs[1] = job('review-31-fe', 'review', { agent: FE, verdict: 'fix', ended: T('10:40') });
  assert.deepEqual(run([both], jobs).map((x) => x.type), ['fix']);
});

test('a frontend-only PR gets only the frontend review', () => {
  assert.deepEqual(run([pr({ reviewers: ['frontend'] })], []).map((x) => x.reviewer), ['frontend']);
});

test('the autopilot queues verifier jobs by changed paths, each with a worktree the runtime makes and removes', () => {
  const ghPr = { number: 31, title: 'ACME-7: x', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };
  const m = fakeMachine({ prs: [ghPr], gitResults: { 'diff --name-only origin/dev...origin/t/acme-7-x': { status: 0, stdout: 'web/a.tsx\napi/b.go\n', stderr: '' } } });
  const main = path.join(m.dir, 'acme-app');
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  fs.appendFileSync(m.config, '  frontend_paths:\n    - web/\n');
  m.cli('autopilot', '--now', T('10:00'));
  const review = readJobs(m.rt).find((j) => j.kind === 'review');
  assert.equal(review.agent, BE);
  const wt = path.join(`${main}-wt`, review.id);
  assert.equal(review.worktree, wt);
  assert.equal(review.own_worktree, true);
  const brief = fs.readFileSync(path.join(m.rt, 'briefs', `${review.id}.md`), 'utf8');
  assert.ok(brief.includes(wt));
  assert.doesNotMatch(brief, /git worktree add/);
  m.cli('tick', '--now', T('10:01'));
  assert.ok(m.calls.includes(`git worktree add --detach ${wt} origin/t/acme-7-x`));
  const s = m.spawned.at(-1);
  assert.equal(s.args[s.args.indexOf('--agent') + 1], BE);
  m.finish(review.id, { result: 'merge\nfine', is_error: false });
  m.cli('tick', '--now', T('10:30'));
  assert.ok(m.calls.includes(`git worktree remove --force ${wt}`));
  m.cli('autopilot', '--now', T('10:31'));
  const fe = readJobs(m.rt).find((j) => j.kind === 'review' && j.agent === FE);
  assert.ok(fe, 'a frontend review after the backend one');
});

test('a review whose worktree cannot be made fails with an alert instead of running elsewhere', () => {
  const m = fakeMachine({ gitResults: { 'worktree add': { status: 128, stdout: '', stderr: 'fatal: invalid reference' } } });
  const main = path.join(m.dir, 'acme-app');
  m.gitResults['rev-parse --path-format=absolute --git-common-dir'] = { status: 0, stdout: `${main}/.git\n`, stderr: '' };
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, 'Verify PR #31 for ACME-7 on branch t/acme-7-x. Read the diff, attack, report the verdict first.');
  m.cli('queue', '--kind', 'review', '--id', 'review-31', '--brief', brief, '--ticket', 'ACME-7', '--pr', '31', '--branch', 't/acme-7-x');
  m.cli('tick', '--now', T('10:00'));
  assert.equal(m.spawned.length, 0);
  const j = readJobs(m.rt)[0];
  assert.equal(j.state, 'failed');
  assert.match(fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8'), /worktree/);
});
