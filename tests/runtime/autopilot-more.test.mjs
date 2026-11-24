// Autopilot additions: the loop, the pause, fix forward, blocked tickets, the fix-round cap and
// ticket ids (runtime.md, "Autopilot").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine } from './fake-machine.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { decide, ticketsOf } from '../../scripts/lib/runtime/autopilot.mjs';
import { validateRuntime } from '../../scripts/lib/runtime/config.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;
const ME = 'builder';
const pr = (extra = {}) => ({ number: 31, title: 'ACME-7', branch: 't/a', isDraft: false, author: ME, mergeable: 'MERGEABLE', ci: 'green', head: 'abc', tickets: ['ACME-7'], ...extra });
const job = (id, kind, extra = {}) => ({ id, kind, pr: 31, branch: 't/a', state: 'finished', outcome: 'ok', verdict: null, resume_of: null, head: null, created: T('10:00'), ended: T('10:20'), ...extra });
const contains = () => ({ containsDev: true, mine: [], theirs: [] });
const run = (prs, jobs, extra = {}) => decide({ prs, jobs, devCi: 'green', branchInfo: contains, identity: ME, riskyPaths: [], alerted: new Set(), ...extra });
const types = (a) => a.map((x) => x.type);
const ghPr = { number: 31, title: 'ACME-7: x', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };

test('paused: the autopilot only alerts (no reviews, fixes, catch-ups or merges)', () => {
  const m = fakeMachine({ prs: [ghPr], devRun: [{ status: 'completed', conclusion: 'failure' }] });
  m.cli('pause');
  const out = m.cli('autopilot').out;
  assert.match(out, /paused/);
  assert.match(out, /alert/); // dev red still alerts
  assert.equal(readJobs(m.rt).length, 0);
});

test('autopilot --loop: one instance, by pid file and command line', () => {
  const m = fakeMachine();
  const pidFile = path.join(m.rt, 'autopilot.pid');
  fs.mkdirSync(m.rt, { recursive: true });
  fs.writeFileSync(pidFile, '4242\n');
  m.state.commands.set(4242, 'node /x/scripts/runtime.mjs autopilot --loop');
  assert.throws(() => m.cli('autopilot', '--loop'), /already runs \(pid 4242\)/);
  m.state.commands.set(4242, 'vim notes.txt'); // a reused pid
  const r = m.cli('autopilot', '--loop', '--interval', '30');
  assert.equal(r.code, -1);
  assert.equal(r.loop, 30000);
  assert.equal(r.what, 'autopilot');
  assert.equal(fs.readFileSync(pidFile, 'utf8').trim(), String(process.pid));
});

test('the runner single-instance check also reads the command line', () => {
  const m = fakeMachine();
  fs.mkdirSync(m.rt, { recursive: true });
  fs.writeFileSync(path.join(m.rt, 'runner.pid'), '4343\n');
  m.state.commands.set(4343, 'node /x/scripts/runtime.mjs runner');
  assert.throws(() => m.cli('runner'), /already runs/);
  m.state.commands.set(4343, 'sleep 100');
  assert.equal(m.cli('runner').code, -1);
});

test('fix forward: the named PR may merge while integration CI is red; others may not', () => {
  const jobs = [job('review-31', 'review', { verdict: 'merge', head: 'abc' }), job('review-32', 'review', { pr: 32, branch: 't/b', verdict: 'merge', head: 'b' })];
  const prs = [pr(), pr({ number: 32, branch: 't/b', head: 'b' })];
  const a = run(prs, jobs, { devCi: 'red', fixForward: 32, alerted: new Set(['dev-red-unknown']) });
  assert.deepEqual(a.map((x) => [x.type, x.pr]), [['merge', 32]]);
  assert.deepEqual(run(prs, jobs, { devCi: 'red', alerted: new Set(['dev-red-unknown']) }), []);
});

test('fix forward through the CLI: the file names the PR and is removed after the merge', () => {
  const m = fakeMachine({ prs: [ghPr], devRun: [{ status: 'completed', conclusion: 'failure' }], gitResults: { 'merge-base --is-ancestor': { status: 0, stdout: '', stderr: '' } } });
  fs.mkdirSync(path.join(m.rt, 'jobs'), { recursive: true });
  fs.writeFileSync(path.join(m.rt, 'jobs', 'review-31.json'), JSON.stringify({ ...job('review-31', 'review', { branch: 't/acme-7-x', verdict: 'merge', head: 'abc', tickets: ['ACME-7'], profile: 'cpu' }) }));
  fs.writeFileSync(path.join(m.rt, 'fix-forward'), '31\n');
  assert.match(m.cli('autopilot').out, /merge 31/);
  assert.ok(!fs.existsSync(path.join(m.rt, 'fix-forward')));
});

