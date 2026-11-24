// Stop, resume, clean, kill and launch (decision 2026-11-24, "Pause, stop, resume and clean").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs } from '../../scripts/lib/runtime/jobs.mjs';
import { readEvents } from '../../scripts/lib/runtime/events.mjs';
import { worktreeCandidates } from '../../scripts/lib/runtime/cleanup.mjs';
import { decide } from '../../scripts/lib/runtime/autopilot.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;
const byId = (m, id) => readJobs(m.rt).find((j) => j.id === id);

/** Two running builds (ACME-7, ACME-8 with PR #41) and a queued review of ACME-8. */
function twoJobs() {
  const m = fakeMachine();
  const brief = (t) => { const f = path.join(m.dir, `${t}.md`); fs.writeFileSync(f, BRIEF.replaceAll('ACME-7', t).replaceAll('acme-7', t.toLowerCase())); return f; };
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief('ACME-7'), '--ticket', 'ACME-7', '--branch', 't/acme-7-x', '--worktree', path.join(m.dir, 'wt-7'));
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-8', '--brief', brief('ACME-8'), '--ticket', 'ACME-8', '--branch', 't/acme-8-x', '--worktree', path.join(m.dir, 'wt-8'), '--pr', '41');
  m.cli('tick', '--now', T('10:00'));
  m.cli('tick', '--now', T('10:01'));
  m.cli('queue', '--kind', 'review', '--id', 'review-acme-8', '--brief', brief('ACME-8'), '--ticket', 'ACME-8');
  m.pid = (id) => m.spawned.find((s) => s.args.includes(id)).pid;
  return m;
}

test('stop: pauses, kills every running agent\'s process group by its pid file, marks the jobs stopped', () => {
  const m = twoJobs();
  assert.equal(readJobs(m.rt).filter((j) => j.state === 'running').length, 2);
  const out = m.cli('stop', '--now', T('10:05')).out;
  assert.match(out, /stopped build-acme-7, build-acme-8/);
  assert.deepEqual(m.killedSignals.sort(), [[m.pid('build-acme-7'), 'SIGTERM'], [m.pid('build-acme-8'), 'SIGTERM']].sort());
  assert.ok(fs.existsSync(path.join(m.rt, 'pause')));
  assert.equal(byId(m, 'build-acme-7').state, 'stopped');
  assert.equal(byId(m, 'review-acme-8').state, 'queued'); // not running: kept, and held by the pause
  assert.ok(readEvents(m.rt).some((e) => e.type === 'decision' && /stopped/.test(e.text)));
  assert.match(m.cli('tick', '--now', T('10:06')).out, /paused/);
  assert.equal(readJobs(m.rt).filter((j) => j.state === 'stopped').length, 2); // the reaper leaves them alone
});

test('stop: TERM, then KILL after 10 s for a process that does not end', () => {
  const m = twoJobs();
  m.state.stubborn.add(m.pid('build-acme-7'));
  m.cli('stop', '--now', T('10:05'));
  assert.deepEqual(m.killedSignals.filter(([p]) => p === m.pid('build-acme-7')).map(([, s]) => s), ['SIGTERM', 'SIGKILL']);
  assert.equal(m.slept.reduce((a, b) => a + b, 0), 10000);
});

test('stop never signals a pid that is not the agent (pids are reused)', () => {
  const m = twoJobs();
  m.alive.delete(m.pid('build-acme-7')); // gone; the pid may belong to something else now
  m.cli('stop', '--now', T('10:05'));
  assert.ok(!m.killed.includes(m.pid('build-acme-7')));
});

test('resume: unpauses and turns each stopped job into a RESUMING job; the original is superseded', () => {
  const m = twoJobs();
  m.cli('stop', '--now', T('10:05'));
  assert.match(m.cli('resume', '--now', T('10:10')).out, /build-acme-7-r1/);
  assert.ok(!fs.existsSync(path.join(m.rt, 'pause')));
  assert.equal(byId(m, 'build-acme-7').state, 'superseded');
  const r = readJobs(m.rt).find((j) => j.resume_of === 'build-acme-7');
  assert.equal(r.state, 'queued');
  assert.equal(r.worktree, path.join(m.dir, 'wt-7'));
  assert.match(fs.readFileSync(path.join(m.rt, 'briefs', `${r.id}.md`), 'utf8'), /^RESUMING build-acme-7/);
});

