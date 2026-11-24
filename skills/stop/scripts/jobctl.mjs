#!/usr/bin/env node
// The runtime side of /ax:stop, /ax:resume and /ax:clean (docs/contracts/runtime.md; owner
// decision 2026-11-24 on stop and resume). It works only through the runtime's own CLI
// (scripts/runtime.mjs main) and its recorded pids, so a job is found by the pid file the
// launcher wrote, never by a process-name pattern (pids are reused and patterns hit other
// sessions' work).
//
// Command line (exit 0 done, 1 refused, 2 bad usage or input); every command prints JSON.
// Without --runtime-dir, the runtime folder and settings file are found as /ax:status finds
// them (status.mjs where), so every command uses the same folder from any worktree.
//   node jobctl.mjs pause [--runtime-dir <dir>] [--config <file>]
//       The slow clean exit: launch nothing new; running jobs go on to their own end (each
//       ends at its checkpoint: commit, push, report). Lists what still runs and waits.
//   node jobctl.mjs stop-all --runtime-dir <dir> [--config <file>]
//       Instant and resumable: pause launches first, then kill every running job's process
//       group by its recorded pid, then one runner pass reaps them (the runtime marks each
//       `dead` or `failed` and queues a RESUMING job, which waits while paused). Nothing is
//       committed, merged or deleted.
//   node jobctl.mjs stop-ticket <ID> --runtime-dir <dir> [--config <file>] [--kill-batch]
//       Instant and final for one ticket: kill the running jobs that name only <ID>, reap,
//       cancel every queued or parked job that names only <ID> (RESUMING ones included).
//       A job shared with other tickets (a batch) is left alone unless --kill-batch.
//       Launches are paused for the few seconds this takes, so no RESUMING job starts in
//       between, and allowed again if they were allowed before.
//   node jobctl.mjs resume --runtime-dir <dir> [--config <file>] [--ticket <ID>]
//       Allow launches again and run one runner pass, which launches the RESUMING jobs a
//       stop left queued (the runtime queues one for every job that ended without a
//       result). With --ticket: the runtime's own `resume --ticket` (a per-job hold, so the
//       rest stays paused) when it has one; otherwise refused while launches are paused
//       for the whole run, and with launches allowed it lists that ticket's jobs and runs
//       one pass.
//   node jobctl.mjs handover --by <name> --runtime-dir <dir> [--config <file>]
//       Log a `handover` event: this session now coordinates, from the runtime's state.
//   node jobctl.mjs clean --runtime-dir <dir> [--config <file>]
//       For a paused or stopped run that will not continue: cancel every queued and parked
//       job, then list the worktrees those and the ended jobs used, each with whether it
//       holds uncommitted work. Refused while launches are allowed or a job runs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as runtimeMain, realDeps, loadContext } from '../../../scripts/runtime.mjs';
import { isAgentCommand } from '../../../scripts/lib/runtime/liveness.mjs';
import { readJobs } from '../../../scripts/lib/runtime/jobs.mjs';
import { appendEvent } from '../../../scripts/lib/runtime/events.mjs';
import { where } from '../../status/scripts/status.mjs';

export const STOP_ID_RE = /^(?=[A-Z0-9_-]*[0-9])[A-Z0-9][A-Z0-9_-]*$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,60}$/;

export class Refused extends Error {}
export class Usage extends Error {}

const USAGE = 'usage: jobctl.mjs pause | stop-all | stop-ticket <ID> [--kill-batch] | resume [--ticket <ID>] | handover --by <name> | clean, each with [--runtime-dir <dir>] [--config <file>]';

function rt(argv, deps, extra) {
  const r = runtimeMain([...extra, ...argv], deps.runtime);
  return r.out;
}

