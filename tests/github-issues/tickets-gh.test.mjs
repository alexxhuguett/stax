// tickets-gh.mjs against the fake `gh` in fixtures/bin. No test touches the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setup, issue, event, meta, FAKE_BIN, BRIEF, BOT } from './helpers.mjs';

const claimEv = (id, at, holder) => event(id, at, { kind: 'claim', holder }, `claimed: ${holder}`);
const labelsOf = (s, n) => s.issues[String(n)].labels;

function world(issues, extra = {}) {
  const issuesById = {};
  for (const i of issues) issuesById[String(i.number)] = i;
  return setup({ issues: issuesById, ...extra });
}

test('the fake gh is the one on PATH, and it records every call', (t) => {
  const w = setup();
  t.after(w.cleanup);
  const r = spawnSync('gh', ['auth', 'status'], { env: w.env, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /example-bot/);
  assert.deepEqual(w.read().calls, [['auth', 'status']]);
  const which = spawnSync('/usr/bin/which', ['gh'], { env: w.env, encoding: 'utf8' });
  assert.equal(which.stdout.trim(), path.join(FAKE_BIN, 'gh'));
});

test('usage errors exit 2 and name what is missing', (t) => {
  const w = setup();
  t.after(w.cleanup);
  const noRepo = w.runRaw('tickets-gh.mjs', ['get', '5', '--trust', BOT]);
  assert.equal(noRepo.status, 2);
  assert.match(noRepo.stderr, /--repo/);
  const noTrust = w.run(['get', '5'], { trust: false });
  assert.equal(noTrust.status, 2);
  assert.match(noTrust.stderr, /--trust/);
  assert.equal(w.run(['get', 'ACME-12']).status, 2);
  assert.equal(w.run(['frobnicate']).status, 2);
});

test('check passes on a ready repo and names missing labels or auth', (t) => {
  const w = setup();
  t.after(w.cleanup);
  const ok = w.run(['check'], { trust: false });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.json.ok, true);
  w.write((s) => { s.labels = s.labels.filter((l) => l !== 'ax:paused'); });
  const missing = w.run(['check'], { trust: false });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing the state labels ax:paused; run .*setup-labels/);
  w.write((s) => { s.auth_ok = false; });
  const noAuth = w.run(['check'], { trust: false });
  assert.equal(noAuth.status, 1);
  assert.match(noAuth.stderr, /gh auth status failed \(exit 4\)/);
});

test('setup-labels creates every state label', (t) => {
  const w = setup({ labels: ['bug'] });
  t.after(w.cleanup);
  const r = w.run(['setup-labels'], { trust: false });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.labels.length, 9);
  assert.ok(w.read().labels.includes('ax:taste-pending'));
  assert.equal(w.run(['check'], { trust: false }).status, 0);
});

test('create writes the brief, the proposed label and the parent and blocker links', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(2, { state: 'merged' })]);
  t.after(w.cleanup);
  const input = path.join(w.dir, 'ticket.json');
  fs.writeFileSync(input, JSON.stringify({
    title: 'Search box', wave: 2, parent: '1', owns: ['src/search/'], blocked_by: ['2'],
    size: 'S', risk: 'normal', taste: true, surface: 'orders page', body: BRIEF,
  }));
  const r = w.run(['create', '--input', input], { trust: false });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.id, '100');
  assert.equal(r.json.state, 'proposed');
  const created = w.read().issues['100'];
  assert.equal(created.parent, 1);
  assert.deepEqual(created.blockedBy, [2]);
  assert.deepEqual(created.labels, ['ax:proposed']);
  const got = w.run(['get', '100']);
  assert.equal(got.status, 0, got.stderr);
  assert.deepEqual(
    { parent: got.json.parent, blocked_by: got.json.blocked_by, wave: got.json.wave, surface: got.json.surface, taste: got.json.taste },
    { parent: '1', blocked_by: ['2'], wave: 2, surface: 'orders page', taste: true },
  );
});

test('create refuses a brief with a missing W2 field', (t) => {
  const w = setup();
  t.after(w.cleanup);
  const input = path.join(w.dir, 'ticket.json');
  fs.writeFileSync(input, JSON.stringify({ title: 'x', wave: 1, parent: null, owns: [], size: 'S', risk: 'normal', taste: false, body: BRIEF }));
  const r = w.run(['create', '--input', input], { trust: false });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"blocked_by" is missing/);
  assert.equal(Object.keys(w.read().issues).length, 0, 'nothing was created');
});

