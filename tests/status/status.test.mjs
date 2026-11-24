// Tests for skills/status/scripts/status.mjs. Run: node --test tests/status/status.test.mjs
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
  parseScope, parseRunLog, dfyRule, decidedForYou, liveness, parseChildren, digestFiles, show, waitsFor, readBudget,
  NOT_RUNNING_MS, USAGE,
} from '../../skills/status/scripts/status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '..', '..', 'skills', 'status', 'scripts', 'status.mjs');
const TP = path.resolve(HERE, '..', '..', 'scripts', 'tickets-plain.mjs');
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
  assert.match(r.stderr, /agents +runtime jobs, queue, accounts, capacity, lanes, workers/);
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

test('children: the accepted grammar, ids and same-prefix en-dash ranges only', () => {
  assert.deepEqual(parseChildren('## Goal\nx\n## Children\nWave 0: T00, T01. Wave 1: T10–T12.\n## Done when\nT99'),
    { has: true, ids: ['T00', 'T01', 'T10', 'T11', 'T12'], errors: [] });
  assert.deepEqual(parseChildren('## Children\nACME-11, ACME-12.\n\nWave 2: ACME-1–ACME-3\n').ids, ['ACME-11', 'ACME-12', 'ACME-1', 'ACME-2', 'ACME-3']);
});

