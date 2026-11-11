// Tests for extra rounds in scripts/evidence.mjs: the accepted grammar for `round` and
// `granted_by` (docs/contracts/evidence.md, "Extra rounds"), the run-log grants it cites
// (docs/contracts/run-log.md) and the round gate (`evidence.mjs rounds`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  validateVerdict,
  readGrants,
  nextRound,
  finishBundle,
  DFY_LINE_RE,
  OWNER_GRANT_LINE_RE,
  GRANTED_BY_DFY_RE,
  GRANTED_BY_OWNER_RE,
  runLogRounds,
} from '../../scripts/evidence.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../../scripts/evidence.mjs');
const VALID = fs.readFileSync(path.join(here, 'fixtures', 'valid-verdict.md'), 'utf8');
const CONTRACT_LOG = fs.readFileSync(path.join(here, 'fixtures', 'run-log-contract.md'), 'utf8');
const REAL_LOG = fs.readFileSync(path.join(here, 'fixtures', 'run-log-real.md'), 'utf8');
const GRANTS = readGrants(CONTRACT_LOG);
const sha = (c) => c.repeat(40);

const messages = (v) => v.errors.map((e) => e.message).join('\n');

/** The contract example verdict with another ticket, round and granted_by line (raw YAML). */
function verdict(ticket, round, grantedBy) {
  let t = VALID.replace(/^ticket: .*$/m, `ticket: ${ticket}`).replace(/^round: .*$/m, `round: ${round}`);
  if (grantedBy !== undefined) t = t.replace(/^(round: .*)$/m, `$1\ngranted_by: ${grantedBy}`);
  return t;
}

/** Validates with the contract example run log and the given other verdicts. */
function check(ticket, round, grantedBy, others = []) {
  return validateVerdict(verdict(ticket, round, grantedBy), { grants: GRANTS, others });
}

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stax-rounds-'));
}

/** A run folder with run-log.md and one verdict.md per { ticket, round, granted_by, sha }. */
// Like a real run, each verdict gets its run-log record (`verified <T> FAIL round <n>`),
// appended after `log` so the given lines keep their numbers; `record: false` leaves the
// records out, for the tests where the run log and the evidence disagree.
function runFolder(log, verdicts = [], { record = true } = {}) {
  const run = tmp();
  const records = [];
  fs.mkdirSync(path.join(run, 'evidence'));
  for (const v of verdicts) {
    const commit = v.sha ?? sha(String(v.round % 10));
    const dir = path.join(run, 'evidence', v.ticket, commit);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'verdict.md'), verdict(v.ticket, v.round, v.granted_by).replace(/^commit: .*$/m, `commit: "${commit}"`));
    records.push(`2026-11-12T00:00Z verified ${v.ticket} FAIL round ${v.round} on ${commit.slice(0, 7)}`);
  }
  const sep = log === '' || log.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(path.join(run, 'run-log.md'), record && records.length ? `${log}${sep}${records.join('\n')}\n` : log);
  return run;
}

function gate(run, ticket) {
  return spawnSync(process.execPath, [SCRIPT, 'rounds', ticket, '--run-log', path.join(run, 'run-log.md'), '--evidence', path.join(run, 'evidence')], { encoding: 'utf8' });
}

// ---- One test per row of the contract's table ----

test('row 1: round 1 or 2 with granted_by absent is valid', () => {
  for (const r of [1, 2]) assert.deepEqual(check('ACME-12', r).errors, [], `round ${r}`);
});

test('row 2: round 1 or 2 with any granted_by, null included, is rejected', () => {
  for (const r of [1, 2]) {
    for (const gb of ['null', '"decided-for-you ACME-12-dfy"', '"owner ACME-12-g1"', '""']) {
      const v = check('ACME-12', r, gb);
      assert.equal(v.ok, false, `round ${r} ${gb}`);
      assert.match(messages(v), /"granted_by" must be left out for round [12]/);
      assert.equal(v.errors[0].line, 5);
    }
  }
});

test('row 3: round 3 or more with granted_by absent or null is rejected', () => {
  for (const r of [3, 4, 12]) {
    for (const gb of [undefined, 'null']) {
      const v = check('ACME-14', r, gb);
      assert.equal(v.ok, false, `round ${r} ${gb}`);
      assert.match(messages(v), /"round" must be 1 or 2 unless granted_by cites/);
      assert.equal(v.errors[0].line, 4);
    }
  }
});

test('row 4: round 3 citing the ticket\'s one coordinator grant is valid', () => {
  assert.deepEqual(check('ACME-14', 3, '"decided-for-you ACME-14-dfy"').errors, []);
  // Without the run log only the verdict-alone rules apply (the reader levels).
  assert.equal(validateVerdict(verdict('ACME-14', 3, '"decided-for-you ACME-14-dfy"')).ok, true);
});

test('row 5: round 4 or more citing a coordinator grant is rejected', () => {
  for (const r of [4, 5]) {
    const v = check('ACME-14', r, '"decided-for-you ACME-14-dfy"');
    assert.match(messages(v), /covers round 3 only; round [45] needs an owner grant/);
    // Even without the run log: the verdict alone settles it.
    assert.equal(validateVerdict(verdict('ACME-14', r, '"decided-for-you ACME-14-dfy"')).ok, false);
  }
});

test('row 6: round 3 citing a coordinator grant that is missing or only a second line is rejected', () => {
  // ACME-19 has no extra-round line at all.
  assert.match(messages(check('ACME-19', 3, '"decided-for-you ACME-19-dfy"')), /no coordinator grant ACME-19-dfy/);
  // The ticket's first extra-round line is missing; only a later one would be left: a log
  // whose first ACME-14 extra-round line overlaps an owner grant leaves no coordinator grant.
  const log = [
    '2026-11-10T13:00Z decision ACME-14 owner-grant: g1; rounds 3; the owner allowed one more round',
    '2026-11-10T14:20Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 fails on empty query only',
    '2026-11-10T15:00Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 still fails',
  ].join('\n');
  const g = readGrants(log);
  const v = validateVerdict(verdict('ACME-14', 3, '"decided-for-you ACME-14-dfy"'), { grants: g });
  assert.match(messages(v), /no coordinator grant ACME-14-dfy/);
  assert.match(messages(v), /line 2: round 3 overlaps ACME-14-g1/);
  assert.match(messages(v), /line 3: a second coordinator grant for ACME-14/);
});

test('row 7: an owner grant of this ticket covering the round is valid', () => {
  assert.deepEqual(check('ACME-14', 4, '"owner ACME-14-g1"').errors, []);
  assert.deepEqual(check('ACME-19', 3, '"owner ACME-19-g1"').errors, []);
  assert.deepEqual(check('ACME-19', 4, '"owner ACME-19-g1"').errors, []);
  assert.deepEqual(check('ACME-19', 4, "'owner ACME-19-g1'").errors, [], 'single quotes are quotes too');
});

test('row 8: an owner grant covering other rounds only is rejected', () => {
  assert.match(messages(check('ACME-14', 5, '"owner ACME-14-g1"')), /ACME-14-g1 covers round 4, not round 5/);
  assert.match(messages(check('ACME-14', 3, '"owner ACME-14-g1"')), /ACME-14-g1 covers round 4, not round 3/);
  assert.match(messages(check('ACME-19', 5, '"owner ACME-19-g1"')), /ACME-19-g1 covers rounds 3-4, not round 5/);
});

test('row 9: an owner grant whose line is malformed, a duplicate id or an overlap is rejected', () => {
  // Overlap (contract example g2) and a list (g3).
  assert.match(messages(check('ACME-19', 5, '"owner ACME-19-g2"')), /no owner grant ACME-19-g2.*overlaps ACME-19-g1/);
  assert.match(messages(check('ACME-19', 5, '"owner ACME-19-g3"')), /no owner grant ACME-19-g3.*does not match the owner-grant line pattern/);
  // Duplicate id: the second g1 grants nothing, so round 5 stays ungranted.
  const dup = readGrants([
    '2026-11-10T16:00Z decision ACME-14 owner-grant: g1; rounds 4; the owner allowed one more round',
    '2026-11-10T17:00Z decision ACME-14 owner-grant: g1; rounds 5; the owner allowed another round',
  ].join('\n'));
  assert.match(dup.malformed[0].message, /grant id ACME-14-g1 is already used by line 1/);
  assert.match(messages(validateVerdict(verdict('ACME-14', 5, '"owner ACME-14-g1"'), { grants: dup })), /covers round 4, not round 5/);
});

test('row 10: a grant of another ticket is rejected', () => {
  const v = check('ACME-14', 3, '"owner ACME-19-g1"');
  assert.match(messages(v), /cites a grant of ACME-19, but this verdict is for ACME-14/);
  assert.equal(validateVerdict(verdict('ACME-14', 3, '"decided-for-you ACME-19-dfy"')).ok, false);
});

