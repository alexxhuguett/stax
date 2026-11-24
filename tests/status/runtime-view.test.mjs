// The runtime side of /ax:status (skills/status/scripts/runtime-view.mjs): the owner's five
// words, marks and "where" line from a ticket and its runtime jobs, finished rows dropping
// after 30 minutes, and the views built from every ticket and job so nothing falls off.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseJobsJson, readRuntime, ownerStatus, rowLine, recentlyEnded, showDoneRow, otherJobs, runtimeIdle, jobPhrase, FINISHED_KEEP_MS,
} from '../../skills/status/scripts/runtime-view.mjs';
import { spawnSync } from 'node:child_process';
import { show, where } from '../../skills/status/scripts/status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TP = path.resolve(HERE, '..', '..', 'scripts', 'tickets-plain.mjs');
const NOW = Date.UTC(2026, 10, 10, 12, 0); // 2026-11-10T12:00Z
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ax-status-rt-'));

const T = (id, state, extra = {}) => ({ id, title: `T ${id}`, state, pr: null, milestones: [], blocked_reason: null, ...extra });
const J = (id, kind, state, extra = {}) => ({ id, kind, state, grade: state === 'running' ? 'working' : state, tickets: ['A-1'], pr: null, ...extra });
const st = (t, jobs, live = null) => ownerStatus(t, jobs, { now: NOW, live, ticketWhere: 'ready' });

// ---------------------------------------------------------------------------
// Words, marks and where

test('a queued build is Not started, so queued work never reads as being built', () => {
  const s = st(T('A-1', 'approved'), [J('build-a-1', 'build', 'queued')]);
  assert.equal(s.word, 'Not started');
  assert.equal(s.where, 'build job build-a-1 queued');
});

test('a live build job is In progress; a stalled one gets the mark; a dead one is stopped', () => {
  const t = T('A-1', 'in progress');
  const working = st(t, [J('build-a-1', 'build', 'running', { started: iso(20) })]);
  assert.deepEqual([working.word, working.marks, working.where], ['In progress', [], 'build job build-a-1 working, started 20 min ago']);
  const stalled = st(t, [J('build-a-1', 'build', 'running', { grade: 'stalled', started: iso(90) })]);
  assert.deepEqual(stalled.marks, ['stalled']);
  assert.equal(rowLine(t, stalled), '- A-1 T A-1: In progress, stalled. Build job build-a-1 stalled (no activity for 45 min or more), started 1 h 30 min ago; check it or stop it.');
  const dead = st(t, [J('build-a-1', 'build', 'running', { grade: 'stopped' })]);
  assert.deepEqual([dead.word, dead.marks], ['In progress', ['stopped']]);
  assert.match(dead.where, /ended without a report; the runner requeues it/);
});

