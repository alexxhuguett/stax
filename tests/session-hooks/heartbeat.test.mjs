import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { candidateIds, handle, workerTranscript } from '../../hooks/session/heartbeat.mjs';
import { runHandle } from '../../hooks/session/run.mjs';
import { RATE_WINDOW_MS } from '../../hooks/session/constants.mjs';
import { AGENT_ID, BRANCH, SESSION, io, makeWorld, spawnHook } from './helpers.mjs';
import { HANG_GUARD_MS, assertRuntime } from '../lib/timing.mjs';

// The hook's own runScript, but with the test's hang guard instead of the hook's 4 s
// SCRIPT_TIMEOUT_MS: a node start slowed by machine load must not fail the heartbeat
// open here. The spawned test below still runs the hook's real runScript.
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts');
const realRun = (script, args, cwd) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd, encoding: 'utf8', timeout: HANG_GUARD_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
  });
});

/** deps whose script runner records every call and runs the real scripts. */
function counting(w, extra = {}) {
  const calls = [];
  let clock = Date.parse('2026-11-10T12:00:00Z');
  const deps = w.deps({
    now: () => clock,
    runScript: (script, args, cwd) => {
      calls.push([script, args[0], ...args.slice(1)]);
      return realRun(script, args, cwd);
    },
    ...extra,
  });
  return { deps, calls, advance: (ms) => { clock += ms; } };
}
const heartbeats = (calls) => calls.filter((c) => c[0] === 'tickets-plain.mjs' && c[1] === 'heartbeat');
const leaseOf = (text) => /^lease_until: "([^"]+)"$/m.exec(text)[1];
// The lease runs a full hour from the renewal, which happened after `before`: compared
// with the time before the call, not after it, so a slow machine cannot fail it.
function assertHourLease(w, before) {
  const lease = Date.parse(leaseOf(w.readTicket()));
  assert.ok(lease >= Math.floor(before / 1000) * 1000 + 60 * 60 * 1000, `lease ${leaseOf(w.readTicket())} is not an hour after ${new Date(before).toISOString()}`);
}

function readyWorld(t, config = 'version: 1\n') {
  const w = makeWorld();
  t.after(w.cleanup);
  w.config(config);
  w.ticket();
  w.transcript();
  return w;
}

test('a worker holding a claim: lease renewed through tickets-plain heartbeat with its own holder', async (t) => {
  const w = readyWorld(t);
  const { deps, calls } = counting(w);
  const before = Date.now();
  const out = await handle(w.workerPayload(), deps);
  assert.equal(out.stdout, '');
  const hb = heartbeats(calls);
  assert.equal(hb.length, 1);
  assert.deepEqual(hb[0].slice(2), ['ACME-12', '--holder', BRANCH, '--dir', w.tickets, '--json']);
  assert.notEqual(leaseOf(w.readTicket()), '2026-11-10T10:05Z');
  assertHourLease(w, before);
});

test('rate limit: at most one heartbeat inside the window, another after it', async (t) => {
  const w = readyWorld(t);
  const { deps, calls, advance } = counting(w);
  await handle(w.workerPayload(), deps);
  advance(60 * 1000);
  await handle(w.workerPayload(), deps);
  advance(RATE_WINDOW_MS - 2 * 60 * 1000);
  await handle(w.workerPayload({ tool_name: 'Edit' }), deps);
  assert.equal(heartbeats(calls).length, 1);
  advance(2 * 60 * 1000);
  await handle(w.workerPayload(), deps);
  assert.equal(heartbeats(calls).length, 2);
});

test('rate limit is per worker: another subagent in the same session gets its own window', async (t) => {
  const w = readyWorld(t);
  const { deps, calls } = counting(w);
  await handle(w.workerPayload(), deps);
  await handle(w.workerPayload({ agent_id: 'a00000000000000zz' }), deps);
  assert.equal(heartbeats(calls).length, 2);
});

test('only a worker: other agents and the main conversation run no script and touch nothing', async (t) => {
  const w = readyWorld(t);
  for (const agentType of [undefined, null, '', 'verifier', 'ax:verifier', 'Explore', 'ax:workers', 42]) {
    const { deps, calls } = counting(w, { git: () => { throw new Error('git must not run'); }, readFile: () => { throw new Error('no reads'); } });
    const p = w.workerPayload({ agent_type: agentType });
    if (agentType === undefined) delete p.agent_type;
    const out = await handle(p, deps);
    assert.equal(out.stdout, '');
    assert.equal(calls.length, 0, String(agentType));
  }
  assert.equal(fs.existsSync(w.stateDir), false);
  assert.equal(leaseOf(w.readTicket()), '2026-11-10T10:05Z');
});