test('row 11: any other granted_by text is rejected', () => {
  const others = ['"coordinator"', '"owner"', '"owner g1"', '"2026-11-10T14:20Z"', '"decided-for-you 2026-11-10T14:20Z"',
    '"owner ACME-14-g01"', '"owner ACME-14-g0"', '"owner  ACME-14-g1"', '" owner ACME-14-g1"', '"owner ACME-14-g1 "',
    '"decided-for-you ACME-14"', '"Decided-for-you ACME-14-dfy"', '"owner-grant ACME-14-g1"', '"owner ACME-14-g1, owner ACME-14-g2"'];
  for (const gb of others) {
    const v = check('ACME-14', 4, gb);
    assert.equal(v.ok, false, gb);
    assert.match(messages(v), /"granted_by" is ".*"; it must be/, gb);
  }
  // Not a quoted string: a number, a list, or plain (unquoted) text.
  for (const gb of ['4', 'true', 'owner ACME-14-g1']) {
    assert.match(messages(check('ACME-14', 4, gb)), /must be a quoted string citing one grant/, gb);
  }
});

test('row 12: a second verdict of the ticket for the same round above 2 is rejected', () => {
  const other = [{ file: 'evidence/ACME-14/aaa/verdict.md', round: 4 }];
  assert.match(messages(check('ACME-14', 4, '"owner ACME-14-g1"', other)), /another verdict of ACME-14 already has round 4/);
  assert.deepEqual(check('ACME-14', 3, '"decided-for-you ACME-14-dfy"', other).errors, []);
});

// ---- The round value itself ----

test('round must be a plain positive safe integer', () => {
  for (const bad of ['0', '-1', '"3"', '"1"', '9007199254740993']) {
    const v = validateVerdict(verdict('ACME-14', bad, '"owner ACME-14-g1"'), { grants: GRANTS });
    assert.equal(v.ok, false, bad);
    assert.equal(v.errors[0].line, 4, bad);
  }
  for (const bad of ['03', '3.0', '+3', '1e1']) assert.equal(validateVerdict(verdict('ACME-14', bad)).ok, false, bad);
});

// ---- Run-log grants ----

test('readGrants on the contract example: exactly the grants the contract lists', () => {
  const ids = (t) => (GRANTS.byTicket.get(t) ?? []).map((g) => `${g.id} ${g.a}-${g.b} line ${g.line}`);
  assert.deepEqual(ids('ACME-14'), ['ACME-14-dfy 3-3 line 1', 'ACME-14-g1 4-4 line 3']);
  assert.deepEqual(ids('ACME-19'), ['ACME-19-g1 3-4 line 4']);
  assert.deepEqual(GRANTS.malformed.map((m) => m.line), [2, 5, 6]);
  assert.match(GRANTS.malformed[0].message, /second coordinator grant/);
  assert.match(GRANTS.malformed[1].message, /overlaps ACME-19-g1/);
  assert.match(GRANTS.malformed[2].message, /does not match the owner-grant line pattern/);
  assert.deepEqual(GRANTS.mentions.map((m) => m.line), [7], 'the declined round is free text, grants nothing');
});

test('owner-grant lines: each rule, and near misses are checked', () => {
  const ts = '2026-11-10T16:00Z decision';
  const cases = [
    [`${ts} ACME-14 owner-grant: g1; rounds 2; the owner allowed a round`, /first round is 2/],
    [`${ts} ACME-14 owner-grant: g1; rounds 2-4; the owner allowed rounds`, /first round is 2/],
    [`${ts} ACME-14 owner-grant: g1; rounds 4-4; the owner allowed a round`, /range 4-4 does not increase/],
    [`${ts} ACME-14 owner-grant: g1; rounds 5-4; the owner allowed a round`, /range 5-4 does not increase/],
    [`${ts} ACME-14 owner-grant: g1; rounds 4, 5; the owner allowed rounds`, /does not match/],
    [`${ts} ACME-14 owner-grant: g0; rounds 4; the owner allowed a round`, /does not match/],
    [`${ts} ACME-14 owner-grant: g1; rounds 4;`, /does not match/],
    [`${ts} - owner-grant: g1; rounds 4; the owner allowed a round`, /ticket is "-"/],
    [`${ts} ACME-14 Owner grant: g1; rounds 4; the owner allowed a round`, /does not match/],
    [`${ts} ACME-14 owner grant g1 rounds 4`, /does not match/],
    [`${ts} ACME-14 ownergrant: g1; rounds 4; x`, /does not match/],
    [`${ts} ACME-14 owner_grant: g1; rounds 4; x`, /does not match/],
    [`${ts} owner-grant: ACME-14 g1; rounds 4; the ticket is missing`, /does not match/],
    [`${ts} ACME-14 owner-grant: g1; rounds 99999999999999999999; x`, /too large/],
  ];
  for (const [line, re] of cases) {
    const g = readGrants(line);
    assert.equal(g.byTicket.size, 0, line);
    assert.equal(g.malformed.length, 1, line);
    assert.equal(g.malformed[0].line, 1, line);
    assert.match(g.malformed[0].message, re, line);
  }
  const ok = readGrants(`${ts} ACME-14 owner-grant: g7; rounds 3-10; the owner allowed up to ten rounds`);
  assert.deepEqual(ok.byTicket.get('ACME-14').map((g) => [g.id, g.a, g.b]), [['ACME-14-g7', 3, 10]]);
  assert.deepEqual(ok.malformed, []);
});

test('real run-log lines: malformed and free-text grants grant nothing', () => {
  const g = readGrants(REAL_LOG);
  // extra-round with a "why" other than "-" (T24, T07, T29) and a near miss with no ticket (T45).
  assert.deepEqual(g.malformed.map((m) => m.line), [2, 3, 4, 5]);
  for (const m of g.malformed.slice(0, 3)) assert.match(m.message, /extra-round needs "-"/);
  assert.match(g.malformed[3].message, /does not match the decided-for-you line pattern/);
  // "extra grammar round granted to T36" is free text: reported, grants nothing.
  assert.deepEqual(g.mentions.map((m) => m.line), [6, 7, 8]);
  for (const t of ['T24', 'T07', 'T29', 'T45']) assert.equal(g.byTicket.has(t), false, t);
  // The late, well-formed lines are each ticket's one coordinator grant (round 3 only).
  for (const t of ['T36', 'T37', 'T49']) assert.deepEqual(g.byTicket.get(t).map((x) => [x.id, x.a, x.b]), [[`${t}-dfy`, 3, 3]]);
  // A round-4 verdict citing the coordinator grant (what T36 and T37 did) is rejected.
  assert.match(messages(validateVerdict(verdict('T36', 4, '"decided-for-you T36-dfy"'), { grants: g })), /covers round 3 only/);
  assert.equal(validateVerdict(verdict('T36', 3, '"decided-for-you T36-dfy"'), { grants: g }).ok, true);
});

// ---- The round gate ----

test('gate: round 1 with no verdicts, round 2 after round 1, no grant needed', () => {
  const empty = runFolder('');
  assert.equal(nextRound('ACME-14', '', path.join(empty, 'evidence')).round, 1);
  let r = gate(empty, 'ACME-14');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 1\n');
  const one = runFolder('', [{ ticket: 'ACME-14', round: 1 }]);
  r = gate(one, 'ACME-14');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 2\n');
});

test('gate: round 3 only with the ticket\'s first accepted extra-round line', () => {
  const two = [{ ticket: 'ACME-14', round: 1 }, { ticket: 'ACME-14', round: 2 }];
  let r = gate(runFolder('', two), 'ACME-14');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /refused: ACME-14 round 3 has no accepted grant/);

  r = gate(runFolder(CONTRACT_LOG, two), 'ACME-14');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 3\ngranted_by: "decided-for-you ACME-14-dfy"\n');
  assert.match(r.stderr, /run-log\.md:2: malformed .*second coordinator grant/);

  // A malformed extra-round line grants nothing; the first accepted one is the grant.
  const t24 = [{ ticket: 'T24', round: 1 }, { ticket: 'T24', round: 2 }];
  r = gate(runFolder(REAL_LOG, t24), 'T24');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /run-log\.md:2: malformed .*extra-round needs "-"/);
  const fixed = `${REAL_LOG}2026-11-11T19:00Z decision T24 decided-for-you: extra-round; -; follow-up -; done-when 2 misses one symlink case\n`;
  r = gate(runFolder(fixed, t24), 'T24');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 3\ngranted_by: "decided-for-you T24-dfy"\n');
});

