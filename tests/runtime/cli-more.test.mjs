// CLI additions for the coordinator and the build's plan (runtime.md, "CLI"), and the owner's
// status words (tickets.md, "What the owner sees").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readEvents } from '../../scripts/lib/runtime/events.mjs';
import { statusWord, marks } from '../../scripts/lib/runtime/liveness.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;

function oneJob() {
  const m = fakeMachine();
  const brief = path.join(m.dir, 'b.md');
  fs.writeFileSync(brief, BRIEF);
  m.cli('queue', '--kind', 'build', '--id', 'build-acme-7', '--brief', brief, '--ticket', 'ACME-7', '--branch', 't/acme-7-x');
  return m;
}

test('event <type> <text> appends a coordinator event; unknown types are bad usage', () => {
  const m = fakeMachine();
  m.cli('event', 'decision', 'revert #31: it broke dev', '--now', T('10:00'));
  assert.deepEqual(readEvents(m.rt).at(-1), { t: T('10:00'), type: 'decision', text: 'revert #31: it broke dev', by: 'coordinator' });
  assert.throws(() => m.cli('event', 'gossip', 'x'), /unknown event type/);
  assert.throws(() => m.cli('event', 'decision'), /event <type> <text>/);
});

test('status names the runtime folder and shows pid, times, activity, resume and hold', () => {
  const m = oneJob();
  m.cli('tick', '--now', T('10:00'));
  assert.equal(m.cli('status', '--now', T('10:01')).out.split('\n')[0], `runtime: ${m.rt}`);
  const j = JSON.parse(m.cli('status', '--json', '--now', T('10:01')).out);
  assert.equal(j.runtime_dir, m.rt);
  const row = j.jobs[0];
  assert.equal(row.pid, m.spawned[0].pid);
  assert.equal(row.started, T('10:00'));
  for (const k of ['ended', 'last_activity', 'resume_of', 'park_until', 'hold']) assert.ok(Object.hasOwn(row, k), k);
});

test('result <id> prints a finished job\'s result; anything else is refused', () => {
  const m = oneJob();
  assert.throws(() => m.cli('result', 'build-acme-7'), /queued/);
  m.cli('tick', '--now', T('10:00'));
  m.finish('build-acme-7', { result: 'PR #31 opened\nall proven', is_error: false });
  m.cli('tick', '--now', T('10:30'));
  assert.equal(m.cli('result', 'build-acme-7').out, 'PR #31 opened\nall proven\n');
});

test('heartbeats: one line per ticket at launch and on every tick while the job runs', () => {
  const m = oneJob();
  m.cli('tick', '--now', T('10:00'));
  m.cli('tick', '--now', T('10:01'));
  const beats = () => fs.readFileSync(path.join(m.rt, 'heartbeats.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(beats(), [{ t: T('10:00'), ticket: 'ACME-7', job: 'build-acme-7' }, { t: T('10:01'), ticket: 'ACME-7', job: 'build-acme-7' }]);
  m.finish('build-acme-7', { result: 'done', is_error: false });
  m.cli('tick', '--now', T('10:02'));
  assert.equal(beats().length, 2); // ended: no more beats
});

test('status words follow tickets.md: blocked or paused show where the work is, with a mark', () => {
  assert.equal(statusWord({ state: 'approved' }), 'Not started');
  assert.equal(statusWord({ state: 'blocked' }), 'Not started');
  assert.deepEqual(marks({ state: 'blocked' }, null), ['blocked']);
  assert.equal(statusWord({ state: 'blocked', built: true }), 'Built');
  assert.equal(statusWord({ state: 'paused', building: true }), 'In progress');
  assert.deepEqual(marks({ state: 'paused' }, null), ['paused']);
  assert.equal(statusWord({ state: 'verifying' }), 'Built'); // no review started
  assert.equal(statusWord({ state: 'verifying', inReview: true }), 'In review');
  assert.equal(statusWord({ state: 'in progress', inReview: true }), 'In review'); // a fix round
  assert.equal(statusWord({ state: 'in progress' }), 'In progress');
  assert.equal(statusWord({ state: 'merged' }), 'Done');
  assert.deepEqual(marks({ state: 'in progress' }, 'stalled'), ['stalled']);
});
