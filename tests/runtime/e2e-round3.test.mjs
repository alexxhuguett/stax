// Third verification round: resumes count only real failures; a fix round or catch-up is
// credited only with the head it says it pushed; budgets warn on unknown costs and validate
// their values; a ticket resumed alone with only an open PR is released too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs, writeJob, newJob } from '../../scripts/lib/runtime/jobs.mjs';
import { pushedLine, budgetProblems } from '../../scripts/runtime.mjs';
import { fixBrief, catchupBrief } from '../../scripts/lib/runtime/templates.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;
const SHA = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'fedcba9876543210fedcba9876543210fedcba98';
const ghPr = { number: 31, title: 'ACME-7: x', body: '', headRefName: 't/acme-7-x', isDraft: false, author: { login: 'builder' }, mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], headRefOid: 'abc' };

function queued(m, id = 'build-acme-7') {
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', id, '--brief', b, '--ticket', 'ACME-7');
}

// ---- 1. only real failures count toward max_attempts ----
test('stops, usage limits and logins do not count toward max_attempts; one error after them resumes', () => {
  const m = fakeMachine();
  queued(m);
  m.cli('tick');
  for (let i = 0; i < 3; i++) {
    m.cli('stop');
    m.cli('resume');
    m.cli('tick');
  }
  for (let i = 0; i < 2; i++) {
    const r = readJobs(m.rt).find((j) => j.state === 'running');
    m.finish(r.id, { result: 'You have hit your limit · resets 11pm', is_error: true });
    m.cli('tick');
    for (const a of ['main', 'spare']) m.cli('account', 'clear', a);
    m.cli('tick');
  }
  const running = readJobs(m.rt).find((j) => j.state === 'running');
  m.finish(running.id, { result: 'API Error: 529 overloaded', is_error: true });
  m.cli('tick');
  const jobs = readJobs(m.rt);
  assert.ok(!jobs.some((j) => j.state === 'failed' && j.outcome === 'error' && !jobs.some((x) => x.resume_of === (j.resume_of ?? j.id) && x.created > j.created)), 'not given up');
  assert.ok(jobs.some((j) => ['queued', 'running'].includes(j.state)), 'a RESUMING job continues the work');
  assert.ok(!fs.existsSync(path.join(m.rt, 'alerts.jsonl')) || !/gave up/.test(fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8')));
});

// ---- 2. credited only with the head it says it pushed ----
test('the report line "Pushed: <sha>" is read from the last line only', () => {
  assert.equal(pushedLine(`fixed it\nPushed: ${SHA}`), SHA);
  assert.equal(pushedLine('fixed it\nPushed: none\n'), 'none');
  assert.equal(pushedLine(`Pushed: ${SHA}\nand then more`), null);
  assert.equal(pushedLine('Pushed: abc123'), null, 'a full SHA only');
});

function fixJob(report, remote, head = 'abc') {
  const m = fakeMachine({ gitResults: { 'ls-remote': { status: 0, stdout: `${remote}\trefs/heads/t/a\n`, stderr: '' } } });
  const b = path.join(m.dir, 'b.md');
  fs.writeFileSync(b, 'Fix round for ACME-7, PR #31 on branch t/a: fix the review findings, push, report in full at the end.');
  m.cli('queue', '--kind', 'fix', '--id', 'fix-31', '--brief', b, '--pr', '31', '--branch', 't/a', '--ticket', 'ACME-7');
  const rec = readJobs(m.rt)[0];
  writeJob(m.rt, { ...rec, head });
  m.cli('tick');
  m.finish('fix-31', { result: report, is_error: false });
  m.cli('tick');
  return readJobs(m.rt).find((j) => j.id === 'fix-31').left_head;
}

test('left_head is set only when the reported push is the branch head on origin', () => {
  assert.equal(fixJob(`fixed\nPushed: ${SHA}`, SHA), SHA);
  assert.equal(fixJob(`fixed\nPushed: ${SHA}`, OTHER), null, 'someone pushed after it: not its head');
  assert.equal(fixJob('fixed, pushed', SHA), null, 'no Pushed line: not credited');
  assert.equal(fixJob('nothing to fix\nPushed: none', SHA, SHA), SHA, 'pushed nothing and the head is still the reviewed one');
  assert.equal(fixJob('nothing to fix\nPushed: none', OTHER, SHA), null);
});

test('fix and catch-up briefs ask for the Pushed line', () => {
  const job = { id: 'fix-31', pr: 31, tickets: ['ACME-7'], branch: 't/a', worktree: '/w/a' };
  for (const b of [fixBrief(job, '/r/review.txt'), catchupBrief(job, 'dev')]) assert.match(b, /last line .*`Pushed: <full SHA[^`]*>`.*`Pushed: none`/s);
});

// ---- notes ----
test('budgets: an ended job with no known cost is warned about once; bad values are refused', () => {
  assert.deepEqual(budgetProblems({ per_day_usd: '2.5', per_ticket_usd: 3 }), []);
  assert.deepEqual(budgetProblems({ per_day_usd: 'lots' }), ['budgets.per_day_usd: expected a number above 0 (a decimal is quoted, "2.5"), or null']);
  assert.deepEqual(budgetProblems({ per_day_usd: 0 }), ['budgets.per_day_usd: expected a number above 0 (a decimal is quoted, "2.5"), or null']);
  const m = fakeMachine();
  fs.appendFileSync(m.config, 'budgets:\n  per_day_usd: "2.5"\n');
  fs.mkdirSync(path.join(m.rt, 'jobs'), { recursive: true });
  writeJob(m.rt, { ...newJob({ id: 'build-old', kind: 'build', tickets: ['ACME-9'] }, new Date(T('09:00'))), state: 'finished', outcome: 'ok', started: T('09:00'), ended: T('09:30'), cost_usd: null });
  queued(m);
  m.cli('tick', '--now', T('10:00'));
  m.cli('tick', '--now', T('10:01'));
  const lines = fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8').split('\n').filter((l) => /cost is unknown/.test(l));
  assert.equal(lines.length, 1);
  fs.appendFileSync(m.config, '');
  const bad = fakeMachine();
  fs.appendFileSync(bad.config, 'budgets:\n  per_day_usd: lots\n');
  assert.throws(() => bad.cli('tick'), /budgets\.per_day_usd/);
});

test('resume --ticket with only an open PR releases the ticket; the paused line names it; a new pause or a stop clears it', () => {
  const m = fakeMachine({ prs: [ghPr] });
  m.cli('pause');
  m.cli('resume', '--ticket', 'ACME-7');
  assert.equal(fs.readFileSync(path.join(m.rt, 'released.txt'), 'utf8').trim(), 'ACME-7');
  const out = m.cli('autopilot').out;
  assert.match(out, /^paused: alerts only, except released tickets ACME-7$/m);
  assert.match(out, /review 31/);
  m.cli('pause'); // already paused: nothing changes (round 4)
  assert.ok(fs.existsSync(path.join(m.rt, 'released.txt')));
  m.cli('unpause');
  m.cli('pause'); // a pause from unpaused clears the releases
  assert.ok(!fs.existsSync(path.join(m.rt, 'released.txt')));
  m.cli('resume', '--ticket', 'ACME-7');
  m.cli('stop');
  assert.ok(!fs.existsSync(path.join(m.rt, 'released.txt')));
});
