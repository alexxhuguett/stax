// Fourth verification round: a pause on a paused run keeps the tickets the owner resumed
// alone; the emergency stop works with broken settings; unknown-cost alerts only for jobs
// that reported; the Pushed line in the forms a model writes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeMachine, BRIEF } from './fake-machine.mjs';
import { readJobs, writeJob, newJob } from '../../scripts/lib/runtime/jobs.mjs';
import { main as runtimeMain, pushedLine } from '../../scripts/runtime.mjs';
import { run as jobctl } from '../../skills/stop/scripts/jobctl.mjs';

const T = (m) => `2026-11-24T${m}:00.000Z`;
const SHA = '0123456789abcdef0123456789abcdef01234567';

function twoJobs(m) {
  for (const n of [7, 8]) {
    const b = path.join(m.dir, `b${n}.md`);
    fs.writeFileSync(b, BRIEF.replaceAll('ACME-7', `ACME-${n}`).replaceAll('acme-7', `acme-${n}`));
    m.cli('queue', '--kind', 'build', '--id', `build-acme-${n}`, '--brief', b, '--ticket', `ACME-${n}`);
    m.cli('tick');
  }
}

test('pause on a paused run changes nothing: the ticket resumed alone stays released', () => {
  const m = fakeMachine();
  twoJobs(m);
  m.cli('stop');
  m.cli('resume', '--ticket', 'ACME-7');
  assert.match(m.cli('pause').out, /already paused/);
  assert.equal(fs.readFileSync(path.join(m.rt, 'released.txt'), 'utf8').trim(), 'ACME-7');
  assert.equal(readJobs(m.rt).find((j) => j.resume_of === 'build-acme-7').hold, false);
  // From unpaused, a pause clears the releases as before.
  m.cli('unpause');
  m.cli('pause');
  assert.ok(!fs.existsSync(path.join(m.rt, 'released.txt')));
  assert.ok(readJobs(m.rt).every((j) => j.hold !== false));
});

function broken(m) {
  fs.appendFileSync(m.config, 'budgets:\n  per_ticket_usd: 1.5x\n');
}

test('stop, stop --ticket and kill work with broken settings: a warning, then the kill', () => {
  for (const argv of [['stop'], ['stop', '--ticket', 'ACME-7'], ['kill', 'build-acme-7']]) {
    const m = fakeMachine();
    twoJobs(m);
    broken(m);
    const warnings = [];
    m.deps.warn = (t) => warnings.push(t);
    assert.throws(() => m.cli('status'), /per_ticket_usd|line/, 'other commands still refuse broken settings');
    const r = m.cli(...argv);
    assert.equal(r.code, 0, argv.join(' '));
    assert.ok(warnings.some((w) => /settings/.test(w)), `${argv.join(' ')} warns`);
    assert.ok(m.killed.length >= 1, `${argv.join(' ')} killed`);
    assert.notEqual(readJobs(m.rt).find((j) => j.id === 'build-acme-7').state, 'running');
  }
});

test('jobctl stop-all works with broken settings', async () => {
  const m = fakeMachine();
  twoJobs(m);
  broken(m);
  m.deps.warn = () => {};
  const r = await jobctl(['stop-all', '--runtime-dir', m.rt, '--config', m.config], { runtime: m.deps });
  assert.deepEqual(r.stopped.map((j) => j.id).sort(), ['build-acme-7', 'build-acme-8']);
});

test('unknown-cost alerts only for jobs that ended with a report', () => {
  const m = fakeMachine();
  fs.appendFileSync(m.config, 'budgets:\n  per_day_usd: 50\n');
  fs.mkdirSync(path.join(m.rt, 'jobs'), { recursive: true });
  const ended = (id, state, outcome) => writeJob(m.rt, { ...newJob({ id, kind: 'build', tickets: ['ACME-9'] }, new Date(T('09:00'))), state, outcome, started: T('09:00'), ended: T('09:30'), cost_usd: null });
  ended('build-stopped', 'stopped', null);
  ended('build-killed', 'cancelled', null);
  ended('build-dead', 'dead', 'empty');
  ended('build-ok', 'finished', 'ok');
  ended('build-err', 'failed', 'error');
  m.cli('tick', '--now', T('10:00'));
  const lines = fs.readFileSync(path.join(m.rt, 'alerts.jsonl'), 'utf8').split('\n').filter((l) => /cost is unknown/.test(l));
  assert.deepEqual(lines.map((l) => /"text":"([a-z-]+):/.exec(l)[1]).sort(), ['build-err', 'build-ok']);
});

test('Pushed line: backticks, bold, any case and a trailing period; never a short SHA or text after', () => {
  for (const ok of [`Pushed: \`${SHA}\``, `**Pushed:** ${SHA}`, `Pushed: **${SHA}**`, `pushed: ${SHA.toUpperCase()}.`, `PUSHED: \`${SHA}\`.`]) {
    assert.equal(pushedLine(`done\n${ok}`), SHA, ok);
  }
  assert.equal(pushedLine('done\n**Pushed:** none.'), 'none');
  assert.equal(pushedLine('done\nPushed: `0123456`'), null);
  assert.equal(pushedLine(`Pushed: ${SHA}\nthanks`), null);
  assert.equal(pushedLine(`Pushed: ${SHA} and more`), null);
});
