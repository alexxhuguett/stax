// Tests for status.mjs. Run: node --test skills/status/scripts/status.test.mjs
// It sits next to the script because this skill's ticket owns only skills/status/; moving it
// to tests/status/ (so that scripts/check.mjs runs it) is a follow-up.
// Tickets are read through the real plain-files script (scripts/tickets-plain.mjs) from a
// temporary folder, so the `get` and `find ready` rows are exercised as the skill runs them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseScope, parseRunLog, dfyRule, decidedForYou, liveness, childrenIds, digestFiles, show, waitsFor, readBudget,
  NOT_RUNNING_MS, USAGE,
} from './status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'status.mjs');
const TP = path.resolve(HERE, '..', '..', '..', 'scripts', 'tickets-plain.mjs');
const NOW = Date.UTC(2026, 10, 10, 12, 0); // 2026-11-10T12:00Z
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ax-status-'));

// ---------------------------------------------------------------------------
// Fixture: a parent, seven children, a run log, a digest folder

function ticket(id, fm, { body = '', milestones = ['- 2026-11-09 approved'] } = {}) {
  const lines = ['---', `id: ${id}`];
  for (const [k, v] of Object.entries(fm)) {
    if (Array.isArray(v)) lines.push(v.length ? `${k}:\n${v.map((x) => `  - ${x}`).join('\n')}` : `${k}: []`);
    else lines.push(`${k}: ${v}`);
  }
  lines.push('---', '', `# ${id}: ${fm.title.replace(/^"|"$/g, '')}`, '', '## Goal', 'A goal.', '', body, '## Done when', '1. A test passes.', '', '## Milestone log', ...milestones, '');
  return lines.join('\n');
}

const child = (title, state, extra = {}) => ({
  title, state, wave: 1, parent: 'ACME-10', owns: [], blocked_by: [], size: 'M', risk: 'normal', taste: 'false', ...extra,
});
const claim = (hb) => ({ claimed_by: 't/x', claimed_at: '"2026-11-10T09:00Z"', heartbeat_at: `"${hb}"`, lease_until: '"2026-11-10T13:00Z"' });

