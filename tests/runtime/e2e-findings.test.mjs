// Findings of the end-to-end verification of the integrated runtime: fix rounds accepted only
// for the head they left, integration-red alerts per run, cleanup that never deletes a
// stopped job's work, capped resumes, budgets, one released ticket while paused, the plugin
// root in briefs, and review worktrees removed whenever a review ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs, writeJob, newJob } from '../../scripts/lib/runtime/jobs.mjs';
import { decide } from '../../scripts/lib/runtime/autopilot.mjs';
import { worktreeCandidates } from '../../scripts/lib/runtime/cleanup.mjs';
import { isIdle } from '../../scripts/lib/runtime/schedule.mjs';
import { validateRuntime } from '../../scripts/lib/runtime/config.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;
const ME = 'builder';
const pr = (extra = {}) => ({ number: 31, title: 'ACME-7', branch: 't/a', isDraft: false, author: ME, mergeable: 'MERGEABLE', ci: 'green', head: 'abc', tickets: ['ACME-7'], ...extra });
const job = (id, kind, extra = {}) => ({ id, kind, pr: 31, branch: 't/a', state: 'finished', outcome: 'ok', verdict: null, resume_of: null, head: null, left_head: null, created: T('10:00'), ended: T('10:20'), ...extra });
const contains = () => ({ containsDev: true, mine: [], theirs: [] });
const run = (prs, jobs, extra = {}) => decide({ prs, jobs, devCi: 'green', branchInfo: contains, identity: ME, riskyPaths: [], alerted: new Set(), ...extra });
const acts = (a) => a.map((x) => [x.type, x.head ?? null]);
const ghPr = { number: 31, title: 'ACME-7: x', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };

// ---- A. a review holds only for the head a fix round or catch-up left ----
const fixFirst = job('review-31', 'review', { verdict: 'fix', head: 'abc' });

test('A: a fix round that pushed nothing, then a push by another job: no merge, the new head is reviewed', () => {
  const fix = job('fix-31', 'fix', { head: 'abc', left_head: 'abc', created: T('10:30'), ended: T('10:40') });
  assert.deepEqual(acts(run([pr({ head: 'def' })], [fixFirst, fix])), [['review', 'def']]);
});

test('A: two fix rounds at the cap, then a plain push: no merge, the new head is reviewed', () => {
  const f1 = job('fix-31', 'fix', { head: 'abc', left_head: 'abc', created: T('10:30'), ended: T('10:40') });
  const f2 = job('fix-31-2', 'fix', { head: 'abc', left_head: 'abc', created: T('10:50'), ended: T('11:00') });
  assert.equal(run([pr()], [fixFirst, f1, f2])[0].type, 'alert', 'at the cap with the same head: wait for the coordinator');
  assert.deepEqual(acts(run([pr({ head: 'zzz' })], [fixFirst, f1, f2])), [['review', 'zzz']]);
});

test('A: a fix round counts only for the head it left; the PR still at that head merges', () => {
  const fix = job('fix-31', 'fix', { head: 'abc', left_head: 'def', created: T('10:30'), ended: T('10:40') });
  assert.deepEqual(acts(run([pr({ head: 'def' })], [fixFirst, fix])), [['merge', 'def']]);
  assert.deepEqual(acts(run([pr({ head: 'ghi' })], [fixFirst, fix])), [['review', 'ghi']], 'pushed again after the fix round');
  const noHead = job('fix-31', 'fix', { head: 'abc', left_head: null, created: T('10:30'), ended: T('10:40') });
  assert.deepEqual(acts(run([pr({ head: 'def' })], [fixFirst, noHead])), [['review', 'def']], 'an unknown left head is never accepted');
});

test('A: a merge verdict holds after a catch-up only at the head the catch-up left', () => {
  const merged = job('review-31', 'review', { verdict: 'merge', head: 'abc' });
  const cu = (left) => job('catchup-31', 'catchup', { head: 'abc', left_head: left, created: T('10:30'), ended: T('10:40') });
  assert.deepEqual(acts(run([pr({ head: 'def' })], [merged, cu('def')])), [['merge', 'def']]);
  assert.deepEqual(acts(run([pr({ head: 'def' })], [merged, cu('xyz')])), [['review', 'def']]);
  assert.deepEqual(acts(run([pr({ head: 'def' })], [merged, job('build-a', 'build', { left_head: 'def', created: T('10:30'), ended: T('10:40') })])), [['review', 'def']]);
});

test('A: the reaper records the branch head a fix or catch-up job left', () => {
  const m = fakeMachine({ gitResults: { 'ls-remote': { status: 0, stdout: '0123456789abcdef0123456789abcdef01234567\trefs/heads/t/a\n', stderr: '' } } });
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, 'Fix round for ACME-7, PR #31 on branch t/a: fix the review findings, push, report in full at the end.');
  m.cli('queue', '--kind', 'fix', '--id', 'fix-31', '--brief', b, '--pr', '31', '--branch', 't/a', '--ticket', 'ACME-7');
  m.cli('tick');
  m.finish('fix-31', { result: 'fixed\nPushed: 0123456789abcdef0123456789abcdef01234567', is_error: false });
  m.cli('tick');
  assert.equal(readJobs(m.rt).find((j) => j.id === 'fix-31').left_head, '0123456789abcdef0123456789abcdef01234567');
});

