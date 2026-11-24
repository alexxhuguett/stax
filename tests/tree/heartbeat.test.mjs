// T54 done-when 3 (owner rule, 2026-11-11): every view showing running work takes
// "running" only from heartbeats. A claimed ticket with no heartbeat for ~10 minutes, or a
// future or malformed one, shows as "claimed, not running" and is flagged under Needs you.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { show, liveness, NOT_RUNNING_MS, FUTURE_SKEW_MS } from '../../skills/status/scripts/status.mjs';
import { scratch, tk, parent, statusOpts, NOW } from './fixtures.mjs';

const at = (minutes) => new Date(NOW - minutes * 60000).toISOString().replace('.000Z', 'Z');
const claimed = (hb) => [
  'claimed_by: t/x',
  'claimed_at: "2026-11-11T09:00Z"',
  ...(hb === undefined ? [] : [`heartbeat_at: ${hb}`]),
  'lease_until: "2026-11-11T13:00Z"',
];

// id -> [heartbeat frontmatter value (undefined: no key), running?]
const CASES = {
  H09: [`"${at(9)}"`, true],
  H10: [`"${at(10)}"`, true],
  H11: [`"${at(11)}"`, false],
  HS1: [`"${at(-1)}"`, true], // 1 min ahead: inside the documented 2-minute clock skew
  HF3: [`"${at(-3)}"`, false],
  HFY: ['"2027-11-11T12:00Z"', false],
  HMI: [undefined, false],
  HMA: ['"yesterday"', false],
  HMS: ['"2026-11-11T11:58:00.000Z"', false],
  HNU: ['null', false],
};
const RUNNING = Object.keys(CASES).filter((id) => CASES[id][1]);
const NOT = Object.keys(CASES).filter((id) => !CASES[id][1]);

function fixture() {
  const s = scratch();
  parent(s.dir, `## Children\n${Object.keys(CASES).join(', ')}.`);
  for (const [id, [hb]] of Object.entries(CASES)) tk(s.dir, id, { state: 'in progress', parent: 'P1', fm: claimed(hb) });
  return s;
}

test('liveness: 9 and 10 minutes are running, 11 minutes, future, missing and malformed are not', () => {
  const t = (hb) => ({ id: 'A1', parent: 'P', state: 'in progress', claimed_by: 't/A1', heartbeat_at: hb });
  assert.equal(NOT_RUNNING_MS, 10 * 60000);
  assert.equal(liveness(t(at(9)), NOW).kind, 'running');
  assert.equal(liveness(t(at(10)), NOW).kind, 'running');
  assert.equal(liveness(t(new Date(NOW - NOT_RUNNING_MS - 1000).toISOString().replace('.000Z', 'Z')), NOW).kind, 'not-running');
  assert.equal(liveness(t(at(11)), NOW).kind, 'not-running');
  assert.equal(liveness(t(at(-1)), NOW).kind, 'running');
  assert.equal(liveness(t(new Date(NOW + FUTURE_SKEW_MS + 1000).toISOString().replace('.000Z', 'Z')), NOW).kind, 'not-running');
  assert.equal(liveness(t('2027-11-11T12:00Z'), NOW).kind, 'not-running');
  for (const bad of [null, undefined, 'yesterday', '2026-11-11T11:58:00.000Z', '2026-11-11 11:58Z', '2026-13-11T11:58Z', 5, '']) {
    assert.equal(liveness(t(bad), NOW).kind, 'not-running', String(bad));
  }
});

test('liveness: a claimed ticket with no parent field still needs a heartbeat to be running', () => {
  const root = { id: 'R1', parent: null, state: 'in progress', claimed_by: 't/R1', heartbeat_at: at(180) };
  assert.equal(liveness(root, NOW).kind, 'not-running');
  assert.equal(liveness({ ...root, heartbeat_at: at(1) }, NOW).kind, 'running');
  assert.equal(liveness({ ...root, claimed_by: null }, NOW), null, 'an unclaimed parent in progress is not work');
});

test('every view: running only from a heartbeat at most 10 minutes old; the rest flagged', async () => {
  const s = fixture();
  const opts = statusOpts(s);
  const over = await show('', opts);
  const roll = await show('P1', opts);
  const wave = await show('wave 1', opts);
  const agents = await show('agents', opts);
  for (const [name, view] of [['overview', over], ['roll-up', roll], ['wave', wave]]) {
    const needs = view.split(/\nIn progress \([0-9]+\)\n/)[0];
    const flight = view.split(/\nIn progress \([0-9]+\)\n/)[1] ?? '';
    for (const id of RUNNING) {
      assert.match(flight, new RegExp(`- ${id} T ${id}: In progress\\. Running \\(t/x\\)`), `${name}: ${id}`);
      assert.ok(!needs.includes(`- ${id} T ${id}:`), `${name}: ${id} is not flagged`);
    }
    for (const id of NOT) {
      assert.match(flight, new RegExp(`- ${id} T ${id}: In progress\\. Claimed, not running: `), `${name}: ${id}`);
      assert.match(needs, new RegExp(`- ${id} T ${id}: claimed, not running\\. .* from t/x; restart or release it\\.`), `${name}: ${id} flagged`);
      assert.doesNotMatch(flight, new RegExp(`- ${id} T ${id}: In progress\\. Running`), `${name}: ${id}`);
    }
  }
  assert.match(agents, new RegExp(`^Agents at 12:00Z: ${RUNNING.length} workers running, ${NOT.length} claimed, not running, 0 tickets verifying\\.`));
  for (const id of NOT) assert.match(agents, new RegExp(`- ${id} T ${id}: claimed, not running\\. `), `agents: ${id}`);
  for (const id of RUNNING) {
    assert.match(agents, new RegExp(`- ${id} T ${id}: running \\(t/x\\)`), `agents: ${id}`);
    assert.match(await show(id, opts), new RegExp(`^${id} T ${id}: In progress\\. Running \\(t/x\\)`), `ticket view: ${id}`);
  }
  for (const id of NOT) {
    const v = await show(id, opts);
    assert.match(v, new RegExp(`^${id} T ${id}: In progress\\. Claimed, not running: .*\\nStored state: in progress\\.\\nNeeds you: `), `ticket view: ${id}`);
  }
  assert.match(await show('H11', opts), /Needs you: no heartbeat for 11 min from t\/x/);
  assert.match(await show('HFY', opts), /Needs you: heartbeat in the future \(2027-11-11 12:00Z\), so not a real one/);
  assert.match(await show('HMI', opts), /Needs you: no readable heartbeat \(missing\)/);
  assert.match(await show('HMA', opts), /Needs you: no readable heartbeat \("yesterday"\)/);
});

test('a claimed ticket with no parent field and a stale heartbeat is flagged in every view', async () => {
  const s = scratch();
  tk(s.dir, 'R1', { state: 'in progress', wave: 0, children: '## Children\nR2.', fm: claimed(`"${at(180)}"`) });
  tk(s.dir, 'R2', { state: 'merged', parent: 'R1' });
  const opts = statusOpts(s);
  for (const scope of ['', 'R1']) {
    const v = await show(scope, opts);
    assert.match(v, /- R1 T R1: claimed, not running\. No heartbeat for 3 h from t\/x; restart or release it\./, `${scope || 'overview'}\n${v}`);
    assert.ok(!v.includes('Needs you: nothing'));
  }
  const agents = await show('agents', opts);
  assert.match(agents, /^Agents at 12:00Z: 0 workers running, 1 claimed, not running,/);
  assert.match(agents, /- R1 T R1: claimed, not running\. No heartbeat for 3 h/);
});
