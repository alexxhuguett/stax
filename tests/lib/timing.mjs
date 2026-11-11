// Runtime budgets that a loaded machine cannot break.
//
// A wall-clock budget ("the hook runs in under a second") fails whenever the machine is
// busy, even though the code under test did not get slower. So every runtime budget is
// checked on CPU time, which load barely changes:
//
// - in-process work: the test process's own CPU time (process.cpuUsage), plus the CPU
//   time of any child it spawns through spawnTimed;
// - a spawned process: the CPU time of the whole process tree, as reported by the POSIX
//   `times` builtin of a wrapping /bin/sh (children are counted once waited for, so a
//   hook's own git or node children are included).
//
// Wall time is still checked in two ways:
// - always: under WALL_CEILING_MS per call, so a call that waits idle (a lock, the
//   network, a sleep) for seconds fails even though it uses no CPU;
// - with STAX_PERF=1: under the same budget as the CPU time, the strict original check,
//   for an idle machine (an opt-in performance run).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

export const PERF = process.env.STAX_PERF === '1';

/** Wall-time limit for a spawned process or a real-time wait: only stops a hang. */
export const HANG_GUARD_MS = 60_000;

/**
 * Always-run wall-time ceiling per call. Measured worst case of these tests under 20 busy
 * loops on 10 cores (load average up to 90, 2026-11-11): 744 ms (the heartbeat's first
 * call, which spawns git and node). 2500 ms keeps a 3x margin over that, and stays under
 * 3 s, so a call that waits idle for 3 s or more always fails.
 */
export const WALL_CEILING_MS = 2500;

const ms = (start) => Number(process.hrtime.bigint() - start) / 1e6;

/** Total CPU milliseconds of the waited-for children in POSIX `times` output. */
export function parseTimes(text) {
  const lines = String(text).trim().split('\n');
  const children = lines[1] ?? '';
  const parts = [...children.matchAll(/(\d+)m([\d.]+)s/g)];
  if (parts.length !== 2) throw new Error(`cannot read the CPU time from "${text}"`);
  return parts.reduce((sum, [, m, s]) => sum + (Number(m) * 60 + Number(s)) * 1000, 0);
}

/**
 * spawnSync, plus { wallMs, cpuMs }: cpuMs is the CPU time (user + system) of the
 * spawned process and everything it waited for. Takes spawnSync's options; stdio is
 * piped. A run is killed after HANG_GUARD_MS unless opts.timeout says otherwise.
 */
export function spawnTimed(cmd, args, opts = {}) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync('/bin/sh', ['-c', '"$@"; s=$?; times >&3; exit $s', 'sh', cmd, ...args], {
    timeout: HANG_GUARD_MS,
    ...opts,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const wallMs = ms(t0);
  if (r.error) throw r.error;
  const timedOut = r.signal !== null;
  const cpuMs = timedOut ? Infinity : parseTimes(r.output[3]);
  return { ...r, stdout: r.stdout, stderr: r.stderr, wallMs, cpuMs, timedOut };
}

/**
 * Runs fn() and measures it: wall time, and the CPU time of this process plus
 * whatever fn reports through add(cpuMs) (the CPU time of children it spawned).
 */
export function measure(fn) {
  let childCpuMs = 0;
  const add = (cpuMs) => { childCpuMs += cpuMs; };
  const c0 = process.cpuUsage();
  const t0 = process.hrtime.bigint();
  fn(add);
  const wallMs = ms(t0);
  const c = process.cpuUsage(c0);
  return { wallMs, cpuMs: (c.user + c.system) / 1000 + childCpuMs };
}

/**
 * Asserts a runtime budget of budgetMs per call on a measurement of `calls` calls:
 * CPU time always; wall time under budgetMs with STAX_PERF=1, else under WALL_CEILING_MS.
 */
export function assertRuntime(m, budgetMs, { calls = 1, what = 'a call' } = {}) {
  const cpu = m.cpuMs / calls;
  const wall = m.wallMs / calls;
  assert.ok(cpu < budgetMs, `${what}: ${cpu.toFixed(1)} ms of CPU time, budget ${budgetMs} ms`);
  if (PERF) {
    assert.ok(wall < budgetMs, `${what}: ${wall.toFixed(1)} ms of wall time, budget ${budgetMs} ms (STAX_PERF=1)`);
  } else {
    const ceiling = Math.max(budgetMs, WALL_CEILING_MS);
    assert.ok(wall < ceiling, `${what}: ${wall.toFixed(1)} ms of wall time, ceiling ${ceiling} ms (an idle wait?)`);
  }
}