test('gate: round 4 only with an owner grant', () => {
  const three = [1, 2].map((round) => ({ ticket: 'ACME-14', round }));
  three.push({ ticket: 'ACME-14', round: 3, granted_by: '"decided-for-you ACME-14-dfy"' });
  const onlyDfy = CONTRACT_LOG.split('\n').slice(0, 2).join('\n');
  let r = gate(runFolder(onlyDfy, three), 'ACME-14');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused: ACME-14 round 4 has no accepted grant.*owner-grant line/);

  r = gate(runFolder(CONTRACT_LOG, three), 'ACME-14');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 4\ngranted_by: "owner ACME-14-g1"\n');

  // ACME-19: g1 covers 3-4; round 5 is refused (g2 overlaps, g3 is a list).
  const four = [1, 2, 3, 4].map((round) => ({ ticket: 'ACME-19', round, granted_by: round > 2 ? '"owner ACME-19-g1"' : undefined }));
  r = gate(runFolder(CONTRACT_LOG, four), 'ACME-19');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /run-log\.md:5: malformed .*overlaps ACME-19-g1/);
  assert.match(r.stderr, /run-log\.md:6: malformed .*does not match the owner-grant line pattern/);
  assert.match(r.stderr, /refused: ACME-19 round 5/);
});

test('gate: malformed and free-text grant lines are refused', () => {
  // What happened to T36: round 3 granted by its coordinator grant, round 4 by free text only.
  const t36 = [1, 2].map((round) => ({ ticket: 'T36', round }));
  t36.push({ ticket: 'T36', round: 3, granted_by: '"decided-for-you T36-dfy"' });
  let r = gate(runFolder(REAL_LOG, t36), 'T36');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /run-log\.md:6: free text about a grant, not a grant line; it grants nothing/);
  assert.match(r.stderr, /refused: T36 round 4 has no accepted grant/);
  // A second coordinator line does not grant round 4 either.
  r = gate(runFolder(`${REAL_LOG}2026-11-11T19:00Z decision T36 decided-for-you: extra-round; -; follow-up -; one more round\n`, t36), 'T36');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /second coordinator grant for T36/);
  // Near-miss owner grants are refused with their line.
  for (const bad of ['owner-grant: g1; rounds 4, 5; x', 'Owner grant: g1; rounds 4; x', 'owner-grant: g1; rounds 4-4; x']) {
    r = gate(runFolder(`${REAL_LOG}2026-11-11T19:00Z decision T36 ${bad}\n`, t36), 'T36');
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /run-log\.md:12: malformed/, bad);
  }
  // The well-formed owner grant is accepted.
  r = gate(runFolder(`${REAL_LOG}2026-11-11T21:34Z decision T36 owner-grant: g1; rounds 4; the owner allowed a fourth round\n`, t36), 'T36');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 4\ngranted_by: "owner T36-g1"\n');
});

test('gate: usage, missing inputs and unreadable verdicts fail loudly', () => {
  const run = runFolder('');
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'rounds', 'ACME-14'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'rounds', '--run-log', 'x', '--evidence', 'y'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'rounds', 'ACME-14', '--run-log', 'x', '--evidence', 'y', '--force', 'z'], { encoding: 'utf8' }).status, 2);
  let r = spawnSync(process.execPath, [SCRIPT, 'rounds', 'ACME-14', '--run-log', path.join(run, 'none.md'), '--evidence', path.join(run, 'evidence')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused: ENOENT|refused: .*none\.md/);
  r = spawnSync(process.execPath, [SCRIPT, 'rounds', 'ACME-14', '--run-log', path.join(run, 'run-log.md'), '--evidence', path.join(run, 'nope')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  r = gate(run, '../x');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a ticket id/);
  const broken = path.join(run, 'evidence', 'ACME-14', sha('b'));
  fs.mkdirSync(broken, { recursive: true });
  fs.writeFileSync(path.join(broken, 'verdict.md'), '---\nround: 03\n---\n');
  r = gate(run, 'ACME-14');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read the round of/);
});

// ---- validate and finish with the run folder ----

test('validate: an extra round is checked against the run folder it sits in, never assumed granted', () => {
  const run = runFolder(CONTRACT_LOG, [
    { ticket: 'ACME-14', round: 3, granted_by: '"decided-for-you ACME-14-dfy"', sha: sha('3') },
    { ticket: 'ACME-14', round: 4, granted_by: '"owner ACME-14-g1"', sha: sha('4') },
    { ticket: 'ACME-14', round: 4, granted_by: '"owner ACME-14-g1"', sha: sha('5') },
  ]);
  const file = (c) => path.join(run, 'evidence', 'ACME-14', sha(c), 'verdict.md');
  const v = (args) => spawnSync(process.execPath, [SCRIPT, 'validate', ...args], { encoding: 'utf8' });
  let r = v([file('3')]);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /\(round 3, 48 min\)/);
  r = v([file('4')]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /verdict\.md:4: error: another verdict of ACME-14 already has round 4/);

  // Outside a run folder: refused unless --run-log and --evidence are given.
  const loose = path.join(tmp(), 'verdict.md');
  fs.copyFileSync(file('3'), loose);
  r = v([loose]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /can't be checked without the run log/);
  assert.match(r.stdout, /without the ticket's other verdicts/);
  r = v([loose, '--run-log', path.join(run, 'run-log.md'), '--evidence', path.join(run, 'evidence')]);
  assert.equal(r.status, 1, 'the copy is a second round-3 verdict of ACME-14');
  assert.match(r.stdout, /already has round 3/);
  // Any folder that is not an evidence root is refused, never read as "no verdicts".
  r = v([loose, '--run-log', path.join(run, 'run-log.md'), '--evidence', path.join(tmp())]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /not an evidence root/);
  // An evidence/ folder that is not the run log's sibling is refused too (fix round 2).
  const emptyRoot = path.join(tmp(), 'evidence');
  fs.mkdirSync(emptyRoot);
  r = v([loose, '--run-log', path.join(run, 'run-log.md'), '--evidence', emptyRoot]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /is not the evidence root of/);
  const fresh = runFolder(CONTRACT_LOG);
  r = v([loose, '--run-log', path.join(fresh, 'run-log.md'), '--evidence', path.join(fresh, 'evidence')]);
  assert.equal(r.status, 0, r.stdout);
  // Rounds 1 and 2 need neither.
  const first = path.join(tmp(), 'verdict.md');
  fs.writeFileSync(first, VALID);
  assert.equal(v([first]).status, 0);
});

test('finish: an extra round reads the run folder\'s run-log.md and evidence/', () => {
  const run = runFolder(CONTRACT_LOG, [{ ticket: 'ACME-14', round: 4, granted_by: '"decided-for-you ACME-14-dfy"', sha: sha('4') }]);
  const bad = finishBundle(path.join(run, 'evidence', 'ACME-14', sha('4')));
  assert.equal(bad.ok, false);
  assert.match(bad.errors.map((e) => e.message).join('\n'), /covers round 3 only/);

  const good = runFolder(CONTRACT_LOG, [{ ticket: 'ACME-14', round: 4, granted_by: '"owner ACME-14-g1"', sha: sha('4') }]);
  const ok = finishBundle(path.join(good, 'evidence', 'ACME-14', sha('4')));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  const noLog = runFolder('', [{ ticket: 'ACME-14', round: 4, granted_by: '"owner ACME-14-g1"', sha: sha('4') }]);
  fs.rmSync(path.join(noLog, 'run-log.md'));
  const missing = finishBundle(path.join(noLog, 'evidence', 'ACME-14', sha('4')));
  assert.match(missing.errors.map((e) => e.message).join('\n'), /cannot read the run log/);
});

// ---- The contracts' own examples ----

test('run-log.md: its example lines never give one ticket two coordinator grants', () => {
  const doc = fs.readFileSync(path.resolve(here, '../../docs/contracts/run-log.md'), 'utf8');
  const blocks = [...doc.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1]);
  const lines = blocks.join('').split('\n').filter((l) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}T\S+ /.test(l));
  assert.ok(lines.length > 10);
  const g = readGrants(lines.join('\n'));
  assert.deepEqual(g.malformed, []);
  const dfy = lines.filter((l) => / decided-for-you: extra-round;/.test(l)).map((l) => l.split(' ')[2]);
  assert.equal(new Set(dfy).size, dfy.length, `two extra-round lines for one ticket: ${dfy.join(', ')}`);
  assert.deepEqual(g.byTicket.get('ACME-14').map((x) => x.id), ['ACME-14-dfy', 'ACME-14-g1']);
  // Both grammars in the contract are the ones the validator uses.
  assert.ok(doc.includes(OWNER_GRANT_LINE_RE.source.replace(/\\\//g, '/')));
  assert.ok(doc.includes(DFY_LINE_RE.source));
});

test('evidence.md: its example run-log lines are the fixture, and its regexes are the validator\'s', () => {
  const doc = fs.readFileSync(path.resolve(here, '../../docs/contracts/evidence.md'), 'utf8');
  for (const line of CONTRACT_LOG.trim().split('\n')) assert.ok(doc.includes(line), line);
  for (const re of [OWNER_GRANT_LINE_RE, GRANTED_BY_DFY_RE, GRANTED_BY_OWNER_RE]) assert.ok(doc.includes(re.source), re.source);
});

// ---- Fix round 1: what counts as the ticket's verdicts (unknown never counts as none) ----

/** T36 with rounds 1-3 (3 granted); the gate must refuse round 4. */
function t36Run(log = REAL_LOG) {
  return runFolder(log, [1, 2, 3].map((round) => ({ ticket: 'T36', round, granted_by: round === 3 ? '"decided-for-you T36-dfy"' : undefined })));
}
// With an owner grant for round 4, a clean tree passes the gate, so each refusal below
// comes from the tree's shape, not from a missing grant.
const GRANTED_LOG = `${REAL_LOG}2026-11-11T21:34Z decision T36 owner-grant: g1; rounds 4; the owner allowed a fourth round\n`;
const gateAt = (run, ticket, evidence) => spawnSync(process.execPath, [SCRIPT, 'rounds', ticket, '--run-log', path.join(run, 'run-log.md'), '--evidence', evidence], { encoding: 'utf8' });

test('fix 1: --evidence pointing at the run folder is refused, not read as round 1', () => {
  const run = t36Run();
  const r = gateAt(run, 'T36', run);
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /refused: .*not an evidence root/);
});

test('fix 1: --evidence pointing at a ticket folder is refused', () => {
  const run = t36Run();
  const r = gateAt(run, 'T36', path.join(run, 'evidence', 'T36'));
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /refused: .*not an evidence root/);
});