test('the bare worker name counts too (a session started with --agent worker)', async (t) => {
  const w = readyWorld(t);
  w.write(path.join(w.transcripts, `${SESSION}.jsonl`), fs.readFileSync(path.join(w.transcripts, SESSION, 'subagents', `agent-${AGENT_ID}.jsonl`), 'utf8'));
  const { deps, calls } = counting(w);
  const p = w.workerPayload({ agent_type: 'worker' });
  delete p.agent_id;
  await handle(p, deps);
  assert.equal(heartbeats(calls).length, 1);
  const rec = fs.readFileSync(path.join(w.run, 'budget.jsonl'), 'utf8');
  assert.match(rec, /"ticket":"ACME-12","role":"worker"/);
});

test('a worker without a claim: no heartbeat', async (t) => {
  const w = readyWorld(t);
  w.ticket(w.readTicket().replace(`claimed_by: ${BRANCH}`, 'claimed_by: t/ACME-12-other'));
  const { deps, calls } = counting(w);
  assert.equal((await handle(w.workerPayload(), deps)).stdout, '');
  assert.equal(heartbeats(calls).length, 0);
  assert.equal(fs.existsSync(path.join(w.run, 'budget.jsonl')), false);
});

test('a worker whose branch names no ticket file, or not a ticket branch: no heartbeat', async (t) => {
  const w = readyWorld(t);
  fs.rmSync(path.join(w.tickets, 'ACME-12.md'));
  let r = counting(w);
  await handle(w.workerPayload(), r.deps);
  assert.equal(r.calls.length, 0);
  const w2 = readyWorld(t);
  r = counting(w2);
  await handle(w2.workerPayload({ cwd: w2.repo }), r.deps); // main checkout, branch dev
  assert.equal(r.calls.length, 0);
});

test('another tracker adapter: skipped without a script call', async (t) => {
  const w = readyWorld(t, 'version: 1\ntracker:\n  adapter: github-issues\n');
  const { deps, calls } = counting(w);
  assert.equal((await handle(w.workerPayload(), deps)).stdout, '');
  assert.equal(calls.length, 0);
});

