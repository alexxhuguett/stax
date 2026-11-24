// skills/build/scripts/loops.mjs: exactly one runtime runner and one runtime autopilot loop
// (`runtime.mjs autopilot --loop`) per run folder, liveness from pid plus command line, and
// the owner inbox under quiet hours.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, ensure, loopState, stopAutopilot, readInbox, ownerPolicy, isRunner, isAutopilotLoop, paths } from '../../skills/build/scripts/loops.mjs';

function fake() {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-loops-'));
  const procs = new Map();
  const spawned = [];
  const killed = [];
  let next = 5000;
  const deps = {
    commandOf: (pid) => procs.get(pid) ?? null,
    kill: (pid) => {
      killed.push(pid);
      procs.delete(pid);
    },
    spawnDetached: (cmd, args) => {
      const pid = next++;
      spawned.push([cmd, ...args]);
      if (refuse.has(args[1])) return pid; // the loop refused and exited at once
      procs.set(pid, [cmd, ...args].join(' '));
      // Like the real loops, each writes its own pid file once it runs.
      const rt = args[args.indexOf('--runtime-dir') + 1];
      fs.mkdirSync(rt, { recursive: true });
      fs.writeFileSync(path.join(rt, `${args[1]}.pid`), `${pid}\n`);
      return pid;
    },
    sleep: () => {},
    identity: () => 'builder',
  };
  const refuse = new Set();
  return { run, procs, spawned, killed, deps, refuse };
}

const capture = () => {
  let text = '';
  return { write: (s) => (text += s), get text() { return text; } };
};

test('the command-line matchers accept only the two loops', () => {
  assert.ok(isRunner('/usr/bin/node /p/scripts/runtime.mjs runner --runtime-dir /r'));
  assert.ok(isRunner('node /p/scripts/runtime.mjs --runtime-dir /r runner'));
  assert.ok(!isRunner('node /p/scripts/runtime.mjs tick'));
  assert.ok(!isRunner('claude -p'));
  assert.ok(!isRunner(null));
  assert.ok(isAutopilotLoop('node /p/scripts/runtime.mjs autopilot --loop --runtime-dir /r'));
  assert.ok(isAutopilotLoop('node /p/scripts/runtime.mjs autopilot --runtime-dir /r --loop --interval 30'));
  assert.ok(!isAutopilotLoop('node /p/scripts/runtime.mjs autopilot --runtime-dir /r'), 'one pass is not the loop');
  assert.ok(!isAutopilotLoop('node /p/skills/build/scripts/loops.mjs ensure --run /r'));
});

test('ensure starts both loops once; a second ensure starts nothing', () => {
  const f = fake();
  const out = ensure({ run: f.run, main: '/work/app', config: null }, f.deps);
  assert.match(out.lines[0], /^runner: started, pid 5000$/);
  assert.match(out.lines[1], /^autopilot: started, pid 5001$/);
  assert.equal(out.ok, true);
  assert.deepEqual(loopState(f.run, f.deps), { runner: 5000, autopilot: 5001 });
  const again = ensure({ run: f.run, main: '/work/app', config: null }, f.deps);
  assert.deepEqual(again.lines, ['runner: running, pid 5000', 'autopilot: running, pid 5001']);
  assert.equal(f.spawned.length, 2);
  assert.ok(f.spawned[0].includes('runner') && f.spawned[0].includes(paths(f.run).rt));
  assert.deepEqual(f.spawned[1].slice(2, 6), ['autopilot', '--loop', '--runtime-dir', paths(f.run).rt]);
  assert.equal(paths(f.run).autopilotPid, path.join(paths(f.run).rt, 'autopilot.pid'), 'the runtime\'s own pid file');
});

test('a reused pid is not a live loop: the loop is started again', () => {
  const f = fake();
  fs.mkdirSync(paths(f.run).rt, { recursive: true });
  fs.mkdirSync(paths(f.run).loops, { recursive: true });
  fs.writeFileSync(paths(f.run).runnerPid, '77\n');
  fs.writeFileSync(paths(f.run).autopilotPid, '78\n');
  f.procs.set(77, 'claude -p --output-format json');
  f.procs.set(78, '/bin/zsh');
  assert.deepEqual(loopState(f.run, f.deps), { runner: null, autopilot: null });
  const out = ensure({ run: f.run, main: '/work/app', config: '/work/app/.stax/config.yml' }, f.deps);
  assert.match(out.lines.join('\n'), /runner: started[\s\S]*autopilot: started/);
  assert.ok(f.spawned.every((a) => a.includes('--config')));
});

test('stop-autopilot kills only the loop it recorded, never another process', () => {
  const f = fake();
  ensure({ run: f.run, main: '/work/app', config: null }, f.deps);
  assert.match(stopAutopilot(f.run, f.deps), /stopped, pid 5001/);
  assert.deepEqual(f.killed, [5001]);
  assert.equal(fs.existsSync(paths(f.run).autopilotPid), false);
  fs.writeFileSync(paths(f.run).autopilotPid, '5000\n'); // now the runner's pid
  assert.match(stopAutopilot(f.run, f.deps), /another process/);
  assert.deepEqual(f.killed, [5001]);
  assert.match(stopAutopilot(f.run, f.deps), /not running/);
});

