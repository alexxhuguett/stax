// Regression tests from the runtime's independent verification (attacks A1-A8) and the fix
// round that followed. Each test names the finding it proves fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs, writeJob, newJob } from '../../scripts/lib/runtime/jobs.mjs';
import { decide } from '../../scripts/lib/runtime/autopilot.mjs';
import { reviewVerdict } from '../../scripts/lib/runtime/report.mjs';
import * as sched from '../../scripts/lib/runtime/schedule.mjs';

const { inQuietHours, isIdle } = sched;
const resetDate = (...a) => sched.resetDate(...a);
import * as cap from '../../scripts/lib/runtime/capacity.mjs';
import { DEFAULTS, validateRuntime } from '../../scripts/lib/runtime/config.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/runtime.mjs');
const T = (m) => `2026-11-24T${m}:00.000Z`;
/** The environment of a spawned CLI: the fake machine's config dir, never the real one. */
const envOf = (m) => { const e = { ...process.env, CLAUDE_CONFIG_DIR: m.configDir }; delete e.STAX_JOB; return e; };
const ME = 'builder';
const pr = (extra = {}) => ({ number: 31, title: 'ACME-7', branch: 't/a', isDraft: false, author: ME, mergeable: 'MERGEABLE', ci: 'green', head: 'abc', tickets: ['ACME-7'], ...extra });
const job = (id, kind, extra = {}) => ({ id, kind, pr: 31, branch: 't/a', state: 'finished', outcome: 'ok', verdict: null, resume_of: null, head: null, created: T('10:00'), ended: T('10:20'), ...extra });
const contains = () => ({ containsDev: true, mine: [], theirs: [] });
const overlap = () => ({ containsDev: false, mine: ['a.go'], theirs: ['a.go'] });
const run = (prs, jobs, extra = {}) => decide({ prs, jobs, devCi: 'green', branchInfo: contains, identity: ME, riskyPaths: [], alerted: new Set(), ...extra });
const types = (acts) => acts.map((a) => a.type);

function queueBuild(m, extra = []) {
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7', '--branch', 't/acme-7-x', ...extra);
}

// ---- 1. review verdict: the first non-empty line, matched exactly ----

test('A3/1: reviewVerdict never reads a rejection as merge', () => {
  for (const t of ['Not ready to merge: the migration drops a table.', 'Do not merge. Blocking: tests fail.', 'merge? not yet', 'I would merge this', 'Merge after the fix below']) {
    assert.equal(reviewVerdict(t), null, t);
  }
  assert.equal(reviewVerdict('Fix-first. The endpoint leaks emails.'), null); // not alone on its line: no verdict (alerts, never merges)
  assert.equal(reviewVerdict('Fix-first.\nThe endpoint leaks emails.'), 'fix');
  assert.equal(reviewVerdict('\n\n  Fix first\n1. x'), 'fix');
  assert.equal(reviewVerdict('FIX FIRST:\nmerge later'), 'fix');
  assert.equal(reviewVerdict('Merge.\nNo blocking findings.'), 'merge');
  assert.equal(reviewVerdict('**merge**\nfine'), 'merge');
  assert.equal(reviewVerdict(''), null);
});

test('1: a finished review with no verdict alerts once and is not queued again for that head', () => {
  const jobs = [job('review-31', 'review', { head: 'abc', verdict: null })];
  const a = run([pr()], jobs);
  assert.deepEqual(types(a), ['alert']);
  assert.equal(a[0].text, 'review of #31 gave no verdict');
  assert.deepEqual(run([pr()], jobs, { alerted: new Set([a[0].key]) }), []);
  // a new head may be reviewed again
  assert.deepEqual(types(run([pr({ head: 'def' })], jobs)), ['review']);
});

// ---- 2. a fix round counts only if it moved the head ----