test('budget: one record per heartbeat in the run folder, no message under the cap', async (t) => {
  const w = readyWorld(t, 'version: 1\nbudgets:\n  per_ticket_tokens: 1000000\n');
  const { deps } = counting(w);
  const out = await handle(w.workerPayload(), deps);
  assert.equal(out.stdout, '');
  const recs = fs.readFileSync(path.join(w.run, 'budget.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(recs.length, 1);
  assert.equal(recs[0].ticket, 'ACME-12');
  assert.equal(recs[0].role, 'worker');
  assert.equal(recs[0].session, `agent-${AGENT_ID}`);
  assert.equal(recs[0].tokens, 6230);
});

test('over budget: tells the worker to stop at a checkpoint', async (t) => {
  const w = readyWorld(t, 'version: 1\nbudgets:\n  per_ticket_tokens: 1000\n');
  const { deps } = counting(w);
  const before = Date.now();
  const out = await handle(w.workerPayload(), deps);
  const json = JSON.parse(out.stdout);
  assert.equal(json.hookSpecificOutput.hookEventName, 'PostToolUse');
  const msg = json.hookSpecificOutput.additionalContext;
  assert.match(msg, /Budget reached for ACME-12: per_ticket_tokens \(cap 1000 tokens, spent 6230 tokens\)/);
  assert.match(msg, /Stop at a checkpoint now/);
  assert.match(msg, /commit your work in progress on your branch, push it/);
  assertHourLease(w, before);
});

test('over the daily budget: the same stop message', async (t) => {
  const w = readyWorld(t, 'version: 1\ntimezone: UTC\nbudgets:\n  per_day_tokens: 10\n');
  const { deps } = counting(w);
  const out = await handle(w.workerPayload(), deps);
  assert.match(JSON.parse(out.stdout).hookSpecificOutput.additionalContext, /per_day_tokens \(cap 10 tokens/);
});

test('lost claim (heartbeat refused): tells the worker to stop', async (t) => {
  const w = readyWorld(t);
  const { deps } = counting(w, {
    runScript: async (script, args, cwd) => {
      if (script === 'tickets-plain.mjs' && args[0] === 'heartbeat') {
        return { code: 1, stdout: '', stderr: 'tickets-plain: x: t/ACME-12-search-box is not the current claimant (claimed_by: t/ACME-12-other); the claim is lost, stop\n' };
      }
      return realRun(script, args, cwd);
    },
  });
  const out = await handle(w.workerPayload(), deps);
  assert.match(JSON.parse(out.stdout).hookSpecificOutput.additionalContext, /lost the claim: stop and report to the coordinator/);
});

test('no transcript for the worker: heartbeat still sent, nothing recorded', async (t) => {
  const w = readyWorld(t);
  fs.rmSync(path.join(w.transcripts, SESSION), { recursive: true });
  const { deps, calls } = counting(w);
  await handle(w.workerPayload(), deps);
  assert.equal(heartbeats(calls).length, 1);
  assert.equal(calls.filter((c) => c[0] === 'budget.mjs').length, 0);
});

test('branch and transcript helpers', () => {
  assert.deepEqual(candidateIds('t/ACME-12-search-box'), ['ACME', 'ACME-12', 'ACME-12-search', 'ACME-12-search-box']);
  assert.deepEqual(candidateIds('t/T17-session-hooks'), ['T17', 'T17-session', 'T17-session-hooks']);
  assert.equal(workerTranscript({ transcript_path: '/p/abc.jsonl', agent_id: 'def' }), '/p/abc/subagents/agent-def.jsonl');
  assert.equal(workerTranscript({ transcript_path: '/p/abc.jsonl', agent_id: 'agent-def' }), '/p/abc/subagents/agent-def.jsonl');
  assert.equal(workerTranscript({ transcript_path: '/p/abc.jsonl' }), '/p/abc.jsonl');
  assert.equal(workerTranscript({ transcript_path: '/p/abc.jsonl', agent_id: '../x' }), null);
  assert.equal(workerTranscript({}), null);
});

test('crash: invalid JSON on stdin exits 0, no output, a note on stderr', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  const r = spawnHook('heartbeat', 'not json', { CLAUDE_CONFIG_DIR: w.configDir, TMPDIR: w.base });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /ax heartbeat: skipped, the hook failed \(convenience hooks fail open\): .*not valid JSON/);
});

test('crash: a deps function that throws exits 0 with a note on stderr', async (t) => {
  const w = readyWorld(t);
  const deps = w.deps({ runScript: () => { throw new Error('spawn exploded'); } });
  const o = io();
  const code = await runHandle('heartbeat', handle, JSON.stringify(w.workerPayload()), deps, o);
  assert.equal(code, 0);
  assert.equal(o.out.stdout, '');
  assert.match(o.out.stderr, /fail open.*spawn exploded/);
  const o2 = io();
  const failingWrite = w.deps({ stateDir: path.join(w.base, 'state-2'), writeFile: () => { throw new Error('read-only state folder'); } });
  assert.equal(await runHandle('heartbeat', handle, JSON.stringify(w.workerPayload()), failingWrite, o2), 0);
  assert.match(o2.out.stderr, /read-only state folder/);
});

test('malformed worker payloads fail open', async (t) => {
  const w = readyWorld(t);
  const bad = [
    { agent_type: 'worker' },
    { agent_type: 'worker', session_id: 's', cwd: 'relative' },
    { agent_type: 'worker', session_id: 42, cwd: w.wt },
  ];
  for (const p of bad) {
    const o = io();
    assert.equal(await runHandle('heartbeat', handle, JSON.stringify(p), w.deps(), o), 0);
    assert.equal(o.out.stdout, '');
    assert.match(o.out.stderr, /fail open/);
  }
  for (const raw of ['[]', 'null', '7']) {
    const o = io();
    assert.equal(await runHandle('heartbeat', handle, raw, w.deps(), o), 0);
    assert.equal(o.out.stdout, '');
  }
});

test('spawned like Claude Code: renews the lease, then a second call is rate-limited; well under a second', (t) => {
  const w = readyWorld(t, 'version: 1\nbudgets:\n  per_ticket_tokens: 1000\n');
  const env = { CLAUDE_CONFIG_DIR: w.configDir, TMPDIR: w.base };
  const start = Date.now();
  const first = spawnHook('heartbeat', w.workerPayload(), env);
  assert.equal(first.code, 0, first.stderr);
  assert.match(JSON.parse(first.stdout).hookSpecificOutput.additionalContext, /Budget reached for ACME-12/);
  assertHourLease(w, start);
  assertRuntime(first, 1000, { what: 'the first call' });
  const before = w.readTicket();
  const second = spawnHook('heartbeat', w.workerPayload(), env);
  assert.equal(second.code, 0);
  assert.equal(second.stdout, '');
  assert.equal(w.readTicket(), before);
  assertRuntime(second, 500, { what: 'the rate-limited call' });
  const other = spawnHook('heartbeat', { ...w.workerPayload(), agent_type: 'ax:verifier' }, env);
  assert.equal(other.code, 0);
  assert.equal(other.stdout, '');
});