test('get returns the contract fields, claim and milestones', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, {
    state: 'in progress', m: meta({ surface: 'orders page' }),
    comments: [
      claimEv(1, '2026-11-10T09:00:00Z', 't/ACME-12-x'),
      { id: 2, user: { login: 'a-human' }, created_at: '2026-11-10T09:01:00Z', body: 'Nice work' },
    ],
  })]);
  t.after(w.cleanup);
  const r = w.run(['get', '5']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.id, '5');
  assert.equal(r.json.state, 'in progress');
  assert.equal(r.json.parent, '1');
  assert.equal(r.json.claimed_by, 't/ACME-12-x');
  assert.equal(r.json.lease_until, '2026-11-10T10:00:00Z');
  assert.deepEqual(r.json.milestones, ['- 2026-11-10T09:00:00Z claimed: t/ACME-12-x']);
  assert.match(r.json.body, /## Goal/);
  const missing = w.run(['get', '77']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Could not resolve to an issue/);
});

test('find ready: approved children with merged blockers, by wave then number', (t) => {
  const w = world([
    issue(1, { parent: null, state: 'in progress' }),
    issue(2, { state: 'merged' }),
    issue(3, { state: 'verifying' }),
    issue(4, { state: 'taste pending', m: meta({ surface: 'orders page' }) }),
    issue(10, { m: meta({ wave: 1 }), blockedBy: [2] }),
    issue(9, { m: meta({ wave: 2 }) }),
    issue(11, { m: meta({ wave: 1 }), blockedBy: [3] }),
    issue(12, { m: meta({ wave: 1, surface: 'orders page' }), blockedBy: [4] }),
    issue(13, { m: meta({ wave: 1, surface: 'login page' }), blockedBy: [4] }),
    issue(20, { parent: null }),
    issue(21, { parent: 20 }),
  ]);
  t.after(w.cleanup);
  const r = w.run(['find-ready']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.map((x) => x.id), ['10', '13', '21', '9']);
  const scoped = w.run(['find-ready', '--parent', '20']);
  assert.deepEqual(scoped.json.map((x) => x.id), ['21']);
});

test('claim: label, assignee, lease and a claimed milestone', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5)]);
  t.after(w.cleanup);
  const r = w.run(['claim', '5', 't/ACME-12-x']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { id: '5', holder: 't/ACME-12-x', claimed_at: '2026-11-10T09:00:00Z', lease_until: '2026-11-10T10:00:00Z' });
  const s = w.read();
  assert.deepEqual(labelsOf(s, 5), ['ax:in-progress']);
  assert.deepEqual(s.issues['5'].assignees, [BOT]);
  const again = w.run(['claim', '5', 't/ACME-12-x']);
  assert.equal(again.status, 0, 'the holder can re-claim to renew');
  assert.equal(again.json.claimed_at, '2026-11-10T09:00:00Z');
});

test('claim race: two claimers post before either re-reads, exactly one keeps the claim', async (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5)], { barrier: { need: 2, arrived: 0 } });
  t.after(w.cleanup);
  const [a, b] = await Promise.all([w.runAsync(['claim', '5', 't/A']), w.runAsync(['claim', '5', 't/B'])]);
  const results = [a, b];
  const winners = results.filter((r) => r.status === 0);
  const losers = results.filter((r) => r.status !== 0);
  assert.equal(winners.length, 1, `exactly one winner: ${JSON.stringify(results)}`);
  assert.equal(losers.length, 1);
  assert.equal(losers[0].status, 1);
  assert.match(losers[0].stderr, /lost the claim to t\/[AB] \(re-read after claiming\)/);
  const winner = JSON.parse(winners[0].stdout).holder;
  assert.match(losers[0].stderr, new RegExp(`lost the claim to ${winner.replace('/', '\\/')}`));
  const s = w.read();
  assert.equal(s.issues['5'].comments.length, 2, 'both claimers passed the pre-check and posted');
  assert.deepEqual(labelsOf(s, 5), ['ax:in-progress']);
  const got = w.run(['get', '5']);
  assert.equal(got.json.claimed_by, winner);
  const loserHolder = winner === 't/A' ? 't/B' : 't/A';
  const hb = w.run(['heartbeat', '5', loserHolder]);
  assert.equal(hb.status, 1, 'the loser cannot heartbeat either');
});