// ---- B. integration red alerts once per red run ----
test('B: red, green, red alerts twice', () => {
  const m = fakeMachine({ prs: [] });
  const count = () => fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8').split('\n').filter((l) => /integration CI is red/.test(l)).length;
  m.state.devRun = [{ status: 'completed', conclusion: 'failure', databaseId: 1 }];
  m.cli('autopilot');
  m.cli('autopilot');
  assert.equal(count(), 1, 'the same red run alerts once');
  m.state.devRun = [{ status: 'completed', conclusion: 'success', databaseId: 2 }];
  m.cli('autopilot');
  m.state.devRun = [{ status: 'completed', conclusion: 'failure', databaseId: 3 }];
  m.cli('autopilot');
  assert.equal(count(), 2);
});

// ---- C. cleanup never deletes a stopped job's work ----
test('C: stopped jobs, and superseded ones nothing resumes, pin their worktree', () => {
  const facts = () => ({ prState: 'MERGED', headInDev: true, dirty: false, unpushed: false, inUse: false });
  const stopped = { id: 'build-a', state: 'stopped', worktree: '/w/a', branch: 't/a' };
  assert.equal(worktreeCandidates([{ path: '/w/a', branch: 't/a' }], [stopped], facts).remove.length, 0);
  const sup = { id: 'build-b', state: 'superseded', worktree: '/w/b', branch: 't/b' };
  assert.equal(worktreeCandidates([{ path: '/w/b', branch: 't/b' }], [sup], facts).remove.length, 0);
  const resumed = { id: 'build-b-r1', state: 'finished', resume_of: 'build-b', worktree: '/w/b', branch: 't/b' };
  assert.equal(worktreeCandidates([{ path: '/w/b', branch: 't/b' }], [sup, resumed], facts).remove.length, 1, 'its resume ended: no longer pinned');
});

test('C: stopped jobs keep the runtime from reading as idle', () => {
  assert.equal(isIdle([{ state: 'stopped' }], 0), false);
  assert.equal(isIdle([{ state: 'finished' }, { state: 'cancelled' }], 0), true);
});

test('C: cleanup keeps a worktree with untracked files, never forces, and keeps its branch', () => {
  const wtList = 'worktree /m\nHEAD aaa\nbranch refs/heads/dev\n\nworktree /w/x\nHEAD bbb\nbranch refs/heads/t/x\n\nworktree /w/y\nHEAD ccc\nbranch refs/heads/t/y\n';
  const m = fakeMachine({
    gitResults: {
      'worktree list': { status: 0, stdout: wtList, stderr: '' },
      'worktree remove /w/y': { status: 128, stdout: '', stderr: 'fatal: contains modified or untracked files' },
    },
  });
  m.deps.exec = ((orig) => (cmd, args, o = {}) => {
    if (cmd === 'git' && args[0] === 'status') m.calls.push(['git', ...args].join(' '));
    if (cmd === 'git' && args[0] === 'status') return { status: 0, stdout: o.cwd === '/w/x' ? '?? half-written.txt\n' : '', stderr: '' };
    if (cmd === 'gh') return { status: 0, stdout: 'MERGED\n', stderr: '' };
    if (cmd === 'pgrep') return { status: 1, stdout: '', stderr: '' };
    return orig(cmd, args, o);
  })(m.deps.exec);
  const rep = JSON.parse(m.cli('cleanup', '--apply').out);
  assert.ok(m.calls.some((c) => c.startsWith('git status --porcelain')) && !m.calls.some((c) => c.includes('--untracked-files=no')));
  assert.ok(rep.kept.some((k) => k.path === '/w/x'), 'untracked work is kept');
  assert.ok(rep.kept.some((k) => k.path === '/w/y'), 'git refused: kept, not forced');
  assert.ok(!m.calls.some((c) => c.includes('worktree remove --force')));
  assert.ok(!m.calls.some((c) => /branch -d t\/(x|y)/.test(c)), 'a kept worktree keeps its branch');
});

// ---- notes ----
test('resumes are capped per original job: after runtime.max_attempts the job fails, one alert, no new job', () => {
  assert.deepEqual(validateRuntime({ max_attempts: 0 }), ['runtime.max_attempts: expected an integer >= 1']);
  const m = fakeMachine();
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', b, '--ticket', 'ACME-7');
  for (let i = 0; i < 6; i++) {
    m.cli('tick');
    const running = readJobs(m.rt).find((j) => j.state === 'running');
    if (!running) break;
    m.finish(running.id, { result: 'API Error: 500 Internal server error', is_error: true });
  }
  m.cli('tick');
  const jobs = readJobs(m.rt);
  assert.equal(jobs.filter((j) => j.resume_of === 'build-acme-7').length, 3, 'default max_attempts: 3 resumes');
  assert.ok(!jobs.some((j) => ['queued', 'running', 'parked'].includes(j.state)));
  assert.equal(jobs.at(-1).state, 'failed');
  const alerts = fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8').split('\n').filter((l) => /gave up after 3 resumes/.test(l));
  assert.equal(alerts.length, 1);
});