test('fix 1: an evidence root holding a file or a non-ticket entry is refused', () => {
  const cases = [
    ['run-log.md', (p) => fs.writeFileSync(p, '')],
    [sha('a'), (p) => fs.mkdirSync(p)],
    ['.hidden', (p) => fs.mkdirSync(p)],
    ['T99', (p) => fs.symlinkSync(tmp(), p)],
  ];
  for (const [name, make] of cases) {
    const run = t36Run();
    make(path.join(run, 'evidence', name));
    const r = gate(run, 'T36');
    assert.equal(r.status, 1, name);
    assert.equal(r.stdout, '', name);
    assert.match(r.stderr, /refused: .*(not a ticket folder|symbolic link)/, name);
  }
});

test('fix 1: no ticket folder gives round 1 only when the run log has no verification of the ticket', () => {
  for (const line of ['verifying T36 round 1 on 4ed3044', 'verified T36 PASS round 1 on 4ed3044', 'failed T36 round 1 on 4ed3044: done-when 2']) {
    const run = runFolder(`${REAL_LOG}2026-11-11T12:00Z ${line}\n`);
    const r = gate(run, 'T36');
    assert.equal(r.status, 1, line);
    assert.equal(r.stdout, '', line);
    assert.match(r.stderr, /refused: T36 has no folder in .* but the run log has a verification of it \(line 12\)/, line);
  }
  // Another ticket's verification does not count.
  const other = runFolder(`${REAL_LOG}2026-11-11T12:00Z verifying T361 round 1 on 4ed3044\n`);
  assert.equal(gate(other, 'T36').stdout, 'round: 1\n');
});

test('fix 2: a clean tree with an owner grant passes the gate (baseline for the refusals)', () => {
  const r = gate(t36Run(GRANTED_LOG), 'T36');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 4\ngranted_by: "owner T36-g1"\n');
});

test('fix 2: a symlinked bundle folder is refused by the gate and by validate', () => {
  const run = t36Run(GRANTED_LOG);
  const ticketDir = path.join(run, 'evidence', 'T36');
  const real = path.join(tmp(), sha('3'));
  fs.renameSync(path.join(ticketDir, sha('3')), real);
  fs.symlinkSync(real, path.join(ticketDir, sha('3')));
  const r = gate(run, 'T36');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: .*symbolic link/);
  // A second round-3 verdict on another commit, citing the same grant, is rejected.
  const second = path.join(ticketDir, sha('9'));
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, 'verdict.md'), verdict('T36', 3, '"decided-for-you T36-dfy"').replace(/^commit: .*$/m, `commit: "${sha('9')}"`));
  const v = spawnSync(process.execPath, [SCRIPT, 'validate', path.join(second, 'verdict.md')], { encoding: 'utf8' });
  assert.equal(v.status, 1, v.stdout);
  assert.match(v.stdout, /symbolic link/);
});

test('fix 2: a symlinked ticket folder or verdict.md is refused', () => {
  const run = t36Run(GRANTED_LOG);
  const file = path.join(run, 'evidence', 'T36', sha('3'), 'verdict.md');
  const elsewhere = path.join(tmp(), 'verdict.md');
  fs.renameSync(file, elsewhere);
  fs.symlinkSync(elsewhere, file);
  let r = gate(run, 'T36');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused: .*symbolic link/);

  const run2 = t36Run(GRANTED_LOG);
  const moved = path.join(tmp(), 'T36');
  fs.renameSync(path.join(run2, 'evidence', 'T36'), moved);
  fs.symlinkSync(moved, path.join(run2, 'evidence', 'T36'));
  r = gate(run2, 'T36');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused: .*symbolic link/);
});

test('fix 2: a bundle with no verdict.md, a misnamed one, or a non-SHA entry is refused', () => {
  const cases = [
    ['no verdict.md', (d) => fs.mkdirSync(path.join(d, sha('8')))],
    ['VERDICT.md only', (d) => {
      fs.mkdirSync(path.join(d, sha('8')));
      fs.writeFileSync(path.join(d, sha('8'), 'VERDICT.md'), verdict('T36', 4, '"owner T36-g1"'));
    }],
    ['verdict.md is a folder', (d) => fs.mkdirSync(path.join(d, sha('8'), 'verdict.md'), { recursive: true })],
    ['short SHA folder', (d) => fs.mkdirSync(path.join(d, '330b136'))],
    ['a file', (d) => fs.writeFileSync(path.join(d, 'notes.txt'), 'x')],
  ];
  for (const [name, make] of cases) {
    const run = t36Run(GRANTED_LOG);
    make(path.join(run, 'evidence', 'T36'));
    const r = gate(run, 'T36');
    assert.equal(r.status, 1, name);
    assert.equal(r.stdout, '', name);
    assert.match(r.stderr, /refused: /, name);
  }
});

// ---- Fix round 2: the count is closed by construction ----

const VERIFY_LOG = fs.readFileSync(path.join(here, 'fixtures', 'run-log-verifications.md'), 'utf8');
const rounds = (t) => {
  const r = runLogRounds(VERIFY_LOG, t);
  return { rounds: Object.fromEntries(r.rounds), unknown: r.unknown };
};

test('fix 3: runLogRounds reads every real verification form, and nothing else', () => {
  assert.deepEqual(rounds('T36'), { rounds: { 1: 15, 2: 17, 3: 19, 4: 22 }, unknown: [13] }, 'built ...; verifying T36 [round n], verified T36 FAIL round n; not "started", not "failed ... merge check"');
  assert.deepEqual(rounds('T00'), { rounds: { 1: 3, 2: 4, 5: 6 }, unknown: [] }, 'verifying T00 round 5 (final)');
  assert.deepEqual(rounds('T01'), { rounds: {}, unknown: [2] }, 'verified T01 PASS on <sha>');
  assert.deepEqual(rounds('T10'), { rounds: { 2: 8 }, unknown: [] }, 'verified T10 PASS round 2');
  assert.deepEqual(rounds('T48'), { rounds: { 1: 16 }, unknown: [] }, 'verified T48 pass round 1');
  assert.deepEqual(rounds('T26'), { rounds: {}, unknown: [14] }, 'built T26 commit <sha>; verifying T26');
  assert.deepEqual(rounds('T22'), { rounds: {}, unknown: [9] }, 'verifying T20 T22 T25 T23');
  assert.deepEqual(rounds('T06'), { rounds: { 3: 10 }, unknown: [] }, 'verifying T24 round 3, T06 round 3');
  assert.deepEqual(rounds('T24'), { rounds: { 3: 10 }, unknown: [] });
  assert.deepEqual(rounds('T33'), { rounds: {}, unknown: [11] }, 'verifying T33, T35 round 2');
  assert.deepEqual(rounds('T35'), { rounds: { 2: 11 }, unknown: [] });
  assert.deepEqual(rounds('T49'), { rounds: { 2: 21 }, unknown: [] }, 'started ...; verifying T49 round 2');
  assert.deepEqual(rounds('T3'), { rounds: {}, unknown: [] }, 'T36 is not T3');
  assert.deepEqual(rounds('T39'), { rounds: {}, unknown: [] }, '"verifying all three" names no ticket');
  // The form skills/build/SKILL.md step 6 writes.
  const skill = runLogRounds('2026-11-12T09:00Z verifying ACME-14 verifier launched, round 3 on 3f2a9c1\n2026-11-12T09:30Z verifying ACME-14 verifier launched on 3f2a9c1', 'ACME-14');
  assert.deepEqual(Object.fromEntries(skill.rounds), { 3: 1 });
  assert.deepEqual(skill.unknown, [2]);
});