test('claim race, fixed order: a claim that lands just before ours wins', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5)], {
    inject_before_comment: [{ issue: 5, login: BOT, body: '<!-- ax:event kind=claim holder=t/B -->\nclaimed: t/B' }],
  });
  t.after(w.cleanup);
  const r = w.run(['claim', '5', 't/A']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /lost the claim to t\/B/);
  assert.deepEqual(labelsOf(w.read(), 5), ['ax:approved'], 'the loser changes no label');
});

test('claim refuses parents, unready tickets and live claims; takes over expired ones', (t) => {
  // The pre-check compares the lease with this machine's clock and the replay uses the
  // server's, so both are set relative to the real now.
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const now = Date.now();
  const liveAt = iso(now - 30 * 60 * 1000);
  const oldAt = iso(now - 2 * 60 * 60 * 1000);
  const w = world([
    issue(1, { parent: null }),
    issue(3, { state: 'verifying' }),
    issue(4, { blockedBy: [3] }),
    issue(5, { state: 'in progress', comments: [claimEv(1, liveAt, 't/old')] }),
    issue(6, { state: 'paused', comments: [claimEv(2, liveAt, 't/old')] }),
    issue(8, { state: 'in progress', comments: [claimEv(3, oldAt, 't/old')] }),
  ], { clock: iso(now) });
  t.after(w.cleanup);
  assert.match(w.run(['claim', '1', 't/A']).stderr, /parent ticket and is never claimed/);
  assert.match(w.run(['claim', '4', 't/A']).stderr, /not ready \(a blocker is not merged\)/);
  assert.match(w.run(['claim', '6', 't/A']).stderr, /not ready \(state "paused"\)/);
  const live = w.run(['claim', '5', 't/A']);
  assert.equal(live.status, 1);
  assert.match(live.stderr, new RegExp(`live claim by t/old until ${iso(Date.parse(liveAt) + 3600000)}`));
  assert.equal(w.read().issues['5'].comments.length, 1, 'a refused claim posts nothing');
  const takeover = w.run(['claim', '8', 't/A']);
  assert.equal(takeover.status, 0, takeover.stderr);
  const got = w.run(['get', '8']);
  assert.equal(got.json.claimed_by, 't/A');
  const expired = iso(Date.parse(oldAt) + 3600000);
  assert.ok(got.json.milestones.at(-1).endsWith(`claimed: t/A, takeover from t/old, lease expired ${expired}`), got.json.milestones.at(-1));
  const oldHb = w.run(['heartbeat', '8', 't/old']);
  assert.equal(oldHb.status, 1);
  assert.match(oldHb.stderr, /not the claimant .*stop work on it/);
});

test('heartbeat renews the lease from the server time of the heartbeat', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, {
    state: 'in progress', comments: [claimEv(1, '2026-11-10T08:00:00Z', 't/A')],
  })], { clock: '2026-11-10T08:40:00Z' });
  t.after(w.cleanup);
  const r = w.run(['heartbeat', '5', 't/A']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.lease_until, '2026-11-10T09:40:00Z');
  assert.equal(w.run(['heartbeat', '5', 't/B']).status, 1);
});

test('set state: allowed moves, actor on the milestone, blocked reason', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, {
    state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')],
  })]);
  t.after(w.cleanup);
  const v = w.run(['set-state', '5', 'verifying', 't/A']);
  assert.equal(v.status, 0, v.stderr);
  assert.deepEqual(v.json, { id: '5', state: 'verifying' });
  assert.deepEqual(labelsOf(w.read(), 5), ['ax:verifying']);
  const bad = w.run(['set-state', '5', 'proposed', 'coordinator']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /"verifying" -> "proposed" is not allowed/);
  assert.match(w.run(['set-state', '5', 'blocked', 'coordinator']).stderr, /reason is required/);
  assert.match(w.run(['set-state', '5', 'in progress', 'has space']).stderr, /actor "has space" is missing or malformed/);
  const blocked = w.run(['set-state', '5', 'blocked', 'coordinator', '--reason', 'needs an API key']);
  assert.equal(blocked.status, 0, blocked.stderr);
  const got = w.run(['get', '5']);
  assert.equal(got.json.blocked_reason, 'needs an API key');
  assert.equal(got.json.claimed_by, 't/A', 'blocked keeps the claim');
  assert.deepEqual(got.json.milestones.slice(1), [
    '- 2026-11-10T09:00:00Z verifying (by t/A)',
    '- 2026-11-10T09:00:01Z blocked: needs an API key (by coordinator)',
  ]);
});

