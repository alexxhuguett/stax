import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRuntime, runtimeSettings, DEFAULTS } from '../../scripts/lib/runtime/config.mjs';
import { classifyReport, reviewVerdict } from '../../scripts/lib/runtime/report.mjs';
import { briefProblems, resumingBrief } from '../../scripts/lib/runtime/brief.mjs';
import { newJob, pickNext, byPriority, freeId, writeJob, readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { parseVmStat, parseSwapUsage, parseLoadAvg, parseDfFreeGb, parseLinux, gate } from '../../scripts/lib/runtime/capacity.mjs';
import { isAgentCommand, grade, statusWord, marks, slept } from '../../scripts/lib/runtime/liveness.mjs';
import { inQuietHours, mayNotify, isIdle } from '../../scripts/lib/runtime/schedule.mjs';
import { worktreeCandidates, parseWorktreeList, staleOutputs } from '../../scripts/lib/runtime/cleanup.mjs';
import { acquire, renew, release, isStale } from '../../scripts/lib/runtime/lanes.mjs';
import { appendEvent, readEvents } from '../../scripts/lib/runtime/events.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stax-runtime-'));

// ---- config ----
test('runtime settings: defaults, overrides and unknown keys', () => {
  assert.deepEqual(validateRuntime(null), []);
  const s = runtimeSettings({ max_jobs: 6, capacity: { max_load5: 60 }, guard: { mode: 'quiet', quiet_hours: '00:00-09:00' } });
  assert.equal(s.max_jobs, 6);
  assert.equal(s.capacity.max_load5, 60);
  assert.equal(s.capacity.min_free_pages, DEFAULTS.capacity.min_free_pages);
  assert.deepEqual(validateRuntime({ max_job: 3 }), ['runtime.max_job: unknown key']);
  assert.match(validateRuntime({ guard: { quiet_hours: '9-17' } })[0], /HH:MM/);
  assert.match(validateRuntime({ full_local_check: 'sometimes' })[0], /idle, never or always/);
  assert.throws(() => runtimeSettings({ max_jobs: 0 }), /integer >= 1/);
});

// ---- report ----
test('a result counts only if the job ended normally', () => {
  assert.equal(classifyReport(null).outcome, 'empty');
  assert.equal(classifyReport('').outcome, 'empty');
  assert.equal(classifyReport('{"result":"merge\\nall good","is_error":false,"total_cost_usd":1.2,"num_turns":9}').outcome, 'ok');
  assert.equal(classifyReport('{"result":"API Error: 500 overloaded","is_error":false}').outcome, 'error');
  assert.equal(classifyReport('{"result":"Failed to authenticate: this login reached its time limit","is_error":true}').outcome, 'auth');
  const lim = classifyReport('{"result":"You\'ve hit your 5-hour limit · resets 3pm","is_error":true}');
  assert.equal(lim.outcome, 'limit');
  assert.equal(lim.resetsAt, '3pm');
  assert.equal(classifyReport('{"result":"getaddrinfo ENOTFOUND api.example.org","is_error":true}').outcome, 'network');
  assert.equal(classifyReport('{"result":"","is_error":false}').outcome, 'empty');
  assert.equal(classifyReport('{"result":"done","is_error":true}').outcome, 'error');
  assert.equal(classifyReport('not json').outcome, 'error');
  assert.equal(reviewVerdict('Fix first\n1. x'), 'fix');
  assert.equal(reviewVerdict('merge\nno blocking findings'), 'merge');
  assert.equal(reviewVerdict('I looked around'), null);
});