/** T36's real verification lines with the bundles of the given rounds (record: false; the log says it all). */
function t36Real(bundleRounds, extra = '') {
  const vs = bundleRounds.map((round) => ({ ticket: 'T36', round, granted_by: round === 3 ? '"decided-for-you T36-dfy"' : round === 4 ? '"owner T36-g1"' : undefined }));
  return runFolder(`${VERIFY_LOG}${extra}`, vs, { record: false });
}

test('fix 3: the real T36 record with all four bundles counts round 5', () => {
  const r = gate(t36Real([1, 2, 3, 4], '2026-11-11T21:34Z decision T36 owner-grant: g1; rounds 4-5; the owner allowed two more rounds\n'), 'T36');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 5\ngranted_by: "owner T36-g1"\n');
});

test('fix 3: T36 with its round-3 and round-4 bundles missing is refused, naming the run-log line', () => {
  const r = gate(t36Real([1, 2]), 'T36');
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /refused: the run log records round 3 of T36 \(line 19\), but the evidence has no verdict for that round/);
});

test('fix 3: an empty ticket folder with recorded rounds is refused', () => {
  const run = t36Real([]);
  fs.mkdirSync(path.join(run, 'evidence', 'T36'));
  const r = gate(run, 'T36');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: T36 has no verdicts in .*but the run log has a verification of it \(line 13\)/);
});

test('fix 3: T26 form (built ...; verifying T26) with the folder missing is refused', () => {
  const r = gate(runFolder(VERIFY_LOG), 'T26');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: T26 has no folder in .*line 14/);
});

test('fix 3: T39 form (a bundle the run log never names) is refused, naming the bundle', () => {
  const r = gate(runFolder(VERIFY_LOG, [{ ticket: 'T39', round: 1 }], { record: false }), 'T39');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: .*T39\/1{40}\/verdict\.md \(round 1\) has no record in the run log/);
});

test('fix 3: a recorded round with no number counts as one verification, never zero', () => {
  // T26: one unnumbered record and its round-1 bundle: next is round 2.
  const r = gate(runFolder(VERIFY_LOG, [{ ticket: 'T26', round: 1 }], { record: false }), 'T26');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 2\n');
});

test('fix 3: a different evidence root is refused, even a well-formed one', () => {
  const run = t36Real([1, 2, 3, 4]);
  const other = runFolder('', [{ ticket: 'T36', round: 1 }]);
  const r = gateAt(run, 'T36', path.join(other, 'evidence'));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: .* is not the evidence root of .*run-log\.md; --evidence must be the run folder's own evidence\//);
});

test('fix 3: a verdict filed under another ticket is refused by rounds and validate', () => {
  // T1's round-3 verdict filed under T2.
  const log = [
    '2026-11-11T10:00Z decision T1 decided-for-you: extra-round; -; follow-up -; done-when 1 misses one form',
    '2026-11-11T09:00Z verified T2 FAIL round 1 on 1111111',
  ].join('\n');
  const run = runFolder(log, [{ ticket: 'T1', round: 1 }, { ticket: 'T1', round: 2 }]);
  const misfiled = path.join(run, 'evidence', 'T2', sha('3'));
  fs.mkdirSync(misfiled, { recursive: true });
  fs.writeFileSync(path.join(misfiled, 'verdict.md'), verdict('T1', 3, '"decided-for-you T1-dfy"').replace(/^commit: .*$/m, `commit: "${sha('3')}"`));
  for (const t of ['T1', 'T2']) {
    const r = gate(run, t);
    assert.equal(r.status, 1, `${t}: ${r.stdout}`);
    assert.match(r.stderr, /is filed under T2 but its ticket is "T1"/, t);
  }
  let v = spawnSync(process.execPath, [SCRIPT, 'validate', path.join(misfiled, 'verdict.md')], { encoding: 'utf8' });
  assert.equal(v.status, 1, v.stdout);
  assert.match(v.stdout, /ticket is "T1" but the verdict is filed under T2/);
  // A second round-3 verdict of T1 on the same grant, in T1's own folder, is rejected.
  const second = path.join(run, 'evidence', 'T1', sha('9'));
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, 'verdict.md'), verdict('T1', 3, '"decided-for-you T1-dfy"').replace(/^commit: .*$/m, `commit: "${sha('9')}"`));
  v = spawnSync(process.execPath, [SCRIPT, 'validate', path.join(second, 'verdict.md')], { encoding: 'utf8' });
  assert.equal(v.status, 1, v.stdout);
  assert.match(v.stdout, /filed under T2 but its ticket is "T1"/);
});

test('fix 3: a verdict whose commit is not its folder\'s SHA is refused by rounds and validate', () => {
  const run = runFolder('', [{ ticket: 'T1', round: 1 }]);
  const file = path.join(run, 'evidence', 'T1', sha('1'), 'verdict.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^commit: .*$/m, `commit: "${sha('2')}"`));
  const r = gate(run, 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /is filed under commit 1{40} but its commit is "2{40}"/);
  const v = spawnSync(process.execPath, [SCRIPT, 'validate', file], { encoding: 'utf8' });
  assert.equal(v.status, 1, v.stdout);
  assert.match(v.stdout, /commit does not match the bundle folder/);
});

test('fix 3: an unreadable old verdict of another ticket does not block; one of this ticket does', () => {
  const run = runFolder('', [{ ticket: 'T1', round: 1 }]);
  const old = path.join(run, 'evidence', 'T0', sha('0'));
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'verdict.md'), `---\nticket: T0\ncommit: ${sha('0')}\nround: 1\n---\n`);
  let r = gate(run, 'T1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 2\n');
  fs.writeFileSync(path.join(old, 'verdict.md'), `---\nticket: T1\ncommit: ${sha('0')}\nround: 1\n---\n`);
  r = gate(run, 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /it may be a verdict of T1/);
});

test('fix 4 (fails safe): .DS_Store and other dotfiles in the root or a ticket folder are ignored', () => {
  const run = t36Run(GRANTED_LOG);
  fs.writeFileSync(path.join(run, 'evidence', '.DS_Store'), 'x');
  fs.writeFileSync(path.join(run, 'evidence', 'T36', '.DS_Store'), 'x');
  fs.writeFileSync(path.join(run, 'evidence', 'T36', '.notes'), 'x');
  const r = gate(run, 'T36');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 4\ngranted_by: "owner T36-g1"\n');
});

test('fix 4: a dot entry that is a symbolic link or a folder is still refused', () => {
  for (const [where, make] of [
    ['root link', (run) => fs.symlinkSync(tmp(), path.join(run, 'evidence', '.DS_Store'))],
    ['ticket link', (run) => fs.symlinkSync(tmp(), path.join(run, 'evidence', 'T36', '.x'))],
    ['ticket dot folder', (run) => fs.mkdirSync(path.join(run, 'evidence', 'T36', '.hidden'))],
  ]) {
    const run = t36Run(GRANTED_LOG);
    make(run);
    const r = gate(run, 'T36');
    assert.equal(r.status, 1, where);
    assert.match(r.stderr, /refused: .*(symbolic link|not a bundle folder|not a ticket folder)/, where);
  }
});

// ---- T56: every verification record counts as one round, numbered or not ----
// One test per probe of the T52 round-3 verdict (A to A5), plus the pairing and range rules.

const V1 = '2026-11-11T10:10Z verified T1 FAIL round 1 on 1111111';
const V2 = '2026-11-11T10:20Z verified T1 FAIL round 2 on 2222222';
const G1 = '2026-11-11T10:30Z decision T1 decided-for-you: extra-round; -; follow-up -; done-when 1 narrow';
const DFY1 = '"decided-for-you T1-dfy"';
/** A run folder whose run log is exactly `lines` (no records added) and T1 verdicts of the given rounds. */
const t1Run = (lines, vs) => runFolder(`${lines.join('\n')}\n`, vs.map((v) => (typeof v === 'number' ? { ticket: 'T1', round: v, granted_by: v === 3 ? DFY1 : undefined } : { ticket: 'T1', ...v })), { record: false });
const UNNUMBERED = /refused: the run log records a verification of T1 with no round number \(line (\d+)\); it is round (\d+) or later, but no verdict of T1 of round \2 or later is left for it; the evidence and the run log disagree/;
const unnumbered = (stderr) => UNNUMBERED.exec(stderr)?.slice(1, 3);

