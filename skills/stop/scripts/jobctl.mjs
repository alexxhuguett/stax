#!/usr/bin/env node
// The runtime side of /ax:pause, /ax:stop, /ax:resume and /ax:clean (docs/contracts/runtime.md,
// "Pause, stop, resume, clean"; owner decision 2026-11-24 on stop and resume). It is a thin
// layer over the runtime's own commands (`pause`, `stop`, `stop --ticket`, `kill`, `cancel`,
// `resume`, `tick`, `clean`, `event`), which end a job only by the pid the launcher recorded
// and only while that pid's command line is the agent, never by a process-name pattern (pids
// are reused and patterns hit other sessions' work). This file adds what the skills need on
// top: the batch rule, the refusals of /ax:clean, and JSON the skills read.
//
// Command line (exit 0 done, 1 refused, 2 bad usage or input); every command prints JSON.
// Without --runtime-dir, the runtime finds its own folder and settings (runtime.md,
// "Settings"), and this file reads that folder back from `runtime.mjs status --json`
// (`runtime_dir`), so every command uses the same folder from any worktree.
//   node jobctl.mjs pause [--runtime-dir <dir>] [--config <file>]
//       The slow clean exit: launch nothing new; running jobs go on to their own end (each
//       ends at its checkpoint: commit, push, report). Lists what still runs and waits.
//   node jobctl.mjs stop-all [--runtime-dir <dir>] [--config <file>]
//       Instant and resumable: the runtime's `stop` pauses launches and ends every running
//       job's process group; those jobs become `stopped`. Nothing is committed, merged or
//       deleted; /ax:resume relaunches each from its worktree.
//   node jobctl.mjs stop-ticket <ID> [--kill-batch] [--runtime-dir <dir>] [--config <file>]
//       Instant and final for one ticket: its running jobs are ended and its queued, parked
//       and stopped jobs cancelled. A job shared with other tickets (a batch) is left alone
//       unless --kill-batch. No pause; everything else keeps running.
//   node jobctl.mjs resume [--ticket <ID>] [--runtime-dir <dir>] [--config <file>]
//       The runtime's `resume [--ticket]` (each stopped job becomes a RESUMING job; without a
//       ticket launches are allowed again, with one only that ticket's jobs are released and
//       the rest stays paused), then one runner pass so they start now when they fit.
//   node jobctl.mjs handover --by <name> [--runtime-dir <dir>] [--config <file>]
//       Log a `handover` event through the runtime: this session now coordinates.
//   node jobctl.mjs clean [--runtime-dir <dir>] [--config <file>]
//       For a paused or stopped run that will not continue: the runtime's `clean` cancels
//       every queued, parked and stopped job; then list the worktrees those and the other
//       ended jobs used, each with whether it holds uncommitted work. Refused while launches
//       are allowed or a job runs. Deletes nothing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as runtimeMain, realDeps, loadContextLoose, stopAll, stopTicket } from '../../../scripts/runtime.mjs';
import { readJobs } from '../../../scripts/lib/runtime/jobs.mjs';

export const STOP_ID_RE = /^(?=[A-Z0-9_-]*[0-9])[A-Z0-9][A-Z0-9_-]*$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,60}$/;

export class Refused extends Error {}
export class Usage extends Error {}

const USAGE = 'usage: jobctl.mjs pause | stop-all | stop-ticket <ID> [--kill-batch] | resume [--ticket <ID>] | handover --by <name> | clean, each with [--runtime-dir <dir>] [--config <file>]';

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

function pidOf(dir, id) {
  const f = path.join(dir, 'run', `${id}.pid`);
  if (!fs.existsSync(f)) return null;
  const n = Number(fs.readFileSync(f, 'utf8').trim());
  return Number.isSafeInteger(n) && n > 1 ? n : null;
}

function checkArgs(cmd, o) {
  if (cmd === 'stop-ticket') {
    if (o._.length !== 1 || !STOP_ID_RE.test(o._[0])) throw new Usage(`stop-ticket needs one ticket id matching ${STOP_ID_RE}`);
  } else if (o._.length) throw new Usage(USAGE);
  if (cmd === 'resume' && o.ticket !== undefined && !STOP_ID_RE.test(o.ticket)) throw new Usage(`--ticket must match ${STOP_ID_RE}`);
  if (cmd === 'handover' && (!o.by || !NAME_RE.test(o.by))) throw new Usage('handover needs --by <name> ([A-Za-z0-9._-], at most 60)');
  if (!['pause', 'stop-all', 'stop-ticket', 'resume', 'handover', 'clean'].includes(cmd)) throw new Usage(USAGE);
}