// ---- briefs ----
test('briefs are refused when empty, templated, or for another PR', () => {
  const job = { pr: 12, branch: 't/acme-12-x', tickets: ['ACME-12'] };
  const good = 'Work on ACME-12 in PR #12 on branch t/acme-12-x. Read the ticket, build, test, push. Report at the end.';
  assert.deepEqual(briefProblems(good, job), []);
  assert.match(briefProblems('', job)[0], /empty/);
  assert.match(briefProblems(good + ' {{TICKET}}', job)[0], /placeholder/);
  assert.match(briefProblems(good.replace('#12', '#13'), job).join(), /names PR #13/);
  assert.match(briefProblems(good.replace('ACME-12', 'ACME-99'), job).join(), /ticket ACME-12/);
  const out = good + ' Write the report into `audits/one/`.';
  assert.match(briefProblems(out, job, { exists: () => true }).join(), /existing folder/);
  const r = resumingBrief({ id: 'build-acme-12', worktree: '/w/acme-12', branch: 't/acme-12-x' }, '/rt/briefs/build-acme-12.md', 'network');
  assert.match(r, /^RESUMING build-acme-12/);
  assert.match(r, /do not redo committed work/);
});

// ---- jobs ----
const S = runtimeSettings({ max_jobs: 2, max_reviews: 1, profiles: { cpu: 1, memory: 1, light: 9 }, launch_gap_s: 0 });
const ok = { ok: true, reasons: [] };
const now = new Date('2026-11-24T12:00:00Z');
const j = (id, kind, extra = {}) => ({ ...newJob({ id, kind, pr: ['fix', 'catchup'].includes(kind) ? 1 : null, ...extra }, new Date(extra.at ?? '2026-11-24T10:00:00Z')), ...(extra.state ? { state: extra.state } : {}) });

test('priority: fix, catch-up, review, then builds, oldest first', () => {
  const list = [j('build-a', 'build', { at: '2026-11-24T09:00:00Z' }), j('review-1', 'review'), j('fix-1', 'fix'), j('catchup-1', 'catchup'), j('build-b', 'build')];
  assert.deepEqual(list.sort(byPriority).map((x) => x.id), ['fix-1', 'catchup-1', 'review-1', 'build-a', 'build-b']);
});

test('pickNext respects caps, profiles, branches, gate and gap', () => {
  const jobs = [j('build-a', 'build', { state: 'running' }), j('build-b', 'build'), j('build-c', 'build', { profile: 'memory' })];
  assert.equal(pickNext(jobs, S, { healthy: [], now, lastLaunch: null, gate: ok }).job.id, 'build-c');
  assert.equal(pickNext(jobs, S, { healthy: [], now, lastLaunch: null, gate: { ok: false, reasons: ['free pages low'] } }).why, 'capacity: free pages low');
  const gap = runtimeSettings({ launch_gap_s: 60 });
  assert.equal(pickNext(jobs, gap, { healthy: [], now, lastLaunch: new Date(now - 10000), gate: ok }).why, 'launch gap');
  const same = [j('build-x', 'build', { state: 'running', branch: 'b1', profile: 'light' }), j('fix-1', 'fix', { branch: 'b1', profile: 'light' })];
  assert.equal(pickNext(same, S, { healthy: [], now, lastLaunch: null, gate: ok }).job, null);
});

test('accounts: reserved and unhealthy accounts get nothing', () => {
  const s = runtimeSettings({ launch_gap_s: 0, accounts: [{ name: 'a', config_dir: '~/.a' }, { name: 'b', config_dir: '~/.b' }], reserved: ['a'] });
  const r = pickNext([j('build-a', 'build')], s, { healthy: ['a', 'b'], now, lastLaunch: null, gate: ok });
  assert.equal(r.account, 'b');
  assert.equal(pickNext([j('build-a', 'build')], s, { healthy: ['a'], now, lastLaunch: null, gate: ok }).why, 'no healthy account');
});

test('parked jobs come back after park_until', () => {
  const p = { ...j('build-p', 'build'), state: 'parked', park_until: '2026-11-24T11:00:00Z' };
  assert.equal(pickNext([p], S, { healthy: [], now, lastLaunch: null, gate: ok }).job.id, 'build-p');
  p.park_until = '2026-11-24T13:00:00Z';
  assert.equal(pickNext([p], S, { healthy: [], now, lastLaunch: null, gate: ok }).job, null);
});

test('job records: validation, storage and free ids', () => {
  assert.throws(() => newJob({ id: 'Bad Id', kind: 'build' }), /lowercase/);
  assert.throws(() => newJob({ id: 'fix-x', kind: 'fix' }), /needs its pr/);
  const rt = tmp();
  writeJob(rt, j('build-a', 'build'));
  assert.equal(readJobs(rt).length, 1);
  assert.equal(freeId(readJobs(rt), 'build-a'), 'build-a-2');
});

// ---- capacity ----
const VM = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               30000.
Pages inactive:                           40000.
Pages speculative:                         5000.
Pages occupied by compressor:            100000.
Swapins:                                   500.
Swapouts:                                 1000.
`;
test('capacity parsers', () => {
  const v = parseVmStat(VM);
  assert.equal(v.freePages, 30000);
  assert.equal(v.availablePages, 75000);
  assert.equal(v.pageSize, 16384);
  assert.equal(parseSwapUsage('total = 12288.00M  used = 11766.12M  free = 521.88M  (encrypted)'), 11766.12);
  assert.deepEqual(parseLoadAvg('{ 1.85 2.31 2.40 }'), [1.85, 2.31, 2.4]);
  assert.ok(Math.abs(parseDfFreeGb('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/x 482344960 377487360 57671680 87% /') - 55) < 0.1);
  assert.equal(parseLinux('MemAvailable: 409600 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n', 'pswpin 1\npswpout 2\n').availablePages, 102400);
  assert.throws(() => parseVmStat('nothing'), /Pages free/);
});

test('the gate reads current pressure; high swap alone is only a warning', () => {
  const L = DEFAULTS.capacity;
  const idle = { t: 0, ...parseVmStat(VM), load5: 2, diskFreeGb: 55, swapUsedMb: 12000 };
  const g = gate(null, idle, L);
  assert.equal(g.ok, true);
  assert.match(g.warnings[0], /warning only/);
  const prev = { ...idle, t: 0 };
  const swapping = { ...idle, t: 60000, swapouts: 1000 + 10000 };
  assert.match(gate(prev, swapping, L).reasons.join(), /swapping out/);
  assert.match(gate(null, { ...idle, availablePages: 1000 }, L).reasons.join(), /available pages/);
  assert.match(gate(null, { ...idle, diskFreeGb: 10 }, L).reasons.join(), /disk free/);
  assert.match(gate(null, { ...idle, load5: 39 }, L).reasons.join(), /load5/); // margin: 39 >= 40 * 0.85
  assert.match(gate(null, idle, L, { demo: true }).reasons.join(), /demo/);
});

// ---- liveness ----
test('liveness: only the agent counts as alive; grades and status words', () => {
  assert.equal(isAgentCommand('/usr/local/bin/claude -p --output-format json'), true);
  assert.equal(isAgentCommand('claude'), true);
  assert.equal(isAgentCommand('/bin/zsh -c something'), false);
  const run = { state: 'running', started: '2026-11-24T10:00:00Z' };
  const t0 = Date.parse('2026-11-24T10:00:00Z');
  assert.equal(grade(run, { alive: true, lastActivity: t0, now: t0 + 60000 }), 'working');
  assert.equal(grade(run, { alive: true, lastActivity: t0, now: t0 + 20 * 60000 }), 'quiet');
  assert.equal(grade(run, { alive: true, lastActivity: t0, now: t0 + 50 * 60000 }), 'stalled');
  assert.equal(grade(run, { alive: false, lastActivity: t0, now: t0 }), 'stopped');
  assert.equal(statusWord({ state: 'approved' }), 'Not started');
  assert.equal(statusWord({ state: 'in progress', building: true }), 'In progress');
  assert.equal(statusWord({ state: 'in progress', built: true }), 'Built');
  assert.equal(statusWord({ state: 'verifying', inReview: true }), 'In review');
  assert.equal(statusWord({ state: 'taste pending' }), 'Done');
  assert.deepEqual(marks({ state: 'taste pending' }, 'working'), ['taste pending']);
  assert.equal(slept(0, 30 * 60000, 20000), true);
  assert.equal(slept(0, 40000, 20000), false);
});

// ---- schedule ----
test('quiet hours wrap past midnight; notify mode always notifies', () => {
  const at = (h) => new Date(Date.UTC(2026, 10, 24, h, 30));
  assert.equal(inQuietHours(at(2), '00:00-09:00', 'UTC'), true);
  assert.equal(inQuietHours(at(10), '00:00-09:00', 'UTC'), false);
  assert.equal(inQuietHours(at(23), '22:00-07:00', 'UTC'), true);
  assert.equal(inQuietHours(at(6), '22:00-07:00', 'UTC'), true);
  assert.equal(inQuietHours(at(12), '22:00-07:00', 'UTC'), false);
  assert.equal(mayNotify({ mode: 'notify', quiet_hours: '00:00-09:00' }, at(2), 'UTC'), true);
  assert.equal(mayNotify({ mode: 'quiet', quiet_hours: '00:00-09:00' }, at(2), 'UTC'), false);
  assert.equal(isIdle([{ state: 'finished' }], 0), true);
  assert.equal(isIdle([{ state: 'queued' }], 0), false);
  assert.equal(isIdle([], 1), false);
});

// ---- cleanup ----
test('cleanup: merged worktrees go; live jobs, dirty, unpushed and open ones stay; old briefs do not pin', () => {
  const wts = [
    { path: '/w/main', branch: 'dev', protected: true },
    { path: '/w/a', branch: 't/a' },
    { path: '/w/b', branch: 't/b' },
    { path: '/w/c', branch: 't/c' },
    { path: '/w/d', branch: 't/d' },
    { path: '/w/e', branch: 't/e' },
  ];
  const jobs = [
    { id: 'build-b', state: 'running', worktree: '/w/b', branch: 't/b' },
    { id: 'build-a', state: 'finished', worktree: '/w/a', branch: 't/a' }, // finished: does not pin
    { id: 'build-e', state: 'dead', worktree: '/w/e', branch: 't/e' }, // dead: does not pin
  ];
  const facts = (wt) => ({ '/w/a': { prState: 'MERGED' }, '/w/c': { prState: 'OPEN' }, '/w/d': { prState: 'MERGED', dirty: true }, '/w/e': { prState: 'CLOSED' } })[wt.path] ?? { prState: null };
  const r = worktreeCandidates(wts, jobs, (wt) => ({ headInDev: false, dirty: false, unpushed: false, inUse: false, ...facts(wt) }));
  assert.deepEqual(r.remove.map((w) => w.path), ['/w/a', '/w/e']);
  assert.deepEqual(Object.fromEntries(r.keep.map((k) => [k.wt.path, k.why])), { '/w/main': 'protected', '/w/b': 'job build-b (running)', '/w/c': 'PR OPEN', '/w/d': 'uncommitted or untracked files' });
  const parsed = parseWorktreeList('worktree /w/main\nHEAD abc\nbranch refs/heads/dev\n\nworktree /w/x\nHEAD def\ndetached\n');
  assert.deepEqual(parsed.map((w) => [w.path, w.branch, w.detached]), [['/w/main', 'dev', false], ['/w/x', null, true]]);
  assert.deepEqual(staleOutputs([{ id: 'x', state: 'finished', ended: '2026-10-01T00:00:00Z' }, { id: 'y', state: 'finished', ended: '2026-11-23T00:00:00Z' }], 30, now).map((x) => x.id), ['x']);
});

// ---- lanes ----
test('lanes: one holder, owner-only release, stale when the owner is gone or the lease ran out', () => {
  const dir = path.join(tmp(), 'lane-1');
  const t = new Date('2026-11-24T10:00:00Z');
  assert.equal(acquire(dir, { job: 'a', pid: 111 }, t), true);
  assert.equal(acquire(dir, { job: 'b', pid: 222 }, t), false);
  assert.throws(() => release(dir, 'b'), /held by a/);
  assert.throws(() => renew(dir, 'b', t), /not held by b/);
  assert.equal(isStale(dir, { alive: () => true, leaseS: 600, now: t.getTime() + 60000 }), false);
  assert.equal(isStale(dir, { alive: () => false, leaseS: 600, now: t.getTime() + 60000 }), true);
  assert.equal(isStale(dir, { alive: () => true, leaseS: 600, now: t.getTime() + 700000 }), true);
  renew(dir, 'a', new Date(t.getTime() + 650000));
  assert.equal(isStale(dir, { alive: () => true, leaseS: 600, now: t.getTime() + 700000 }), false);
  // the owner is the job: a lane is stale once its job record is not running
  assert.equal(isStale(dir, { alive: () => true, jobState: () => 'running', leaseS: 600, now: t.getTime() + 660000 }), false);
  assert.equal(isStale(dir, { alive: () => true, jobState: () => 'finished', leaseS: 600, now: t.getTime() + 660000 }), true);
  assert.equal(isStale(dir, { alive: () => true, jobState: () => null, leaseS: 600, now: t.getTime() + 660000 }), false);
  release(dir, 'a');
  assert.equal(fs.existsSync(dir), false);
});

// ---- events ----
test('events are appended by the runtime and read back', () => {
  const rt = tmp();
  appendEvent(rt, 'merge', 'merged #3', { pr: 3 }, now);
  assert.deepEqual(readEvents(rt), [{ t: now.toISOString(), type: 'merge', text: 'merged #3', pr: 3 }]);
  assert.throws(() => appendEvent(rt, 'gossip', 'x'), /unknown event type/);
});
