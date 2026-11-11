// An injected clock for scripts that read Date.now() and sleep with Atomics.wait, so a
// test controls time without changing the script. Loaded into a child process with
// `node --import <this file>`; set up through environment variables:
//
//   STAX_CLOCK_START=<ms>   the clock reads this value when the process starts (so time
//                           spent starting a process on a busy machine does not count)
//   STAX_CLOCK_RATE=<n>     real time passes n times as fast on this clock (0.1: a 5 s
//                           window lasts 50 s of real time); sleeps stay real
//   STAX_CLOCK_VIRTUAL=1    time stands still except for sleeps, which return at once
//                           and move the clock on by their length (fully deterministic)
//   STAX_CLOCK_UNLINK=<ms>:<path>
//                           with VIRTUAL: removes <path> once the clock has moved <ms>
//                           (another process letting go of a file at that moment)
//   STAX_CLOCK_REPORT=<file>
//                           at exit, writes JSON { elapsedMs, sleeps } to <file>:
//                           elapsedMs on this clock since start, sleeps the requested
//                           length of each sleep
//
// clockEnv() and clockArgs() below build these for a test.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const PRELOAD = fileURLToPath(import.meta.url);

/** node arguments that load this clock. */
export const clockArgs = () => ['--import', PRELOAD];

/** Environment for the clock; see the header for the options. */
export function clockEnv({ start, rate, virtual, unlink, report } = {}) {
  const env = {};
  if (start !== undefined) env.STAX_CLOCK_START = String(start);
  if (rate !== undefined) env.STAX_CLOCK_RATE = String(rate);
  if (virtual) env.STAX_CLOCK_VIRTUAL = '1';
  if (unlink) env.STAX_CLOCK_UNLINK = `${unlink.atMs}:${unlink.path}`;
  if (report) env.STAX_CLOCK_REPORT = report;
  return env;
}

const env = process.env;
const active = ['STAX_CLOCK_START', 'STAX_CLOCK_RATE', 'STAX_CLOCK_VIRTUAL', 'STAX_CLOCK_UNLINK', 'STAX_CLOCK_REPORT'].some((k) => env[k] !== undefined);

// Imported by a test for clockEnv/clockArgs, without the variables, it changes nothing.
if (active) {
  const realNow = Date.now.bind(Date);
  const realStart = realNow();
  const start = env.STAX_CLOCK_START !== undefined ? Number(env.STAX_CLOCK_START) : realStart;
  const rate = env.STAX_CLOCK_RATE !== undefined ? Number(env.STAX_CLOCK_RATE) : 1;
  const virtual = env.STAX_CLOCK_VIRTUAL === '1';
  if (!Number.isFinite(start) || !Number.isFinite(rate) || rate < 0) throw new Error('clock: bad STAX_CLOCK_START or STAX_CLOCK_RATE');
  let unlink = null;
  if (env.STAX_CLOCK_UNLINK) {
    const m = /^(\d+):(.+)$/s.exec(env.STAX_CLOCK_UNLINK);
    if (!m || !virtual) throw new Error('clock: STAX_CLOCK_UNLINK needs <ms>:<path> and STAX_CLOCK_VIRTUAL=1');
    unlink = { atMs: Number(m[1]), path: m[2] };
  }
  let slept = 0;
  const sleeps = [];
  const now = () => Math.floor(start + (virtual ? slept : (realNow() - realStart) * rate));
  Date.now = now;

  const realWait = Atomics.wait.bind(Atomics);
  Atomics.wait = (typedArray, index, value, timeout) => {
    if (timeout === undefined || !Number.isFinite(timeout)) return realWait(typedArray, index, value, timeout);
    sleeps.push(timeout);
    if (!virtual) return realWait(typedArray, index, value, timeout);
    slept += timeout;
    if (unlink && slept >= unlink.atMs) {
      fs.rmSync(unlink.path, { force: true });
      unlink = null;
    }
    return Atomics.load(typedArray, index) === value ? 'timed-out' : 'not-equal';
  };

  const report = env.STAX_CLOCK_REPORT;
  if (report) {
    process.on('exit', () => {
      // Written whole or not at all, so a reader never sees half a report.
      fs.writeFileSync(`${report}.tmp`, JSON.stringify({ elapsedMs: now() - start, sleeps }));
      fs.renameSync(`${report}.tmp`, report);
    });
  }
  // This process's clock only: children it starts get the real clock.
  for (const k of Object.keys(env)) if (k.startsWith('STAX_CLOCK_')) delete env[k];
}
