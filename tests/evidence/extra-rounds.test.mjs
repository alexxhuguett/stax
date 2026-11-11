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
function runFolder(log, verdicts = []) {
  const run = tmp();
  fs.writeFileSync(path.join(run, 'run-log.md'), log);
  fs.mkdirSync(path.join(run, 'evidence'));
  for (const v of verdicts) {
    const commit = v.sha ?? sha(String(v.round % 10));
    const dir = path.join(run, 'evidence', v.ticket, commit);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'verdict.md'), verdict(v.ticket, v.round, v.granted_by).replace(/^commit: .*$/m, `commit: "${commit}"`));
  }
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
  const emptyRoot = path.join(tmp(), 'evidence');
  fs.mkdirSync(emptyRoot);
  r = v([loose, '--run-log', path.join(run, 'run-log.md'), '--evidence', emptyRoot]);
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