test('blocked.txt: a PR naming a blocked ticket alerts once and is left alone', () => {
  const jobs = [job('review-31', 'review', { verdict: 'merge', head: 'abc' })];
  const a = run([pr()], jobs, { blocked: new Set(['ACME-7']) });
  assert.deepEqual(types(a), ['alert']);
  assert.match(a[0].text, /ACME-7.*blocked/);
  assert.deepEqual(run([pr()], jobs, { blocked: new Set(['ACME-7']), alerted: new Set([a[0].key]) }), []);
});

test('fix rounds: at most two per PR; then alert once and wait for the coordinator', () => {
  const jobs = [
    job('review-31', 'review', { verdict: 'fix', head: 'h1', ended: T('09:00') }),
    job('fix-31', 'fix', { head: 'h1', created: T('09:10'), ended: T('09:30') }),
    job('fix-31-2', 'fix', { head: 'h2', created: T('09:40'), ended: T('09:50') }),
    job('review-31-2', 'review', { verdict: 'fix', head: 'h3', created: T('10:00'), ended: T('10:20') }),
  ];
  const a = run([pr({ head: 'h3' })], jobs);
  assert.deepEqual(types(a), ['alert']);
  assert.match(a[0].text, /two fix rounds/);
  assert.deepEqual(run([pr({ head: 'h3' })], jobs, { alerted: new Set([a[0].key]) }), []);
  // a cancelled round does not count
  jobs[2].state = 'cancelled';
  jobs[2].outcome = null;
  assert.deepEqual(types(run([pr({ head: 'h3' })], jobs)), ['fix']);
});

test('ticketsOf: the project pattern, and a "Tickets:" first body line wins', () => {
  assert.deepEqual(ticketsOf({ title: 'T12: search', branch: 'x' }), ['T12']);
  assert.deepEqual(ticketsOf({ title: 'batch', body: 'Tickets: ACME-3, T4\nmore ACME-9', branch: 'b/x' }), ['ACME-3', 'T4']);
  assert.deepEqual(ticketsOf({ title: 'no ids', branch: 'feat/acme-12-thing' }), ['ACME-12']);
  assert.deepEqual(ticketsOf({ title: 'GH-5 and #7', branch: 'x' }, 'GH-\\d+'), ['GH-5']);
  assert.match(validateRuntime({ ticket_id_pattern: '([' }).join(), /regular expression/);
  assert.deepEqual(validateRuntime({ ticket_id_pattern: 'GH-\\d+' }), []);
});

test('the CLI reads ticket ids with runtime.ticket_id_pattern', () => {
  const m = fakeMachine({ prs: [{ ...ghPr, title: 'Search (#5)', headRefName: 'feat/search', body: 'Tickets: GH-5\n' }] });
  fs.appendFileSync(m.config, "  ticket_id_pattern: 'GH-\\d+'\n");
  m.cli('autopilot');
  assert.deepEqual(readJobs(m.rt).find((j) => j.kind === 'review').tickets, ['GH-5']);
});

test('a merge verdict holds for its head: a later push is reviewed again; the merge matches the head', () => {
  const merged = job('review-31', 'review', { verdict: 'merge', head: 'abc', tickets: ['ACME-7'] });
  const ok = run([pr()], [merged]);
  assert.deepEqual(ok.map((a) => [a.type, a.head]), [['merge', 'abc']]);
  // A push after the review, with no fix round or catch-up behind it: review the new head.
  const moved = run([pr({ head: 'def' })], [merged]);
  assert.deepEqual(moved.map((a) => [a.type, a.head]), [['review', 'def']]);
  // A catch-up that ended ok after the review moved the head on purpose: merge the head it left.
  const caught = run([pr({ head: 'def' })], [merged, job('catchup-31', 'catchup', { head: 'abc', left_head: 'def', created: T('10:30'), ended: T('10:40') })]);
  assert.deepEqual(caught.map((a) => [a.type, a.head]), [['merge', 'def']]);
});

test('the autopilot merges with --match-head-commit set to the head it checked', () => {
  const m = fakeMachine({ prs: [ghPr], gitResults: { 'merge-base --is-ancestor': { status: 0, stdout: '', stderr: '' } } });
  m.cli('autopilot');
  const review = readJobs(m.rt).find((x) => x.kind === 'review');
  m.cli('tick');
  m.alive.clear();
  fs.writeFileSync(path.join(m.rt, 'out', `${review.id}.json`), JSON.stringify({ result: 'merge\nNothing blocks.', is_error: false }));
  m.cli('tick');
  m.cli('autopilot');
  assert.ok(m.calls.includes('gh pr merge 31 --merge --match-head-commit abc --delete-branch'), m.calls.filter((c) => c.startsWith('gh pr merge')).join('\n'));
});