test('A4/2: a fix round that pushed nothing does not let the rejected head merge', () => {
  const jobs = [
    job('review-31', 'review', { verdict: 'fix', head: 'abc' }),
    job('fix-31', 'fix', { head: 'abc', created: T('10:21'), ended: T('10:22') }),
  ];
  const a = run([pr()], jobs);
  assert.ok(!a.some((x) => x.type === 'merge'));
  // alert once and at most one more fix round for this reviewed head
  assert.deepEqual(types(a).sort(), ['alert', 'fix']);
  jobs.push(job('fix-31-2', 'fix', { head: 'abc', created: T('10:30'), ended: T('10:40') }));
  const b = run([pr()], jobs);
  assert.deepEqual(types(b), ['alert']);
  assert.match(b[0].text, /coordinator/);
  assert.deepEqual(run([pr()], jobs, { alerted: new Set([b[0].key, a.find((x) => x.type === 'alert').key]) }), []);
});

test('2: a fix round that ended ok and moved the head lets the PR merge', () => {
  const jobs = [
    job('review-31', 'review', { verdict: 'fix', head: 'abc' }),
    job('fix-31', 'fix', { head: 'abc', left_head: 'def', created: T('10:21'), ended: T('10:40') }),
  ];
  assert.deepEqual(types(run([pr({ head: 'def' })], jobs)), ['merge']);
});

test('2: the autopilot records the head on review and fix jobs', () => {
  const ghPr = { number: 31, title: 'ACME-7: search box', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };
  const m = fakeMachine({ prs: [ghPr], gitResults: { 'merge-base --is-ancestor': { status: 0, stdout: '', stderr: '' } } });
  m.cli('autopilot', '--now', T('10:00'));
  const review = readJobs(m.rt).find((x) => x.kind === 'review');
  assert.equal(review.head, 'abc');
  m.cli('tick', '--now', T('10:01'));
  m.finish(review.id, { result: 'fix first\n1. a bug', is_error: false });
  m.cli('tick', '--now', T('10:20'));
  m.cli('autopilot', '--now', T('10:21'));
  const fix = readJobs(m.rt).find((x) => x.kind === 'fix');
  assert.equal(fix.head, 'abc');
});

// ---- 3. a job parked for an expired login comes back ----

test('A1/3: auth-parked RESUMING job relaunches after the owner clears the account', () => {
  const m = fakeMachine();
  queueBuild(m);
  m.cli('tick', '--now', T('10:00'));
  m.finish('build-acme-7', { result: 'Failed to authenticate. Please run /login', is_error: true });
  m.cli('tick', '--now', T('10:01'));
  const resume = readJobs(m.rt).find((j) => j.resume_of === 'build-acme-7');
  assert.equal(resume.state, 'parked');
  assert.equal(resume.park_until, null);
  assert.match(m.cli('tick', '--now', T('11:00')).out, /nothing launched/);
  assert.match(m.cli('account', 'clear', 'main', '--now', T('11:59')).out, /queued again: build-acme-7-r1/);
  assert.equal(readJobs(m.rt).find((j) => j.id === resume.id).state, 'queued');
  assert.match(m.cli('tick', '--now', T('12:00')).out, /^launched build-acme-7-r1/);
});

test('3: unpark <id> moves a parked job back to the queue; anything else is refused', () => {
  const m = fakeMachine();
  queueBuild(m);
  m.cli('tick', '--now', T('10:00'));
  m.finish('build-acme-7', { result: 'Failed to authenticate. Please run /login', is_error: true });
  m.cli('tick', '--now', T('10:01'));
  assert.throws(() => m.cli('unpark', 'build-acme-7'), /superseded/);
  assert.match(m.cli('unpark', 'build-acme-7-r1').out, /queued build-acme-7-r1/);
  assert.equal(readJobs(m.rt).find((j) => j.id === 'build-acme-7-r1').state, 'queued');
  assert.match(m.cli('help').out, /unpark <id>/);
});

test('3: with no accounts configured, "account clear session" clears the session and requeues', () => {
  const m = fakeMachine({ accounts: false });
  queueBuild(m);
  m.cli('tick', '--now', T('10:00'));
  m.finish('build-acme-7', { result: 'Failed to authenticate. Please run /login', is_error: true });
  m.cli('tick', '--now', T('10:01'));
  assert.match(m.cli('account', 'clear', 'session').out, /queued again: build-acme-7-r1/);
  assert.match(m.cli('tick', '--now', T('10:30')).out, /^launched build-acme-7-r1/);
  assert.throws(() => m.cli('account', 'clear', 'nobody'), /unknown account/);
  // "session" is reserved: no pool account may use the name
  assert.match(validateRuntime({ accounts: [{ name: 'session', config_dir: '/x' }] }).join(), /reserved/);
});