/** The process command line of `pid`, or null when there is no such process. */
function commandOf(pid, deps) {
  const r = deps.runtime.exec('ps', ['-p', String(pid), '-o', 'command='], {});
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/**
 * Kill one job's process group by its recorded pid: TERM, then KILL after `graceMs` if the
 * agent is still there. Only when the pid's command line is the agent, since pids are reused.
 * Returns { id, pid, killed } or { id, pid, skipped: why }.
 */
export async function killJob(dir, job, deps) {
  const pidFile = path.join(dir, 'run', `${job.id}.pid`);
  if (!fs.existsSync(pidFile)) return { id: job.id, pid: null, skipped: 'no pid file; the runner reaps it' };
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  if (!Number.isSafeInteger(pid) || pid <= 1) return { id: job.id, pid: null, skipped: 'unreadable pid file' };
  const cmd = commandOf(pid, deps);
  if (cmd === null) return { id: job.id, pid, skipped: 'already gone' };
  if (!isAgentCommand(cmd)) return { id: job.id, pid, skipped: 'the pid now belongs to another program (reused); not killed' };
  const signal = (sig) => {
    try {
      deps.kill(-pid, sig); // the process group: the agent and everything it started
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
  };
  signal('SIGTERM');
  const until = Date.now() + deps.graceMs;
  while (Date.now() < until) {
    const c = commandOf(pid, deps);
    if (c === null || !isAgentCommand(c)) return { id: job.id, pid, killed: 'SIGTERM' };
    await deps.sleep(200);
  }
  signal('SIGKILL');
  return { id: job.id, pid, killed: 'SIGKILL' };
}

function opts(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--kill-batch') { o.killBatch = true; continue; }
    if (['--runtime-dir', '--config', '--ticket', '--by', '--now'].includes(a)) {
      if (argv[i + 1] === undefined) throw new Usage(`${a} needs a value`);
      o[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
      continue;
    }
    if (a.startsWith('--')) throw new Usage(`unknown option ${a}`);
    o._.push(a);
  }
  return o;
}

const summary = (j) => ({ id: j.id, kind: j.kind, tickets: j.tickets, state: j.state, branch: j.branch, worktree: j.worktree, pr: j.pr });

export async function run(argv, deps) {
  const [cmd, ...rest] = argv;
  if (!cmd) throw new Usage(USAGE);
  const o = opts(rest);
  if (!o.runtimeDir) {
    // The same lookup /ax:status uses (config.md lookup order), so every command reads one folder.
    const w = deps.where();
    o.runtimeDir = w.runtime_dir;
    if (!o.config && w.settings_file) o.config = w.settings_file;
  }
  const base = ['--runtime-dir', o.runtimeDir, ...(o.config ? ['--config', o.config] : []), ...(o.now ? ['--now', o.now] : [])];
  const call = (...a) => rt(base, deps, a);
  // A runtime command that newer runtimes have (resume --ticket with a per-job hold, event);
  // null when this runtime does not know it, so the fallback below keeps working.
  const tryCall = (...a) => {
    try {
      return call(...a);
    } catch (err) {
      if (/^unknown command/.test(err.message)) return null;
      throw err;
    }
  };
  const dir = o.runtimeDir;
  const now = o.now ? new Date(o.now) : new Date();
  const paused = () => fs.existsSync(path.join(dir, 'pause'));

  if (cmd === 'pause') {
    // The slow clean exit: nothing new starts; running jobs go on to their own end.
    if (o._.length) throw new Usage(USAGE);
    call('pause');
    const jobs = readJobs(dir);
    return { paused: true, running: jobs.filter((j) => j.state === 'running').map(summary), queued: jobs.filter((j) => ['queued', 'parked'].includes(j.state)).map(summary) };
  }

  if (cmd === 'stop-all') {
    if (o._.length) throw new Usage(USAGE);
    call('pause');
    const running = readJobs(dir).filter((j) => j.state === 'running');
    const kills = [];
    for (const j of running) kills.push({ ...(await killJob(dir, j, deps)), tickets: j.tickets, branch: j.branch, worktree: j.worktree, pr: j.pr });
    call('tick'); // reaps: each killed job ends without a result and gets a RESUMING job, held by the pause
    appendEvent(dir, 'decision', `stop: ${kills.filter((k) => k.killed).length} jobs killed, launches paused`, {}, now);
    const after = readJobs(dir);
    return { paused: true, kills, resuming: after.filter((j) => j.resume_of && running.some((r) => r.id === j.resume_of)).map(summary) };
  }

  if (cmd === 'stop-ticket') {
    const [id] = o._;
    if (o._.length !== 1 || !STOP_ID_RE.test(id)) throw new Usage(`stop-ticket needs one ticket id matching ${STOP_ID_RE}`);
    const mine = (j) => j.tickets.includes(id);
    const shared = (j) => j.tickets.length > 1;
    const wasPaused = paused();
    if (!wasPaused) call('pause');
    try {
      const running = readJobs(dir).filter((j) => j.state === 'running' && mine(j));
      const kills = [];
      const batch = [];
      for (const j of running) {
        if (shared(j) && !o.killBatch) { batch.push(summary(j)); continue; }
        kills.push({ ...(await killJob(dir, j, deps)), tickets: j.tickets, branch: j.branch, worktree: j.worktree, pr: j.pr });
      }
      if (kills.length) call('tick');
      const cancelled = [];
      for (const j of readJobs(dir).filter((x) => ['queued', 'parked'].includes(x.state) && mine(x))) {
        if (shared(j) && !o.killBatch) { batch.push(summary(j)); continue; }
        call('cancel', j.id);
        cancelled.push(j.id);
      }
      appendEvent(dir, 'decision', `stop ${id}: ${kills.filter((k) => k.killed).length} killed, ${cancelled.length} cancelled`, { ticket: id }, now);
      const used = readJobs(dir).filter(mine);
      return {
        ticket: id,
        kills,
        cancelled,
        batch, // shared with other tickets: left alone, the owner decides
        branches: [...new Set(used.filter((j) => !shared(j) && j.branch).map((j) => j.branch))],
        worktrees: [...new Set(used.filter((j) => !shared(j) && j.worktree).map((j) => j.worktree))],
        prs: [...new Set(used.filter((j) => !shared(j) && j.pr).map((j) => j.pr))],
        shared_prs: [...new Set(used.filter((j) => shared(j) && j.pr).map((j) => j.pr))],
      };
    } finally {
      if (!wasPaused) call('unpause');
    }
  }

  if (cmd === 'resume') {
    if (o._.length) throw new Usage(USAGE);
    if (o.ticket !== undefined) {
      if (!STOP_ID_RE.test(o.ticket)) throw new Usage(`--ticket must match ${STOP_ID_RE}`);
      const viaRuntime = tryCall('resume', '--ticket', o.ticket);
      if (viaRuntime !== null) {
        return { ticket: o.ticket, runtime: viaRuntime.trim(), queued: readJobs(dir).filter((j) => j.tickets.includes(o.ticket) && ['queued', 'parked', 'running'].includes(j.state)).map(summary) };
      }
      if (paused()) throw new Refused('launches are paused for the whole run, and this runtime cannot launch one ticket\'s job while paused (it has no resume --ticket); resume the whole run instead');
      const out = call('tick');
      return { ticket: o.ticket, tick: out.trim(), queued: readJobs(dir).filter((j) => j.tickets.includes(o.ticket) && ['queued', 'parked', 'running'].includes(j.state)).map(summary) };
    }
    call('unpause');
    const out = call('tick');
    const jobs = readJobs(dir);
    return { paused: false, tick: out.trim(), queued: jobs.filter((j) => ['queued', 'parked'].includes(j.state)).map(summary) };
  }

  if (cmd === 'handover') {
    if (o._.length || !o.by || !NAME_RE.test(o.by)) throw new Usage('handover needs --by <name> ([A-Za-z0-9._-], at most 60)');
    loadContext({ runtimeDir: dir, config: o.config }, deps.runtime);
    const jobs = readJobs(dir);
    const live = jobs.filter((j) => j.state === 'running').length;
    const queued = jobs.filter((j) => ['queued', 'parked'].includes(j.state)).length;
    const text = `${o.by} took over coordination: ${live} running, ${queued} queued or parked, launches ${paused() ? 'paused' : 'allowed'}`;
    if (tryCall('event', 'handover', text) === null) appendEvent(dir, 'handover', text, { by: o.by }, now);
    return { by: o.by, running: live, queued, paused: paused() };
  }

  if (cmd === 'clean') {
    if (o._.length) throw new Usage(USAGE);
    if (!paused()) throw new Refused('launches are allowed: /ax:clean is for a paused or stopped run; pause or stop it first');
    const before = readJobs(dir);
    if (before.some((j) => j.state === 'running')) throw new Refused('jobs are still running; stop them first (/ax:stop)');
    const cancelled = [];
    for (const j of before.filter((x) => ['queued', 'parked'].includes(x.state))) { call('cancel', j.id); cancelled.push(j.id); }
    const worktrees = new Map();
    for (const j of readJobs(dir)) {
      if (!j.worktree || j.state === 'finished') continue;
      const w = worktrees.get(j.worktree) ?? { path: j.worktree, branch: j.branch, tickets: new Set(), exists: fs.existsSync(j.worktree), dirty: null };
      for (const t of j.tickets) w.tickets.add(t);
      worktrees.set(j.worktree, w);
    }
    for (const w of worktrees.values()) {
      if (!w.exists) continue;
      const r = deps.runtime.exec('git', ['status', '--porcelain'], { cwd: w.path });
      w.dirty = r.status === 0 ? r.stdout.trim() !== '' : null;
    }
    appendEvent(dir, 'decision', `clean: ${cancelled.length} jobs cancelled`, {}, now);
    const tickets = [...new Set(before.filter((j) => j.state !== 'finished').flatMap((j) => j.tickets))].sort();
    return { cancelled, tickets, worktrees: [...worktrees.values()].map((w) => ({ ...w, tickets: [...w.tickets] })) };
  }
  throw new Usage(USAGE);
}

export function defaultDeps() {
  return {
    runtime: realDeps(),
    where: () => where(),
    kill: (pid, sig) => process.kill(pid, sig),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    graceMs: 10000,
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.stdout.write(`${JSON.stringify(await run(process.argv.slice(2), defaultDeps()), null, 1)}\n`);
  } catch (err) {
    process.stderr.write(`jobctl: ${err.message}\n`);
    process.exitCode = err instanceof Usage ? 2 : err instanceof Refused || err.constructor?.name === 'Refused' ? 1 : 2;
  }
}

