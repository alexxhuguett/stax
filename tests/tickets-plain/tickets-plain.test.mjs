import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../../scripts/lib/frontmatter.mjs';
import { withLock, emitScalar, editFrontmatter } from '../../scripts/tickets-plain.mjs';
import { clockArgs, clockEnv } from '../lib/clock.mjs';
import { PERF, HANG_GUARD_MS } from '../lib/timing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../scripts/tickets-plain.mjs');
const fixtures = path.join(here, 'fixtures');

// A fresh copy of the fixture board in a temp folder (outside any git worktree).
function board() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-tickets-'));
  fs.cpSync(path.join(fixtures, 'board'), dir, { recursive: true });
  return dir;
}

function run(dir, ...args) {
  const r = spawnSync(process.execPath, [script, '--dir', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function runJson(dir, ...args) {
  const r = run(dir, ...args, '--json');
  assert.equal(r.status, 0, `expected success for ${args.join(' ')}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// Runs the script with an injected clock (tests/lib/clock.mjs), so the 5 s lock wait and
// the 60 s lock age are measured on a clock that machine load cannot stretch. `clock` is
// clockEnv's options plus `start: true` for "now, when the run is asked for"; null runs
// on the real clock. Resolves to { status, stdout, stderr, clock: the clock's report }.
function runClocked(scriptPath, dir, clock, ...args) {
  const report = clock ? path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stax-clock-')), 'report.json') : null;
  const env = clock ? { ...process.env, ...clockEnv({ ...clock, start: clock.start === true ? Date.now() : clock.start, report }) } : process.env;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...(clock ? clockArgs() : []), scriptPath, '--dir', dir, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => resolve({ status: null, stdout, stderr: `${stderr}spawn failed: ${err.message}`, clock: null }));
    child.on('close', (status, signal) => {
      // Never throw here: a throw in this handler would leave the test pending forever.
      let read = null;
      try {
        read = report ? JSON.parse(fs.readFileSync(report, 'utf8')) : null;
      } catch (err) {
        stderr += `no clock report (${err.code ?? err.message}; signal ${signal})`;
      }
      resolve({ status, stdout, stderr, clock: read });
    });
  });
}
// A lock held by a live writer: the clock starts when the lock is written and stands
// still except for the script's own sleeps.
const LIVE = { start: true, virtual: true };

const read = (dir, id) => fs.readFileSync(path.join(dir, `${id}.md`), 'utf8');
const data = (dir, id) => parseFrontmatter(read(dir, id)).data;
// The raw bytes after the closing "---" line.
function rawBody(text) {
  const lines = text.split('\n');
  const close = lines.findIndex((l, i) => i > 0 && l.replace(/\r$/, '') === '---');
  return lines.slice(close + 1).join('\n');
}
const ms = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/.exec(s);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
};
const tsSec = (t) => new Date(t).toISOString().slice(0, 19) + 'Z';
const HOUR = 3600 * 1000;

function assertFreshLease(d, before) {
  const hb = ms(d.heartbeat_at);
  assert.ok(hb >= Math.floor(before / 1000) * 1000 && hb <= Date.now(), `heartbeat_at ${d.heartbeat_at} is not now`);
  assert.equal(ms(d.lease_until) - hb, HOUR);
}

describe('usage', () => {
  test('--help exits 0 and lists every command', () => {
    const r = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    for (const c of ['find-ready', 'get', 'create', 'claim', 'heartbeat', 'set-state', 'log', 'link-pr', 'close', 'release', 'stale']) {
      assert.match(r.stdout, new RegExp(`^  ${c}`, 'm'));
    }
  });

  test('unknown command, unknown option and missing actor exit 2', () => {
    const dir = board();
    assert.equal(run(dir, 'frobnicate').status, 2);
    assert.equal(run(dir, 'get', 'T2', '--bogus').status, 2);
    const r = run(dir, 'set-state', 'T15', 'approved');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--actor is required/);
    assert.equal(run(dir, 'set-state', 'T15', 'approved', '--actor', 'has space').status, 2);
  });

  test('--json failure prints ok:false and a message on stderr', () => {
    const r = run(board(), 'get', 'NOPE', '--json');
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).ok, false);
    assert.match(r.stderr, /NOPE\.md: ticket not found/);
  });
});

describe('find-ready', () => {
  test('ready children in wave then natural id order, never a parent', () => {
    const out = runJson(board(), 'find-ready');
    assert.deepEqual(out.ready.map((t) => t.id), ['T16', 'T2', 'T7', 'T10', 'X1']);
    const t7 = out.ready.find((t) => t.id === 'T7');
    assert.deepEqual(t7, { id: 'T7', title: 'Ticket T7, a fixture', wave: 1, owns: ['src/t7/'], surface: 'billing' });
  });

  test('unmerged blocker excludes (T3 waits for T4 in progress)', () => {
    const out = runJson(board(), 'find-ready');
    assert.ok(!out.ready.some((t) => t.id === 'T3'));
  });

  test('taste pending blocker counts as merged on another surface, not on the same one', () => {
    const out = runJson(board(), 'find-ready');
    assert.ok(out.ready.some((t) => t.id === 'T7'), 'T7 (billing) blocked by taste-pending T5 is ready');
    assert.ok(!out.ready.some((t) => t.id === 'T6'), 'T6 shares the "orders page" surface with T5, so it waits');
  });

  test('taste pending blocker with no surface on the dependent counts as merged', () => {
    const dir = board();
    fs.writeFileSync(path.join(dir, 'T10.md'), read(dir, 'T10').replace('blocked_by: []', 'blocked_by:\n  - T5'));
    assert.ok(runJson(dir, 'find-ready').ready.some((t) => t.id === 'T10'));
  });

  test('a dropped blocker is never ready and is reported for blocked', () => {
    const dir = board();
    const out = runJson(dir, 'find-ready');
    assert.ok(!out.ready.some((t) => t.id === 'T9'));
    assert.deepEqual(out.dropped_blockers, [{ id: 'T9', dropped: ['T8'] }]);
    assert.deepEqual(out.moved_to_blocked, []);
    assert.equal(data(dir, 'T9').state, 'approved', 'plain find-ready is read-only');
    assert.match(run(dir, 'find-ready').stdout, /T9: blocker T8 dropped; needs blocked/);
  });

  test('--block-dropped moves the dependent to blocked with the decided reason', () => {
    const dir = board();
    const before = read(dir, 'T9');
    const out = runJson(dir, 'find-ready', '--block-dropped', '--actor', 'coordinator');
    assert.deepEqual(out.moved_to_blocked, ['T9']);
    const d = data(dir, 'T9');
    assert.equal(d.state, 'blocked');
    assert.equal(d.blocked_reason, 'blocker dropped, needs replanning');
    const after = read(dir, 'T9');
    assert.ok(rawBody(after).startsWith(rawBody(before)));
    assert.match(after, /blocked: blocker dropped, needs replanning \(T8\) \(by coordinator\)\n$/);
  });

  test('--parent filters children', () => {
    const dir = board();
    assert.deepEqual(runJson(dir, 'find-ready', '--parent', 'P2').ready.map((t) => t.id), ['X1']);
    assert.ok(!runJson(dir, 'find-ready', '--parent', 'P1').ready.some((t) => t.id === 'X1'));
    assert.equal(run(dir, 'find-ready', '--parent', 'NOPE').status, 1);
  });

  test('a missing blocker file fails loudly naming the dependent', () => {
    const dir = board();
    fs.rmSync(path.join(dir, 'T1.md'));
    const r = run(dir, 'find-ready');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T2\.md: blocked_by names "T1"/);
  });
});

describe('get', () => {
  test('returns frontmatter, body and milestones', () => {
    const dir = board();
    const out = runJson(dir, 'get', 'T2');
    assert.equal(out.frontmatter.id, 'T2');
    assert.equal(out.body, rawBody(read(dir, 'T2')));
    assert.deepEqual(out.milestones, [{ line: '2026-11-01 approved', summary: [] }]);
    assert.match(run(dir, 'get', 'T2').stdout, /^T2 \[approved\] /);
  });
});

describe('claim', () => {
  test('a ready ticket: claim fields, in progress, claimed milestone', () => {
    const dir = board();
    const before = Date.now();
    const out = runJson(dir, 'claim', 'T2', '--holder', 't/T2-x');
    assert.equal(out.result, 'claimed');
    const d = data(dir, 'T2');
    assert.equal(d.state, 'in progress');
    assert.equal(d.claimed_by, 't/T2-x');
    assert.equal(d.claimed_at, d.heartbeat_at);
    assertFreshLease(d, before);
    assert.match(read(dir, 'T2'), /\n- \d{4}-\d\d-\d\dT\d\d:\d\dZ claimed: t\/T2-x\n$/);
    assert.ok(!fs.existsSync(path.join(dir, 'T2.lock')), 'lock removed');
  });

  test('two concurrent claims: exactly one wins (real parallel processes)', async () => {
    for (let round = 0; round < 3; round++) {
      const dir = board();
      const holders = ['t/a', 't/b', 't/c', 't/d'];
      // On a clock 10 times slower than real time, so a loser waits up to 50 s of real
      // time for the winner's lock: a busy machine pausing the winner cannot run it out.
      const results = await Promise.all(holders.map((h) => runClocked(script, dir, { start: true, rate: 0.1 }, 'claim', 'T10', '--holder', h)));
      const winners = results.filter((r) => r.status === 0);
      assert.equal(winners.length, 1, results.map((r) => r.stderr).join('\n'));
      for (const r of results.filter((x) => x.status !== 0)) assert.match(r.stderr, /live claim held by t\/[a-d]/);
      const winner = holders[results.indexOf(winners[0])];
      assert.equal(data(dir, 'T10').claimed_by, winner);
      assert.equal((read(dir, 'T10').match(/ claimed: /g) ?? []).length, 1);
      assert.ok(!fs.existsSync(path.join(dir, 'T10.lock')));
    }
  });

  test('a live lease held by another holder blocks the claim', () => {
    const dir = board();
    const before = read(dir, 'T4');
    const r = run(dir, 'claim', 'T4', '--holder', 't/someone-else');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T4\.md: live claim held by t\/X-live until 2999-01-01T00:00Z/);
    assert.equal(read(dir, 'T4'), before);
  });

  test('the current holder re-claiming renews the lease', () => {
    const dir = board();
    const before = Date.now();
    const out = runJson(dir, 'claim', 'T4', '--holder', 't/X-live');
    assert.equal(out.result, 'renewed');
    const d = data(dir, 'T4');
    assert.equal(d.claimed_at, '2026-11-10T09:00Z');
    assertFreshLease(d, before);
  });

  test('an expired lease allows a takeover, named in the milestone', () => {
    const dir = board();
    const out = runJson(dir, 'claim', 'T11', '--holder', 't/T11-new');
    assert.equal(out.result, 'takeover');
    assert.equal(data(dir, 'T11').claimed_by, 't/T11-new');
    assert.match(read(dir, 'T11'), /claimed: t\/T11-new, takeover from t\/X-old, lease expired 2000-01-01T01:00Z\n$/);
  });

  test('not ready, parent, and other states are refused', () => {
    const dir = board();
    let r = run(dir, 'claim', 'T3', '--holder', 't/x');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T3\.md: not ready: waiting for T4 \(state in progress\)/);
    r = run(dir, 'claim', 'T6', '--holder', 't/x');
    assert.match(r.stderr, /T6\.md: not ready: waiting for T5 \(same surface "orders page"/);
    r = run(dir, 'claim', 'T9', '--holder', 't/x');
    assert.match(r.stderr, /T9\.md: not ready: blocker T8 dropped/);
    r = run(dir, 'claim', 'P2', '--holder', 't/x');
    assert.match(r.stderr, /P2\.md: P2 is a parent ticket, which is never claimed/);
    for (const id of ['T15', 'T12', 'T13']) {
      r = run(dir, 'claim', id, '--holder', 't/x');
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`${id}\\.md: not claimable in state`));
    }
  });
});

describe('heartbeat', () => {
  test('the holder renews the lease', () => {
    const dir = board();
    const before = Date.now();
    const out = runJson(dir, 'heartbeat', 'T4', '--holder', 't/X-live');
    assertFreshLease(data(dir, 'T4'), before);
    assert.equal(out.lease_until, data(dir, 'T4').lease_until);
  });

  test('the holder may heartbeat after the lease passed, if nobody took over', () => {
    const dir = board();
    const before = Date.now();
    runJson(dir, 'heartbeat', 'T11', '--holder', 't/X-old');
    assertFreshLease(data(dir, 'T11'), before);
  });

  test('anyone else is told the claim is lost', () => {
    const dir = board();
    const r = run(dir, 'heartbeat', 'T4', '--holder', 't/other');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T4\.md: t\/other is not the current claimant \(claimed_by: t\/X-live\); the claim is lost, stop/);
    assert.equal(run(dir, 'heartbeat', 'T2', '--holder', 't/x').status, 1);
  });
});

describe('set-state, close, release', () => {
  test('legal moves keep, clear or set the right fields, and record the actor', () => {
    const dir = board();
    runJson(dir, 'set-state', 'T4', 'verifying', '--actor', 't/X-live');
    assert.equal(data(dir, 'T4').claimed_by, 't/X-live', 'verifying keeps the claim');
    assert.match(read(dir, 'T4'), / verifying \(by t\/X-live\)\n$/);
    runJson(dir, 'set-state', 'T4', 'taste pending', '--actor', 'coordinator', '--reason', 'merged as abc1234');
    const d = data(dir, 'T4');
    assert.equal(d.state, 'taste pending');
    for (const k of ['claimed_by', 'claimed_at', 'heartbeat_at', 'lease_until']) assert.ok(!Object.hasOwn(d, k), `${k} cleared`);
    assert.match(read(dir, 'T4'), / taste pending: merged as abc1234 \(by coordinator\)\n$/);
    runJson(dir, 'set-state', 'T4', 'merged', '--actor', 'owner');
    assert.equal(data(dir, 'T4').state, 'merged');
    runJson(dir, 'set-state', 'T15', 'approved', '--actor', 'owner');
    assert.equal(data(dir, 'T15').state, 'approved');
  });

  test('blocked needs a reason; leaving blocked removes it', () => {
    const dir = board();
    const r = run(dir, 'set-state', 'T2', 'blocked', '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T2\.md: set-state blocked needs --reason/);
    runJson(dir, 'set-state', 'T2', 'blocked', '--actor', 'coordinator', '--reason', 'question: which API?');
    assert.equal(data(dir, 'T2').blocked_reason, 'question: which API?');
    assert.match(read(dir, 'T2'), /\nblocked_reason: "question: which API\?"\n/);
    runJson(dir, 'set-state', 'T2', 'approved', '--actor', 'coordinator');
    assert.ok(!Object.hasOwn(data(dir, 'T2'), 'blocked_reason'));
  });

  test('illegal transitions are rejected and the file is unchanged', () => {
    const dir = board();
    const cases = [
      ['T15', 'merged', /"proposed" -> "merged" is not allowed for a child ticket/],
      ['T2', 'in progress', /"approved" -> "in progress" is not allowed .*; use claim/],
      ['T1', 'dropped', /"merged" -> "dropped" is not allowed/],
      ['T5', 'in progress', /"taste pending" -> "in progress" is not allowed/],
      ['T8', 'approved', /"dropped" -> "approved" is not allowed/],
      ['T4', 'merged', /"in progress" -> "merged" is not allowed/],
      ['P1', 'verifying', /"in progress" -> "verifying" is not allowed for a parent ticket/],
      ['P2', 'blocked', /"approved" -> "blocked" is not allowed for a parent ticket/],
      ['T2', 'started', /unknown state "started"/],
    ];
    for (const [id, to, re] of cases) {
      const before = read(dir, id);
      const r = run(dir, 'set-state', id, to, '--actor', 'coordinator', '--reason', 'x');
      assert.equal(r.status, 1, `${id} -> ${to}`);
      assert.match(r.stderr, new RegExp(`${id}\\.md: `));
      assert.match(r.stderr, re);
      assert.equal(read(dir, id), before);
      assert.ok(!fs.existsSync(path.join(dir, `${id}.lock`)), 'lock removed on failure');
    }
  });

  test('parent table: approved -> in progress -> merged', () => {
    const dir = board();
    runJson(dir, 'set-state', 'P2', 'in progress', '--actor', 'coordinator');
    runJson(dir, 'close', 'P2', 'merged', '--actor', 'coordinator');
    assert.equal(data(dir, 'P2').state, 'merged');
  });

  for (const [id, from, milestone] of [['T13', 'paused', 'resumed'], ['T14', 'blocked', 'in progress'], ['T12', 'verifying', 'in progress']]) {
    test(`back to in progress from ${from} sets a fresh heartbeat and lease`, () => {
      const dir = board();
      const before = Date.now();
      runJson(dir, 'set-state', id, 'in progress', '--actor', 'coordinator');
      const d = data(dir, id);
      assert.equal(d.state, 'in progress');
      assertFreshLease(d, before);
      assert.ok(!Object.hasOwn(d, 'blocked_reason'));
      assert.match(read(dir, id), new RegExp(` ${milestone} \\(by coordinator\\)\\n$`));
      // Evaluated at the arrival time itself, not at "now", so a stall cannot age it.
      assert.ok(!runJson(dir, 'stale', '--at', d.heartbeat_at).stale.some((s) => s.id === id), 'not stale on arrival');
    });
  }

  test('close merged|dropped follows the table; other outcomes are usage errors', () => {
    const dir = board();
    runJson(dir, 'close', 'T12', 'merged', '--actor', 'coordinator');
    assert.equal(data(dir, 'T12').state, 'merged');
    assert.ok(!Object.hasOwn(data(dir, 'T12'), 'claimed_by'));
    runJson(dir, 'close', 'T15', 'dropped', '--actor', 'owner');
    assert.equal(data(dir, 'T15').state, 'dropped');
    assert.equal(run(dir, 'close', 'T2', 'merged', '--actor', 'coordinator').status, 1);
    assert.equal(run(dir, 'close', 'T2', 'approved', '--actor', 'coordinator').status, 2);
  });

  test('release: in progress -> approved with the claim cleared', () => {
    const dir = board();
    runJson(dir, 'release', 'T4', '--actor', 'coordinator');
    const d = data(dir, 'T4');
    assert.equal(d.state, 'approved');
    assert.ok(!Object.hasOwn(d, 'claimed_by'));
    assert.match(read(dir, 'T4'), / approved: claim released \(by coordinator\)\n$/);
    assert.equal(run(dir, 'release', 'T2', '--actor', 'coordinator').status, 1);
  });
});

describe('log and link-pr', () => {
  test('log appends one line, records the actor and renews the holder lease', () => {
    const dir = board();
    const beforeText = read(dir, 'T11');
    const before = Date.now();
    const out = runJson(dir, 'log', 'T11', 'built', 'pushed 3f2a9c1', '--actor', 't/X-old');
    assert.equal(out.lease_renewed, true);
    assert.match(out.line, /^- \d{4}-\d\d-\d\dT\d\d:\d\dZ built: pushed 3f2a9c1 \(by t\/X-old\)$/);
    const after = read(dir, 'T11');
    assert.equal(after, editFrontmatter(beforeText, {
      heartbeat_at: data(dir, 'T11').heartbeat_at, lease_until: data(dir, 'T11').lease_until,
    }) + out.line.slice(0) + '\n');
    assertFreshLease(data(dir, 'T11'), before);
  });

  test('log by another actor does not renew the lease', () => {
    const dir = board();
    const out = runJson(dir, 'log', 'T11', 'blocked', 'note', '--actor', 'coordinator');
    assert.equal(out.lease_renewed, false);
    assert.equal(data(dir, 'T11').lease_until, '2000-01-01T01:00Z');
  });

  test('unknown milestone and multi-line detail fail', () => {
    const dir = board();
    const r = run(dir, 'log', 'T2', 'celebrated', '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown milestone "celebrated"/);
    assert.equal(run(dir, 'log', 'T2', 'built', 'a\nb', '--actor', 'coordinator').status, 1);
  });

  test('link-pr stores pr and logs it', () => {
    const dir = board();
    runJson(dir, 'link-pr', 'T12', 'https://github.com/example-org/example-app/pull/34', '--actor', 't/X-live');
    assert.equal(data(dir, 'T12').pr, 'https://github.com/example-org/example-app/pull/34');
    assert.match(read(dir, 'T12'), / pr: https:\/\/github\.com\/example-org\/example-app\/pull\/34 \(by t\/X-live\)\n$/);
  });
});

describe('stale', () => {
  test('lists only in progress tickets with an expired lease, with holder and heartbeat', () => {
    const out = runJson(board(), 'stale');
    assert.deepEqual(out.stale, [{ id: 'T11', holder: 't/X-old', heartbeat_at: '2000-01-01T00:00Z', lease_until: '2000-01-01T01:00Z' }]);
  });

  test('--at sets the time to evaluate at; paused, verifying and blocked are never listed', () => {
    const dir = board();
    assert.deepEqual(runJson(dir, 'stale', '--at', '3000-01-01T00:00Z').stale.map((s) => s.id), ['T4', 'T11']);
    assert.deepEqual(runJson(dir, 'stale', '--at', '1999-01-01T00:00Z').stale, []);
    assert.equal(run(dir, 'stale', '--at', 'yesterday').status, 2);
  });

  test('in progress without claim fields is reported separately, not as stale', () => {
    const dir = board();
    fs.writeFileSync(path.join(dir, 'T10.md'), read(dir, 'T10').replace('state: approved', 'state: in progress'));
    const out = runJson(dir, 'stale');
    assert.deepEqual(out.no_claim, ['T10']);
    assert.ok(!out.stale.some((s) => s.id === 'T10'));
  });
});

describe('create', () => {
  test('writes a proposed ticket that reads back', () => {
    const dir = board();
    const brief = path.join(dir, '.brief');
    fs.writeFileSync(brief, '## Goal\nA new thing.\n\n## Done when\n1. `npm test` passes.\n');
    const out = runJson(dir, 'create', '--actor', 'coordinator', '--title', 'New: a thing, quoted', '--wave', '2',
      '--parent', 'P1', '--size', 'M', '--risk', 'risky', '--taste', 'true', '--surface', 'orders page',
      '--owns', 'src/new/', '--owns', 'tests/new/', '--blocked-by', 'T1', '--body-file', brief);
    assert.equal(out.id, 'T17');
    const t = runJson(dir, 'get', 'T17');
    assert.deepEqual(t.frontmatter, {
      id: 'T17', title: 'New: a thing, quoted', state: 'proposed', wave: 2, parent: 'P1',
      owns: ['src/new/', 'tests/new/'], blocked_by: ['T1'], size: 'M', risk: 'risky', taste: true, surface: 'orders page',
    });
    assert.match(t.milestones[0].line, / proposed \(by coordinator\)$/);
    assert.equal(run(dir, 'create', '--actor', 'coordinator', '--id', 'T17', '--title', 'x', '--wave', '1', '--parent', 'P1',
      '--size', 'S', '--risk', 'normal', '--taste', 'false', '--body-file', brief).status, 1, 'existing id refused');
  });

  test('a missing brief field fails', () => {
    const dir = board();
    const brief = path.join(dir, '.brief');
    fs.writeFileSync(brief, '## Goal\nOnly a goal.\n');
    const r = run(dir, 'create', '--actor', 'coordinator', '--title', 'x', '--wave', '1', '--parent', 'P1',
      '--size', 'S', '--risk', 'normal', '--taste', 'false', '--body-file', brief);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a W2 brief field is missing: no "## Done when"/);
    assert.equal(run(dir, 'create', '--actor', 'coordinator', '--title', 'x').status, 2);
  });
});

describe('body bytes', () => {
  test('every frontmatter write keeps the body byte-identical (log only appends)', () => {
    const dir = board();
    const steps = [
      ['T2', ['claim', 'T2', '--holder', 't/T2-x']],
      ['T2', ['heartbeat', 'T2', '--holder', 't/T2-x']],
      ['T2', ['claim', 'T2', '--holder', 't/T2-x']],
      ['T2', ['link-pr', 'T2', 't/T2-x', '--actor', 't/T2-x']],
      ['T2', ['set-state', 'T2', 'verifying', '--actor', 't/T2-x']],
      ['T2', ['set-state', 'T2', 'in progress', '--actor', 'coordinator']],
      ['T2', ['set-state', 'T2', 'blocked', '--actor', 'coordinator', '--reason', 'needs: a "quoted" answer']],
      ['T2', ['set-state', 'T2', 'in progress', '--actor', 'coordinator']],
      ['T2', ['release', 'T2', '--actor', 'coordinator']],
      ['T2', ['log', 'T2', 'approved', 'note', '--actor', 'owner']],
    ];
    for (const [id, args] of steps) {
      const before = rawBody(read(dir, id));
      const r = run(dir, ...args);
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
      const after = rawBody(read(dir, id));
      assert.ok(after.startsWith(before), `${args[0]} changed the body`);
      const added = after.slice(before.length);
      assert.match(added, /^(- [^\n]+\n)?$/, `${args[0]} added more than one milestone line: ${JSON.stringify(added)}`);
    }
    assert.ok(read(dir, 'T2').includes('Trailing spaces here   \nUnicode: café, naïve, 漢字\n---\n'));
  });

  test('a CRLF file with a byte order mark keeps its bytes and line endings', () => {
    const dir = board();
    const crlf = '\ufeff' + read(dir, 'T10').replace(/\n/g, '\r\n');
    fs.writeFileSync(path.join(dir, 'T10.md'), crlf);
    runJson(dir, 'claim', 'T10', '--holder', 't/crlf');
    const after = read(dir, 'T10');
    assert.ok(after.startsWith('\ufeff---\r\n'));
    assert.ok(!/[^\r]\n/.test(after), 'every line still ends in CRLF');
    assert.ok(rawBody(after).startsWith(rawBody(crlf)));
    assert.equal(data(dir, 'T10').claimed_by, 't/crlf');
  });

  test('emitScalar quotes only what the subset would reject plain', () => {
    assert.equal(emitScalar('t/T2-x'), 't/T2-x');
    assert.equal(emitScalar('2026-11-10T09:05:00Z'), '"2026-11-10T09:05:00Z"');
    assert.equal(emitScalar('a "b": c\\d'), '"a \\"b\\": c\\\\d"');
    assert.equal(emitScalar('true'), '"true"');
    assert.equal(emitScalar('in progress'), 'in progress');
  });
});

describe('bad input', () => {
  const cases = [
    ['flow-list', 'B1', /B1\.md:8: malformed frontmatter: flow collections/],
    ['unknown-state', 'B2', /B2\.md: unknown state "started"/],
    ['unknown-key', 'B3', /B3\.md: unknown key "owner"/],
    ['id-mismatch', 'B4', /B4\.md: id "B5" does not match the file name "B4"/],
    ['numeric-blocker', 'B6', /B6\.md: every "blocked_by" entry must be a string/],
    ['no-frontmatter', 'B7', /B7\.md:1: malformed frontmatter: missing frontmatter/],
    ['half-claim', 'B8', /B8\.md: claim fields must be all present or all absent/],
    ['no-milestone-log', 'B9', /B9\.md: body has no "## Milestone log" section/],
  ];
  for (const [folder, id, re] of cases) {
    test(`${folder}: get, find-ready and a write all fail naming the file`, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-tickets-bad-'));
      fs.cpSync(path.join(fixtures, 'bad', folder), dir, { recursive: true });
      const before = read(dir, id);
      for (const args of [['get', id], ['find-ready'], ['set-state', id, 'dropped', '--actor', 'owner']]) {
        const r = run(dir, ...args);
        assert.equal(r.status, 1, args.join(' '));
        assert.match(r.stderr, re);
      }
      assert.equal(read(dir, id), before);
      assert.ok(!fs.existsSync(path.join(dir, `${id}.lock`)));
    });
  }

  test('a missing ticket names the file', () => {
    const dir = board();
    for (const args of [['get', 'T99'], ['claim', 'T99', '--holder', 't/x'], ['log', 'T99', 'built', '--actor', 'x']]) {
      const r = run(dir, ...args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /T99\.md: ticket not found/);
    }
  });

  test('writes are refused inside a linked git worktree; reads work', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-tickets-wt-'));
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: /elsewhere/.git/worktrees/x\n');
    const dir = path.join(root, 'work', 'tickets');
    fs.cpSync(path.join(fixtures, 'board'), dir, { recursive: true });
    assert.equal(run(dir, 'find-ready').status, 0);
    const r = run(dir, 'claim', 'T2', '--holder', 't/x');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /inside a linked git worktree .* main checkout/);
  });
});

describe('lock file', () => {
  const lockOf = (dir, id) => path.join(dir, `${id}.lock`);

  test('a lock aged over 60 s by its content is removed and the claim proceeds', () => {
    const dir = board();
    fs.writeFileSync(lockOf(dir, 'T2'), 't/crashed 2000-01-01T00:00:00Z\n');
    runJson(dir, 'claim', 'T2', '--holder', 't/x');
    assert.ok(!fs.existsSync(lockOf(dir, 'T2')));
  });

  test('age comes from the content, not the mtime', async () => {
    const dir = board();
    // Old content, fresh mtime: abandoned.
    fs.writeFileSync(lockOf(dir, 'T2'), 't/crashed 2000-01-01T00:00:00Z\n');
    assert.equal(run(dir, 'claim', 'T2', '--holder', 't/x').status, 0);
    // Fresh content, old mtime: busy.
    fs.writeFileSync(lockOf(dir, 'T10'), `t/busy ${tsSec(Date.now())}\n`);
    fs.utimesSync(lockOf(dir, 'T10'), new Date(2000, 0, 1), new Date(2000, 0, 1));
    const r = await runClocked(script, dir, LIVE, 'claim', 'T10', '--holder', 't/x');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T10\.lock: lock busy after retry \(held by t\/busy since /);
  });

  test('a malformed lock is aged by its mtime', async () => {
    const dir = board();
    fs.writeFileSync(lockOf(dir, 'T2'), '');
    fs.utimesSync(lockOf(dir, 'T2'), new Date(2000, 0, 1), new Date(2000, 0, 1));
    assert.equal(run(dir, 'claim', 'T2', '--holder', 't/x').status, 0);
    fs.writeFileSync(lockOf(dir, 'T10'), 'garbage');
    const r = await runClocked(script, dir, LIVE, 'claim', 'T10', '--holder', 't/x');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T10\.lock: lock busy after retry \(malformed content "garbage"\)/);
  });

  test('a live lock: retries for 5 s, then fails naming holder and timestamp; ticket unchanged', async () => {
    const dir = board();
    const stamp = tsSec(Date.now());
    fs.writeFileSync(lockOf(dir, 'T16'), `coordinator ${stamp}\n`);
    const before = read(dir, 'T16');
    // On the injected clock: the retry window is exact, whatever the machine load.
    const r = await runClocked(script, dir, LIVE, 'claim', 'T16', '--holder', 't/x');
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(`T16.lock: lock busy after retry (held by coordinator since ${stamp})`), r.stderr);
    const took = r.clock.elapsedMs;
    assert.ok(took >= 4500 && took < 5500, `took ${took} ms on the clock`);
    assert.ok(r.clock.sleeps.length >= 10 && r.clock.sleeps.every((s) => s === 200), `retried every 200 ms: ${r.clock.sleeps}`);
    assert.equal(read(dir, 'T16'), before);
    assert.equal(fs.readFileSync(lockOf(dir, 'T16'), 'utf8'), `coordinator ${stamp}\n`, 'a live lock is never touched');
  });

  test('a live lock, real time: the script really sleeps through the 5 s window', async () => {
    const dir = board();
    const stamp = tsSec(Date.now());
    fs.writeFileSync(lockOf(dir, 'T16'), `coordinator ${stamp}\n`);
    const start = Date.now();
    // Real clock and real sleeps; only process start-up is left out of the lock's age.
    const r = await runClocked(script, dir, { start: true }, 'claim', 'T16', '--holder', 't/x');
    const took = Date.now() - start;
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(`T16.lock: lock busy after retry (held by coordinator since ${stamp})`), r.stderr);
    // Load only makes sleeps longer, so the lower bound holds on any machine; the upper
    // bound is strict on an idle machine (STAX_PERF=1) and a hang guard otherwise.
    assert.ok(r.clock.elapsedMs >= 4500 && took >= 4500, `took ${took} ms, ${r.clock.elapsedMs} ms inside the script`);
    assert.ok(r.clock.sleeps.length >= 1 && r.clock.sleeps.every((s) => s === 200), `retried every 200 ms: ${r.clock.sleeps}`);
    if (PERF) assert.ok(took < 9000, `took ${took} ms (STAX_PERF=1)`);
    else assert.ok(r.clock.elapsedMs < HANG_GUARD_MS, `${r.clock.elapsedMs} ms inside the script, hang guard ${HANG_GUARD_MS} ms`);
    assert.equal(fs.readFileSync(lockOf(dir, 'T16'), 'utf8'), `coordinator ${stamp}\n`, 'a live lock is never touched');
  });

  test('a lock released during the retry window lets the write through', async () => {
    const dir = board();
    fs.writeFileSync(lockOf(dir, 'T7'), `coordinator ${tsSec(Date.now())}\n`);
    // The holder lets go 700 ms into the window, on the injected clock.
    const r = await runClocked(script, dir, { ...LIVE, unlink: { atMs: 700, path: lockOf(dir, 'T7') } }, 'claim', 'T7', '--holder', 't/x');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(data(dir, 'T7').claimed_by, 't/x');
    assert.ok(r.clock.elapsedMs >= 700 && r.clock.elapsedMs < 5000, `waited ${r.clock.elapsedMs} ms on the clock`);
    assert.ok(!fs.existsSync(lockOf(dir, 'T7')));
  });

  test('an abandoned lock replaced between the two reads is not removed', () => {
    const dir = board();
    const lock = lockOf(dir, 'T2');
    fs.writeFileSync(lock, 't/crashed 2000-01-01T00:00:00Z\n');
    const fresh = `t/other ${tsSec(Date.now())}\n`;
    let calls = 0;
    const readLock = (p) => {
      calls += 1;
      // The re-read (second call) sees another writer that took over the lock meanwhile.
      if (calls === 2) fs.writeFileSync(p, fresh);
      return { content: fs.readFileSync(p, 'utf8'), mtime: fs.statSync(p).mtimeMs };
    };
    let ran = false;
    assert.throws(() => withLock(dir, 'T2', 't/me', () => { ran = true; }, { readLock }), /T2\.lock: lock busy after retry \(held by t\/other since /);
    assert.equal(ran, false);
    assert.equal(fs.readFileSync(lock, 'utf8'), fresh, 'the other writer\'s lock survives');
  });

  test('the lock holds the writer and the timestamp, and is removed after the write', () => {
    const dir = board();
    let seen = null;
    withLock(dir, 'T2', 'coordinator', () => { seen = fs.readFileSync(lockOf(dir, 'T2'), 'utf8'); });
    assert.match(seen, /^coordinator \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/);
    assert.ok(!fs.existsSync(lockOf(dir, 'T2')));
    assert.throws(() => withLock(dir, 'T2', 'coordinator', () => { throw new Error('boom'); }), /boom/);
    assert.ok(!fs.existsSync(lockOf(dir, 'T2')), 'removed on failure too');
  });
});

// ---------------------------------------------------------------------------
// T05: follow-ups from the T04, T11 and T18 verifications

const SHA = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a';

// A copy of the script and its lib/ in a temp scripts/ folder, so a test can put a fake
// evidence validator next to it (or leave it out) without touching the repo.
function scriptCopy({ validator }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-tickets-script-'));
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(scripts);
  fs.copyFileSync(script, path.join(scripts, 'tickets-plain.mjs'));
  fs.cpSync(path.resolve(here, '../../scripts/lib'), path.join(scripts, 'lib'), { recursive: true });
  if (validator) fs.writeFileSync(path.join(scripts, 'evidence.mjs'), validator);
  return path.join(scripts, 'tickets-plain.mjs');
}

// Fake validator: records its arguments, fails on a verdict.md containing BROKEN, and
// otherwise prints summary.txt from the verdict's folder, as `evidence.mjs validate` prints
// the summary.
const FAKE_VALIDATOR = `import fs from 'node:fs';
import path from 'node:path';
const [cmd, file] = process.argv.slice(2);
fs.writeFileSync(new URL('./calls.txt', import.meta.url), JSON.stringify(process.argv.slice(2)));
if (cmd !== 'validate') process.exit(2);
const text = fs.readFileSync(file, 'utf8');
if (text.includes('BROKEN')) {
  process.stdout.write(file + ':12: error: missing section "## Not verified"\\n');
  process.exit(1);
}
process.stdout.write(fs.readFileSync(path.join(path.dirname(file), 'summary.txt'), 'utf8'));
`;

// A run folder with evidence/<id>/<sha>/verdict.md and the summary the fake prints.
function bundle(id, { verdict = 'pass', round = 1, summaryLines = null, extra = '' } = {}) {
  const runFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-run-'));
  const dir = path.join(runFolder, 'evidence', id, SHA);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'verdict.md'),
    `---\nticket: ${id}\ncommit: "${SHA}"\nround: ${round}\nverdict: ${verdict}\n---\n\n## Header\n${extra}\n`);
  const lines = summaryLines ?? [
    `${id} ${verdict} on ${SHA.slice(0, 7)} (round ${round}, 48 min)`,
    'Done when: 1 pass, 0 fail, 0 not verified, 0 taste',
    'Formal: 12 pass, 0 fail',
    'Tampering: clean',
    `Bundle: evidence/${id}/${SHA}/`,
  ];
  fs.writeFileSync(path.join(dir, 'summary.txt'), `${lines.join('\n')}\n`);
  return { file: path.join(dir, 'verdict.md'), pointer: `evidence/${id}/${SHA}/` };
}

function runWith(scriptPath, dir, ...args) {
  const r = spawnSync(process.execPath, [scriptPath, '--dir', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}


describe('attach-evidence (scope 1)', () => {
  test('--help lists attach-evidence', () => {
    const r = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
    assert.match(r.stdout, /^ {2}attach-evidence/m);
  });

  test('validated verdict: verdict line and summary in one locked write, actor recorded', () => {
    const tp = scriptCopy({ validator: FAKE_VALIDATOR });
    const dir = board();
    const b = bundle('T12');
    const beforeText = read(dir, 'T12');
    const r = runWith(tp, dir, 'attach-evidence', 'T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator', '--json');
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.pointer, b.pointer);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(tp), 'calls.txt'), 'utf8')), ['validate', b.file]);
    const after = read(dir, 'T12');
    assert.ok(rawBody(after).startsWith(rawBody(beforeText)), 'body only appended to');
    const added = rawBody(after).slice(rawBody(beforeText).length);
    assert.match(added, new RegExp(`^- \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\dZ verdict: pass, round 1; bundle evidence/T12/${SHA}/ \\(by coordinator\\)\\n`));
    assert.ok(added.endsWith(`  T12 pass on 3f2a9c1 (round 1, 48 min)\n  Done when: 1 pass, 0 fail, 0 not verified, 0 taste\n  Formal: 12 pass, 0 fail\n  Tampering: clean\n  Bundle: evidence/T12/${SHA}/\n`), added);
    assert.equal(added.split('\n').length, 7, 'one verdict line, five summary lines, final newline');
    const got = runJson(dir, 'get', 'T12');
    assert.equal(got.milestones[got.milestones.length - 1].summary.length, 5);
    assert.deepEqual(data(dir, 'T12'), parseFrontmatter(beforeText).data, 'frontmatter unchanged');
    assert.ok(!fs.existsSync(path.join(dir, 'T12.lock')));
  });

  test('a missing validator fails with "validator missing" and leaves the ticket unchanged', () => {
    const tp = scriptCopy({ validator: null });
    const dir = board();
    const b = bundle('T12');
    const before = read(dir, 'T12');
    const r = runWith(tp, dir, 'attach-evidence', 'T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /validator missing: .*evidence\.mjs/);
    assert.equal(read(dir, 'T12'), before);
  });

  test('an invalid verdict.md fails with the validator output; ticket unchanged', () => {
    const tp = scriptCopy({ validator: FAKE_VALIDATOR });
    const dir = board();
    const b = bundle('T12', { extra: 'BROKEN' });
    const before = read(dir, 'T12');
    const r = runWith(tp, dir, 'attach-evidence', 'T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /verdict\.md is not valid/);
    assert.match(r.stderr, /missing section "## Not verified"/);
    assert.equal(read(dir, 'T12'), before);
  });

  test('a summary over 15 lines is refused', () => {
    const tp = scriptCopy({ validator: FAKE_VALIDATOR });
    const dir = board();
    const lines = ['T12 pass on 3f2a9c1 (round 1, 48 min)', ...Array.from({ length: 15 }, (_, i) => `Taste ${i + 1}: x`)];
    const b = bundle('T12', { summaryLines: lines });
    const before = read(dir, 'T12');
    const r = runWith(tp, dir, 'attach-evidence', 'T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /summary has 16 lines; at most 15/);
    assert.equal(read(dir, 'T12'), before);
  });

  test('inconsistent inputs are refused: verdict, ticket, pointer, state, actor', () => {
    const tp = scriptCopy({ validator: FAKE_VALIDATOR });
    const dir = board();
    const b = bundle('T12');
    const cases = [
      [['T12', 'fail', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator'], 1, /verdict "fail" does not match verdict\.md \(pass\)/],
      [['T12', 'maybe', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator'], 2, /verdict must be pass or fail/],
      [['T12', 'pass', '--verdict-file', b.file, '--bundle', `evidence/T12/${'0'.repeat(40)}/`, '--actor', 'coordinator'], 1, /bundle pointer/],
      [['T12', 'pass', '--verdict-file', b.file, '--bundle', `/abs/evidence/T12/${SHA}/`, '--actor', 'coordinator'], 1, /bundle pointer/],
      [['T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer], 2, /--actor is required/],
      [['T12', 'pass', '--bundle', b.pointer, '--actor', 'coordinator'], 2, /--verdict-file is required/],
      [['T12', 'pass', '--verdict-file', b.file, '--actor', 'coordinator'], 2, /--bundle is required/],
    ];
    const before = read(dir, 'T12');
    for (const [args, status, re] of cases) {
      const r = runWith(tp, dir, 'attach-evidence', ...args);
      assert.equal(r.status, status, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, re);
    }
    const other = bundle('T4');
    let r = runWith(tp, dir, 'attach-evidence', 'T12', 'pass', '--verdict-file', other.file, '--bundle', other.pointer, '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /verdict\.md names ticket "T4", not "T12"/);
    assert.equal(read(dir, 'T12'), before);
    // T4 is in progress, not verifying.
    const beforeT4 = read(dir, 'T4');
    r = runWith(tp, dir, 'attach-evidence', 'T4', 'pass', '--verdict-file', other.file, '--bundle', other.pointer, '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T4\.md: attach-evidence needs state "verifying", the ticket is "in progress"/);
    assert.equal(read(dir, 'T4'), beforeT4);
  });

  test('a busy lock fails with "lock busy" and the ticket unchanged', async () => {
    const tp = scriptCopy({ validator: FAKE_VALIDATOR });
    const dir = board();
    const b = bundle('T12');
    fs.writeFileSync(path.join(dir, 'T12.lock'), `coordinator ${tsSec(Date.now())}\n`);
    const before = read(dir, 'T12');
    const r = await runClocked(tp, dir, LIVE, 'attach-evidence', 'T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 't/X-live');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T12\.lock: lock busy after retry/);
    assert.equal(read(dir, 'T12'), before);
  });

  test('the repo script looks for scripts/evidence.mjs next to itself', () => {
    const dir = board();
    const b = bundle('T12');
    const r = run(dir, 'attach-evidence', 'T12', 'pass', '--verdict-file', b.file, '--bundle', b.pointer, '--actor', 'coordinator');
    if (fs.existsSync(path.resolve(here, '../../scripts/evidence.mjs'))) {
      assert.doesNotMatch(r.stderr, /validator missing/);
    } else {
      assert.equal(r.status, 1);
      assert.match(r.stderr, /validator missing/);
    }
  });
});

describe('create a parent ticket (scope 2)', () => {
  function parentBrief(dir, body = '## Goal\nShip the thing.\n\n## Children\nWave 1: T1.\n\n## Done when\n1. Every child is merged.\n') {
    const f = path.join(dir, '.parent-brief');
    fs.writeFileSync(f, body);
    return f;
  }

  test('--parent-ticket writes a parent with no parent key that follows the Parents table', () => {
    const dir = board();
    const out = runJson(dir, 'create', '--parent-ticket', '--prefix', 'P', '--title', 'A new plan', '--wave', '0',
      '--size', 'L', '--risk', 'normal', '--taste', 'false', '--body-file', parentBrief(dir));
    assert.equal(out.id, 'P3');
    const t = runJson(dir, 'get', 'P3');
    assert.ok(!Object.hasOwn(t.frontmatter, 'parent'));
    assert.equal(t.frontmatter.state, 'proposed');
    assert.match(t.milestones[0].line, / proposed$/, 'no actor given: no (by ...) suffix');
    assert.match(run(dir, 'claim', 'P3', '--holder', 't/x').stderr, /parent ticket, which is never claimed/);
    runJson(dir, 'set-state', 'P3', 'approved', '--actor', 'owner');
    runJson(dir, 'set-state', 'P3', 'in progress', '--actor', 'coordinator');
    assert.ok(!runJson(dir, 'find-ready').ready.some((x) => x.id === 'P3'));
  });

  test('a parent brief needs ## Children; --parent and --parent-ticket exclude each other; one is required', () => {
    const dir = board();
    const common = ['--title', 'x', '--wave', '0', '--size', 'S', '--risk', 'normal', '--taste', 'false'];
    let r = run(dir, 'create', '--parent-ticket', ...common, '--body-file', parentBrief(dir, '## Goal\nG.\n\n## Done when\n1. x\n'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a parent ticket needs a "## Children" section/);
    r = run(dir, 'create', '--parent-ticket', '--parent', 'P1', ...common, '--body-file', parentBrief(dir));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--parent and --parent-ticket/);
    r = run(dir, 'create', ...common, '--body-file', parentBrief(dir));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /create needs --parent <id> for a child, or --parent-ticket for a parent/);
    assert.ok(!fs.existsSync(path.join(dir, 'T17.md')));
  });

  test('the actor is optional on create; when given it is recorded, when malformed it fails', () => {
    const dir = board();
    const brief = path.join(dir, '.brief');
    fs.writeFileSync(brief, '## Goal\nG.\n\n## Done when\n1. x\n');
    const common = ['--title', 'x', '--wave', '1', '--parent', 'P1', '--size', 'S', '--risk', 'normal', '--taste', 'false', '--body-file', brief];
    const a = runJson(dir, 'create', ...common);
    assert.match(runJson(dir, 'get', a.id).milestones[0].line, / proposed$/);
    assert.equal(run(dir, 'create', '--actor', 'has space', ...common).status, 2);
  });
});

describe('claim fields on state changes (scope 3)', () => {
  test('blocked -> approved clears the claim fields, so the ticket can be claimed afresh', () => {
    const dir = board();
    runJson(dir, 'set-state', 'T14', 'approved', '--actor', 'coordinator');
    const d = data(dir, 'T14');
    assert.equal(d.state, 'approved');
    for (const k of ['claimed_by', 'claimed_at', 'heartbeat_at', 'lease_until', 'blocked_reason']) assert.ok(!Object.hasOwn(d, k), `${k} cleared`);
    assert.equal(runJson(dir, 'claim', 'T14', '--holder', 't/T14-new').result, 'claimed');
  });

  test('blocked -> dropped clears the claim fields', () => {
    const dir = board();
    runJson(dir, 'close', 'T14', 'dropped', '--actor', 'owner');
    assert.ok(!Object.hasOwn(data(dir, 'T14'), 'claimed_by'));
  });

  test('in progress -> blocked keeps the claim, so blocked -> in progress resumes the same holder', () => {
    const dir = board();
    runJson(dir, 'set-state', 'T4', 'blocked', '--actor', 'coordinator', '--reason', 'question');
    assert.equal(data(dir, 'T4').claimed_by, 't/X-live');
    runJson(dir, 'set-state', 'T4', 'in progress', '--actor', 'coordinator');
    assert.equal(data(dir, 'T4').claimed_by, 't/X-live');
  });

  test('a move to in progress without claim fields is refused: claim first (all-or-none kept)', () => {
    const dir = board();
    runJson(dir, 'set-state', 'T2', 'blocked', '--actor', 'coordinator', '--reason', 'question');
    const before = read(dir, 'T2');
    const r = run(dir, 'set-state', 'T2', 'in progress', '--actor', 'coordinator');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /T2\.md: "blocked" -> "in progress" needs an existing claim/);
    assert.equal(read(dir, 'T2'), before);
  });
});

describe('who renews a lease (scope 4)', () => {
  test('a milestone logged by the coordinator on a dead worker\'s ticket leaves it stale', () => {
    const dir = board();
    const out = runJson(dir, 'log', 'T11', 'decision', 'scope narrowed', '--actor', 'coordinator');
    assert.equal(out.lease_renewed, false);
    assert.ok(runJson(dir, 'stale').stale.some((s) => s.id === 'T11'));
  });

  test('a milestone logged by someone else on a live claim leaves the lease as it was', () => {
    const dir = board();
    runJson(dir, 'log', 'T4', 'decision', 'x', '--actor', 'coordinator');
    assert.equal(data(dir, 'T4').heartbeat_at, '2026-11-10T09:00Z');
    assert.equal(data(dir, 'T4').lease_until, '2999-01-01T00:00Z');
  });
});

describe('milestone words (scope 5)', () => {
  test('log accepts decision and every listed word, and rejects ad-hoc words', () => {
    const dir = board();
    const words = ['claimed', 'built', 'verifying', 'verdict', 'merged', 'blocked', 'paused', 'resumed', 'dropped',
      'proposed', 'approved', 'in progress', 'taste pending', 'pr', 'decision'];
    for (const w of words) runJson(dir, 'log', 'T10', w, 'note', '--actor', 'coordinator');
    assert.match(read(dir, 'T10'), / decision: note \(by coordinator\)\n$/);
    for (const w of ['scope amended', 'brief amended', 'heartbeat']) {
      const r = run(dir, 'log', 'T10', w, 'x', '--actor', 'coordinator');
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`unknown milestone "${w}" \\(allowed: claimed, .*, decision\\)`));
    }
  });
});

describe('in progress with no claim fields (scope 6)', () => {
  const noClaim = (dir) => fs.writeFileSync(path.join(dir, 'T10.md'), read(dir, 'T10').replace('state: approved', 'state: in progress'));

  test('stale lists it under no_claim, never as stale, at any time', () => {
    const dir = board();
    noClaim(dir);
    const out = runJson(dir, 'stale', '--at', '3000-01-01T00:00Z');
    assert.deepEqual(out.no_claim, ['T10']);
    assert.ok(!out.stale.some((s) => s.id === 'T10'));
  });

  test('claim takes it over at once, naming that there was no previous claim', () => {
    const dir = board();
    noClaim(dir);
    const out = runJson(dir, 'claim', 'T10', '--holder', 't/T10-x');
    assert.equal(out.result, 'takeover');
    assert.match(read(dir, 'T10'), /claimed: t\/T10-x, takeover, no previous claim\n$/);
    assert.deepEqual(runJson(dir, 'stale', '--at', '3000-01-01T00:00Z').no_claim, []);
  });
});

describe('lock busy on every writing verb (scope 7)', () => {
  test('heartbeat, set-state, log, link-pr, close and release fail with "lock busy" while the lock is held', async () => {
    const writes = [
      ['heartbeat', 'T4', '--holder', 't/X-live'],
      ['set-state', 'T4', 'verifying', '--actor', 't/X-live'],
      ['log', 'T4', 'built', 'x', '--actor', 't/X-live'],
      ['link-pr', 'T4', 't/X-live', '--actor', 't/X-live'],
      ['close', 'T4', 'dropped', '--actor', 'owner'],
      ['release', 'T4', '--actor', 'coordinator'],
    ];
    // In parallel, one board each, each on the injected clock so the lock stays live.
    const results = await Promise.all(writes.map(async (args) => {
      const dir = board();
      fs.writeFileSync(path.join(dir, 'T4.lock'), `coordinator ${tsSec(Date.now())}\n`);
      const before = read(dir, 'T4');
      const r = await runClocked(script, dir, LIVE, ...args);
      return { args, r, unchanged: read(dir, 'T4') === before };
    }));
    for (const { args, r, unchanged } of results) {
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /T4\.lock: lock busy after retry \(held by coordinator since /, args.join(' '));
      assert.ok(unchanged, `${args[0]} changed the ticket`);
    }
  });
});