// ---- 4. lane owners are jobs, not short-lived shells ----

test('A6/4: a lane taken through a shell is not reaped as stale right after', () => {
  const m = fakeMachine();
  const rt = path.join(m.dir, 'rt-real');
  const take = spawnSync('/bin/sh', ['-c', `"${process.execPath}" "${SCRIPT}" lane take slot-cpu-1 --job build-a --config "${m.config}" --runtime-dir "${rt}"; true`], { encoding: 'utf8', env: envOf(m) });
  assert.match(take.stdout, /took slot-cpu-1/);
  const owner = JSON.parse(fs.readFileSync(path.join(rt, 'lanes/slot-cpu-1/owner.json'), 'utf8'));
  assert.equal(owner.pid, null);
  const reap = spawnSync(process.execPath, [SCRIPT, 'lane', 'reap', '--config', m.config, '--runtime-dir', rt], { encoding: 'utf8', env: envOf(m) });
  assert.match(reap.stdout, /removed: none/);
});

test('4: --job defaults to STAX_JOB; a lane is stale once its job is no longer running', () => {
  const m = fakeMachine({ env: { STAX_JOB: 'build-acme-7' } });
  queueBuild(m);
  m.cli('tick', '--now', T('10:00'));
  assert.match(m.cli('lane', 'take', 'test-cpu-1', '--now', T('10:01')).out, /took/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(m.rt, 'lanes/test-cpu-1/owner.json'), 'utf8')).job, 'build-acme-7');
  assert.match(m.cli('lane', 'reap', '--now', T('10:02')).out, /removed: none/);
  m.finish('build-acme-7', { result: 'done', is_error: false });
  m.cli('tick', '--now', T('10:03'));
  assert.ok(!fs.existsSync(path.join(m.rt, 'lanes/test-cpu-1')));
});

test('4: lane take with no --job and no STAX_JOB is bad usage', () => {
  const m = fakeMachine();
  assert.throws(() => m.cli('lane', 'take', 'test-cpu-1'), /--job/);
});

test('lane release and renew by a non-owner exit 1 (refused)', () => {
  const m = fakeMachine();
  const rt = path.join(m.dir, 'rt-real');
  const cli = (...a) => spawnSync(process.execPath, [SCRIPT, 'lane', ...a, '--config', m.config, '--runtime-dir', rt], { encoding: 'utf8', env: envOf(m) });
  assert.equal(cli('take', 'test-cpu-1', '--job', 'build-a').status, 0);
  const rel = cli('release', 'test-cpu-1', '--job', 'build-b');
  assert.equal(rel.status, 1, rel.stderr);
  assert.equal(cli('renew', 'test-cpu-1', '--job', 'build-b').status, 1);
  assert.equal(cli('release', 'test-cpu-1', '--job', 'build-a').status, 0);
});

// ---- 5. the original of a resumed job is superseded, not parked forever ----

test('A5/5: a parked-then-resumed catch-up does not block the next catch-up or idleness', () => {
  const ghPr = { number: 31, title: 'ACME-7: x', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'CONFLICTING', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };
  const m = fakeMachine({ prs: [ghPr] });
  writeJob(m.rt, { ...newJob({ id: 'review-31', kind: 'review', pr: 31, branch: 't/acme-7-x', tickets: ['ACME-7'], head: 'abc' }, new Date(T('09:00'))), state: 'finished', outcome: 'ok', verdict: 'merge', ended: T('09:20') });
  assert.match(m.cli('autopilot', '--now', T('10:00')).out, /catchup 31/);
  m.cli('tick', '--now', T('10:01'));
  m.finish('catchup-31', { result: "You've hit your 5-hour limit", is_error: true });
  m.cli('tick', '--now', T('10:10'));
  const orig = readJobs(m.rt).find((j) => j.id === 'catchup-31');
  assert.equal(orig.state, 'superseded');
  assert.equal(orig.outcome, 'limit');
  // the resume runs and finishes; the branch moved on and still conflicts with new work
  m.cli('tick', '--now', T('11:15'));
  m.gitResults['ls-remote'] = { status: 0, stdout: 'dddddddddddddddddddddddddddddddddddddddd\trefs/heads/t/acme-7-x\n', stderr: '' }; // the head it left
  m.finish('catchup-31-r1', { result: 'merged dev in\nPushed: dddddddddddddddddddddddddddddddddddddddd', is_error: false });
  m.cli('tick', '--now', T('11:30'));
  m.state.prs = [{ ...ghPr, headRefOid: 'dddddddddddddddddddddddddddddddddddddddd' }];
  assert.match(m.cli('autopilot', '--now', T('12:00')).out, /catchup 31/);
  const all = readJobs(m.rt).filter((j) => j.id !== 'catchup-31-2');
  assert.equal(isIdle(all, 0), true);
});