test('set state: approved -> in progress only through claim; stopping releases the claim', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(4), issue(5, {
    state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')],
  })]);
  t.after(w.cleanup);
  assert.match(w.run(['set-state', '4', 'in progress', 'coordinator']).stderr, /only through claim/);
  w.write((s) => { s.issues['5'].assignees = [BOT]; });
  const stop = w.run(['set-state', '5', 'approved', 'coordinator']);
  assert.equal(stop.status, 0, stop.stderr);
  const got = w.run(['get', '5']);
  assert.equal(got.json.claimed_by, undefined);
  assert.deepEqual(w.read().issues['5'].assignees, []);
  assert.equal(w.run(['claim', '5', 't/B']).status, 0, 'a released ticket can be claimed again');
});

test('resuming renews the lease, so a resumed ticket is not stale', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, {
    state: 'paused', comments: [claimEv(1, '2026-11-10T08:00:00Z', 't/A')],
  })], { clock: '2026-11-11T08:00:00Z' });
  t.after(w.cleanup);
  const r = w.run(['set-state', '5', 'in progress', 'coordinator']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.run(['get', '5']).json.lease_until, '2026-11-11T09:00:00Z');
  assert.deepEqual(w.run(['stale', '--at', '2026-11-11T08:30Z']).json.stale, []);
});

test('log milestone appends a line with the actor and renews the lease', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, {
    state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')],
  })]);
  t.after(w.cleanup);
  const r = w.run(['log', '5', 'built', 't/A', '--detail', 'pushed 3f2a9c1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.line, '- 2026-11-10T09:00:00Z built: pushed 3f2a9c1 (by t/A)');
  assert.equal(w.run(['get', '5']).json.lease_until, '2026-11-10T10:00:00Z');
  assert.match(w.run(['log', '5', 'shipped', 't/A']).stderr, /unknown milestone "shipped"/);
  assert.match(w.run(['log', '5', 'built']).stderr, /takes 3 argument/);
});

test('link PR stores the link; close merges or drops and closes the issue', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, { state: 'verifying' }), issue(6), issue(7, { state: 'proposed' })]);
  t.after(w.cleanup);
  const url = 'https://github.com/example-org/example-repo/pull/34';
  const pr = w.run(['link-pr', '5', url, 't/A']);
  assert.equal(pr.status, 0, pr.stderr);
  assert.equal(w.run(['get', '5']).json.pr, url);
  assert.match(w.run(['link-pr', '5', 'not a link', 't/A']).stderr, /not a PR URL or branch/);
  const merged = w.run(['close', '5', 'merged', 'coordinator']);
  assert.equal(merged.status, 0, merged.stderr);
  const s = w.read();
  assert.equal(s.issues['5'].state, 'CLOSED');
  assert.equal(s.issues['5'].stateReason, 'COMPLETED');
  assert.equal(w.run(['close', '6', 'dropped', 'owner']).status, 0);
  assert.equal(w.read().issues['6'].stateReason, 'NOT_PLANNED');
  assert.match(w.run(['close', '7', 'merged', 'coordinator']).stderr, /"proposed" -> "merged" is not allowed/);
  assert.match(w.run(['close', '5', 'dropped', 'owner']).stderr, /"merged" -> "dropped" is not allowed/);
  const parentClose = w.run(['close', '1', 'merged', 'coordinator']);
  assert.equal(parentClose.status, 0, 'a parent goes in progress -> merged');
});

// A fake verdict validator (scripts/evidence.mjs): `validate <verdict.md>` prints the
// fake-summary.txt next to it (exit 0), or "invalid" when there is none (exit 1).
const FAKE_VALIDATOR = `import fs from 'node:fs';
import path from 'node:path';
const [cmd, file] = process.argv.slice(2);
if (cmd !== 'validate') process.exit(2);
const s = path.join(path.dirname(file), 'fake-summary.txt');
if (!fs.existsSync(s)) { process.stdout.write(file + ':1: error: invalid\\n'); process.exit(1); }
process.stdout.write(fs.readFileSync(s, 'utf8'));
`;