function fixture() {
  const root = tmp();
  const dir = path.join(root, 'tickets');
  fs.mkdirSync(dir);
  const files = {
    'ACME-10': ticket('ACME-10', { title: 'Orders search', state: 'in progress', wave: 0, owns: [], blocked_by: [], size: 'L', risk: 'normal', taste: 'false' },
      { body: '## Children\nWave 1: ACME-11–ACME-13. Wave 2: ACME-14, ACME-15, ACME-16, ACME-17.\n' }),
    'ACME-11': ticket('ACME-11', child('Orders API search', 'merged'), {
      milestones: ['- 2026-11-09 approved', '- 2026-11-10T10:00Z verdict: pass, round 1; bundle evidence/ACME-11/b2c4e6f8a0b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9/ (by coordinator)'],
    }),
    'ACME-12': ticket('ACME-12', child('Search box', 'in progress', { ...claim('2026-11-10T11:55Z'), blocked_by: ['ACME-11'] })),
    'ACME-13': ticket('ACME-13', child('Export', 'in progress', claim('2026-11-10T11:45Z'))),
    'ACME-14': ticket('ACME-14', child('Filters', 'blocked', { wave: 2, blocked_reason: '"CSV or XLSX export?"' })),
    'ACME-15': ticket('ACME-15', child('Table flicker', 'proposed', { wave: 2 }), { milestones: ['- 2026-11-09 proposed'] }),
    'ACME-16': ticket('ACME-16', child('Paging', 'approved', { wave: 2, blocked_by: ['ACME-13'] })),
    'ACME-17': ticket('ACME-17', child('Sorting', 'approved', { wave: 2, blocked_by: ['ACME-11'] })),
  };
  for (const [id, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${id}.md`), text);
  const runFolder = path.join(root, 'run');
  fs.mkdirSync(runFolder);
  fs.writeFileSync(path.join(runFolder, 'run-log.md'), [
    '# Run log',
    '2026-11-10T08:30Z run-start ACME-10 /ax:build ACME-10',
    '2026-11-10T08:31Z started ACME-11 worker launched',
    '2026-11-10T09:30Z merged ACME-11 a71be04',
    '2026-11-10T09:31Z digest - docs/digests/2026-11-10.md',
    '2026-11-10T10:00Z decision ACME-14 decided-for-you: blocked; fail-open; follow-up -; done-when 2 lets an unquoted path through',
    '2026-11-10T10:05Z decision coordinator queue for free slots',
    '2026-11-10T10:10Z decision ACME-12 Decided for you: ACME-12 got another round',
    'not an event line',
    '2026-11-10T11:00Z verifying ACME-13 verifier launched',
    '2026-11-10T13:00Z signal - dated after now',
    '',
  ].join('\n'));
  const digests = path.join(root, 'digests');
  fs.mkdirSync(digests);
  fs.writeFileSync(path.join(digests, '2026-11-09.md'), '# Digest 2026-11-09\n');
  fs.writeFileSync(path.join(digests, '2026-11-10.md'), '# Digest 2026-11-10 (first)\n');
  fs.writeFileSync(path.join(digests, '2026-11-10-2.md'), '# Digest 2026-11-10 (second)\n\n## Needs you\nNothing.\n');
  const where = { main: root, run_folder: runFolder, digests, digests_setting: 'digests', docs_location: 'repo', budgets: { per_ticket_usd: 25, per_ticket_tokens: null } };
  const opts = {
    where, now: NOW,
    get: `node '${TP}' get {id} --json --dir '${dir}'`,
    findReady: `node '${TP}' find-ready --json --dir '${dir}'`,
  };
  return { root, dir, runFolder, digests, opts };
}

// ---------------------------------------------------------------------------
// Grammar (done-when 5: one valid and one invalid input)

test('valid input: each scope pattern is accepted', () => {
  assert.deepEqual(parseScope(''), { kind: 'overview' });
  assert.deepEqual(parseScope('  '), { kind: 'overview' });
  assert.deepEqual(parseScope('agents'), { kind: 'agents' });
  assert.deepEqual(parseScope('digest'), { kind: 'digest' });
  assert.deepEqual(parseScope('wave 2'), { kind: 'wave', wave: 2 });
  assert.deepEqual(parseScope('wave 0'), { kind: 'wave', wave: 0 });
  assert.deepEqual(parseScope('ACME-12'), { kind: 'id', id: 'ACME-12' });
  assert.deepEqual(parseScope('34'), { kind: 'id', id: '34' });
  const r = run('scope', 'wave 2');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '{"kind":"wave","wave":2}\n');
});

test('invalid input: anything else is refused with the usage', () => {
  for (const bad of ['wave', 'wave x', 'wave 02', 'wave  2', 'Wave 2', 'T1 T2', 'agents now', '--json', "a'b", 'ACME/12', 'é', 'x'.repeat(101), '9007199254740993'.replace(/^/, 'wave ')]) {
    assert.equal(parseScope(bad), null, bad);
  }
  const r = run('scope', 'T1 T2');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^status: "T1 T2" is not a scope; nothing was read\.\n/);
  assert.ok(r.stderr.includes(USAGE));
});

test('invalid input reads nothing: no adapter command runs', () => {
  const dir = tmp();
  const mark = path.join(dir, 'ran');
  const r = run('show', 'wave x', '--get', `touch '${mark}' {id}`, '--find-ready', `touch '${mark}'`, '--run-folder', dir);
  assert.equal(r.status, 2);
  assert.equal(fs.existsSync(mark), false);
  assert.match(r.stderr, /agents +running workers and verifiers/);
});

// ---------------------------------------------------------------------------
// Run log

test('run log: lines outside the format are reported by rule, never read', () => {
  const log = parseRunLog([
    '# comment',
    '2026-11-10T08:30Z started ACME-12 worker launched',
    '  continuation for ACME-12',
    'garbage',
    '2026-11-10 08:30 started ACME-12',
    '2026-11-10T08:31Z decision owner: something',
    '2026-11-10T08:32Z decision-needed - something',
    '2026-11-10T08:20Z built ACME-12 commit 3f2a9c1',
    '2026-11-10T13:00Z built ACME-12 later',
  ].join('\n'), NOW);
  assert.deepEqual(log.problems.map((p) => [p.n, p.key]), [[4, 'format'], [5, 'timestamp'], [6, 'ticket'], [7, 'unknown'], [8, 'order'], [9, 'future']]);
  assert.deepEqual(log.events.map((e) => e.n), [2, 7, 8, 9]);
  assert.deepEqual(log.events[0].cont, ['continuation for ACME-12']);
});

// ---------------------------------------------------------------------------
// Decided for you (done-when 6), against the examples in run-log.md and digest.md

test('decided for you: accepted lines render in the digest format', () => {
  const text = [
    '2026-11-10T14:20Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 fails on empty query only',
    '2026-11-10T15:05Z decision ACME-14 decided-for-you: merged-with-follow-up; fail-safe; follow-up ACME-17; done-when 1 rejects a blank query instead of ignoring it',
    '2026-11-10T15:30Z decision ACME-18 decided-for-you: blocked; fail-open; follow-up -; done-when 2 lets an unquoted path through',
    '2026-11-10T15:31Z decision ACME-19 decided-for-you: blocked; fail-open; follow-up ACME-20; done-when 3 over-redacts paths',
    '2026-11-10T15:40Z decision - the owner chose CSV for ACME-13',
  ].join('\n');
  assert.deepEqual(decidedForYou(text), [
    '- ACME-14: extra round granted. done-when 1 fails on empty query only.',
    '- ACME-14: merged with follow-up ACME-17 (fails safe). done-when 1 rejects a blank query instead of ignoring it.',
    '- ACME-18: blocked (fails open), see Needs you. done-when 2 lets an unquoted path through.',
    '- ACME-19: blocked (fails open), see Needs you. done-when 3 over-redacts paths. Follow-up ACME-20.',
  ]);
});

test('decided for you: near misses are reported as malformed with the first rule broken', () => {
  const ts = '2026-11-10T15:05Z decision ACME-14 ';
  assert.equal(dfyRule(`${ts}decided-for-you: merged; fail-safe; follow-up ACME-17; x`), 'does not match the decided-for-you pattern');
  assert.equal(dfyRule(`${ts}decided-for-you: merged-with-follow-up; fail-open; follow-up ACME-17; x`), 'merged-with-follow-up needs "fail-safe", not "fail-open"');
  assert.equal(dfyRule(`${ts}decided-for-you: merged-with-follow-up; fail-safe; follow-up -; x`), 'merged-with-follow-up needs a follow-up ticket id, not "-"');
  assert.equal(dfyRule(`${ts}decided-for-you: extra-round; fail-open; follow-up -; x`), 'extra-round needs why "-", not "fail-open"');
  assert.equal(dfyRule(`${ts}decided-for-you: blocked; -; follow-up -; x`), 'blocked needs "fail-open", not "-"');
  assert.equal(dfyRule('2026-11-10T15:05Z decision - decided-for-you: blocked; fail-open; follow-up -; x'), 'the ticket is "-"; these decisions are always about one ticket');
  const text = ['x', `${ts}Decided for you: ACME-14 got another round`, `${ts}decided-for-you: extra-round; -; follow-up -; ok`].join('\n');
  assert.deepEqual(decidedForYou(text), ['- ACME-14: extra round granted. ok.', '- Malformed run-log line 2: does not match the decided-for-you pattern.']);
  assert.deepEqual(decidedForYou(text, 3), ['Nothing.']);
});

// ---------------------------------------------------------------------------
// Running from heartbeats (done-when 7)

test('a claimed ticket with no heartbeat for over 10 minutes is claimed, not running', () => {
  const t = (hb) => ({ id: 'A-1', parent: 'A', state: 'in progress', claimed_by: 't/A-1', heartbeat_at: hb });
  assert.equal(liveness(t('2026-11-10T11:51Z'), NOW).kind, 'running');
  assert.equal(liveness(t('2026-11-10T11:50Z'), NOW).kind, 'running');
  assert.equal(liveness(t('2026-11-10T11:49:59Z'), NOW).kind, 'not-running');
  assert.equal(liveness({ ...t(null), claimed_by: null }, NOW).kind, 'no-claim');
  assert.equal(liveness({ ...t('2026-11-10T11:00Z'), state: 'verifying' }, NOW), null);
  assert.equal(NOT_RUNNING_MS, 600000);
});

// ---------------------------------------------------------------------------
// Helpers

test('children: ids and en-dash ranges, other words ignored', () => {
  assert.deepEqual(childrenIds('## Goal\nx\n## Children\nWave 0: T00, T01. Wave 1: T10–T12.\n## Done when\nT99'), ['0', 'T00', 'T01', '1', 'T10', 'T11', 'T12']);
});

test('waits for: open blockers grouped by state', () => {
  const tickets = new Map([['A', { state: 'approved' }], ['B', { state: 'in progress' }], ['C', { state: 'merged' }], ['D', { state: 'approved' }]]);
  assert.equal(waitsFor({ blocked_by: ['A', 'B', 'C', 'D', 'E'] }, tickets), 'A, D (approved); B (in progress); E (not found)');
  assert.equal(waitsFor({ blocked_by: ['C'] }, tickets), '');
});

test('digest files: newest date first, later same-day numbers first, other names ignored', () => {
  const dir = tmp();
  for (const n of ['2026-11-09.md', '2026-11-10.md', '2026-11-10-2.md', '2026-11-10-10.md', '2026-11-10-1.md', 'notes.md', '2026-11-8.md']) fs.writeFileSync(path.join(dir, n), '');
  assert.deepEqual(digestFiles(dir).map((f) => f.name), ['2026-11-10-10.md', '2026-11-10-2.md', '2026-11-10.md', '2026-11-09.md']);
  assert.deepEqual(digestFiles(path.join(dir, 'missing')), []);
});

test('budget: a malformed line fails loudly with its line number', () => {
  const dir = tmp();
  const f = path.join(dir, 'budget.jsonl');
  fs.writeFileSync(f, '{"ts":"x","ticket":"A","tokens":10,"cost_usd":0.5}\n{"ticket":"A","tokens":-1,"cost_usd":null}\n');
  assert.throws(() => readBudget(f), /line 2 is not a budget record/);
  fs.writeFileSync(f, '{"ticket":"A","tokens":10,"cost_usd":0.5}\n{"ticket":"A","tokens":5,"cost_usd":null}\n');
  assert.deepEqual(readBudget(f).get('A'), { tokens: 15, usd: 0.5, unknown: true });
  assert.equal(readBudget(path.join(dir, 'none.jsonl')), null);
});

// ---------------------------------------------------------------------------
// Views, end to end through the plain-files script

test('overview: outcome first, needs you, in flight, next up, run-log problems', async () => {
  const { opts } = fixture();
  const out = await show('', opts);
  const lines = out.split('\n');
  assert.equal(lines[0], 'Status at 12:00Z');
  assert.equal(lines[1], 'ACME-10 Orders search: 1 of 7 done, 2 in flight, 1 blocked, 3 left.');
  assert.ok(out.includes('Needs you\n- ACME-13 Export: claimed, not running. No heartbeat for 15 min from t/x; restart or release it.'));
  assert.ok(out.includes('- ACME-14 Filters: blocked. CSV or XLSX export?'));
  assert.ok(out.includes('- ACME-15 Table flicker: proposed, waiting for approval, since 2026-11-09.'));
  assert.ok(out.includes('- ACME-12 Search box: running (t/x), heartbeat 5 min ago.'));
  assert.ok(out.includes('Next up (1 ready)\n- ACME-17 Sorting'));
  assert.ok(out.includes('- ticket field names no ticket in the tracker: line 7'));
  assert.ok(out.includes('- timestamp is not YYYY-MM-DDTHH:MMZ (UTC): line 9'));
  assert.ok(out.includes('- read, but dated after now (12:00Z): line 11'));
});

test('ticket view: state, worker, evidence, milestones', async () => {
  const { opts } = fixture();
  const t13 = await show('ACME-13', opts);
  assert.match(t13, /^ACME-13 Export: in progress, claimed, not running\.\nNeeds you: no heartbeat for 15 min from t\/x; restart or release it\./);
  assert.ok(t13.includes('Worker: t/x, claimed 09:00Z, last heartbeat 15 min ago, lease until 13:00Z.'));
  const t11 = await show('ACME-11', opts);
  assert.ok(t11.includes('Evidence: evidence/ACME-11/b2c4e6f8a0b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9/ (in the run folder)'));
  await assert.rejects(show('ACME-99', opts), /ACME-99: .*ticket not found/);
});

test('parent and wave roll-ups', async () => {
  const { opts } = fixture();
  const p = await show('ACME-10', opts);
  assert.match(p, /^ACME-10 Orders search \(in progress\): 1 of 7 done, 2 in flight, 1 blocked, 3 left\./);
  assert.ok(p.includes('- ACME-16 Paging: waits for ACME-13 (in progress).'));
  assert.ok(p.includes('Done (1): ACME-11'));
  const w = await show('wave 2', opts);
  assert.match(w, /^Wave 2: 0 of 4 done, 0 in flight, 1 blocked, 3 left\./);
  await assert.rejects(show('wave 7', opts), /no ticket in wave 7/);
});

test('agents: workers from heartbeats, verifiers from the run log, budget per ticket', async () => {
  const { opts, runFolder } = fixture();
  fs.writeFileSync(path.join(runFolder, 'budget.jsonl'), '{"ticket":"ACME-12","tokens":1200000,"cost_usd":3.1}\n');
  const out = await show('agents', opts);
  assert.match(out, /^Agents at 12:00Z: 1 worker running, 1 claimed, not running, 0 tickets verifying\./);
  assert.ok(out.includes('- ACME-12 Search box: running (t/x), on it 3 h, heartbeat 5 min ago, 1.2M tokens, $3.10 of $25.'));
  assert.ok(out.includes('- ACME-13 Export: claimed, not running. No heartbeat for 15 min (t/x), no budget records.'));
});

test('digest: newest file, then decided for you since the last digest event', async () => {
  const { opts } = fixture();
  const out = await show('digest', opts);
  assert.match(out, /^Newest digest: digests\/2026-11-10-2\.md\n\n# Digest 2026-11-10 \(second\)/);
  assert.ok(out.includes('Since this digest (run log after line 5): 5 events, 1 decided for you, 1 malformed decided-for-you line.'));
  assert.ok(out.endsWith([
    '## Decided for you',
    '- ACME-14: blocked (fails open), see Needs you. done-when 2 lets an unquoted path through.',
    '- Malformed run-log line 8: does not match the decided-for-you pattern.',
  ].join('\n')));
});

test('digest with no digest file and no run log says so', async () => {
  const dir = tmp();
  const out = await show('digest', { where: { main: dir, run_folder: dir, digests: path.join(dir, 'docs', 'digests'), docs_location: 'repo' }, now: NOW });
  assert.equal(out, 'No digest written yet in docs/digests/, and no run log yet.');
});

test('the views never write: ticket files are byte for byte unchanged', async () => {
  const { opts, dir, runFolder } = fixture();
  const snap = () => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\0') + fs.readFileSync(path.join(runFolder, 'run-log.md'), 'utf8');
  const before = snap();
  for (const a of ['', 'agents', 'digest', 'ACME-10', 'ACME-12', 'wave 1']) await show(a, opts);
  assert.equal(snap(), before);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.endsWith('.md')), []);
});

test('a failing tracker stops the view; it is never shown as an empty one', async () => {
  const { opts } = fixture();
  await assert.rejects(show('', { ...opts, findReady: "echo 'tracker unreachable' >&2; exit 1" }), /^Error: status: find ready failed: tracker unreachable$/);
  const out = await show('', { ...opts, get: `${opts.get} && test {id} != ACME-16` });
  assert.ok(out.includes('- ACME-16: could not be read: exit 1'));
});