test('In review: a review that started, or a fix round; a queued review is still Built', () => {
  const t = T('A-1', 'in progress', { pr: 'https://example.org/acme/app/pull/12' });
  assert.equal(st(t, [J('review-12', 'review', 'queued', { pr: 12 })]).word, 'Built');
  assert.equal(st(t, [J('review-12', 'review', 'running', { pr: 12 })]).word, 'In review');
  for (const kind of ['fix', 'catchup']) {
    const s = st(t, [J(`${kind}-12`, kind, 'queued', { pr: 12 })]);
    assert.equal(s.word, 'In review', kind);
    assert.match(s.where, /^PR #12, /);
  }
  // Stored verifying: Built until a verifier is launched, then In review.
  assert.equal(st(T('A-1', 'verifying'), []).word, 'Built');
  assert.equal(ownerStatus(T('A-1', 'verifying'), [], { now: NOW, verifierOpen: true }).word, 'In review');
  // In progress after a failed verdict is a fix round.
  assert.equal(st(T('A-1', 'in progress', { milestones: [{ line: '2026-11-10T10:00Z verdict: fail, round 1; bundle x (by coordinator)' }] }), []).word, 'In review');
});

test('blocked or paused shows the word of where the work is, with the mark', () => {
  const never = st(T('A-1', 'blocked', { blocked_reason: 'CSV or XLSX?' }), []);
  assert.deepEqual([never.word, never.marks], ['Not started', ['blocked']]);
  const paused = st(T('A-1', 'paused', { claimed_by: 't/A-1', milestones: [{ line: '2026-11-10T09:00Z built: abc1234' }] }), []);
  assert.deepEqual([paused.word, paused.marks], ['Built', ['paused']]);
});

test('a finished build with a PR and no review yet is Built, and the row names the PR', () => {
  const t = T('A-1', 'in progress', { pr: 'https://example.org/acme/app/pull/7' });
  const s = st(t, [J('build-a-1', 'build', 'finished', { outcome: 'ok', ended: iso(5) })]);
  assert.equal(s.word, 'Built');
  assert.equal(rowLine(t, s), '- A-1 T A-1: Built. PR #7, not reviewed yet.');
  // A build that ended with an error is not built: its result does not count.
  assert.equal(st(T('A-1', 'approved'), [J('build-a-1', 'build', 'failed', { outcome: 'network' })]).word, 'Not started');
});

test('merged and taste pending are Done; taste pending, blocked and dropped are marks', () => {
  assert.deepEqual([st(T('A-1', 'merged'), []).word, st(T('A-1', 'merged'), []).marks], ['Done', []]);
  const taste = st(T('A-1', 'taste pending'), []);
  assert.deepEqual([taste.word, taste.marks, taste.where], ['Done', ['taste pending'], 'on the integration branch, waits for your taste review']);
  const blocked = st(T('A-1', 'blocked', { blocked_reason: 'CSV or XLSX?' }), [J('prototype-a-1-a', 'prototype', 'running')]);
  assert.deepEqual(blocked.marks, ['blocked']);
  assert.equal(blocked.where, 'CSV or XLSX?; waits for your choice between prototypes (prototype-a-1-a running)');
  assert.deepEqual(st(T('A-1', 'dropped'), []).marks, ['dropped']);
});

test('a batch job shows the other tickets of the batch on each row', () => {
  const j = J('batch-a', 'batch', 'running', { tickets: ['A-1', 'A-2'], started: iso(3) });
  assert.equal(jobPhrase(j, NOW), 'batch job batch-a (batch of 2: A-1, A-2) working, started 3 min ago');
});

test('a parked job says until when, or that it waits for a login', () => {
  assert.equal(jobPhrase(J('build-a-1-r1', 'build', 'parked', { park_until: '2026-11-10T13:00:00.000Z', resume_of: 'build-a-1' }), NOW), 'build job build-a-1-r1 parked until 13:00Z, resumes build-a-1');
  assert.equal(jobPhrase(J('build-a-1-r1', 'build', 'parked'), NOW), 'build job build-a-1-r1 parked until its account is logged in again');
});

test('finished rows drop after 30 minutes', () => {
  assert.equal(FINISHED_KEEP_MS, 30 * 60000);
  assert.equal(recentlyEnded(J('x', 'build', 'finished', { ended: iso(29) }), NOW), true);
  assert.equal(recentlyEnded(J('x', 'build', 'finished', { ended: iso(31) }), NOW), false);
  assert.equal(recentlyEnded(J('x', 'build', 'cancelled'), NOW), false, 'no end time reads as old');
  const merged = (min) => T('A-1', 'merged', { milestones: [{ line: `- ${iso(min).slice(0, 16)}Z merged (by coordinator)` }] });
  assert.equal(showDoneRow(merged(10), [], NOW), true);
  assert.equal(showDoneRow(merged(40), [], NOW), false);
  assert.equal(showDoneRow(T('A-1', 'merged'), [], NOW), false);
});

test('jobs that name no known ticket are listed, so a new kind of work cannot fall off', () => {
  const jobs = [J('audit-x', 'audit', 'queued', { tickets: [] }), J('build-a-1', 'build', 'running'), J('research-y', 'research', 'finished', { tickets: [], ended: iso(50) })];
  assert.deepEqual(otherJobs(jobs, new Set(['A-1']), NOW).map((j) => j.id), ['audit-x']);
  assert.equal(runtimeIdle(jobs), false);
  assert.equal(runtimeIdle([J('a', 'build', 'finished')]), true);
});

test('runtime status output that is not {runtime_dir, paused, jobs} fails loudly', () => {
  const st = (jobs) => JSON.stringify({ runtime_dir: '/r', paused: false, jobs });
  assert.throws(() => parseJobsJson('not json'), /did not print JSON/);
  assert.throws(() => parseJobsJson('[]'), /without runtime_dir, paused and jobs/, 'the old bare list');
  assert.throws(() => parseJobsJson('{"runtime_dir":"/r","paused":false}'), /not a list of jobs/);
  assert.throws(() => parseJobsJson(st([{ id: 'x' }])), /lacks id, kind, state, grade or tickets/);
  assert.deepEqual(parseJobsJson(st([])), { runtime_dir: '/r', paused: false, jobs: [] });
});

// ---------------------------------------------------------------------------
// End to end: tickets through the plain-files script, jobs through a fake runtime status

function world() {
  const root = tmp();
  const dir = path.join(root, 'tickets');
  fs.mkdirSync(dir);
  const fm = (id, state, extra = '') => `---\nid: ${id}\ntitle: T ${id}\nstate: ${state}\nwave: 1\nparent: P-1\nowns: []\nblocked_by: []\nsize: S\nrisk: normal\ntaste: false\n${extra}---\n\n# ${id}: T ${id}\n\n## Goal\nA goal.\n\n## Done when\n1. A test passes.\n\n## Milestone log\n- 2026-11-09 approved\n`;
  fs.writeFileSync(path.join(dir, 'P-1.md'), '---\nid: P-1\ntitle: Parent\nstate: in progress\nwave: 0\nowns: []\nblocked_by: []\nsize: L\nrisk: normal\ntaste: false\n---\n\n# P-1: Parent\n\n## Goal\nA goal.\n\n## Children\nWave 1: C-1, C-2, C-3, C-4.\n\n## Done when\n1. All merged.\n\n## Milestone log\n- 2026-11-09 approved\n');
  fs.writeFileSync(path.join(dir, 'C-1.md'), fm('C-1', 'in progress'));
  fs.writeFileSync(path.join(dir, 'C-2.md'), fm('C-2', 'approved'));
  fs.writeFileSync(path.join(dir, 'C-3.md'), fm('C-3', 'in progress', 'pr: "https://example.org/acme/app/pull/12"\n'));
  fs.writeFileSync(path.join(dir, 'C-4.md'), fm('C-4', 'merged').replace('- 2026-11-09 approved\n', `- 2026-11-09 approved\n- ${iso(10).slice(0, 16)}Z merged (by coordinator)\n`));
  const runFolder = path.join(root, 'run');
  const rt = path.join(runFolder, 'runtime');
  fs.mkdirSync(path.join(rt, 'jobs'), { recursive: true });
  fs.mkdirSync(path.join(rt, 'lanes', 'test-cpu-1'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'lanes', 'test-cpu-1', 'owner.json'), JSON.stringify({ job: 'build-c-1', pid: 1, purpose: 'unit tests', started: iso(4), renewed: iso(2) }));
  fs.writeFileSync(path.join(rt, 'accounts.json'), JSON.stringify({ reserved: ['b'], unhealthy: { c: { reason: 'limit', since: iso(30), until: iso(-30) } } }));
  const rows = [
    { id: 'build-c-1', kind: 'build', tickets: ['C-1'], pr: null, state: 'running', grade: 'working', outcome: null, account: 'a', cost_usd: null },
    { id: 'build-c-2', kind: 'build', tickets: ['C-2'], pr: null, state: 'queued', grade: 'queued', outcome: null, account: null, cost_usd: null },
    { id: 'build-c-3', kind: 'build', tickets: ['C-3'], pr: 12, state: 'finished', grade: 'finished', outcome: 'ok', account: 'a', cost_usd: 2.5 },
    { id: 'audit-weekly', kind: 'audit', tickets: [], pr: null, state: 'queued', grade: 'queued', outcome: null, account: null, cost_usd: null },
  ];
  const rec = { 'build-c-1': { started: iso(20) }, 'build-c-3': { started: iso(60), ended: iso(5) } };
  for (const r of rows) fs.writeFileSync(path.join(rt, 'jobs', `${r.id}.json`), JSON.stringify({ ...r, created: iso(70), ...(rec[r.id] ?? {}) }));
  const jobsFile = path.join(root, 'status.json');
  const writeStatus = (jobs, paused = false) => fs.writeFileSync(jobsFile, JSON.stringify({ runtime_dir: rt, paused, jobs }));
  writeStatus(rows);
  const where = { main: root, run_folder: runFolder, runtime: { accounts: ['a', 'b', 'c'], reserved: [] }, budgets: { per_ticket_usd: null, per_ticket_tokens: null } };
  const opts = { where, now: NOW, tickets: dir, findReady: `node '${TP}' find-ready --json --dir '${dir}'`, jobs: `cat '${jobsFile}'` };
  return { root, rt, opts, jobsFile, rows, writeStatus };
}

test('overview with the runtime: rows by word, the job that does it, other jobs, done rows for 30 min', async () => {
  const { opts } = world();
  const out = await show('', opts);
  assert.ok(out.startsWith('Status at 12:00Z\nP-1 Parent: 1 of 4 done, 1 in progress, 0 in review, 1 built, 1 not started.'), out);
  assert.ok(out.includes('In progress (1)\n- C-1 T C-1: In progress. Build job build-c-1 working, started 20 min ago.'));
  assert.ok(out.includes('Built (1)\n- C-3 T C-3: Built. PR #12, not reviewed yet.'));
  assert.ok(out.includes('Done in the last 30 min\n- C-4 T C-4: Done. Merged.'));
  assert.ok(out.includes('Other jobs (1)\n- Audit job audit-weekly queued.'));
  assert.ok(!out.includes('Idle'));
  // C-1's job is alive, so its missing claim and heartbeat are no alarm; C-3 has no live job.
  assert.ok(!out.includes('- C-1 T C-1: in progress with no claim'));
  assert.ok(out.includes('- C-3 T C-3: in progress with no claim'));
});

test('roll-up with the runtime: a queued build is Not started and says so', async () => {
  const { opts } = world();
  const out = await show('P-1', opts);
  assert.ok(out.includes('Not started (1)\n- C-2 T C-2: Not started. Build job build-c-2 queued.'), out);
});

test('agents with the runtime: jobs, queue, accounts, capacity, lanes, pause', async () => {
  const { opts, rows, writeStatus } = world();
  writeStatus(rows, true); // the runtime reports the pause
  const out = await show('agents', { ...opts, sample: "printf 'stop: free pages 100 under 23000\\n'; exit 1" });
  assert.ok(out.includes('Runtime: 1 job running (1 build), 2 queued. Launches paused (/ax:resume allows them again).'), out);
  assert.ok(out.includes('Jobs\n- Build job build-c-1 working, started 20 min ago for C-1, on a.'));
  assert.ok(out.includes('Queue (launch order)\n- Audit job audit-weekly queued.\n- Build job build-c-2 queued for C-2.'));
  assert.ok(out.includes('Ended in the last 30 min\n- PR #12, build job build-c-3 finished (ok) 5 min ago for C-3, on a, $2.50.'));
  assert.ok(out.includes('Accounts\n- a: healthy, 1 job running.\n- b: reserved by the owner; the runtime never uses it.\n- c: usage limit, until 12:30Z.'));
  assert.ok(out.includes('Capacity\n- stop: free pages 100 under 23000'));
  assert.ok(out.includes('Lanes\n- test-cpu-1: held by build-c-1 (unit tests), renewed 2 min ago.'));
  assert.ok(out.includes('From ticket heartbeats'));
});

test('idle is said plainly when nothing is queued or running', async () => {
  const { opts, writeStatus } = world();
  writeStatus([]);
  for (const id of ['C-1', 'C-3']) {
    const f = path.join(opts.tickets, `${id}.md`);
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('state: in progress', 'state: approved'));
  }
  const out = await show('', opts);
  assert.ok(out.includes('Idle: nothing is queued or running.'), out);
  const agents = await show('agents', opts);
  assert.ok(agents.includes('Idle: nothing is queued or running.'));
  assert.ok(agents.includes('Capacity\n- Not sampled.'));
});