function evidenceWorld(validator = FAKE_VALIDATOR) {
  const w = setup({ issues: {
    1: issue(1, { parent: null, state: 'in progress' }),
    5: issue(5, { state: 'verifying' }),
    6: issue(6, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:30:00Z', 't/A')] }),
  } }, { tree: { validator } });
  const sha = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a';
  const bundle = path.join(w.dir, 'run', 'evidence', '5', sha);
  fs.mkdirSync(bundle, { recursive: true });
  const verdict = path.join(bundle, 'verdict.md');
  fs.writeFileSync(verdict, `---\nticket: "5"\ncommit: "${sha}"\nround: 1\nverdict: pass\n---\n\n## Header\n`);
  const summary = (text) => fs.writeFileSync(path.join(bundle, 'fake-summary.txt'), text);
  return { w, sha, bundle, verdict, summary, pointer: `evidence/5/${sha}/` };
}

test('attach evidence validates verdict.md, then posts the verdict line and summary', (t) => {
  const { w, verdict, summary, pointer } = evidenceWorld();
  t.after(w.cleanup);
  assert.match(w.run(['attach-evidence', '5', 'pass', verdict, pointer, 'coordinator']).stderr, /verdict\.md is not valid/);
  summary(`5 pass on 3f2a9c1 (round 1, 48 min)\nDone when: 1 pass, 0 fail\nBundle: ${pointer}\n`);
  const r = w.run(['attach-evidence', '5', 'pass', verdict, pointer, 'coordinator']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { id: '5', verdict: 'pass', pointer, summary_lines: 3 });
  const line = w.run(['get', '5']).json.milestones.at(-1);
  assert.equal(line, `- 2026-11-10T09:00:00Z verdict: pass, round 1; bundle ${pointer} (by coordinator)\n  5 pass on 3f2a9c1 (round 1, 48 min)\n  Done when: 1 pass, 0 fail\n  Bundle: ${pointer}`);
});

test('attach evidence refuses a verdict, ticket, commit or state that disagrees', (t) => {
  const { w, verdict, summary, pointer } = evidenceWorld();
  t.after(w.cleanup);
  summary(`5 pass on 3f2a9c1 (round 1, 48 min)\nBundle: ${pointer}\n`);
  const posted = () => w.read().issues['5'].comments.length;
  assert.match(w.run(['attach-evidence', '5', 'fail', verdict, pointer, 'coordinator']).stderr, /verdict "fail" does not match verdict\.md \(pass\)/);
  assert.match(w.run(['attach-evidence', '5', 'pass', verdict, 'evidence/5/0000000000000000000000000000000000000000/', 'coordinator']).stderr, /bundle pointer .* must be "evidence\/5\/3f2a9c1e/);
  assert.match(w.run(['attach-evidence', '6', 'pass', verdict, pointer, 'coordinator']).stderr, /names ticket "5", not "6"/);
  assert.match(w.run(['attach-evidence', '5', 'pass', verdict, pointer, 'has space']).stderr, /actor "has space" is missing or malformed/);
  assert.equal(w.run(['attach-evidence', '5', 'maybe', verdict, pointer, 'coordinator']).status, 2);
  summary(Array.from({ length: 16 }, (_, i) => `5 pass line ${i}`).join('\n'));
  assert.match(w.run(['attach-evidence', '5', 'pass', verdict, pointer, 'coordinator']).stderr, /summary has 16 lines; at most 15/);
  summary(`6 pass on 3f2a9c1\nBundle: ${pointer}\n`);
  assert.match(w.run(['attach-evidence', '5', 'pass', verdict, pointer, 'coordinator']).stderr, /first line does not start with "5 pass"/);
  assert.equal(posted(), 0, 'nothing was posted');
});

test('attach evidence needs a verifying child ticket and the validator', (t) => {
  const { w, sha } = evidenceWorld();
  t.after(w.cleanup);
  const bundle6 = path.join(w.dir, 'run', 'evidence', '6', sha);
  fs.mkdirSync(bundle6, { recursive: true });
  const verdict6 = path.join(bundle6, 'verdict.md');
  fs.writeFileSync(verdict6, `---\nticket: "6"\ncommit: "${sha}"\nround: 1\nverdict: pass\n---\n`);
  fs.writeFileSync(path.join(bundle6, 'fake-summary.txt'), `6 pass on 3f2a9c1\n`);
  const r = w.run(['attach-evidence', '6', 'pass', verdict6, `evidence/6/${sha}/`, 'coordinator']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs state "verifying", the ticket is "in progress"/);

  const none = evidenceWorld(null);
  t.after(none.w.cleanup);
  none.summary(`5 pass on 3f2a9c1\n`);
  const m = none.w.run(['attach-evidence', '5', 'pass', none.verdict, none.pointer, 'coordinator']);
  assert.equal(m.status, 1);
  assert.match(m.stderr, /validator missing: .*scripts\/evidence\.mjs not found/);
  assert.equal(none.w.read().issues['5'].comments.length, 0);
});

test('create: a parent ticket needs a ## Children section', (t) => {
  const w = setup();
  t.after(w.cleanup);
  const input = path.join(w.dir, 'parent.json');
  const fields = { title: 'Orders search', wave: 0, parent: null, owns: [], blocked_by: [], size: 'L', risk: 'normal', taste: false };
  fs.writeFileSync(input, JSON.stringify({ ...fields, body: BRIEF }));
  const refused = w.run(['create', '--input', input], { trust: false });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /a parent ticket needs a "## Children" section/);
  assert.equal(Object.keys(w.read().issues).length, 0, 'nothing was created');
  fs.writeFileSync(input, JSON.stringify({ ...fields, body: `${BRIEF}\n## Children\n- wave 1: none yet\n` }));
  const r = w.run(['create', '--input', input], { trust: false });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.read().issues[r.json.id].parent, null);
});