// ---- 6. a usage-limit resume may use another account and waits for the reset time ----

test('A2/6: a RESUMING job after a usage limit is not pinned to the limited account', () => {
  const m = fakeMachine({ timezone: 'Europe/Amsterdam' });
  queueBuild(m);
  m.cli('tick', '--now', T('10:00'));
  m.finish('build-acme-7', { result: "You've hit your 5-hour limit · resets 3pm", is_error: true });
  m.cli('tick', '--now', T('10:01'));
  const resume = readJobs(m.rt).find((j) => j.resume_of === 'build-acme-7');
  assert.equal(resume.account, null);
  assert.equal(resume.park_until, '2026-11-24T14:00:00.000Z'); // 3pm in Amsterdam
  assert.equal(JSON.parse(fs.readFileSync(path.join(m.rt, 'accounts.json'), 'utf8')).unhealthy.main.until, '2026-11-24T14:00:00.000Z');
  assert.match(m.cli('tick', '--now', T('11:05')).out, /nothing launched/);
  // the owner releases it early: it runs on the other account while main is still limited
  m.cli('unpark', resume.id, '--now', T('11:06'));
  assert.match(m.cli('tick', '--now', T('11:07')).out, /^launched/);
  assert.equal(m.spawned.at(-1).o.env.CLAUDE_CONFIG_DIR, path.join(m.dir, 'acct-spare'));
});

test('6: an account pinned at queue time stays pinned on the resume', () => {
  const m = fakeMachine();
  queueBuild(m, ['--account', 'main']);
  m.cli('tick', '--now', T('10:00'));
  m.finish('build-acme-7', { result: "You've hit your 5-hour limit", is_error: true });
  m.cli('tick', '--now', T('10:01'));
  const resume = readJobs(m.rt).find((j) => j.resume_of === 'build-acme-7');
  assert.equal(resume.account, 'main');
  assert.equal(resume.pinned_account, 'main');
  assert.equal(resume.park_until, '2026-11-24T11:01:00.000Z'); // no reset time: one hour
});

test('6: resetDate reads the reset time in the project time zone, tomorrow when already past', () => {
  const tz = 'Europe/Amsterdam';
  assert.equal(resetDate('3pm', new Date(T('10:00')), tz).toISOString(), '2026-11-24T14:00:00.000Z');
  assert.equal(resetDate('15:40', new Date(T('10:00')), tz).toISOString(), '2026-11-24T14:40:00.000Z');
  assert.equal(resetDate('9am', new Date(T('10:00')), tz).toISOString(), '2026-11-25T08:00:00.000Z');
  assert.equal(resetDate('12am', new Date(T('10:00')), tz).toISOString(), '2026-11-24T23:00:00.000Z');
  assert.equal(resetDate('2026-11-24T15:40Z', new Date(T('10:00')), tz).toISOString(), '2026-11-24T15:40:00.000Z');
  assert.equal(resetDate('soon', new Date(T('10:00')), tz), null);
  assert.equal(resetDate(null, new Date(T('10:00')), tz), null);
});

// ---- notes ----

test('disk: df -Pk is used, a wrapped line still parses, and an unknown value stops launches', () => {
  const wrapped = 'Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/mapper/ubuntu--vg-ubuntu--lv\n               102626232 51234567  46129344  53% /\n';
  assert.ok(Math.abs(cap.parseDfFreeGb(wrapped) - 46129344 / 1048576) < 1e-9);
  assert.equal(cap.parseDfFreeGb('garbage'), null);
  const g = cap.gate(null, { availablePages: 900000, load5: 1, diskFreeGb: null }, DEFAULTS.capacity);
  assert.equal(g.ok, false);
  assert.match(g.reasons.join(), /disk free unknown/);
  const m = fakeMachine();
  m.cli('sample');
  assert.ok(m.calls.includes(`df -Pk ${m.rt}`));
  m.state.df = 'nonsense';
  assert.match(m.cli('sample').out, /disk free unknown/);
});