test('budgets: over the day cap nothing launches and one alert; over a ticket cap that ticket waits', () => {
  const m = fakeMachine();
  fs.appendFileSync(m.config, 'budgets:\n  per_day_usd: 5\n  per_ticket_usd: 2\n');
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  const done = (id, ticket, cost) => writeJob(m.rt, { ...newJob({ id, kind: 'build', tickets: [ticket] }, new Date(T('09:00'))), state: 'finished', outcome: 'ok', ended: T('09:30'), cost_usd: cost });
  fs.mkdirSync(path.join(m.rt, 'jobs'), { recursive: true });
  done('build-old-1', 'ACME-7', 2.5);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', b, '--ticket', 'ACME-7', '--now', T('10:00'));
  const b8 = path.join(m.dir, 'b8.md');
  fs.writeFileSync(b8, BRIEF.replaceAll('ACME-7', 'ACME-8').replaceAll('acme-7', 'acme-8'));
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-8', '--brief', b8, '--ticket', 'ACME-8', '--now', T('10:00'));
  assert.match(m.cli('tick', '--now', T('10:01')).out, /launched build-acme-8/, 'ACME-7 is over its ticket cap');
  done('build-old-2', 'ACME-9', 3);
  assert.match(m.cli('tick', '--now', T('10:02')).out, /budget/);
  m.cli('tick', '--now', T('10:03'));
  const alerts = fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8').split('\n').filter((l) => /daily budget/.test(l));
  assert.equal(alerts.length, 1);
  assert.equal(readJobs(m.rt).find((j) => j.id === 'build-acme-7').state, 'queued');
});

test('paused with one ticket resumed: the autopilot reviews and merges that ticket\'s PR only', () => {
  const other = { ...ghPr, number: 32, title: 'ACME-8: y', headRefName: 't/acme-8-y', headRefOid: 'bbb' };
  const m = fakeMachine({ prs: [ghPr, other], gitResults: { 'merge-base --is-ancestor': { status: 0, stdout: '', stderr: '' } } });
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', b, '--ticket', 'ACME-7');
  m.cli('tick');
  m.cli('stop');
  m.cli('resume', '--ticket', 'ACME-7');
  const out = m.cli('autopilot').out;
  assert.match(out, /review 31/);
  assert.doesNotMatch(out, /review 32/);
  const review = readJobs(m.rt).find((j) => j.kind === 'review');
  assert.equal(review.hold, false, 'released, so it launches while paused');
});

test('briefs name the plugin root, and the launcher sets CLAUDE_PLUGIN_ROOT', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
  const m = fakeMachine({ prs: [ghPr] });
  m.cli('autopilot');
  const review = readJobs(m.rt).find((j) => j.kind === 'review');
  const brief = fs.readFileSync(path.join(m.rt, 'briefs', `${review.id}.md`), 'utf8');
  assert.doesNotMatch(brief, /\$\{CLAUDE_PLUGIN_ROOT\}/);
  assert.ok(brief.includes(path.join(root, 'scripts', 'runtime.mjs')));
  m.cli('tick');
  assert.equal(m.spawned[0].o.env.CLAUDE_PLUGIN_ROOT, root);
});

test('a review worktree is removed whenever the review ends: cancel, kill, stop --ticket', () => {
  const m = fakeMachine({ prs: [ghPr] });
  fs.writeFileSync(path.join(m.dir, '.git-common'), '');
  m.gitResults['rev-parse'] = { status: 0, stdout: path.join(m.dir, 'main', '.git') + '\n', stderr: '' };
  m.cli('autopilot');
  const review = readJobs(m.rt).find((j) => j.kind === 'review');
  assert.ok(review.own_worktree);
  m.cli('cancel', review.id);
  assert.ok(m.calls.includes(`git worktree remove --force ${review.worktree}`));
  // kill: a running review
  m.state.prs = [{ ...ghPr, headRefOid: 'def' }];
  m.cli('autopilot');
  const r2 = readJobs(m.rt).find((j) => j.kind === 'review' && j.state === 'queued');
  m.cli('tick');
  m.cli('kill', r2.id);
  assert.ok(m.calls.includes(`git worktree remove --force ${r2.worktree}`));
  // stop --ticket: a queued review is cancelled and its worktree is not offered to the skill
  m.state.prs = [{ ...ghPr, headRefOid: 'ghi' }];
  m.cli('autopilot');
  const r3 = readJobs(m.rt).find((j) => j.kind === 'review' && j.state === 'queued');
  const rep = JSON.parse(m.cli('stop', '--ticket', 'ACME-7').out);
  assert.ok(rep.cancelled.includes(r3.id));
  assert.ok(m.calls.includes(`git worktree remove --force ${r3.worktree}`));
  assert.ok(!rep.worktrees.includes(r3.worktree));
});