test('set state: in progress without a claim is refused; approved then claim instead', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5, { state: 'paused' }), issue(6, { state: 'blocked' })]);
  t.after(w.cleanup);
  for (const id of ['5', '6']) {
    const r = w.run(['set-state', id, 'in progress', 'coordinator']);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /needs an existing claim to resume; move it to approved and claim it/);
  }
  assert.equal(w.read().issues['5'].comments.length, 0, 'nothing was posted');
});

test('a move to approved, merged, taste pending or dropped clears the claim from any state', (t) => {
  const c = (id) => [claimEv(id, '2026-11-10T08:30:00Z', 't/A')];
  const w = world([
    issue(1, { parent: null, state: 'in progress' }),
    issue(5, { state: 'blocked', comments: c(1) }),
    issue(6, { state: 'verifying', comments: c(2) }),
    issue(7, { state: 'paused', comments: c(3) }),
  ]);
  t.after(w.cleanup);
  assert.equal(w.run(['set-state', '5', 'approved', 'coordinator']).status, 0);
  assert.equal(w.run(['set-state', '6', 'taste pending', 'coordinator']).status, 0);
  assert.equal(w.run(['close', '7', 'dropped', 'owner']).status, 0);
  for (const id of ['5', '6', '7']) assert.equal(w.run(['get', id]).json.claimed_by, undefined, `ticket ${id}`);
});

test('stale lists only in-progress children whose lease expired at the given time', (t) => {
  const w = world([
    issue(1, { parent: null, state: 'in progress' }),
    issue(5, { state: 'in progress', comments: [claimEv(1, '2026-11-10T08:00:00Z', 't/A')] }),
    issue(6, { state: 'in progress', comments: [claimEv(2, '2026-11-10T09:30:00Z', 't/B')] }),
    issue(7, { state: 'paused', comments: [claimEv(3, '2026-11-10T07:00:00Z', 't/C')] }),
  ]);
  t.after(w.cleanup);
  const r = w.run(['stale', '--at', '2026-11-10T10:00Z']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.stale, [{ id: '5', claimed_by: 't/A', heartbeat_at: '2026-11-10T08:00:00Z', lease_until: '2026-11-10T09:00:00Z' }]);
  assert.deepEqual(r.json.no_claim, []);
  assert.equal(w.run(['stale', '--at', 'yesterday']).status, 1);
  w.write((s) => { s.issues['6'].comments = []; });
  // tickets.md, Staleness: an in progress child with no claim is reported apart, never judged stale.
  const noClaim = w.run(['stale', '--at', '2026-11-10T10:00Z']);
  assert.equal(noClaim.status, 0, noClaim.stderr);
  assert.deepEqual(noClaim.json.no_claim, ['6']);
  assert.deepEqual(noClaim.json.stale.map((x) => x.id), ['5']);
});

test('malformed tickets fail loudly instead of being guessed', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5)]);
  t.after(w.cleanup);
  w.write((s) => { s.issues['5'].labels.push('ax:blocked'); });
  assert.match(w.run(['get', '5']).stderr, /several state labels/);
  assert.match(w.run(['find-ready']).stderr, /several state labels/);
  w.write((s) => { s.issues['5'].labels = ['ax:approved']; s.issues['5'].body = 'no metadata'; });
  assert.match(w.run(['get', '5']).stderr, /does not start with the "<!-- ax:meta" block/);
});

test('no call leaves the fake: every gh call is recorded in its state', (t) => {
  const w = world([issue(1, { parent: null, state: 'in progress' }), issue(5)]);
  t.after(w.cleanup);
  w.run(['claim', '5', 't/A']);
  const calls = w.read().calls;
  assert.ok(calls.length >= 5);
  assert.ok(calls.every((c) => ['issue', 'api'].includes(c[0])));
});