test('children: anything outside the grammar is an error, never skipped', () => {
  const r = parseChildren([
    '## Children', 'Wave 1: C1, C2.', 'Wave 2: C10—C12.', 'C10 to C12', '- C13', 'Some prose here.', 'Wave 3: C5–D7.', 'Wave 4: C9–C8.',
    '## Children', 'C20',
  ].join('\n'));
  assert.deepEqual(r.ids, ['C1', 'C2', 'C20']); // ids under a second heading are still looked up
  assert.deepEqual(r.errors, [
    'has 2 "## Children" headings (lines 1, 9); a ticket has at most one',
    '## Children, line 3: "Wave 2: C10\\u{2014}C12." is outside the accepted grammar (Wave N: id, id–id.)',
    '## Children, line 4: "C10 to C12" is outside the accepted grammar (Wave N: id, id–id.)',
    '## Children, line 5: "- C13" is outside the accepted grammar (Wave N: id, id–id.)',
    '## Children, line 6: "Some prose here." is outside the accepted grammar (Wave N: id, id–id.)',
    '## Children, line 7: "C5\\u{2013}D7" is not a range: the ends have different prefixes',
    '## Children, line 8: "C9\\u{2013}C8" is not a range: it runs backwards',
  ]);
  assert.deepEqual(parseChildren('## Goal\nx\n'), { has: false, ids: [], errors: [] });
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

test('overview: outcome first, needs you, rows by word, next up, run-log problems', async () => {
  const { opts } = fixture();
  const out = await show('', opts);
  const lines = out.split('\n');
  assert.equal(lines[0], 'Status at 12:00Z');
  assert.equal(lines[1], 'ACME-10 Orders search: 1 of 7 done, 2 in progress, 0 in review, 0 built, 4 not started, 1 blocked.');
  assert.ok(out.includes('Needs you\n- ACME-13 Export: claimed, not running. No heartbeat for 15 min from t/x; restart or release it.'));
  assert.ok(out.includes('- ACME-14 Filters: blocked. CSV or XLSX export?'));
  assert.ok(out.includes('- ACME-15 Table flicker: proposed, waiting for approval, since 2026-11-09.'));
  assert.ok(out.includes('In progress (2)\n- ACME-12 Search box: In progress. Running (t/x), heartbeat 5 min ago.'));
  // Blocked before it started: the word of where its work is, with the mark (tickets.md).
  assert.ok(!out.includes('- ACME-14 Filters: In progress'));
  assert.ok(out.includes('Next up (1 ready)\n- ACME-17 Sorting'));
  assert.ok(out.includes('- ticket field names no ticket in the tracker: line 7'));
  assert.ok(out.includes('- timestamp is not YYYY-MM-DDTHH:MMZ (UTC): line 9'));
  assert.ok(out.includes('- read, but dated after now (12:00Z): line 11'));
});

test('ticket view: state, worker, evidence, milestones', async () => {
  const { opts } = fixture();
  const t13 = await show('ACME-13', opts);
  assert.match(t13, /^ACME-13 Export: In progress\. Claimed, not running: no heartbeat for 15 min \(t\/x\)\.\nStored state: in progress\.\nNeeds you: no heartbeat for 15 min from t\/x; restart or release it\./);
  assert.ok(t13.includes('Worker: t/x, claimed 09:00Z, last heartbeat 15 min ago, lease until 13:00Z.'));
  const t11 = await show('ACME-11', opts);
  assert.ok(t11.includes('Evidence: evidence/ACME-11/b2c4e6f8a0b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9/ (in the run folder)'));
  await assert.rejects(show('ACME-99', opts), /ACME-99: .*ticket not found/);
});

test('parent and wave roll-ups', async () => {
  const { opts } = fixture();
  const p = await show('ACME-10', opts);
  assert.match(p, /^ACME-10 Orders search \(in progress\): 1 of 7 done, 2 in progress, 0 in review, 0 built, 4 not started, 1 blocked\./);
  assert.ok(p.includes('Not started (4)\n- ACME-17 Sorting: Not started. Ready.\n- ACME-14 Filters: Not started, blocked. CSV or XLSX export?\n- ACME-15 Table flicker: Not started. Proposed, not approved yet.\n- ACME-16 Paging: Not started. Waits for ACME-13 (in progress).'));
  assert.ok(p.includes('Done (1): ACME-11'));
  const w = await show('wave 2', opts);
  assert.match(w, /^Wave 2: 0 of 4 done, 0 in progress, 0 in review, 0 built, 4 not started, 1 blocked\./);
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
  assert.ok(out.includes('- unreadable ticket ACME-16: get failed: exit 1'));
  assert.ok(out.includes("- ACME-16 (listed in ACME-10's ## Children, no readable ticket)"));
});

// ---------------------------------------------------------------------------
// Fix round 1: cases from the verifier's fixtures (evidence T37, round 1)

test('parent roll-up reads its own Children even when nothing else names it', async () => {
  const { opts, dir } = fixture();
  fs.writeFileSync(path.join(dir, 'P2.md'), ticket('P2', { title: '"Parent two"', state: 'in progress', wave: 0, owns: [], blocked_by: [], size: 'M', risk: 'normal', taste: 'false' },
    { body: '## Children\nWave 1: B1, B2.\n' }));
  fs.writeFileSync(path.join(dir, 'B1.md'), ticket('B1', child('Blocked child', 'blocked', { wave: 5, parent: 'P2', blocked_reason: '"needs the owner"' })));
  fs.writeFileSync(path.join(dir, 'B2.md'), ticket('B2', child('Stale worker', 'in progress', { wave: 5, parent: 'P2', ...claim('2026-11-10T09:00Z') })));
  const out = await show('P2', opts);
  assert.match(out, /^P2 Parent two \(in progress\): 0 of 2 done, 1 in progress, 0 in review, 0 built, 1 not started, 1 blocked\./);
  assert.ok(out.includes('- B2 Stale worker: claimed, not running. No heartbeat for 3 h from t/x; restart or release it.'));
  assert.ok(out.includes('- B1 Blocked child: blocked. needs the owner.'));
  assert.ok(!out.includes('Needs you: nothing'));
  assert.ok(out.includes('Counts may be short: with no list verb'));
});

// A fake adapter: tickets as JSON, ids in `fail` fail to read, anything else unknown is not found.
function fakeRun(records, fail = {}) {
  return (cmd) => {
    if (cmd === 'READY') return { status: 0, stdout: '{"ready":[]}', stderr: '' };
    const id = cmd.replace(/^GET /, '');
    if (fail[id]) return { status: 1, stdout: '', stderr: fail[id] };
    if (!records[id]) return { status: 1, stdout: '', stderr: `${id}: ticket not found` };
    return { status: 0, stdout: JSON.stringify(records[id]), stderr: '' };
  };
}
const rec = (id, fm, body = '') => ({ frontmatter: { id, title: `J ${id}`, wave: 1, parent: 'JP2', owns: [], blocked_by: [], size: 'S', taste: false, ...fm }, body, milestones: [] });
const fakeOpts = (records, fail, logLines = []) => {
  const runFolder = tmp();
  fs.writeFileSync(path.join(runFolder, 'run-log.md'), logLines.join('\n'));
  return { now: NOW, get: 'GET {id}', findReady: 'READY', run: fakeRun(records, fail), where: { main: runFolder, run_folder: runFolder, budgets: { per_ticket_usd: null, per_ticket_tokens: null } } };
};

test('a child the parent names but get cannot read is counted and listed as unreadable', async () => {
  const records = { JP2: rec('JP2', { state: 'in progress', parent: null, wave: 0 }, '## Children\nWave 8: JA8, JX8.\n'), JA8: rec('JA8', { state: 'approved', wave: 8 }) };
  const out = await show('JP2', fakeOpts(records, { JX8: 'permission denied reading JX8' }));
  assert.match(out, /^JP2 J JP2 \(in progress\): 0 of 2 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 unreadable\./);
  assert.ok(out.includes('- unreadable ticket JX8: get failed: permission denied reading JX8'));
  assert.ok(out.includes("- JX8 (listed in JP2's ## Children, no readable ticket)"));
});

test('a heartbeat more than 2 minutes in the future is not running, and flagged', async () => {
  const hb = (ts) => ({ state: 'in progress', claimed_by: 't/w', claimed_at: '2026-11-10T11:00Z', heartbeat_at: ts, lease_until: '2026-11-10T13:00Z' });
  const records = {
    JP2: rec('JP2', { state: 'in progress', parent: null, wave: 0 }, '## Children\nA5, A6, A7.\n'),
    A5: rec('A5', hb('2026-11-10T12:05Z')),
    A6: rec('A6', hb('2027-11-10T12:00Z')),
    A7: rec('A7', hb('2026-11-10T12:01:30Z')),
  };
  const opts = fakeOpts(records, {}, ['2026-11-10T08:00Z started A5 w', '2026-11-10T08:00Z started A6 w', '2026-11-10T08:00Z started A7 w']);
  const agents = await show('agents', opts);
  assert.match(agents, /^Agents at 12:00Z: 1 worker running, 2 claimed, not running,/);
  assert.ok(agents.includes('- A5 J A5: claimed, not running. Heartbeat in the future (12:05Z), so not a real one (t/w).'));
  assert.ok(agents.includes('- A6 J A6: claimed, not running. Heartbeat in the future (2027-11-10 12:00Z), so not a real one (t/w).'));
  assert.ok(agents.includes('- A7 J A7: running (t/w), on it 1 h, heartbeat under 1 min ago.'));
  const roll = await show('JP2', opts);
  assert.ok(roll.includes('- A6 J A6: claimed, not running. Heartbeat in the future (2027-11-10 12:00Z), so not a real one from t/w; restart or release it.'));
  assert.match(await show('A6', opts), /^A6 J A6: In progress\. Claimed, not running: heartbeat in the future .*\nStored state: in progress\.\nNeeds you: heartbeat in the future/);
});

test('a claim with a missing or unreadable heartbeat is claimed, not running', async () => {
  const records = {
    JP2: rec('JP2', { state: 'in progress', parent: null, wave: 0 }, '## Children\nJ1, J2, J3.\n'),
    J1: rec('J1', { state: 'in progress', claimed_by: 't/J1', claimed_at: '2026-11-10T10:00Z' }),
    J2: rec('J2', { state: 'in progress', claimed_by: 't/J2', claimed_at: '2026-11-10T10:00Z', heartbeat_at: '2026-11-10T11:59:30.000Z' }),
    J3: rec('J3', { state: 'in progress', claimed_by: null, heartbeat_at: '2026-11-10T11:59Z' }),
  };
  const out = await show('JP2', fakeOpts(records));
  assert.ok(out.includes('- J1 J J1: claimed, not running. No readable heartbeat (missing) from t/J1; restart or release it.'));
  assert.ok(out.includes('- J2 J J2: claimed, not running. No readable heartbeat ("2026-11-10T11:59:30.000Z") from t/J2; restart or release it.'));
  assert.ok(out.includes('- J3 J J3: in progress with no claim, so nobody is on it'));
});

test('decided-for-you near misses in spacing or separators are malformed, never skipped', () => {
  const text = [
    '2026-11-11T09:25Z decision A9  decided-for-you: extra-round; -; follow-up -; double space',
    '2026-11-11T09:26Z decision\tA9 decided-for-you: extra-round; -; follow-up -; tab',
    '2026-11-11T09:19Z decision A9 DECIDED_FOR_YOU: x',
    '2026-11-11T09:20Z decision decided-for-you: extra-round; -; follow-up -; no ticket',
    '2026-11-11T09:21Z decision - the owner chose CSV',
    '2026-11-11T09:22Z started A9 round 3 (decided for you)',
  ].join('\n');
  assert.deepEqual(decidedForYou(text), [1, 2, 3, 4].map((n) => `- Malformed run-log line ${n}: does not match the decided-for-you pattern.`));
});

// ---------------------------------------------------------------------------
// Fix round 2: cases from the round-2 verifier's fixtures (evidence T37, f6d5b3d)

test('every child the Children section names appears: a mismatched parent and a missing ticket are flagged', async () => {
  const { opts, dir } = fixture();
  fs.writeFileSync(path.join(dir, 'P2.md'), ticket('P2', { title: '"Parent two"', state: 'in progress', wave: 0, owns: [], blocked_by: [], size: 'M', risk: 'normal', taste: 'false' },
    { body: '## Children\nWave 1: B1, B4, B5.\n' }));
  fs.writeFileSync(path.join(dir, 'P9.md'), ticket('P9', { title: '"Parent nine"', state: 'in progress', wave: 0, owns: [], blocked_by: [], size: 'M', risk: 'normal', taste: 'false' },
    { body: '## Children\nB5.\n' }));
  fs.writeFileSync(path.join(dir, 'B1.md'), ticket('B1', child('Fine child', 'merged', { parent: 'P2' })));
  fs.writeFileSync(path.join(dir, 'B5.md'), ticket('B5', child('Mismatched', 'blocked', { parent: 'P9', blocked_reason: '"parent field mismatch"' })));
  const out = await show('P2', opts);
  assert.match(out, /^P2 Parent two \(in progress\): 1 of 3 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 blocked, 1 unreadable\./);
  assert.ok(out.includes('- B5 Mismatched: blocked. parent field mismatch.'));
  assert.ok(out.includes('- B5 Mismatched: named in P2\'s Children, but its parent field is P9.'));
  assert.ok(out.includes("- B4 (listed in P2's ## Children, no readable ticket)"));
  assert.ok(!out.includes('Needs you: nothing'));
});

test('a Children line outside the grammar is flagged in the roll-up, and the valid lines still count', async () => {
  const records = {
    JP2: rec('JP2', { state: 'in progress', parent: null, wave: 0 }, '## Children\nWave 1: JA1.\nJA2 to JA4\n'),
    JA1: rec('JA1', { state: 'approved' }),
  };
  const out = await show('JP2', fakeOpts(records));
  assert.match(out, /^JP2 J JP2 \(in progress\): 0 of 1 done, 0 in progress, 0 in review, 0 built, 1 not started\./);
  assert.ok(out.includes('- JP2 ## Children, line 3: "JA2 to JA4" is outside the accepted grammar (Wave N: id, id–id.)'));
});

test('an id is fetched once, so an unreadable child is listed and counted once', async () => {
  const calls = [];
  const records = {
    JP2: rec('JP2', { state: 'in progress', parent: null, wave: 0 }, '## Children\nJA1, JA2, JX3.\n'),
    JA1: rec('JA1', { state: 'approved', blocked_by: ['JX3', 'JA2'] }),
    JA2: rec('JA2', { state: 'approved', blocked_by: ['JX3'] }),
  };
  const opts = fakeOpts(records, { JX3: 'permission denied reading JX3' });
  const run = opts.run;
  opts.run = (cmd) => { calls.push(cmd); return run(cmd); };
  const out = await show('JP2', opts);
  const gets = calls.filter((c) => c.startsWith('GET '));
  assert.deepEqual(gets.toSorted(), [...new Set(gets)].toSorted());
  assert.match(out, /^JP2 J JP2 \(in progress\): 0 of 3 done, 0 in progress, 0 in review, 0 built, 2 not started, 1 unreadable\./);
  assert.equal(out.split('\n').filter((l) => l === "- JX3 (listed in JP2's ## Children, no readable ticket)").length, 1);
  assert.equal(out.split('\n').filter((l) => l === '- unreadable ticket JX3: get failed: permission denied reading JX3').length, 1);
});

// ---------------------------------------------------------------------------
// Fix round 3 (the extra grammar round): the round-3 verifier's probes, plain-files folder
// mode, with the tree rules of /ax:ship (T36).

const P = (children, extra = {}) => ({ fm: { title: '"Parent one"', state: 'in progress', wave: 0, owns: [], blocked_by: [], size: 'M', risk: 'normal', taste: 'false', ...extra }, body: children });
const K = (state, parent, extra = {}) => ({ fm: child(`Child ${state}`, state, { parent, ...extra }) });

/** A tickets folder from { name: spec }; a spec with `raw` is written as is. Returns show options. */
function folder(files, logLines = []) {
  const root = tmp();
  const dir = path.join(root, 'tickets');
  fs.mkdirSync(dir);
  for (const [name, spec] of Object.entries(files)) {
    const id = name.replace(/\.[A-Za-z]+$/, '');
    fs.writeFileSync(path.join(dir, name), spec.raw ?? ticket(id, spec.fm, { body: spec.body ?? '' }));
  }
  fs.writeFileSync(path.join(root, 'run-log.md'), logLines.join('\n'));
  return { dir, opts: { tickets: dir, now: NOW, where: { main: root, run_folder: root, budgets: { per_ticket_usd: null, per_ticket_tokens: null } } } };
}

test('probe: a range with different digit widths (C1–C010) is flagged, never read as done', async () => {
  const files = { 'P1.md': P('## Children\nC1–C010.\n') };
  for (let i = 1; i <= 10; i++) files[`C${i}.md`] = K('merged', 'P1');
  const { opts } = folder(files);
  const roll = await show('P1', opts);
  assert.ok(roll.includes('- P1 ## Children, line 19: "C1\\u{2013}C010" is not a range: the ends have different digit widths'));
  assert.ok(!roll.includes('Needs you: nothing'));
  const over = await show('', opts);
  assert.ok(over.includes('- P1 ## Children, line 19: "C1\\u{2013}C010" is not a range: the ends have different digit widths'));
});

test('probe: "## children" after the real heading is flagged and its ids are still looked up', async () => {
  const { opts } = folder({ 'P1.md': P('## Children\nC1.\n\n## children\nC2.\n'), 'C1.md': K('merged', 'P1') });
  const roll = await show('P1', opts);
  assert.match(roll, /^P1 Parent one \(in progress\): 1 of 2 done, 0 in progress, 0 in review, 0 built, 0 not started, 1 unreadable\./);
  assert.ok(roll.includes('- P1 line 21: heading "## children" is not exactly "## Children"'));
  assert.ok(roll.includes("- C2 (listed in P1's ## Children, no readable ticket)"));
});

test('probe: "## Children (more)" is flagged, and a blocked child under it shows', async () => {
  const { opts } = folder({ 'P1.md': P('## Children\nC1.\n\n## Children (more)\nC2.\n'), 'C1.md': K('merged', 'P1'), 'C2.md': K('blocked', 'P1', { blocked_reason: '"needs the owner"' }) });
  const roll = await show('P1', opts);
  assert.match(roll, /^P1 Parent one \(in progress\): 1 of 2 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 blocked\./);
  assert.ok(roll.includes('- P1 line 21: heading "## Children (more)" is not exactly "## Children"'));
  assert.ok(roll.includes('- C2 Child blocked: blocked. needs the owner.'));
  assert.ok((await show('', opts)).includes('- C2 Child blocked: blocked. needs the owner.'));
});

test('probe: a grandchild, missing or blocked, shows in the parent view and the overview', async () => {
  const { opts } = folder({
    'P1.md': P('## Children\nE1.\n'),
    'E1.md': { fm: child('Middle', 'merged', { parent: 'P1' }), body: '## Children\nX1, X2.\n' },
    'X2.md': K('blocked', 'E1', { blocked_reason: '"grandchild question"' }),
  });
  const roll = await show('P1', opts);
  assert.match(roll, /^P1 Parent one \(in progress\): 1 of 3 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 blocked, 1 unreadable\./);
  assert.ok(roll.includes('- X2 Child blocked: blocked. grandchild question.'));
  assert.ok(roll.includes("- X1 (listed in E1's ## Children, no readable ticket)"));
  const over = await show('', opts);
  assert.ok(over.startsWith('Status at 12:00Z\nP1 Parent one: 1 of 3 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 blocked, 1 unreadable.'));
  assert.ok(over.includes("- X1 (listed in E1's ## Children, no readable ticket)"));
  assert.match(await show('E1', opts), /^E1 Middle \(merged\): 0 of 2 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 blocked, 1 unreadable\./);
});

test('probe: the overview shows a Children line outside the grammar under Needs you', async () => {
  const { opts } = folder({ 'P1.md': P('## Children\nC1.\nC10 to C12\n'), 'C1.md': K('merged', 'P1') });
  const over = await show('', opts);
  assert.ok(over.includes('Needs you\n- P1 ## Children, line 20: "C10 to C12" is outside the accepted grammar (Wave N: id, id–id.)'));
});

test('probe: C2.MD in the folder is named, and the child it should be is missing', async () => {
  const { opts, dir } = folder({ 'P1.md': P('## Children\nC1, C2.\n'), 'C1.md': K('merged', 'P1'), 'C2.MD': K('blocked', 'P1') });
  fs.mkdirSync(path.join(dir, 'stray'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  const over = await show('', opts);
  assert.ok(over.includes(`- unreadable ticket ${path.join(dir, 'C2.MD')}: not a ticket file (exactly <id>.md, lower-case .md)`));
  assert.ok(over.includes(`- unreadable ticket ${path.join(dir, 'notes.txt')}: not a ticket file (exactly <id>.md, lower-case .md)`));
  assert.ok(over.includes(`- unreadable ticket ${path.join(dir, 'stray')}: not a ticket file (exactly <id>.md, lower-case .md)`));
  const roll = await show('P1', opts);
  assert.match(roll, /1 of 2 done, 0 in progress, 0 in review, 0 built, 0 not started, 1 unreadable\./);
  assert.ok(roll.includes("- C2 (listed in P1's ## Children, no readable ticket)"));
  assert.ok(roll.includes('C2.MD: not a ticket file'));
});

test('probe: a child linked only by its parent field is found by reading every ticket', async () => {
  const { opts } = folder({ 'P1.md': P('## Children\nC1.\n'), 'C1.md': K('merged', 'P1'), 'C2.md': K('blocked', 'P1', { blocked_reason: '"only my parent field links me"' }) });
  const roll = await show('P1', opts);
  assert.match(roll, /^P1 Parent one \(in progress\): 1 of 2 done, 0 in progress, 0 in review, 0 built, 1 not started, 1 blocked\./);
  assert.ok(!roll.includes('Counts may be short'));
});

test('probe: _C2 named in Children and first in the run log is still flagged', async () => {
  const { opts } = folder({ 'P1.md': P('## Children\nC1, _C2.\n'), 'C1.md': K('merged', 'P1') }, ['2026-11-10T08:00Z started _C2 worker']);
  const roll = await show('P1', opts);
  assert.ok(roll.includes("- _C2 (listed in P1's ## Children, no readable ticket)"));
  assert.match(roll, /1 of 2 done, 0 in progress, 0 in review, 0 built, 0 not started, 1 unreadable\./);
});

test('probe: huge ranges are flagged at once, with no unbounded loop', async () => {
  const t0 = Date.now();
  const { opts } = folder({ 'P1.md': P('## Children\nC1.\nC9007199254740992–C9007199254740994.\nC10000000000000000000–C10000000000000000001.\nC001–C999.\n'), 'C1.md': K('merged', 'P1') });
  const roll = await show('P1', opts);
  assert.ok(roll.includes('"C9007199254740992\\u{2013}C9007199254740994" is not a range: more than 15 digits'));
  assert.ok(roll.includes('"C10000000000000000000\\u{2013}C10000000000000000001" is not a range: more than 15 digits'));
  assert.ok(roll.includes('"C001\\u{2013}C999" lists more than 500 ids'));
  assert.ok(Date.now() - t0 < 5000);
});

test('whole tree: everything merged, at every depth, shows clear', async () => {
  const { opts } = folder({
    'P1.md': P('## Children\nWave 1: C1–C3. Wave 2: E1.\n'),
    'C1.md': K('merged', 'P1'), 'C2.md': K('merged', 'P1'), 'C3.md': K('dropped', 'P1'),
    'E1.md': { fm: child('Middle', 'merged', { parent: 'P1' }), body: '## Children\nX1.\n' },
    'X1.md': K('merged', 'E1'),
    'X2.md': K('merged', 'E1'),
  });
  const roll = await show('P1', opts);
  assert.match(roll, /^P1 Parent one \(in progress\): 5 of 5 done, 0 in progress, 0 in review, 0 built, 0 not started\.\n\nNeeds you: nothing\./);
  const over = await show('', opts);
  assert.ok(over.startsWith('Status at 12:00Z\nP1 Parent one: 5 of 5 done, 0 in progress, 0 in review, 0 built, 0 not started.\n\nNeeds you: nothing.'));
});

test('Decided for you: revert, fix-forward, written-off and handover lines, checked against their grammars', () => {
  const text = [
    '2026-11-10T02:10Z dev-broken - db-tests fails after #52 (ACME-19)',
    '2026-11-10T02:12Z fix-forward - #52 9c1e4b7; tickets ACME-19; fix -; Two tests do not know the new table',
    '2026-11-10T03:07Z revert - #54 4d2a0e1; tickets ACME-20,ACME-21; unit; The export drops the header row',
    '2026-11-10T09:15Z written-off ACME-11 #50; no index on the search column; The table holds under a thousand rows',
    '2026-11-10T11:00Z handover - from pool-a; to pool-b; Pool-a reached its usage limit',
    '2026-11-10T11:01Z revert - 54 4d2a0e1; tickets ACME-20; unit; no hash sign',
    '2026-11-10T11:02Z handover - pool-b took over',
    '2026-11-10T11:03Z decision ACME-7 decided-for-you: merged-with-follow-up; fail-safe; follow-up ACME-30; An older line',
  ].join('\n');
  assert.deepEqual(decidedForYou(text), [
    '- Fixed forward after #52 (9c1e4b7; ACME-19) instead of reverting; fix PR not open yet. Two tests do not know the new table.',
    '- Reverted #54 (4d2a0e1; ACME-20, ACME-21) after unit failed. The export drops the header row.',
    '- ACME-11: written off (fails safe): no index on the search column. The table holds under a thousand rows.',
    '- Coordination handed over from pool-a to pool-b. Pool-a reached its usage limit.',
    '- ACME-7: merged with follow-up ACME-30 (fails safe). An older line.',
    '- Malformed run-log line 6: revert line does not match "revert - <pr> <sha>; tickets <ids>; <failing check>; <note>".',
    '- Malformed run-log line 7: handover line does not match "handover - from <who>; to <who>; <note>".',
  ]);
  // They are contract events, so the run-log footer does not call them unknown.
  const log = parseRunLog(text, NOW + 86400000);
  assert.deepEqual(log.problems.filter((p) => p.key === 'unknown'), []);
});