test('resume --ticket: only that ticket runs again; everything else stays paused', () => {
  const m = twoJobs();
  m.cli('stop', '--now', T('10:05'));
  m.cli('resume', '--ticket', 'ACME-8', '--now', T('10:10'));
  assert.ok(fs.existsSync(path.join(m.rt, 'pause')));
  assert.equal(byId(m, 'build-acme-7').state, 'stopped');
  const r = readJobs(m.rt).find((j) => j.resume_of === 'build-acme-8');
  assert.equal(r.hold, false);
  assert.equal(byId(m, 'review-acme-8').hold, false); // the ticket's queued jobs are released too
  assert.match(m.cli('tick', '--now', T('10:11')).out, /launched review-acme-8/); // reviews rank first
  assert.match(m.cli('tick', '--now', T('10:12')).out, /launched build-acme-8-r1/);
  assert.match(m.cli('tick', '--now', T('10:13')).out, /paused/);
  // a stop holds everything again
  m.cli('stop', '--now', T('10:14'));
  assert.ok(readJobs(m.rt).every((j) => j.hold !== false));
});

test('launch <id> launches one queued job now, even while paused', () => {
  const m = twoJobs();
  m.cli('pause');
  assert.match(m.cli('launch', 'review-acme-8', '--now', T('10:05')).out, /launched review-acme-8/);
  assert.equal(byId(m, 'review-acme-8').state, 'running');
  assert.throws(() => m.cli('launch', 'build-acme-7'), /running/);
});

test('stop --ticket: kills and cancels only that ticket\'s jobs, lists what to clean up, does not pause', () => {
  const m = twoJobs();
  const rep = JSON.parse(m.cli('stop', '--ticket', 'ACME-8', '--now', T('10:05')).out);
  assert.deepEqual(rep.cancelled.sort(), ['build-acme-8', 'review-acme-8']);
  assert.deepEqual(rep.worktrees, [path.join(m.dir, 'wt-8')]);
  assert.deepEqual(rep.branches, ['t/acme-8-x']);
  assert.deepEqual(rep.prs, [41]);
  assert.deepEqual(m.killed, [m.pid('build-acme-8')]);
  assert.ok(!fs.existsSync(path.join(m.rt, 'pause')));
  assert.equal(byId(m, 'build-acme-7').state, 'running');
  assert.equal(byId(m, 'build-acme-8').state, 'cancelled');
  assert.equal(byId(m, 'review-acme-8').state, 'cancelled');
});

test('kill <id>: one running job\'s process group, state cancelled; anything else is refused', () => {
  const m = twoJobs();
  assert.match(m.cli('kill', 'build-acme-7', '--now', T('10:05')).out, /killed build-acme-7/);
  assert.deepEqual(m.killed, [m.pid('build-acme-7')]);
  assert.equal(byId(m, 'build-acme-7').state, 'cancelled');
  assert.equal(byId(m, 'build-acme-8').state, 'running');
  assert.throws(() => m.cli('kill', 'review-acme-8'), /queued/);
});

test('clean: cancels queued, parked and stopped jobs, lists dirty worktrees, removes nothing', () => {
  const m = twoJobs();
  m.cli('stop', '--now', T('10:05'));
  fs.mkdirSync(path.join(m.dir, 'wt-7'));
  m.gitResults['status --porcelain'] = { status: 0, stdout: ' M a.go\n?? new.go\n', stderr: '' };
  const rep = JSON.parse(m.cli('clean', '--now', T('10:10')).out);
  assert.deepEqual(rep.cancelled.sort(), ['build-acme-7', 'build-acme-8', 'review-acme-8']);
  assert.deepEqual(rep.dirty, [{ job: 'build-acme-7', worktree: path.join(m.dir, 'wt-7') }]);
  assert.ok(fs.existsSync(path.join(m.dir, 'wt-7')));
  assert.ok(readJobs(m.rt).every((j) => j.state === 'cancelled'));
});

test('stopped jobs pin their worktree (resume continues there) and are not active for the autopilot', () => {
  const stopped = { id: 'build-a', kind: 'build', pr: 31, branch: 't/a', worktree: '/w/a', state: 'stopped', outcome: null, created: T('10:00'), ended: T('10:05'), verdict: null, resume_of: null, head: null };
  const { remove } = worktreeCandidates([{ path: '/w/a', branch: 't/a', protected: false }], [stopped], () => ({ prState: 'MERGED', headInDev: true, dirty: false, unpushed: false, inUse: false }));
  assert.equal(remove.length, 0);
  const pr = { number: 31, title: 'ACME-7', branch: 't/a', isDraft: false, author: 'builder', mergeable: 'MERGEABLE', ci: 'green', head: 'abc', tickets: ['ACME-7'] };
  const acts = decide({ prs: [pr], jobs: [stopped], devCi: 'green', branchInfo: () => ({ containsDev: true }), identity: 'builder', riskyPaths: [], alerted: new Set() });
  assert.deepEqual(acts.map((a) => a.type), ['review']);
});