test('a failing runtime status stops the view; it is never shown as nothing running', async () => {
  const { opts } = world();
  await assert.rejects(show('', { ...opts, jobs: "echo 'runtime: bad config' >&2; exit 2" }), /status: the runtime status failed: runtime: bad config/);
  await assert.rejects(show('', { ...opts, jobs: 'echo nope' }), /did not print JSON/);
});

test('reading the runtime writes nothing', async () => {
  const { opts, rt } = world();
  const snap = () => JSON.stringify(fs.readdirSync(rt, { recursive: true }).sort().map((f) => [f, fs.statSync(path.join(rt, f)).mtimeMs]));
  const before = snap();
  for (const a of ['', 'agents', 'P-1', 'C-1']) await show(a, opts);
  assert.equal(snap(), before);
  assert.deepEqual(readRuntime({ runtime_dir: path.join(rt, 'missing'), paused: false, jobs: [] }).jobs, []);
});

test('ticket view lists its runtime jobs', async () => {
  const { opts } = world();
  const out = await show('C-3', opts);
  assert.ok(out.startsWith('C-3 T C-3: Built. PR #12, not reviewed yet.\nStored state: in progress.'), out);
  assert.ok(out.includes('Runtime jobs (1)\n- PR #12, build job build-c-3 finished (ok) 5 min ago.'));
});

