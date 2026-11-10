// Tests for scripts/budget.mjs: transcript totals, records, thresholds, malformed input.
//
// Fixture transcripts follow the shape of real Claude Code transcripts (see the
// hand-off note for T13): "assistant" entries carry message.id, message.model and
// message.usage; one message repeats once per content block with the same usage.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildReport, dayOf, parseBudgetFile, parseTranscript, readSettings } from '../../scripts/budget.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../../scripts/budget.mjs');
const FX = path.join(here, 'fixtures');
const MAIN = path.join(FX, 'session-main.jsonl');
const SUB = path.join(FX, 'session-subagent.jsonl');
const BAD = path.join(FX, 'session-malformed.jsonl');
const PRICES = path.join(FX, 'prices.json');

const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const made = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-budget-'));
  made.push(d);
  return d;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function rec(o) {
  const r = { ts: '2026-11-10T09:00:00Z', ticket: 'EX-1', role: 'worker', session: 's1', input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, tokens: 0, cost_usd: 0, ...o };
  r.tokens = r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens;
  return r;
}
const writeBudget = (dir, records) => fs.writeFileSync(path.join(dir, 'budget.jsonl'), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
const writeConfig = (dir, yaml) => {
  const f = path.join(dir, 'config.yml');
  fs.writeFileSync(f, yaml);
  return f;
};

// ---- Transcript totals ----

test('count: totals a transcript, counting each message id once', () => {
  const t = parseTranscript(fs.readFileSync(MAIN, 'utf8'), MAIN);
  assert.equal(t.session, '00000000-0000-4000-8000-000000000001');
  assert.equal(t.messages, 2);
  assert.deepEqual(
    [t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens, t.tokens],
    [15, 300, 3000, 500, 3815],
  );
  assert.equal(t.cost_usd, null, 'no prices: cost unknown');
  assert.deepEqual(t.unpriced, ['model-a']);
});

test('count: cost from prices, 1-hour cache writes at their own rate', () => {
  const r = run(['count', '--transcript', MAIN, '--prices', PRICES, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const [t] = JSON.parse(r.stdout);
  // msg_0001: 10*5 + 200*25 + 1000*0.5 + 500*10 = 10550; msg_0002: 5*5 + 100*25 + 2000*0.5 = 3525
  assert.equal(t.cost_usd, 0.014075);
  assert.equal(t.tokens, 3815);
});

test('count: subagent transcript uses usage.iterations and the agent id as session', () => {
  const t = parseTranscript(fs.readFileSync(SUB, 'utf8'), SUB, JSON.parse(fs.readFileSync(PRICES, 'utf8')));
  assert.equal(t.session, 'agent-a0000000000000001');
  assert.deepEqual(
    [t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens, t.tokens],
    [3, 148, 4000, 250, 4401],
  );
  assert.equal(t.cost_usd, null, 'model-b has no price, so the total cost is unknown');
  assert.deepEqual(t.unpriced, ['model-b']);
});

// session-synthetic.jsonl is session-main.jsonl plus a zero-token "<synthetic>" API-error
// message (the shape Claude Code writes on an API error) between the two real messages.
const SYN = path.join(FX, 'session-synthetic.jsonl');

test('count: a zero-token <synthetic> message costs nothing and keeps the total priced', () => {
  const t = parseTranscript(fs.readFileSync(SYN, 'utf8'), SYN, JSON.parse(fs.readFileSync(PRICES, 'utf8')));
  assert.equal(t.messages, 3);
  assert.equal(t.tokens, 3815);
  assert.equal(t.cost_usd, 0.014075);
  assert.deepEqual(t.unpriced, []);
});

test('count: an unpriced message with tokens still makes the cost unknown', () => {
  const text = fs.readFileSync(SYN, 'utf8').replace('"input_tokens":0,"output_tokens":0', '"input_tokens":0,"output_tokens":1');
  const t = parseTranscript(text, SYN, JSON.parse(fs.readFileSync(PRICES, 'utf8')));
  assert.equal(t.tokens, 3816);
  assert.equal(t.cost_usd, null);
  assert.deepEqual(t.unpriced, ['<synthetic>']);
});

test('record: a zero-token message does not poison later records of the session', () => {
  const dir = tmp();
  const tr = path.join(dir, 'transcript.jsonl');
  const lines = fs.readFileSync(SYN, 'utf8').split('\n').filter(Boolean);
  const cfg = writeConfig(dir, 'version: 1\nbudgets:\n  per_day_usd: 5\ntimezone: UTC\n');
  const rec1 = (n, now) => {
    fs.writeFileSync(tr, `${lines.slice(0, n).join('\n')}\n`);
    const r = run(['record', '--transcript', tr, '--ticket', 'EX-1', '--role', 'worker', '--prices', PRICES, '--run-folder', dir, '--now', now, '--json']);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(rec1(5, '2026-11-10T09:10:00Z').cost_usd, 0.01055); // msg_0001
  const second = rec1(6, '2026-11-10T09:11:00Z'); // only the synthetic message is new
  assert.equal(second.tokens, 0);
  assert.equal(second.cost_usd, 0);
  assert.equal(rec1(lines.length, '2026-11-10T09:20:00Z').cost_usd, 0.003525); // msg_0002
  const r = run(['report', '--run-folder', dir, '--config', cfg, '--date', '2026-11-10', '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.day.cost_known, true);
  assert.equal(out.day.cost_usd, 0.014075);
  assert.equal(out.status, 'under');
});

test('count: text output names the totals', () => {
  const r = run(['count', '--transcript', MAIN]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 message\(s\), 3,815 tokens/);
  assert.match(r.stdout, /cost unknown \(no price for: model-a\)/);
});

test('count: malformed transcript lines are all reported with line numbers, nothing counted', () => {
  const r = run(['count', '--transcript', BAD]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /3 malformed line\(s\); nothing was counted/);
  assert.match(r.stderr, /session-malformed\.jsonl:3: not valid JSON/);
  assert.match(r.stderr, /session-malformed\.jsonl:4: assistant message has no "usage" object/);
  assert.match(r.stderr, /session-malformed\.jsonl:5: usage\.output_tokens must be an integer >= 0/);
  assert.doesNotMatch(r.stderr, /jsonl:[126]:/);
});

test('count: a blank line in the middle is reported', () => {
  assert.throws(
    () => parseTranscript('{"type":"user"}\n\n{"type":"user"}\n', 'x.jsonl'),
    (e) => e.details.includes('x.jsonl:2: blank line'),
  );
});

// ---- Records ----

test('record: appends deltas per session, never running totals', () => {
  const dir = tmp();
  const tr = path.join(dir, 'transcript.jsonl');
  const lines = fs.readFileSync(MAIN, 'utf8').split('\n').filter(Boolean);
  fs.writeFileSync(tr, `${lines.slice(0, 5).join('\n')}\n`); // only msg_0001 so far
  let r = run(['record', '--transcript', tr, '--ticket', 'EX-1', '--role', 'worker', '--prices', PRICES, '--run-folder', dir, '--now', '2026-11-10T09:10:00Z']);
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(tr, `${lines.join('\n')}\n`); // msg_0002 arrives
  r = run(['record', '--transcript', tr, '--ticket', 'EX-1', '--role', 'worker', '--prices', PRICES, '--run-folder', dir, '--now', '2026-11-10T09:20:00Z']);
  assert.equal(r.status, 0, r.stderr);
  const recs = parseBudgetFile(fs.readFileSync(path.join(dir, 'budget.jsonl'), 'utf8'), 'budget.jsonl');
  assert.deepEqual(recs, [
    { ts: '2026-11-10T09:10:00Z', ticket: 'EX-1', role: 'worker', session: '00000000-0000-4000-8000-000000000001', input_tokens: 10, output_tokens: 200, cache_read_tokens: 1000, cache_write_tokens: 500, tokens: 1710, cost_usd: 0.01055 },
    { ts: '2026-11-10T09:20:00Z', ticket: 'EX-1', role: 'worker', session: '00000000-0000-4000-8000-000000000001', input_tokens: 5, output_tokens: 100, cache_read_tokens: 2000, cache_write_tokens: 0, tokens: 2105, cost_usd: 0.003525 },
  ]);
});

test('record: a transcript with fewer tokens than already recorded fails loudly', () => {
  const dir = tmp();
  writeBudget(dir, [rec({ session: '00000000-0000-4000-8000-000000000001', input_tokens: 999999 })]);
  const r = run(['record', '--transcript', MAIN, '--ticket', 'EX-1', '--role', 'worker', '--run-folder', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /already recorded; is this the right transcript\?/);
  assert.equal(fs.readFileSync(path.join(dir, 'budget.jsonl'), 'utf8').split('\n').filter(Boolean).length, 1, 'nothing appended');
});

test('record: run folder from CLAUDE_CONFIG_DIR and the project name in settings', () => {
  const dir = tmp();
  const cfg = writeConfig(dir, 'version: 1\nproject: example-app\n');
  const r = run(['record', '--transcript', MAIN, '--ticket', '-', '--role', 'coordinator', '--config', cfg, '--now', '2026-11-10T09:00:00Z'], { CLAUDE_CONFIG_DIR: dir });
  assert.equal(r.status, 0, r.stderr);
  const file = path.join(dir, 'stax', 'runs', 'example-app', 'budget.jsonl');
  const [one] = parseBudgetFile(fs.readFileSync(file, 'utf8'), file);
  assert.equal(one.ticket, '-');
  assert.equal(one.cost_usd, null);
  assert.equal(one.tokens, 3815);
});

test('record: usage errors', () => {
  assert.equal(run(['record', '--transcript', MAIN, '--role', 'worker']).status, 2);
  assert.match(run(['record', '--transcript', MAIN, '--ticket', 'EX-1', '--role', 'boss']).stderr, /--role must be one of/);
  assert.match(run(['record', '--ticket', 'EX-1', '--role', 'worker']).stderr, /exactly one --transcript/);
});

// ---- Thresholds ----

const SETTINGS = { per_ticket_usd: 10, per_day_usd: 20, per_ticket_tokens: 1000, per_day_tokens: null, timezone: 'UTC', project: null, run_folder: null };
const report = (records, extra = {}) => buildReport(records, { settings: SETTINGS, date: '2026-11-10', timezone: 'UTC', warnAt: 80, ...extra });
const statusOf = (checks, name) => checks.find((c) => c.budget === name).status;

test('per-ticket thresholds: under, warn and over', () => {
  const r = report([
    rec({ ticket: 'EX-1', cost_usd: 7.99, input_tokens: 100 }),
    rec({ ticket: 'EX-2', cost_usd: 8, input_tokens: 100 }),
    rec({ ticket: 'EX-3', cost_usd: 6, input_tokens: 100 }),
    rec({ ticket: 'EX-3', cost_usd: 4, input_tokens: 100 }),
  ], { settings: { ...SETTINGS, per_day_usd: null } });
  const by = Object.fromEntries(r.tickets.map((t) => [t.ticket, t]));
  assert.equal(statusOf(by['EX-1'].checks, 'per_ticket_usd'), 'under');
  assert.equal(statusOf(by['EX-2'].checks, 'per_ticket_usd'), 'warn');
  assert.equal(statusOf(by['EX-3'].checks, 'per_ticket_usd'), 'over', 'reaching the cap is over');
  assert.equal(by['EX-3'].cost_usd, 10);
  assert.equal(r.status, 'over');
});

test('per-ticket token cap applies even with USD under', () => {
  const r = report([rec({ ticket: 'EX-1', cost_usd: 1, output_tokens: 850 })]);
  assert.equal(statusOf(r.tickets[0].checks, 'per_ticket_tokens'), 'warn');
  assert.equal(statusOf(r.tickets[0].checks, 'per_ticket_usd'), 'under');
  assert.equal(r.tickets[0].status, 'warn');
});

test('daily thresholds: under, warn and over, counting only that day', () => {
  const day = (cost) => report([
    rec({ ticket: 'EX-1', cost_usd: cost / 2 }),
    rec({ ticket: 'EX-2', cost_usd: cost / 2 }),
    rec({ ts: '2026-11-09T12:00:00Z', ticket: 'EX-3', cost_usd: 100 }),
  ], { settings: { ...SETTINGS, per_ticket_usd: null, per_ticket_tokens: null } });
  assert.equal(day(10).day.status, 'under');
  assert.equal(day(16).day.status, 'warn');
  assert.equal(day(20).day.status, 'over');
  assert.equal(day(10).day.cost_usd, 10, 'the 2026-11-09 record is not in this day');
  assert.equal(day(10).day.records, 2);
});

test('work outside a ticket counts toward the day, not a ticket budget', () => {
  const r = report([rec({ ticket: '-', cost_usd: 25 })]);
  assert.equal(r.day.status, 'over');
  assert.deepEqual(r.tickets, []);
});

test('the day follows the project timezone', () => {
  assert.equal(dayOf('2026-11-10T23:30:00Z', 'Europe/Madrid'), '2026-11-11');
  assert.equal(dayOf('2026-11-10T23:30:00Z', 'UTC'), '2026-11-10');
  const r = report([rec({ ts: '2026-11-10T23:30:00Z', cost_usd: 30 })], { timezone: 'Europe/Madrid' });
  assert.equal(r.day.records, 0);
});

test('unpriced cost: over when the known part reaches the cap, else unknown', () => {
  const r1 = report([rec({ cost_usd: null, input_tokens: 1 }), rec({ cost_usd: 3 })], { settings: { ...SETTINGS, per_ticket_tokens: null } });
  assert.equal(r1.day.cost_known, false);
  assert.equal(statusOf(r1.day.checks, 'per_day_usd'), 'unknown');
  assert.equal(r1.status, 'unknown');
  const r2 = report([rec({ cost_usd: null }), rec({ cost_usd: 21 })], { settings: { ...SETTINGS, per_ticket_tokens: null } });
  assert.equal(statusOf(r2.day.checks, 'per_day_usd'), 'over');
});

test('report CLI: settings from the config, exit codes per status', () => {
  const dir = tmp();
  const cfg = writeConfig(dir, 'version: 1\nbudgets:\n  per_ticket_usd: 10\n  per_day_usd: "20.5"\n  per_ticket_tokens: null\n  per_day_tokens: null\ntimezone: Europe/London\n');
  writeBudget(dir, [rec({ ticket: 'EX-1', cost_usd: 5 })]);
  let r = run(['report', '--run-folder', dir, '--config', cfg, '--date', '2026-11-10']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /day: 0 tokens, \$5\.00 in 1 record\(s\); per_day_usd \$20\.50: under; per_day_tokens: no cap/);
  assert.match(r.stdout, /ticket EX-1: .*per_ticket_usd \$10\.00: under/);
  assert.match(r.stdout, /status: under/);

  writeBudget(dir, [rec({ ticket: 'EX-1', cost_usd: 8.5 })]);
  r = run(['report', '--run-folder', dir, '--config', cfg, '--date', '2026-11-10', '--json']);
  assert.equal(r.status, 0, 'warn still exits 0');
  assert.equal(JSON.parse(r.stdout).status, 'warn');

  writeBudget(dir, [rec({ ticket: 'EX-1', cost_usd: 12 })]);
  r = run(['report', '--run-folder', dir, '--config', cfg, '--now', '2026-11-10T10:00:00Z']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /status: over/);

  r = run(['report', '--run-folder', dir, '--config', cfg, '--date', '2026-11-10', '--warn-at', '50', '--ticket', 'EX-9']);
  assert.match(r.stdout, /ticket EX-9: 0 tokens, \$0\.00 in 0 record\(s\)/);
});

test('report: no budget file yet means zero spent', () => {
  const r = run(['report', '--run-folder', tmp(), '--date', '2026-11-10']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /status: under/);
});

// ---- Malformed budget.jsonl and settings ----

test('malformed budget.jsonl lines are all reported, never skipped', () => {
  const dir = tmp();
  const good = JSON.stringify(rec({ cost_usd: 1 }));
  const badSum = JSON.stringify({ ...rec({ input_tokens: 5 }), tokens: 4 });
  const badTs = JSON.stringify(rec({ ts: '2026-11-10 09:00' }));
  const extra = JSON.stringify({ ...rec({}), note: 'x' });
  fs.writeFileSync(path.join(dir, 'budget.jsonl'), [good, '{oops', badSum, '', badTs, extra, good].join('\n') + '\n');
  const r = run(['report', '--run-folder', dir, '--date', '2026-11-10']);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '', 'no totals from a file with bad lines');
  assert.match(r.stderr, /5 malformed line\(s\)/);
  assert.match(r.stderr, /budget\.jsonl:2: not valid JSON/);
  assert.match(r.stderr, /budget\.jsonl:3: "tokens" is not the sum/);
  assert.match(r.stderr, /budget\.jsonl:4: blank line/);
  assert.match(r.stderr, /budget\.jsonl:5: "ts" must be a UTC timestamp/);
  assert.match(r.stderr, /budget\.jsonl:6: unknown field "note"/);
});

test('record refuses to append to a malformed budget.jsonl', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'budget.jsonl'), '{"ts":1}\n');
  const r = run(['record', '--transcript', MAIN, '--ticket', 'EX-1', '--role', 'worker', '--run-folder', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /budget\.jsonl:1: unknown field|budget\.jsonl:1: missing field/);
  assert.equal(fs.readFileSync(path.join(dir, 'budget.jsonl'), 'utf8'), '{"ts":1}\n');
});

test('settings: bad budget values and time zones fail loudly', () => {
  const dir = tmp();
  assert.throws(() => readSettings(writeConfig(dir, 'budgets:\n  per_day_usd: -5\n')), /per_day_usd/);
  assert.throws(() => readSettings(writeConfig(dir, 'budgets:\n  per_week_usd: 5\n')), /unknown key "budgets.per_week_usd"/);
  assert.throws(() => readSettings(writeConfig(dir, 'budgets:\n  per_day_tokens: "1.5"\n')), /per_day_tokens/);
  assert.throws(() => readSettings(writeConfig(dir, 'timezone: Mars/Base\n')), /not a known IANA time zone/);
  assert.equal(readSettings(writeConfig(dir, 'budgets:\n  per_ticket_usd: "12.5"\n')).per_ticket_usd, 12.5);
});

test('prices: a malformed prices file fails loudly', () => {
  const dir = tmp();
  const f = path.join(dir, 'p.json');
  fs.writeFileSync(f, '{"model-a":{"input":5}}');
  const r = run(['count', '--transcript', MAIN, '--prices', f]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /"model-a.output" must be a number/);
});

// ---- Help and usage ----

test('--help prints usage and exits 0', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: node scripts\/budget\.mjs <command>/);
});

test('bad usage exits 2 with a clear message', () => {
  assert.match(run([]).stderr, /missing command/);
  assert.match(run(['spend']).stderr, /unknown command "spend"/);
  assert.match(run(['report', '--warn-at', '0']).stderr, /--warn-at must be a whole percent/);
  assert.match(run(['report', '--date', '10/11/2026']).stderr, /--date must be YYYY-MM-DD/);
  assert.match(run(['count']).stderr, /count needs at least one --transcript/);
  assert.equal(run(['count', '--transcript', path.join(FX, 'missing.jsonl')]).status, 2);
});