test('T56 probe A: an unnumbered round-3 record ("built T1 round 3 ...; verifying T1") with its bundle lost is refused', () => {
  const run = t1Run([V1, V2, G1, '2026-11-11T10:40Z built T1 round 3 commit 3333333; verifying T1', '2026-11-11T10:50Z merged T1 abc on dev'], [1, 2]);
  const r = gate(run, 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, '');
  assert.deepEqual(unnumbered(r.stderr), ['4', '3'], r.stderr);
  // With the round-3 bundle in place the same log moves on: round 4 needs an owner grant.
  const w = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z built T1 round 3 commit 3333333; verifying T1'], [1, 2, 3]), 'T1');
  assert.equal(w.status, 1, w.stdout);
  assert.match(w.stderr, /refused: T1 round 4 has no accepted grant/);
});

test('T56 probe A2: the build skill\'s "verifying T1 verifier launched on <sha>" with no round, bundle lost, is refused', () => {
  const r = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z verifying T1 verifier launched on 3333333'], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['4', '3'], r.stderr);
});

test('T56 probe A3: an owner range is consumed one round per record, numbered or not', () => {
  const OG = '2026-11-11T10:45Z decision T1 owner-grant: g1; rounds 4-5; owner said yes';
  const V3 = '2026-11-11T10:40Z verified T1 FAIL round 3 on 3333333';
  const R4 = '2026-11-11T10:50Z verifying T1';
  const R5 = '2026-11-11T11:10Z verifying T1';
  const g1 = '"owner T1-g1"';
  // Round-4 record unnumbered, its bundle lost: round 4 is not offered again.
  let r = gate(t1Run([V1, V2, G1, V3, OG, R4], [1, 2, 3]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['6', '4'], r.stderr);
  // With its round-4 verdict: round 5 on g1.
  r = gate(t1Run([V1, V2, G1, V3, OG, R4], [1, 2, 3, { round: 4, granted_by: g1 }]), 'T1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 5\ngranted_by: "owner T1-g1"\n');
  // A second unnumbered record is round 5 or later: with no verdict for it, refused.
  r = gate(t1Run([V1, V2, G1, V3, OG, R4, R5], [1, 2, 3, { round: 4, granted_by: g1 }]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['7', '5'], r.stderr);
  // With both verdicts the range is used up: round 6 has no grant.
  r = gate(t1Run([V1, V2, G1, V3, OG, R4, R5], [1, 2, 3, { round: 4, granted_by: g1 }, { round: 5, granted_by: g1 }]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: T1 round 6 has no accepted grant/);
});

test('T56 probe A4 (control): a numbered round-3 record with its bundle lost is still refused', () => {
  const r = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z verifying T1 round 3 on 3333333'], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: the run log records round 3 of T1 \(line 4\), but the evidence has no verdict for that round/);
});

test('T56 probe A5: the third verification\'s verdict says round: 2 (the T06/T07/T09 pattern) and is refused', () => {
  const r = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z built T1 round 3 commit 3333333; verifying T1'], [1, 2, { round: 2, sha: sha('3') }]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['4', '3'], r.stderr);
});

test('T56: a verdict round lower than the count of earlier records is refused', () => {
  // Three verifications, none numbered: rounds 1, 2 and 3 or later.
  const lines = ['2026-11-11T10:00Z verifying T1', '2026-11-11T10:10Z verifying T1', '2026-11-11T10:20Z verifying T1'];
  let r = gate(t1Run(lines, [1, 2, { round: 2, sha: sha('9') }]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['3', '3'], r.stderr);
  r = gate(t1Run(lines, [1, 1, 1].map((round, i) => ({ round, sha: sha(String(i + 1)) }))), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['2', '2'], r.stderr);
  // Each record matched by a verdict of at least its round: round 4 is next (no grant here).
  r = gate(t1Run([...lines, G1], [1, 2, 3]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: T1 round 4 has no accepted grant/);
});

test('T56: an unnumbered record after the ticket\'s grant line is at least the grant\'s first round', () => {
  // The round-2 record is missing; the record after the dfy line is round 3 or later.
  const r = gate(t1Run([V1, G1, '2026-11-11T10:40Z verifying T1'], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['3', '3'], r.stderr);
});

test('T56: a verifying line and the verified or failed line that closes it are one verification', () => {
  // The real T53/T55 form: "built T53 commit <sha>; verifying T53", then "verified T53 FAIL round 1".
  let r = gate(t1Run(['2026-11-11T22:22Z built T1 commit 30431e5; verifying T1', '2026-11-11T22:33Z verified T1 FAIL round 1 on 30431e5 (fails open)'], [1]), 'T1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 2\n');
  // Numbered verifying, unnumbered verified (T01's "verified T01 PASS on <sha>").
  r = gate(t1Run(['2026-11-11T10:00Z verifying T1 round 1 on 1111111', '2026-11-11T10:20Z verified T1 PASS on 1111111'], [1]), 'T1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 2\n');
  // Neither numbered, closed by "failed T1 round 1" and by "verified T1 FAIL on <sha>".
  r = gate(t1Run(['2026-11-11T10:00Z verifying T1', '2026-11-11T10:20Z failed T1 round 1 on 1111111: done-when 2', '2026-11-11T10:30Z verifying T1', '2026-11-11T10:50Z verified T1 FAIL on 2222222'], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: T1 round 3 has no accepted grant/);
});

test('T56 (fails safe): an unnumbered restart counts as another verification', () => {
  // Two "verifying T1" lines with no verified line between them: two rounds, never one.
  const r = gate(t1Run(['2026-11-11T10:00Z verifying T1', '2026-11-11T10:05Z verifying T1'], [1]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['2', '2'], r.stderr);
  // A numbered restart keeps its round.
  const n = gate(t1Run(['2026-11-11T10:00Z verifying T1 round 1', '2026-11-11T10:05Z verifying T1 round 1', V1], [1]), 'T1');
  assert.equal(n.status, 0, n.stderr);
  assert.equal(n.stdout, 'round: 2\n');
});

test('T56: runLogRounds lists each verification once, with the round it is at least', () => {
  const ev = (t, text = VERIFY_LOG) => runLogRounds(text, t).verifications.map((v) => [v.line, v.round, v.atLeast]);
  // T36: line 13 is closed by line 15 (round 1); numbered rounds after it.
  assert.deepEqual(ev('T36'), [[13, 1, 1], [17, 2, 2], [19, 3, 3], [22, 4, 4]]);
  assert.deepEqual(ev('T01'), [[2, null, 1]]);
  assert.deepEqual(ev('T26'), [[14, null, 1]]);
  assert.deepEqual(ev('T39'), []);
  const log = [V1, V2, G1, '2026-11-11T10:40Z built T1 round 3 commit 3333333; verifying T1', '2026-11-11T10:45Z decision T1 owner-grant: g1; rounds 5-6; owner', '2026-11-11T10:50Z verifying T1'].join('\n');
  assert.deepEqual(ev('T1', log), [[1, 1, 1], [2, 2, 2], [4, null, 3], [6, null, 5]]);
});

test('T56: the real T53 records give the next round, or refuse while round 3 is in flight', () => {
  const T53 = [
    '2026-11-11T22:22Z built T53 commit 30431e5; verifying T53',
    '2026-11-11T22:33Z verified T53 FAIL round 1 on 30431e5 (argument interpolation runs commands; heading look-alikes; fails open)',
    '2026-11-11T22:40Z built T53 fix round 1 commit 853d8f0; verifying T53 round 2',
    '2026-11-11T22:52Z verified T53 FAIL round 2 on 853d8f0 (lone CR, blockquote setext, title heading mid-body; fails open)',
    '2026-11-11T22:52Z decision T53 decided-for-you: extra-round; -; follow-up -; done-when 1 heading detection misses lone CR, blockquote setext and a repeated title heading',
    '2026-11-11T22:52Z started T53 fix round 2, extra grammar round',
  ];
  const two = [1, 2].map((round) => ({ ticket: 'T53', round }));
  let r = gate(runFolder(`${T53.join('\n')}\n`, two, { record: false }), 'T53');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 3\ngranted_by: "decided-for-you T53-dfy"\n');
  const launched = [...T53, '2026-11-11T22:58Z built T53 round 3 commit 449b9be; verifying T53 round 3 (last)'];
  r = gate(runFolder(`${launched.join('\n')}\n`, two, { record: false }), 'T53');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /records round 3 of T53 \(line 7\)/);
});

// ---- T56 fix round 1: "; verified" and "; failed" segments are records too ----

test('T56 probe N14: a round recorded only as a second "; verified T1" segment, bundle lost, is refused', () => {
  const seg = '2026-11-11T10:40Z verified T2 PASS round 2; verified T1 FAIL round 3 on 3333333';
  const r = gate(t1Run([V1, V2, G1, seg], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /refused: the run log records round 3 of T1 \(line 4\), but the evidence has no verdict for that round/);
  // With the round-3 bundle in place the gate moves on to the round-4 grant refusal.
  const ok = gate(t1Run([V1, V2, G1, seg], [1, 2, 3]), 'T1');
  assert.equal(ok.status, 1, ok.stdout);
  assert.match(ok.stderr, /refused: T1 round 4 has no accepted grant/);
  // Unnumbered, the segment still counts: round 3 or later.
  const un = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z verified T2 PASS round 2; verified T1 FAIL on 3333333'], [1, 2]), 'T1');
  assert.equal(un.status, 1, un.stdout);
  assert.deepEqual(unnumbered(un.stderr), ['4', '3'], un.stderr);
});

test('T56: a "; failed T1 round <n>" segment is a record; a "; failed" segment with no round is not', () => {
  const r = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z merged T2 on dev; failed T1 round 3 on 3333333: done-when 1'], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /records round 3 of T1 \(line 4\)/);
  assert.deepEqual(runLogRounds('2026-11-11T10:40Z merged T2 on dev; failed T1 merge check fails', 'T1').verifications, []);
});

test('T56: every segment form of the real run log is read as written', () => {
  // Copies of real lines (run log 2026-11-11): line 232 and the "; verifying" segment forms.
  const log = [
    '2026-11-11T08:25Z verified T22 PASS round 2; verified T06 FAIL round 1 (fails safe; jams writes after a claim)',
    '2026-11-11T04:35Z built T05 commit 5def137; verifying',
    '2026-11-11T04:35Z built T12 fix round 1 commit 50b0836; verifying round 2',
    '2026-11-11T08:05Z built T07 commit f802996; T22 fix round 1 commit da5d101; T06 continuation commit edff8e4; verifying all three',
    '2026-11-11T08:25Z built T08 commit c2528af; T24 fix round 1 commit 707014e; verifying both',
    '2026-11-11T15:13Z built T09 round 3 commit ab9ba28; verifying T09 round 3',
    '2026-11-11T15:32Z built T36 commit 4ed3044; verifying T36',
    '2026-11-11T17:58Z started T36 fix round 3; verifying T49 round 2; workers: T38 T37 T46 T36',
    '2026-11-11T18:04Z built T36 fix round 3 commit 330b136; verifying T36 round 4 (last)',
  ].join('\n');
  const ev = (t) => runLogRounds(log, t).verifications.map((v) => [v.line, v.round]);
  assert.deepEqual(ev('T06'), [[1, 1]], 'second "; verified" segment');
  assert.deepEqual(ev('T22'), [[1, 2]], 'the line\'s own verified event');
  for (const t of ['T05', 'T12', 'T07', 'T08', 'T24']) assert.deepEqual(ev(t), [], `${t}: a "; verifying" segment that names no ticket counts for none`);
  assert.deepEqual(ev('T09'), [[6, 3]]);
  assert.deepEqual(ev('T36'), [[7, null], [9, 4]], '"; verifying T36", and "workers: T36" is not a record');
  assert.deepEqual(ev('T49'), [[8, 2]]);
});

// ---- T56 fix round 2: historical lines (before the cut-over), one test per round-2 probe ----
// Each probe: rounds 1 and 2 have verdicts, the line under test records round 3 (or 4, 5),
// and that round's bundle is lost. Probe ids are the verdict's (evidence/T56/b4dc8eb...).

const LOST_ROUND = /refused: the run log records round (\d+) of T1 \(line (\d+)\), but the evidence has no verdict for that round/;
const lost = (stderr) => LOST_ROUND.exec(stderr)?.slice(1, 3);
const B12 = [1, 2];

test('T56 probes F1, F1b: a "failed T1" with no round, as a line or a segment, counts', () => {
  for (const line of ['2026-11-11T10:40Z failed T1 on 3333333: done-when 1 fails', '2026-11-11T10:40Z merged T2 on dev; failed T1 on 3333333: done-when 1 fails']) {
    const r = gate(t1Run([V1, V2, G1, line], B12), 'T1');
    assert.equal(r.status, 1, line);
    assert.deepEqual(unnumbered(r.stderr), ['4', '3'], `${line}\n${r.stderr}`);
  }
});

test('T56 probes F2, F2b: a "failed" round not right after the ticket is read', () => {
  for (const line of ['2026-11-11T10:40Z failed T1 on 3333333 round 3: done-when 1', '2026-11-11T10:40Z failed T1 FAIL round 3 on 3333333']) {
    const r = gate(t1Run([V1, V2, G1, line], B12), 'T1');
    assert.equal(r.status, 1, line);
    assert.deepEqual(lost(r.stderr), ['3', '4'], `${line}\n${r.stderr}`);
  }
});

test('T56 probe F3: "...; verifying" naming no ticket, then an unnumbered "failed T1", counts', () => {
  const r = gate(t1Run([V1, V2, G1, '2026-11-11T10:35Z built T1 fix round 2 commit 3333333; verifying', '2026-11-11T10:40Z failed T1 on 3333333: done-when 1'], B12), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['5', '3'], r.stderr);
});

test('T56 probe F4: "verifying T1" closed by an unnumbered "failed T1" is one verification, refused', () => {
  const r = gate(t1Run([V1, V2, G1, '2026-11-11T10:35Z verifying T1', '2026-11-11T10:40Z failed T1 on 3333333: done-when 1'], B12), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['4', '3'], r.stderr);
});

test('T56 probe F5: a merge check "failed T1 merge check ..." is not a verification', () => {
  for (const line of ['2026-11-11T10:25Z failed T1 merge check fails: lint', '2026-11-11T10:25Z failed T1 merge conflict rebasing 1234567 onto 89abcde: src/x.ts']) {
    const r = gate(t1Run([V1, V2, line], B12), 'T1');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /refused: T1 round 3 has no accepted grant/, line);
  }
});

test('T56 probe F6: in an owner range, a round recorded only as an unnumbered "failed" counts', () => {
  const OG = '2026-11-11T10:45Z decision T1 owner-grant: g1; rounds 4-5; owner said yes';
  const V3 = '2026-11-11T10:40Z verified T1 FAIL round 3 on 3333333';
  const r = gate(t1Run([V1, V2, G1, V3, OG, '2026-11-11T10:50Z failed T1 on 4444444: done-when 2'], [1, 2, 3]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['6', '4'], r.stderr);
});

test('T56 probes S1 to S7: segments, multi-ticket lines, capitals and parentheses are records', () => {
  const numbered = [
    ['S1', '2026-11-11T10:40Z merged T2 on dev; failed T1 round 3 on 3333333: done-when 1'],
    ['S3', '2026-11-11T10:40Z verified T2 PASS round 2, T1 FAIL round 3 on 3333333'],
    ['S3b', '2026-11-11T10:40Z verified T2, T1 FAIL round 3 on 3333333'],
    ['S4', '2026-11-11T10:40Z merged T3; verified T2 PASS round 1; verified T1 FAIL round 3 on 3333333'],
    ['S5', '2026-11-11T10:40Z merged T2;Verified T1 FAIL round 3 on 3333333'],
    ['S6', '2026-11-11T10:40Z merged T2 (then verified T1 FAIL round 3 on 3333333)'],
  ];
  for (const [id, line] of numbered) {
    const r = gate(t1Run([V1, V2, G1, line], B12), 'T1');
    assert.equal(r.status, 1, id);
    assert.deepEqual(lost(r.stderr), ['3', '4'], `${id}\n${r.stderr}`);
  }
  const s2 = gate(t1Run([V1, V2, G1, '2026-11-11T10:40Z merged T2; verified T1 FAIL on 3333333'], B12), 'T1');
  assert.deepEqual(unnumbered(s2.stderr), ['4', '3'], `S2\n${s2.stderr}`);
  // S7 (fails safe): free text "; verified T1 by hand" counts as one more verification.
  const s7 = gate(t1Run([V1, '2026-11-11T10:25Z signal T2 note; verified T1 by hand earlier'], [1]), 'T1');
  assert.equal(s7.status, 1, s7.stdout);
  assert.deepEqual(unnumbered(s7.stderr), ['2', '2'], s7.stderr);
});

test('T56 probes M1, M2: "fix round <n>" is never read as the verification\'s round', () => {
  for (const line of ['2026-11-11T10:40Z verified T1 FAIL after fix round 1 on 3333333', '2026-11-11T10:40Z merged T2; verified T1 FAIL after fix round 2 on 3333333']) {
    const r = gate(t1Run([V1, V2, G1, line], B12), 'T1');
    assert.equal(r.status, 1, line);
    assert.deepEqual(unnumbered(r.stderr), ['4', '3'], `${line}\n${r.stderr}`);
  }
});

test('T56 probe G2: an owner range used by segment records, the unnumbered round 5 lost, is refused', () => {
  const OG = '2026-11-11T10:45Z decision T1 owner-grant: g1; rounds 4-5; owner said yes';
  const V3 = '2026-11-11T10:40Z verified T1 FAIL round 3 on 3333333';
  const r = gate(t1Run([V1, V2, G1, V3, OG, '2026-11-11T10:50Z merged T2; verified T1 FAIL round 4 on 4444444', '2026-11-11T10:55Z merged T3; verified T1 FAIL on 5555555'], [1, 2, 3, { round: 4, granted_by: '"owner T1-g1"' }]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(unnumbered(r.stderr), ['7', '5'], r.stderr);
});

test('T56: a ticket named inside another ticket\'s free text is not a record of it', () => {
  // "follow-up T55 blocks T40" in a verified line of T49 records nothing for T40.
  const log = '2026-11-11T22:08Z verified T49 PASS round 3 on eb0f989 (follow-up T55 blocks T40)\n2026-11-11T22:09Z verified T49 PASS round 3; blocks T40, verified by hand\n';
  assert.deepEqual(runLogRounds(log, 'T40').verifications, []);
});

// ---- T56 fix round 2: the record command and the cut-over ----

const C1 = sha('a');
const recordCmd = (run, args) => spawnSync(process.execPath, [SCRIPT, 'record', ...args, '--run-log', path.join(run, 'run-log.md')], { encoding: 'utf8' });
const readLog = (run) => fs.readFileSync(path.join(run, 'run-log.md'), 'utf8');
const TS = '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z';

test('record: appends exactly one fixed-form line and prints it', () => {
  const run = runFolder('2026-11-11T09:00Z approved T1 something', [], { record: false });
  let r = recordCmd(run, ['T1', 'verifying', '--round', '1', '--commit', C1]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^${TS} verification T1 verifying round 1 commit ${C1}\\n$`));
  // The log had no final newline; the record starts on its own line.
  assert.equal(readLog(run), `2026-11-11T09:00Z approved T1 something\n${r.stdout}`);
  r = recordCmd(run, ['T1', 'failed', '--round', '1', '--commit', C1, '--note', 'done-when 2 fails open']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^${TS} verification T1 failed round 1 commit ${C1}; done-when 2 fails open\\n$`));
  assert.equal(readLog(run).split('\n').length, 4);
  // The gate reads both as one verification of round 1.
  fs.mkdirSync(path.join(run, 'evidence', 'T1', C1), { recursive: true });
  fs.writeFileSync(path.join(run, 'evidence', 'T1', C1, 'verdict.md'), verdict('T1', 1).replace(/^commit: .*$/m, `commit: "${C1}"`));
  const g = gate(run, 'T1');
  assert.equal(g.status, 0, g.stderr);
  assert.equal(g.stdout, 'round: 2\n');
});

test('record: refuses a round lower than the current count, from numbered and unnumbered records', () => {
  for (const [log, count] of [[[V1, V2], 2], [[V1, '2026-11-11T10:20Z verifying T1'], 2], [[V1, V2, G1, '2026-11-11T10:40Z failed T1 on 3333333: x'], 3]]) {
    const run = t1Run(log, []);
    const before = readLog(run);
    const low = recordCmd(run, ['T1', 'verifying', '--round', String(count - 1), '--commit', C1]);
    assert.equal(low.status, 1, log.join('\n'));
    assert.match(low.stderr, new RegExp(`round ${count - 1} is lower than T1's current count \\(round ${count}\\)`));
    assert.equal(readLog(run), before, 'nothing written');
    for (const ok of [count, count + 1]) {
      const r = recordCmd(run, ['T1', 'verifying', '--round', String(ok), '--commit', C1]);
      assert.equal(r.status, 0, `${ok}: ${r.stderr}`);
    }
  }
});

test('record: bad input is refused and writes nothing', () => {
  const run = t1Run([V1], []);
  const before = readLog(run);
  for (const args of [
    ['T1', 'passed', '--round', '1', '--commit', C1],
    ['T1', 'verifying', '--round', '0', '--commit', C1],
    ['T1', 'verifying', '--round', '1.5', '--commit', C1],
    ['T1', 'verifying', '--round', '2', '--commit', 'abc1234'],
    ['T1', 'verifying', '--round', '2', '--commit', C1, '--note', 'two\nlines'],
    ['T1', 'verifying', '--round', '2', '--commit', C1, '--note', ' '],
    ['T 1', 'verifying', '--round', '2', '--commit', C1],
    ['T1', 'verifying', '--commit', C1],
    ['T1', '--round', '2', '--commit', C1],
  ]) {
    const r = recordCmd(run, args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
  }
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'record', 'T1', 'verifying', '--round', '2', '--commit', C1], { encoding: 'utf8' }).status, 2, 'no --run-log');
  const missing = spawnSync(process.execPath, [SCRIPT, 'record', 'T1', 'verifying', '--round', '2', '--commit', C1, '--run-log', path.join(tmp(), 'run-log.md')], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot read the run log/);
  assert.equal(readLog(run), before);
});

test('record: takes the run log\'s lock and refuses while another writer holds it', () => {
  const run = t1Run([V1], []);
  const lock = path.join(run, 'run-log.md.lock');
  fs.writeFileSync(lock, `someone ${new Date().toISOString().slice(0, 19)}Z\n`);
  const r = recordCmd(run, ['T1', 'verifying', '--round', '2', '--commit', C1]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /lock busy/);
  assert.equal(readLog(run), `${V1}\n`);
  assert.ok(fs.existsSync(lock), 'another writer\'s lock is left alone');
  fs.rmSync(lock);
  assert.equal(recordCmd(run, ['T1', 'verifying', '--round', '2', '--commit', C1]).status, 0);
  assert.equal(fs.existsSync(lock), false, 'its own lock is removed');
});

const REC = (event, round, note) => `2026-11-12T01:00Z verification T1 ${event} round ${round} commit ${sha(String(round))}${note ? `; ${note}` : ''}`;

test('cut-over: before the first fixed-form record, historical lines count as before', () => {
  // V1 is historical and counted; the fixed records count exactly.
  const lines = [V1, REC('verifying', 2), REC('failed', 2, 'done-when 1 fails open'), G1];
  let r = gate(t1Run(lines, [1, 2]), 'T1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'round: 3\ngranted_by: "decided-for-you T1-dfy"\n', 'the grant line after the cut-over is not a stray line');
  r = gate(t1Run(lines, [2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /records round 1 of T1 \(line 1\)/);
  // A historical free-text line before the cut-over does not refuse.
  r = gate(t1Run(['2026-11-11T10:00Z started T1 fix round 1', V1, REC('verified', 2)], [1, 2]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: T1 round 3 has no accepted grant/);
});

test('cut-over: after it, any other line naming the ticket with a verification word refuses, naming the line', () => {
  const head = [V1, REC('verifying', 2), REC('verified', 2)];
  for (const line of [
    '2026-11-12T02:00Z verified T1 FAIL round 3 on 3333333',
    '2026-11-12T02:00Z started T1 fix round 2',
    '2026-11-12T02:00Z built t1 commit 3333333; Verifying',
    '2026-11-12T02:00Z merged T2; T1 passes',
    '2026-11-12T02:00Z decision T1 verdict lost',
    '2026-11-12T02:00Z decision T1: failure noted',
    '# T1 round 3 notes',
    '  T1 verified by hand',
    `2026-11-12T02:00Z verification T1 verified round 3 commit ${sha('3').slice(0, 7)}`,
    `2026-11-12T02:00Z verification T1 verified round three commit ${sha('3')}`,
    `2026-11-12T02:00Z verification T2 verified round 1 commit ${sha('3')}; T1 failed too`,
  ]) {
    const r = gate(t1Run([...head, line], [1, 2]), 'T1');
    assert.equal(r.status, 1, line);
    assert.match(r.stderr, /refused: run-log\.md line 4 names T1 with a verification word but is not a verification record/, `${line}\n${r.stderr}`);
  }
  // Lines that name the ticket without a verification word, or another ticket only, are fine.
  for (const line of ['2026-11-12T02:00Z merged T1 as abc1234', '2026-11-12T02:00Z verified T10 FAIL round 1', '2026-11-12T02:00Z approved T1-x round gate']) {
    const r = gate(t1Run([...head, line], [1, 2]), 'T1');
    assert.equal(r.status, 1, line);
    assert.match(r.stderr, /refused: T1 round 3 has no accepted grant/, `${line}\n${r.stderr}`);
  }
});

test('cut-over: a malformed "verification" line refuses its ticket even before any fixed record', () => {
  const r = gate(t1Run([V1, `2026-11-12T02:00Z verification T1 verifying round 2 commit ${sha('2').slice(0, 7)}`], [1]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /run-log\.md line 2 names T1 with a verification word but is not a verification record/);
});

test('cut-over: records count exactly, a lost bundle of a recorded round is refused', () => {
  const r = gate(t1Run([REC('verifying', 1), REC('verified', 1), REC('verifying', 2), REC('failed', 2)], [1]), 'T1');
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(lost(r.stderr), ['2', '3']);
  assert.deepEqual(runLogRounds([REC('verifying', 1), REC('verified', 1)].join('\n'), 'T1').verifications.map((v) => [v.line, v.round]), [[1, 1]]);
});
