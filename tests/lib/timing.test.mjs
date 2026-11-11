// The load-proof timing helpers (timing.mjs, clock.mjs) measure what they claim: CPU time
// of a whole process tree and not its sleeps, and an injected clock the script obeys.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnTimed, measure, parseTimes } from './timing.mjs';
import { clockArgs, clockEnv } from './clock.mjs';

// Burns `ms` of CPU time (not wall time, so a busy machine cannot shorten it).
const burn = (ms) => `const c0 = process.cpuUsage(); for (;;) { const c = process.cpuUsage(c0); if ((c.user + c.system) / 1000 >= ${ms}) break; }`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stax-timing-'));

describe('spawnTimed', () => {
  test('counts the CPU time of the spawned process', () => {
    const r = spawnTimed(process.execPath, ['-e', burn(300)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.cpuMs >= 300, `${r.cpuMs} ms`);
  });

  test('counts its children too', () => {
    const child = `require('node:child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(burn(300))}])`;
    const r = spawnTimed(process.execPath, ['-e', child], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.cpuMs >= 300, `${r.cpuMs} ms`);
  });

  test('does not count sleeping, which still shows in wall time', () => {
    const r = spawnTimed(process.execPath, ['-e', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700)'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.wallMs >= 700, `${r.wallMs} ms wall`);
    assert.ok(r.cpuMs < 600, `${r.cpuMs} ms CPU`);
  });

  test('passes stdin, stdout, stderr and the exit status through', () => {
    const r = spawnTimed(process.execPath, ['-e', 'process.stdin.pipe(process.stdout); process.stderr.write("e"); process.exitCode = 3'], { input: 'in', encoding: 'utf8' });
    assert.equal(r.status, 3);
    assert.equal(r.stdout, 'in');
    assert.equal(r.stderr, 'e');
  });

  test('reads both shells\' `times` formats', () => {
    assert.equal(parseTimes('0m0.001s 0m0.002s\n0m0.315s 0m0.007s\n'), 322);
    assert.equal(parseTimes('0m0.000000s 0m0.000000s\n1m2.500000s 0m0.500000s\n'), 63_000);
    assert.throws(() => parseTimes(''), /cannot read the CPU time/);
  });
});

test('measure counts this process\'s CPU time plus what children report', () => {
  const m = measure((add) => {
    const c0 = process.cpuUsage();
    for (;;) { const c = process.cpuUsage(c0); if ((c.user + c.system) / 1000 >= 100) break; }
    add(1000);
  });
  assert.ok(m.cpuMs >= 1100, `${m.cpuMs} ms`);
  assert.ok(m.wallMs > 0);
});

describe('injected clock', () => {
  const run = (code, opts) => {
    const dir = tmp();
    const report = path.join(dir, 'report.json');
    const r = spawnSync(process.execPath, [...clockArgs(), '-e', code], { encoding: 'utf8', env: { ...process.env, ...clockEnv({ ...opts, report }) } });
    assert.equal(r.status, 0, r.stderr);
    return { stdout: r.stdout, report: JSON.parse(fs.readFileSync(report, 'utf8')), dir };
  };
  const SLEEP = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)';

  test('virtual: starts where told, stands still, and sleeps move it on at once', () => {
    const r = run(`const a = Date.now(); for (let i = 0; i < 25; i++) ${SLEEP}; console.log(a, Date.now())`, { start: 1_000_000, virtual: true });
    assert.equal(r.stdout.trim(), '1000000 1005000');
    assert.deepEqual(r.report, { elapsedMs: 5000, sleeps: Array(25).fill(200) });
  });

  test('virtual: removes a file once the clock reaches the given time', () => {
    const dir = tmp();
    const file = path.join(dir, 'x.lock');
    fs.writeFileSync(file, 'x');
    const code = `const fs = require('node:fs'); const seen = []; for (let i = 0; i < 6; i++) { seen.push(fs.existsSync(${JSON.stringify(file)})); ${SLEEP}; } console.log(seen.join())`;
    assert.equal(run(code, { virtual: true, unlink: { atMs: 700, path: file } }).stdout.trim(), 'true,true,true,true,false,false');
  });

  test('rate: real time is slowed, sleeps are real', () => {
    const r = run(`const a = Date.now(); ${SLEEP}; console.log(Date.now() - a)`, { start: 0, rate: 0 });
    assert.equal(r.stdout.trim(), '0');
    assert.deepEqual(r.report.sleeps, [200]);
  });

  test('without its variables the preload changes nothing', () => {
    const r = spawnSync(process.execPath, [...clockArgs(), '-e', 'console.log(Math.abs(Date.now() - Number(process.argv[1])) < 600000)', String(Date.now())], { encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'true');
  });
});