export async function run(argv, deps) {
  const [cmd, ...rest] = argv;
  if (!cmd) throw new Usage(USAGE);
  const o = opts(rest);
  checkArgs(cmd, o); // before the runtime is touched, so bad input changes nothing
  const extra = [...(o.config ? ['--config', o.config] : []), ...(o.now ? ['--now', o.now] : [])];
  // The runtime's own folder lookup, read back from `status --json`, so this file never keeps
  // a second lookup that could disagree with the runtime's.
  if (!o.runtimeDir && ['stop-all', 'stop-ticket'].includes(cmd)) {
    // The emergency stop must work even when the settings cannot be read: then the runtime
    // finds the folders without them (it warns once; later calls are told not to repeat it).
    const lc = loadContextLoose({ config: o.config }, deps.runtime);
    if (lc.loose) {
      deps.runtime = { ...deps.runtime, env: { ...deps.runtime.env, STAX_SETTINGS_WARNED: '1' } };
      return looseStop(cmd, o, lc, deps);
    }
    o.runtimeDir = lc.rt;
  }
  if (!o.runtimeDir) o.runtimeDir = JSON.parse(runtimeMain(['status', '--json', ...extra], deps.runtime).out).runtime_dir;
  const dir = o.runtimeDir;
  const call = (...a) => runtimeMain([...a, '--runtime-dir', dir, ...extra], deps.runtime).out;
  const paused = () => fs.existsSync(path.join(dir, 'pause'));

  if (cmd === 'pause') {
    // The slow clean exit: nothing new starts; running jobs go on to their own end. `--all`:
    // tickets the owner resumed alone halt too, even when the run was already paused.
    call('pause', '--all');
    const jobs = readJobs(dir);
    return { paused: true, running: jobs.filter((j) => j.state === 'running').map(summary), queued: jobs.filter((j) => ['queued', 'parked'].includes(j.state)).map(summary) };
  }

  if (cmd === 'stop-all') {
    const running = readJobs(dir).filter((j) => j.state === 'running').map((j) => ({ ...summary(j), pid: pidOf(dir, j.id) }));
    call('stop');
    const after = new Map(readJobs(dir).map((j) => [j.id, j]));
    return {
      paused: true,
      // Ended by the stop: resumable with /ax:resume.
      stopped: running.filter((j) => after.get(j.id)?.state === 'stopped').map((j) => ({ ...j, state: 'stopped' })),
      // Their process had already ended, or the pid now belongs to another program: never
      // signalled; the runner reads their report.
      not_stopped: running.filter((j) => after.get(j.id)?.state !== 'stopped'),
    };
  }

  if (cmd === 'stop-ticket') {
    const id = o._[0];
    const mine = (j) => j.tickets.includes(id);
    const shared = (j) => j.tickets.length > 1;
    const before = readJobs(dir).filter((j) => mine(j) && ['running', 'queued', 'parked', 'stopped'].includes(j.state));
    const batch = before.filter((j) => shared(j) && !o.killBatch).map(summary);
    const kills = [];
    const cancelled = [];
    if (batch.length === 0) {
      // Nothing shared to protect: the runtime's own one-ticket stop, final.
      call('stop', '--ticket', id);
      for (const j of before) (j.state === 'running' ? kills : cancelled).push(j.id);
    } else {
      // A batch job names other tickets too: end only this ticket's own jobs, one by one.
      for (const j of before.filter((x) => !shared(x))) {
        if (j.state === 'running') { call('kill', j.id); kills.push(j.id); } else { call('cancel', j.id); cancelled.push(j.id); }
      }
    }
    const used = readJobs(dir).filter(mine);
    return {
      ticket: id,
      kills,
      cancelled,
      batch, // shared with other tickets: left alone, the owner decides
      branches: [...new Set(used.filter((j) => !shared(j) && j.branch).map((j) => j.branch))],
      worktrees: [...new Set(used.filter((j) => !shared(j) && j.worktree && !j.own_worktree).map((j) => j.worktree))],
      prs: [...new Set(used.filter((j) => !shared(j) && j.pr).map((j) => j.pr))],
      shared_prs: [...new Set(used.filter((j) => shared(j) && j.pr).map((j) => j.pr))],
    };
  }

  if (cmd === 'resume') {
    const out = o.ticket !== undefined ? call('resume', '--ticket', o.ticket) : call('resume');
    const tick = call('tick');
    const jobs = readJobs(dir).filter((j) => o.ticket === undefined || j.tickets.includes(o.ticket));
    return { ...(o.ticket !== undefined ? { ticket: o.ticket } : {}), paused: paused(), runtime: out.trim(), tick: tick.trim(), queued: jobs.filter((j) => ['queued', 'parked', 'running'].includes(j.state)).map(summary) };
  }

  if (cmd === 'handover') {
    const jobs = readJobs(dir);
    const live = jobs.filter((j) => j.state === 'running').length;
    const queued = jobs.filter((j) => ['queued', 'parked', 'stopped'].includes(j.state)).length;
    call('event', 'handover', `${o.by} took over coordination: ${live} running, ${queued} queued, parked or stopped, launches ${paused() ? 'paused' : 'allowed'}`);
    return { by: o.by, running: live, queued, paused: paused() };
  }

  // clean
  if (!paused()) throw new Refused('launches are allowed: /ax:clean is for a paused or stopped run; pause or stop it first');
  const before = readJobs(dir);
  if (before.some((j) => j.state === 'running')) throw new Refused('jobs are still running; stop them first (/ax:stop)');
  const rep = JSON.parse(call('clean'));
  const dirty = new Set(rep.dirty.map((d) => d.worktree));
  const worktrees = new Map();
  for (const j of readJobs(dir)) {
    if (!j.worktree || j.state === 'finished' || j.own_worktree) continue; // review worktrees are the runtime's
    const w = worktrees.get(j.worktree) ?? { path: j.worktree, branch: j.branch, tickets: new Set(), exists: fs.existsSync(j.worktree), dirty: null };
    for (const t of j.tickets) w.tickets.add(t);
    worktrees.set(j.worktree, w);
  }
  for (const w of worktrees.values()) {
    if (!w.exists) continue;
    if (dirty.has(w.path)) { w.dirty = true; continue; }
    const r = deps.runtime.exec('git', ['status', '--porcelain'], { cwd: w.path });
    w.dirty = r.status === 0 ? r.stdout.trim() !== '' : null;
  }
  const tickets = [...new Set(before.filter((j) => j.state !== 'finished').flatMap((j) => j.tickets))].sort();
  return { cancelled: rep.cancelled, tickets, worktrees: [...worktrees.values()].map((w) => ({ ...w, tickets: [...w.tickets] })) };
}