test('macOS memory: free + inactive + speculative pages are available', () => {
  const s = cap.parseVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 3900.\nPages active: 110989.\nPages inactive: 100552.\nPages speculative: 9930.\nPages occupied by compressor: 279658.\nSwapins: 1.\nSwapouts: 2.\n');
  assert.equal(s.availablePages, 3900 + 100552 + 9930);
  assert.equal(cap.gate(null, { ...s, load5: 1, diskFreeGb: 100 }, DEFAULTS.capacity).ok, true);
  const tight = cap.gate(null, { ...s, availablePages: 20000, load5: 1, diskFreeGb: 100 }, DEFAULTS.capacity);
  assert.match(tight.reasons.join(), /available pages 20000 under/);
});

test('no merge while any job on the branch is queued or parked', () => {
  const review = job('review-31', 'review', { verdict: 'merge', head: 'abc' });
  for (const state of ['queued', 'parked', 'running']) {
    const jobs = [review, job('build-x', 'build', { pr: null, state, outcome: null, ended: null })];
    assert.deepEqual(run([pr()], jobs), [], state);
  }
});

test('catch-up: at most two per PR head, then one alert', () => {
  const jobs = [job('review-31', 'review', { verdict: 'merge', head: 'abc' })];
  assert.deepEqual(types(run([pr()], jobs, { branchInfo: overlap })), ['catchup']);
  assert.equal(run([pr()], jobs, { branchInfo: overlap })[0].head, 'abc');
  jobs.push(job('catchup-31', 'catchup', { head: 'abc', created: T('10:30'), ended: T('10:40') }));
  jobs.push(job('catchup-31-r1', 'catchup', { head: 'abc', resume_of: 'catchup-31', created: T('10:40'), ended: T('10:50') }));
  assert.deepEqual(types(run([pr()], jobs, { branchInfo: overlap })), ['catchup']); // a resume is the same round
  jobs.push(job('catchup-31-2', 'catchup', { head: 'abc', left_head: 'def', created: T('11:00'), ended: T('11:10') }));
  const a = run([pr()], jobs, { branchInfo: overlap });
  assert.deepEqual(types(a), ['alert']);
  assert.deepEqual(run([pr()], jobs, { branchInfo: overlap, alerted: new Set([a[0].key]) }), []);
  assert.deepEqual(types(run([pr({ head: 'def' })], jobs, { branchInfo: overlap })), ['catchup']);
});

// ---- unchanged behaviour kept as regression tests ----

test('A7 quiet hours across midnight in Europe/Amsterdam', () => {
  const at = (iso) => inQuietHours(new Date(iso), '22:30-07:00', 'Europe/Amsterdam');
  assert.equal(at('2026-11-24T21:29:00Z'), false);
  assert.equal(at('2026-11-24T21:30:00Z'), true);
  assert.equal(at('2026-11-24T23:00:00Z'), true);
  assert.equal(at('2026-11-25T05:59:00Z'), true);
  assert.equal(at('2026-11-25T06:00:00Z'), false);
  assert.equal(at('2026-07-01T04:59:00Z'), true);
  assert.equal(at('2026-07-01T05:00:00Z'), false);
});

test('A8 capacity parsers on the real output of this machine', { skip: process.platform !== 'darwin' && process.platform !== 'linux' }, () => {
  const runCmd = (c, a) => { const r = spawnSync(c, a, { encoding: 'utf8' }); assert.equal(r.status, 0, `${c} failed`); return r.stdout; };
  const s = cap.sample({ run: runCmd, readFile: (f) => fs.readFileSync(f, 'utf8'), platform: process.platform, diskPath: os.tmpdir(), now: new Date() });
  for (const k of ['availablePages', 'load5', 'diskFreeGb']) assert.ok(Number.isFinite(s[k]), k);
});