test('where: accounts come from the same layers as the runtime, the machine file last', () => {
  const root = tmp();
  const repo = path.join(root, 'app');
  fs.mkdirSync(path.join(repo, '.stax'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  const cfg = path.join(root, 'cfg');
  fs.mkdirSync(path.join(cfg, 'stax'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.stax', 'config.yml'), 'version: 1\nruntime:\n  accounts:\n    - name: project\n      config_dir: /p\n');
  fs.writeFileSync(path.join(cfg, 'stax', 'machine.yml'), 'version: 1\nruntime:\n  accounts:\n    - name: main\n      config_dir: /m\n  reserved:\n    - main\n');
  const w = where(repo, { CLAUDE_CONFIG_DIR: cfg });
  assert.deepEqual(w.runtime, { accounts: ['main'], reserved: ['main'] });
  assert.equal(Object.hasOwn(w, 'runtime_dir'), false, 'the runtime names its own folder in status --json');
  fs.writeFileSync(path.join(cfg, 'stax', 'machine.yml'), 'version: 1\nruntime:\n  max_jobs: 3\n');
  assert.throws(() => where(repo, { CLAUDE_CONFIG_DIR: cfg }), /machine\.yml: runtime\.max_jobs: not a machine setting/);
});

test('agents header counts running workers from the runtime jobs, not only ticket heartbeats', async () => {
  const { opts } = world();
  const out = await show('agents', opts);
  assert.match(out.split('\n')[0], /^Agents at 12:00Z: 1 worker running, 0 reviews running,/);
  assert.match(out.split('\n')[0], /, 1 in progress with no claim,/, 'C-1 has a live job; only C-3 is flagged');
});