/** stop-all and stop-ticket with unreadable settings, over every folder the runtime found. */
function looseStop(cmd, o, lc, deps) {
  const now = o.now ? new Date(o.now) : new Date();
  if (cmd === 'stop-all') {
    const stopped = [];
    for (const f of lc.folders) {
      const ctx = { ...lc, rt: f.rt };
      const before = new Map(readJobs(f.rt).map((j) => [j.id, { ...summary(j), pid: pidOf(f.rt, j.id) }]));
      for (const id of stopAll(ctx, now, deps.runtime, f.filter)) stopped.push({ ...before.get(id), state: 'stopped', runtime_dir: f.rt });
    }
    return { paused: true, settings_unreadable: true, stopped, not_stopped: [] };
  }
  const id = o._[0];
  const out = { ticket: id, settings_unreadable: true, kills: [], cancelled: [], batch: [], branches: [], worktrees: [], prs: [], shared_prs: [], skipped: [] };
  for (const f of lc.folders) {
    const running = new Set(readJobs(f.rt).filter((j) => j.state === 'running').map((j) => j.id));
    // In another repo's folder only this repo's jobs (the folder's filter); the rest is skipped.
    const rep = stopTicket({ ...lc, rt: f.rt }, id, now, deps.runtime, f.filter);
    out.skipped.push(...rep.skipped);
    for (const j of rep.cancelled) (running.has(j) ? out.kills : out.cancelled).push(j);
    out.branches.push(...rep.branches);
    out.worktrees.push(...rep.worktrees);
    out.prs.push(...rep.prs);
  }
  return out;
}

export function defaultDeps() {
  return { runtime: realDeps() };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.stdout.write(`${JSON.stringify(await run(process.argv.slice(2), defaultDeps()), null, 1)}\n`);
  } catch (err) {
    process.stderr.write(`jobctl: ${err.message}\n`);
    // The runtime's own errors carry the same class names: Usage = 2, Refused = 1.
    const name = err.constructor?.name;
    process.exitCode = name === 'Refused' ? 1 : 2;
  }
}