test('status exits 1 until both loops run', () => {
  const f = fake();
  const out = capture();
  assert.equal(main(['status', '--run', f.run], { stdout: out, deps: f.deps }), 1);
  assert.match(out.text, /runner: not running\nautopilot: not running/);
  assert.equal(main(['--run', f.run, 'status'], { stdout: capture(), deps: f.deps }), 1, 'options before the command');
});

test('the inbox lists new alerts once they are written and forgets them after --ack', () => {
  const f = fake();
  const p = paths(f.run);
  fs.mkdirSync(p.rt, { recursive: true });
  fs.writeFileSync(p.alerts, '{"t":"2026-11-24T01:00:00Z","text":"PR #12 CI is red","notify_now":false}\n{"t":"2026-11-24T02:00:00Z","text":"integration CI is red: no merges","notify_now":false}\n');
  assert.deepEqual(readInbox(f.run).map((a) => a.n), [1, 2]);
  const out = capture();
  assert.equal(main(['inbox', '--run', f.run, '--ack', '1'], { stdout: out, deps: f.deps }), 0);
  assert.deepEqual(readInbox(f.run).map((a) => a.text), ['integration CI is red: no merges']);
  main(['inbox', '--run', f.run, '--ack', '2'], { stdout: capture(), deps: f.deps });
  const o2 = capture();
  main(['inbox', '--run', f.run], { stdout: o2, deps: f.deps });
  assert.match(o2.text, /^no new alerts\nowner messages: send\n$/);
});

test('a malformed alert line fails loudly instead of being skipped', () => {
  const f = fake();
  fs.mkdirSync(paths(f.run).rt, { recursive: true });
  fs.writeFileSync(paths(f.run).alerts, 'not json\n');
  const err = capture();
  assert.equal(main(['inbox', '--run', f.run], { stdout: capture(), stderr: err, deps: f.deps }), 2);
  assert.match(err.text, /alerts\.jsonl:1: not a JSON line/);
});

test('owner messages hold inside quiet hours in quiet mode only', () => {
  const quiet = 'timezone: UTC\nruntime:\n  guard:\n    mode: quiet\n    quiet_hours: "00:00-09:00"\n';
  assert.deepEqual(ownerPolicy(quiet, new Date('2026-11-24T03:00:00Z')), { send: false, window: '00:00-09:00' });
  assert.equal(ownerPolicy(quiet, new Date('2026-11-24T10:00:00Z')).send, true);
  const notify = 'timezone: UTC\nruntime:\n  guard:\n    mode: notify\n    quiet_hours: "00:00-09:00"\n';
  assert.equal(ownerPolicy(notify, new Date('2026-11-24T03:00:00Z')).send, true);
  assert.equal(ownerPolicy(null, new Date()).send, true);
  const f = fake();
  const cfg = path.join(f.run, 'config.yml');
  fs.writeFileSync(cfg, quiet);
  const out = capture();
  main(['inbox', '--run', f.run, '--config', cfg, '--now', '2026-11-24T03:00:00Z'], { stdout: out, deps: f.deps });
  assert.match(out.text, /owner messages: hold \(quiet hours 00:00-09:00\)/);
});

test('bad usage is one line and exit 2', () => {
  const f = fake();
  for (const argv of [['ensure', '--run', f.run], ['status'], ['status', '--run', 'relative'], ['bogus', '--run', f.run], ['inbox', '--run', f.run, '--ack', 'x'], ['status', '--run', f.run, '--what', '1']]) {
    const err = capture();
    assert.equal(main(argv, { stdout: capture(), stderr: err, deps: f.deps }), 2, argv.join(' '));
    assert.equal(err.text.trim().split('\n').length, 1);
  }
});

test('ensure reports what actually runs: a loop that refused to start is not "started"', () => {
  const f = fake();
  f.refuse.add('runner');
  const out = ensure({ run: f.run, main: '/work/app', config: null }, f.deps);
  assert.match(out.lines[0], /^runner: did not start \(pid 5000 exited\); see .*runner\.log$/);
  assert.match(out.lines[1], /^autopilot: started, pid 5001$/);
  assert.equal(out.ok, false);
  const err = capture();
  f.refuse.clear();
  assert.equal(main(['ensure', '--run', f.run, '--main', '/work/app'], { stdout: err, deps: f.deps }), 0);
  assert.match(err.text, /runner: started, pid 5002\nautopilot: running, pid 5001/);
});

test('ensure without the build identity starts nothing and exits 1 with what to set', () => {
  const f = fake();
  f.deps.identity = () => null;
  const err = capture();
  assert.equal(main(['ensure', '--run', f.run, '--main', '/work/app'], { stdout: capture(), stderr: err, deps: f.deps }), 1);
  assert.match(err.text, /identity\.github/);
  assert.equal(f.spawned.length, 0);
});
