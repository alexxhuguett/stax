#!/usr/bin/env node
// The runtime (docs/contracts/runtime.md): one CLI for queueing, launching, watching and
// cleaning up agent jobs. It manages resources, never what the work is. Commands that start
// agent work queue a job here; the runner launches it when capacity, caps and accounts allow;
// the autopilot runs /ax:build's flow rules.
//
// Exit 0: done. Exit 1: refused (a rule said no; the message says which). Exit 2: bad usage
// or bad input.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';
import { runtimeSettings, mergeSettings, machineProblems } from './lib/runtime/config.mjs';
import { newJob, readJobs, readJob, writeJob, pickNext, pickAccount, freeId, KINDS, AGENTS, FRONTEND_VERIFIER } from './lib/runtime/jobs.mjs';
import { classifyReport, reviewVerdict } from './lib/runtime/report.mjs';
import { briefProblems, resumingBrief } from './lib/runtime/brief.mjs';
import { sample, gate } from './lib/runtime/capacity.mjs';
import { isAgentCommand, grade, slept } from './lib/runtime/liveness.mjs';
import { mayNotify, isIdle, resetDate } from './lib/runtime/schedule.mjs';
import { decide, ciState, ticketsOf, reviewersFor } from './lib/runtime/autopilot.mjs';
import { worktreeCandidates, parseWorktreeList, staleOutputs } from './lib/runtime/cleanup.mjs';
import { acquire, renew, release, isStale, readOwner } from './lib/runtime/lanes.mjs';
import { appendEvent, TYPES as EVENT_TYPES } from './lib/runtime/events.mjs';
import { reviewBrief, fixBrief, catchupBrief } from './lib/runtime/templates.mjs';

const HELP = `usage: node scripts/runtime.mjs <command> [options]

Commands:
  queue --kind <k> --id <id> --brief <file> [--ticket <id> ...] [--pr <n>] [--branch <b>]
        [--worktree <dir>] [--profile cpu|memory|light] [--account <name>] [--agent <name>|none]
                     validate the brief and queue a job
  tick               one runner pass: reap ended jobs, check capacity, launch what fits
  runner [--interval <s>]
                     the runner loop (one instance, runner.pid)
  autopilot [--dry-run] | autopilot --loop [--interval <s>]
                     one autopilot pass (/ax:build flow rules), or the loop (one instance,
                     autopilot.pid; default every 60 s); while paused it only alerts
  status [--json]    the runtime folder, then jobs with their grade, pid, times, activity, hold
  event <type> <text>
                     log a coordinator event (types as in events.jsonl)
  result <id>        print a job's result text (a job that finished ok)
  sample             one capacity sample and the gate's answer
  pause [--all] | unpause
                     stop or allow new launches (running jobs go on); a pause on a paused run
                     changes nothing unless --all, which also holds tickets resumed alone
  stop [--ticket <id>]
                     no ticket: pause and end every running job (state stopped, resumable);
                     a ticket: end and cancel that ticket's jobs (final), print its
                     worktrees, branches and PRs; no pause
  resume [--ticket <id>]
                     each stopped job becomes a RESUMING job; no ticket: unpause; a ticket:
                     only that ticket runs, the rest stays paused
  clean              cancel queued, parked and stopped jobs; list their worktrees holding
                     uncommitted work (nothing is deleted)
  kill <id>          end one running job's process group (state cancelled)
  launch <id>        launch one queued or parked job now, even while paused
  cancel <id>        cancel a queued, parked or stopped job
  unpark <id>        put a parked job back in the queue now
  account reserve|release|clear <name>
                     take an account out of the pool, give it back, or clear its health mark;
                     clear also puts the jobs parked on that account back in the queue
                     (with no accounts configured, the name "session" is the session's own)
  lane take|renew|release <name> [--job <id>] [--pid <n>] [--purpose <text>]
                     --job defaults to $STAX_JOB (set for every launched job)
  lane reap          remove lanes whose job is not running or whose lease ran out
  cleanup [--apply]  list (or remove) merged worktrees, old outputs and oversized caches

Options:
  --config <file>        project settings, instead of the lookup (<main checkout>/.stax/config.yml,
                         else <config dir>/stax/projects/<repo>.yml); domain defaults and
                         <config dir>/stax/machine.yml still apply
  --runtime-dir <dir>    state folder (default: <run folder>/runtime)
  --now <iso>            the current time (tests)
`;

class Usage extends Error {}
class Refused extends Error {}

// ---------- context ----------

function git(args, cwd, deps) {
  return deps.exec('git', args, { cwd });
}

/** The Claude config dir: `$CLAUDE_CONFIG_DIR`, else `~/.claude` (config.md, "Where a session is"). */
function configDirOf(deps) {
  return deps.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function readYamlFile(f) {
  try {
    return parseYaml(fs.readFileSync(f, 'utf8')) ?? {};
  } catch (e) {
    throw new Usage(`${f}: ${e.message}`);
  }
}

/**
 * Settings and state folder. Lookup order (config.md): built-in defaults, `defaults` in
 * `<config dir>/stax/domain.yml`, then the first project file that exists: the main checkout's
 * `.stax/config.yml` (found from any worktree), else `<config dir>/stax/projects/<repo>.yml`;
 * key by key. `--config` replaces the project file. Last, `<config dir>/stax/machine.yml` sets
 * the machine keys (runtime.md, "Settings").
 */
/**
 * Problems with the USD caps of `budgets` (config.md): a number above 0, an integer or a quoted
 * decimal ("2.5", the YAML subset quotes decimals), or null. The same rule as onboarding's check.
 */
export function budgetProblems(b) {
  const out = [];
  for (const k of ['per_ticket_usd', 'per_day_usd']) {
    const v = b?.[k];
    if (v === undefined || v === null) continue;
    const ok = (Number.isInteger(v) && v > 0) || (typeof v === 'string' && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(v) && Number(v) > 0);
    if (!ok) out.push(`budgets.${k}: expected a number above 0 (a decimal is quoted, "2.5"), or null`);
  }
  return out;
}

/**
 * loadContext, or, when the settings cannot be read, the runtime folder alone: `--runtime-dir`,
 * else `<config dir>/stax/runs/<main checkout's folder name>/runtime`, with default settings
 * and a warning. Only for commands that end work (stop, kill), never for ones that start it.
 */
export function loadContextLoose(opts, deps) {
  try {
    return loadContext(opts, deps);
  } catch (e) {
    // One warning per command: jobctl warns itself and sets STAX_SETTINGS_WARNED for its calls.
    if (!deps.env.STAX_SETTINGS_WARNED) deps.warn?.(`settings: could not be read (${e.message}); stopping from the runtime folder alone`);
    let main = null;
    const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], deps.cwd, deps);
    if (common.status === 0 && common.stdout.trim()) main = path.dirname(common.stdout.trim());
    const { folders, tried } = looseFolders(opts, deps, main);
    if (!folders.length) throw new Refused(`settings unreadable; no running jobs found in ${tried.join(', ') || 'any runtime folder'}; pass --runtime-dir`);
    return { s: runtimeSettings(null), rt: folders[0].rt, folders, loose: true, main, integration: 'dev', warnings: [], timezone: null, identity: null, budgets: { per_ticket_usd: null, per_day_usd: null } };
  }
}

/** The pid recorded for a job in a runtime folder, or null. */
function pidIn(rt, id) {
  const f = path.join(rt, 'run', `${id}.pid`);
  return fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8').trim()) : null;
}

/** `<config dir>/stax/runtimes.json`: main checkout's absolute path -> its runtime folder. */
function registryFile(deps) {
  return path.join(configDirOf(deps), 'stax', 'runtimes.json');
}
function readRegistry(deps) {
  try {
    const r = JSON.parse(fs.readFileSync(registryFile(deps), 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch {
    return {};
  }
}
/** Record where this checkout's runtime folder is, so a stop finds it without the settings. */
function register(main, rt, deps) {
  if (!main) return;
  const reg = readRegistry(deps);
  const abs = path.resolve(rt);
  if (reg[main] === abs) return;
  reg[main] = abs;
  const f = registryFile(deps);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 1) + '\n');
  fs.renameSync(tmp, f); // atomic: a reader never sees half a file
}

/** A top-level `run_folder:` value from a settings file that does not parse (no YAML parser). */
function scanRunFolder(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^run_folder:\s*(?:"([^"]*)"|'([^']*)'|([^#\s][^#]*?))\s*(?:#.*)?$/.exec(line);
      if (m) return (m[1] ?? m[2] ?? m[3]).replace(/^~(?=\/|$)/, os.homedir());
    }
  } catch {
    // unreadable file: nothing found
  }
  return null;
}

/**
 * Runtime folders holding running jobs of this repo, when the settings cannot be read: with
 * `--runtime-dir` only that one; else the registered folder for this checkout, the
 * `run_folder` scanned from the project file, and the default folder; then any other
 * registered folder, but only for running jobs whose worktree is one of this repo's.
 * Returns { folders: [{rt, filter}], tried }.
 */
function looseFolders(opts, deps, main) {
  // Running means a live process: a `running` record whose pid is gone does not count.
  const running = (rt, filter) => {
    try {
      return readJobs(rt).some((j) => j.state === 'running' && (!filter || filter(j)) && pidAlive(pidIn(rt, j.id), deps));
    } catch {
      return false;
    }
  };
  if (opts.runtimeDir) return { folders: running(opts.runtimeDir) ? [{ rt: opts.runtimeDir, filter: null }] : [], tried: [opts.runtimeDir] };
  const reg = readRegistry(deps);
  const configDir = configDirOf(deps);
  const files = [opts.config, main && path.join(main, '.stax', 'config.yml'), main && path.join(configDir, 'stax', 'projects', `${path.basename(main)}.yml`)].filter(Boolean);
  const scanned = files.map(scanRunFolder).find(Boolean);
  const own = [main && reg[main], scanned && path.join(scanned, 'runtime'), main && path.join(configDir, 'stax', 'runs', path.basename(main), 'runtime')].filter(Boolean);
  const tried = [...new Set(own.map((p) => path.resolve(p)))];
  const folders = tried.filter((rt) => running(rt)).map((rt) => ({ rt, filter: null }));
  if (main) {
    const wl = git(['worktree', 'list', '--porcelain'], main, deps);
    const mine = new Set([main, ...(wl.status === 0 ? parseWorktreeList(wl.stdout).map((w) => w.path) : [])].map((p) => path.resolve(p)));
    const filter = (j) => Boolean(j.worktree) && (mine.has(path.resolve(j.worktree)) || path.resolve(j.worktree).startsWith(`${main}-wt${path.sep}`));
    for (const rt of Object.values(reg).map((p) => path.resolve(p))) {
      if (tried.includes(rt)) continue;
      tried.push(rt);
      if (running(rt, filter)) folders.push({ rt, filter });
    }
  }
  return { folders, tried };
}

export function loadContext(opts, deps) {
  const warnings = [];
  const configDir = configDirOf(deps);
  const domainFile = path.join(configDir, 'stax', 'domain.yml');
  const domain = deps.exists(domainFile) ? readYamlFile(domainFile) : {};
  let main = null;
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], deps.cwd, deps);
  if (common.status === 0 && common.stdout.trim()) main = path.dirname(common.stdout.trim());
  let configFile = opts.config ?? null;
  if (!configFile) {
    const found = [
      main ? path.join(main, '.stax', 'config.yml') : null,
      main ? path.join(configDir, 'stax', 'projects', `${path.basename(main)}.yml`) : null,
    ].filter((f) => f && deps.exists(f));
    configFile = found[0] ?? null;
    if (found.length === 2) warnings.push(`${found[0]} wins over ${found[1]}`);
  }
  const project = configFile ? readYamlFile(configFile) : {};
  const data = mergeSettings(domain && typeof domain.defaults === 'object' && domain.defaults !== null ? domain.defaults : {}, project ?? {});
  const machineFile = path.join(configDir, 'stax', 'machine.yml');
  const machine = deps.exists(machineFile) ? readYamlFile(machineFile) : null;
  const mp = machineProblems(machine);
  if (mp.length) throw new Usage(`${machineFile}: ${mp.join('; ')}`);
  let section = Object.hasOwn(data, 'runtime') ? data.runtime : null;
  if (machine?.runtime) section = mergeSettings(section ?? {}, machine.runtime);
  let s;
  try {
    s = runtimeSettings(section);
  } catch (e) {
    throw new Usage(`${configFile ?? domainFile}${machine?.runtime ? ` (with ${machineFile})` : ''}: ${e.message}`);
  }
  const integration = data.branches?.integration ?? 'dev';
  let rt = opts.runtimeDir;
  if (!rt) {
    let runFolder = data.run_folder ? data.run_folder.replace(/^~(?=\/|$)/, os.homedir()) : null;
    if (!runFolder) {
      const project = data.project ?? (main ? path.basename(main) : null);
      if (!project) throw new Usage('not in a git repo: pass --runtime-dir or --config with "project"');
      runFolder = path.join(configDir, 'stax', 'runs', project);
    }
    rt = path.join(runFolder, 'runtime');
  }
  fs.mkdirSync(rt, { recursive: true });
  // Only the folder the repo's own settings give (run_folder or the default): an explicit
  // --runtime-dir is someone's choice for one command and never becomes the repo's entry.
  if (!opts.runtimeDir) register(main, rt, deps);
  const identity = project?.identity?.github ?? domain?.identity?.github ?? deps.env.STAX_IDENTITY ?? null;
  const b = data.budgets && typeof data.budgets === 'object' ? data.budgets : {};
  const bp = budgetProblems(b);
  if (bp.length) throw new Usage(`${configFile ?? domainFile}: ${bp.join('; ')}`);
  const usd = (v) => (v === null || v === undefined ? null : Number(v));
  const budgets = { per_ticket_usd: usd(b.per_ticket_usd), per_day_usd: usd(b.per_day_usd) };
  return { s, rt, main, integration, warnings, timezone: data.timezone ?? null, identity, budgets };
}

// ---------- accounts ----------

/** The reserved account name for the session's own config (no `runtime.accounts`). */
const SESSION = 'session';

function readAccounts(rt) {
  const f = path.join(rt, 'accounts.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { reserved: [], unhealthy: {} };
}
function writeAccounts(rt, a) {
  fs.writeFileSync(path.join(rt, 'accounts.json'), JSON.stringify(a, null, 1) + '\n');
}
function healthyAccounts(ctx, now) {
  const a = readAccounts(ctx.rt);
  return ctx.s.accounts.map((x) => x.name).filter((n) => {
    if (a.reserved.includes(n)) return false;
    const u = a.unhealthy[n];
    return !u || (u.until && Date.parse(u.until) <= now.getTime());
  });
}
function withReserved(ctx) {
  const a = readAccounts(ctx.rt);
  return { ...ctx.s, reserved: [...new Set([...ctx.s.reserved, ...a.reserved])] };
}

// ---------- alerts ----------

function alertOwner(ctx, text, now) {
  const notifyNow = mayNotify(ctx.s.guard, now, ctx.timezone);
  fs.appendFileSync(path.join(ctx.rt, 'alerts.jsonl'), JSON.stringify({ t: now.toISOString(), text, notify_now: notifyNow }) + '\n');
  appendEvent(ctx.rt, 'alert', text, { notify_now: notifyNow }, now);
}

// ---------- queue ----------

/** Where the runtime makes a review's worktree: next to the main checkout. */
function reviewWorktree(ctx, id) {
  return ctx.main ? path.join(`${ctx.main}-wt`, id) : null;
}

/** The plugin's root folder (this script's parent), for briefs and the job environment. */
export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function queueJob(ctx, fields, briefText, now, deps) {
  // A headless job may not have the variable set; its brief names the real path instead.
  briefText = briefText.replaceAll('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT);
  const jobs = readJobs(ctx.rt);
  // A review on a branch runs in a worktree the runtime makes (verifier agents cannot).
  if (fields.kind === 'review' && fields.branch && !fields.worktree && reviewWorktree(ctx, fields.id)) {
    fields = { ...fields, worktree: reviewWorktree(ctx, fields.id), own_worktree: true };
  }
  const job = newJob({ ...fields, id: fields.id }, now);
  if (jobs.some((j) => j.id === job.id)) throw new Refused(`a job ${job.id} already exists`);
  const p = briefProblems(briefText, job, { exists: (q) => deps.exists(q) });
  if (p.length) throw new Refused(`brief refused: ${p.join('; ')}`);
  fs.mkdirSync(path.join(ctx.rt, 'briefs'), { recursive: true });
  fs.writeFileSync(path.join(ctx.rt, 'briefs', `${job.id}.md`), briefText);
  writeJob(ctx.rt, job);
  appendEvent(ctx.rt, 'queue', `queued ${job.kind} ${job.id}`, { job: job.id }, now);
  return job;
}

// ---------- reap ----------

function pidAlive(pid, deps) {
  if (!pid) return false;
  const r = deps.exec('ps', ['-p', String(pid), '-o', 'command='], {});
  return r.status === 0 && isAgentCommand(r.stdout);
}

/**
 * The last line of a fix round's or catch-up's report, `Pushed: <full SHA>` or `Pushed: none`:
 * the SHA (lowercase), `none`, or null when the last line is not that. Markdown a model adds
 * is accepted: the word or value in backticks or bold, any case, a trailing period. A short
 * SHA or anything after the line is not.
 */
export function pushedLine(result) {
  const last = String(result ?? '').trim().split('\n').pop().trim();
  const line = /^\*\*(.*)\*\*$/.exec(last)?.[1] ?? last; // a whole line in bold
  const m = /^\**pushed:\**\s*(`|\*\*)?([0-9a-f]{40}|none)\1?\.?$/i.exec(line.trim());
  return m ? m[2].toLowerCase() : null;
}

/**
 * The head a fix round or catch-up left, credited only when it is the branch head on origin:
 * the SHA its report says it pushed, or with `Pushed: none` the head it was queued against. A
 * push that landed while it ran (by hand or another job) makes it null, so the autopilot
 * reviews again instead of crediting that push to the round.
 */
function leftHead(ctx, j, result, deps) {
  const said = pushedLine(result);
  if (said === null) return null;
  const remote = remoteHead(ctx, j.branch, deps);
  if (!remote) return null;
  if (said === 'none') return j.head && j.head === remote ? remote : null;
  return said === remote ? remote : null;
}

/** The branch's head on origin (full SHA), or null when it cannot be read. */
function remoteHead(ctx, branch, deps) {
  const r = git(['ls-remote', 'origin', `refs/heads/${branch}`], ctx.main ?? deps.cwd, deps);
  const m = r.status === 0 ? /^([0-9a-f]+)\s+refs\/heads\//m.exec(r.stdout) : null;
  return m ? m[1] : null;
}

export function reap(ctx, now, deps) {
  const ended = [];
  for (const j of readJobs(ctx.rt)) {
    if (j.state !== 'running') continue;
    const pidFile = path.join(ctx.rt, 'run', `${j.id}.pid`);
    const pid = deps.exists(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : null;
    if (pidAlive(pid, deps)) continue;
    const outFile = path.join(ctx.rt, 'out', `${j.id}.json`);
    const r = classifyReport(deps.exists(outFile) ? fs.readFileSync(outFile, 'utf8') : null);
    Object.assign(j, { ended: now.toISOString(), outcome: r.outcome, cost_usd: r.cost_usd, turns: r.turns, duration_ms: r.duration_ms });
    if (r.outcome === 'ok') {
      j.state = 'finished';
      if (j.kind === 'review') j.verdict = reviewVerdict(r.result);
      // The head a fix round or catch-up left on the code host: the autopilot accepts the round
      // only while the PR is still at that head (any other push needs a new review).
      if ((j.kind === 'fix' || j.kind === 'catchup') && j.branch) j.left_head = leftHead(ctx, j, r.result, deps);
    } else if (r.outcome === 'empty' && !deps.exists(outFile)) {
      j.state = 'dead';
    } else {
      // The parked work continues in the RESUMING job queued below; the original is final, so it
      // never blocks a later job (a parked original once blocked every later catch-up).
      j.state = r.outcome === 'auth' || r.outcome === 'limit' ? 'superseded' : 'failed';
    }
    writeJob(ctx.rt, j);
    if (deps.exists(pidFile)) fs.rmSync(pidFile);
    removeWorktree(ctx, j, deps); // a resume makes it again
    appendEvent(ctx.rt, 'end', `${j.id} ended: ${r.outcome}`, { job: j.id, outcome: r.outcome, cost_usd: r.cost_usd }, now);
    ended.push(j);
    if (r.outcome !== 'ok') requeue(ctx, j, r, now, deps);
  }
  return ended;
}

/** Outcomes that are not failures of the work, so they never count toward max_attempts. */
const NOT_FAILURES = ['auth', 'limit', 'stopped'];
/** Outcomes of a job that ended badly on its own (a dead job's is `empty`). */
const FAILURES = ['network', 'error', 'empty'];

function requeue(ctx, j, r, now, deps, { hold = true } = {}) {
  // A job that keeps failing is never relaunched without end: after `max_attempts` resumes of
  // one original job it fails for good and the owner hears once. Usage limits, expired logins
  // and the owner's own stop are not failures of the work, so they do not count.
  const root = j.resume_of ?? j.id;
  if (!NOT_FAILURES.includes(r.outcome)) {
    // The failures of this work so far: the original and its resumes that ended with an outcome
    // other than auth, limit or stopped (this one included).
    const chain = readJobs(ctx.rt).filter((x) => x.id === root || x.resume_of === root);
    const failures = chain.filter((x) => FAILURES.includes(x.outcome)).length;
    if (failures > ctx.s.max_attempts) {
      Object.assign(j, { state: 'failed' });
      writeJob(ctx.rt, j);
      alertOwner(ctx, `${root}: gave up after ${failures - 1} resumes that failed too (last: ${r.outcome}); its tickets need the coordinator`, now);
      return null;
    }
  }
  let parkUntil = null;
  let parkAccount = null;
  if (r.outcome === 'auth' || r.outcome === 'limit') {
    const a = readAccounts(ctx.rt);
    parkAccount = j.account ?? SESSION;
    // A usage limit resets on its own, at the time the report gives (else in an hour); an expired
    // login waits for the owner (no `until`) until `account clear` or `unpark`.
    if (r.outcome === 'limit') parkUntil = (resetDate(r.resetsAt, now, r.resetsTz ?? ctx.timezone) ?? new Date(now.getTime() + 60 * 60000)).toISOString();
    if (j.account) a.unhealthy[j.account] = { reason: r.outcome, since: now.toISOString(), until: parkUntil };
    writeAccounts(ctx.rt, a);
    const how = r.outcome === 'auth' ? `login expired: log in again, then \`account clear ${parkAccount}\`` : `usage limit reached, resumes ${parkUntil}`;
    alertOwner(ctx, `account ${parkAccount}: ${how}; ${j.id} parked`, now);
  }
  const jobs = readJobs(ctx.rt);
  const base = (j.resume_of ?? j.id).replace(/-r\d+$/, '');
  const id = freeId(jobs, `${base}-r${(j.attempts ?? 1)}`.slice(0, 80));
  const orig = path.join(ctx.rt, 'briefs', `${j.resume_of ?? j.id}.md`);
  const text = resumingBrief(j, orig, r.outcome);
  // Only an account named at queue time carries over; otherwise any healthy account may resume it.
  const pinned = j.pinned_account ?? null;
  const fields = { id, kind: j.kind, tickets: j.tickets, pr: j.pr, branch: j.branch, worktree: j.worktree, own_worktree: j.own_worktree ?? false, agent: j.agent ?? null, profile: j.profile, account: pinned, pinned_account: pinned, head: j.head ?? null, resume_of: j.resume_of ?? j.id, park_until: parkUntil, park_account: parkAccount };
  const rj = newJob({ ...fields, hold }, now);
  rj.attempts = j.attempts ?? 1;
  if (parkUntil || r.outcome === 'auth') rj.state = 'parked';
  fs.writeFileSync(path.join(ctx.rt, 'briefs', `${rj.id}.md`), text);
  writeJob(ctx.rt, rj);
  appendEvent(ctx.rt, 'resume', `${rj.id} resumes ${j.id} after ${r.outcome}`, { job: rj.id }, now);
  return rj;
}

// ---------- stop, resume, clean, kill ----------

/**
 * End a job's process group: TERM, then KILL when it has not ended after 10 s. Only a pid whose
 * command line is the agent is signalled (pids are reused); never a process found by pattern.
 * @returns {boolean} true when a signal was sent
 */
function stopProcess(ctx, j, deps) {
  const pidFile = path.join(ctx.rt, 'run', `${j.id}.pid`);
  const pid = deps.exists(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : null;
  if (!pidAlive(pid, deps)) return false;
  deps.killGroup(pid, 'SIGTERM');
  for (let waited = 0; waited < 10000 && pidAlive(pid, deps); waited += 500) deps.sleep(500);
  if (pidAlive(pid, deps)) deps.killGroup(pid, 'SIGKILL');
  fs.rmSync(pidFile, { force: true });
  return true;
}

const hasTicket = (j, t) => !t || (j.tickets ?? []).includes(t);
const PAUSE = (ctx) => path.join(ctx.rt, 'pause');

/** `stop`: pause, end every running agent, mark those jobs stopped (resumable). */
export function stopAll(ctx, now, deps, filter = null) {
  // With a filter (another checkout's folder found without settings), only those jobs stop and
  // the folder is not paused: its other work is not this repo's.
  if (!filter) {
    fs.writeFileSync(PAUSE(ctx), now.toISOString() + '\n');
    clearReleased(ctx);
  }
  const stopped = [];
  for (const j of readJobs(ctx.rt)) {
    if (filter && !filter(j)) continue;
    if (j.state === 'running') {
      if (!stopProcess(ctx, j, deps)) continue; // already ended: the reaper reads its report
      Object.assign(j, { state: 'stopped', ended: now.toISOString(), hold: true });
      stopped.push(j.id);
    } else if (j.hold === false) {
      j.hold = true; // a stop holds everything again
    } else continue;
    writeJob(ctx.rt, j);
  }
  appendEvent(ctx.rt, 'decision', `stop: paused; stopped ${stopped.join(', ') || 'nothing'}`, { jobs: stopped }, now);
  return stopped.sort();
}

/** `stop --ticket`: end and cancel one ticket's jobs; what the skill must clean up. Final. */
export function stopTicket(ctx, ticket, now, deps, filter = null) {
  const rep = { cancelled: [], worktrees: [], branches: [], prs: [], skipped: [] };
  for (const j of readJobs(ctx.rt).filter((x) => hasTicket(x, ticket))) {
    // Another repo's folder (settings unreadable): only this repo's jobs; the rest is reported.
    if (filter && !filter(j)) { if (['running', 'queued', 'parked', 'stopped'].includes(j.state)) rep.skipped.push(j.id); continue; }
    if (j.state === 'running') stopProcess(ctx, j, deps);
    else if (!['queued', 'parked', 'stopped'].includes(j.state)) continue;
    Object.assign(j, { state: 'cancelled', ended: j.ended ?? now.toISOString() });
    writeJob(ctx.rt, j);
    removeWorktree(ctx, j, deps); // a review's own worktree: final, so the runtime removes it
    rep.cancelled.push(j.id);
    if (j.worktree && !j.own_worktree && !rep.worktrees.includes(j.worktree)) rep.worktrees.push(j.worktree);
    if (j.branch && !rep.branches.includes(j.branch)) rep.branches.push(j.branch);
    if (j.pr && !rep.prs.includes(j.pr)) rep.prs.push(j.pr);
  }
  appendEvent(ctx.rt, 'decision', `stop ${ticket}: cancelled ${rep.cancelled.join(', ') || 'nothing'}`, { ticket, jobs: rep.cancelled }, now);
  return rep;
}

/** `resume [--ticket]`: each stopped job becomes a RESUMING job; with a ticket the rest stays paused. */
/** `released.txt`: tickets resumed alone while the run stays paused (one id per line). */
function readReleased(ctx) {
  const f = path.join(ctx.rt, 'released.txt');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : [];
}
function clearReleased(ctx) {
  fs.rmSync(path.join(ctx.rt, 'released.txt'), { force: true });
}

export function resumeStopped(ctx, ticket, now, deps) {
  // A ticket resumed alone is released even when it has no job (only an open PR), so the
  // autopilot handles its PR while the rest stays paused; pause and stop clear the list.
  if (ticket && !readReleased(ctx).includes(ticket)) fs.appendFileSync(path.join(ctx.rt, 'released.txt'), `${ticket}\n`);
  if (!ticket) clearReleased(ctx);
  if (!ticket) fs.rmSync(PAUSE(ctx), { force: true });
  const out = [];
  for (const j of readJobs(ctx.rt).filter((x) => hasTicket(x, ticket))) {
    if (j.state === 'stopped') {
      j.state = 'superseded';
      writeJob(ctx.rt, j);
      out.push(requeue(ctx, j, { outcome: 'stopped' }, now, deps, { hold: !ticket }).id);
    } else if (ticket && ['queued', 'parked'].includes(j.state) && j.hold !== false) {
      j.hold = false; // released: may launch while the rest stays paused
      writeJob(ctx.rt, j);
    }
  }
  appendEvent(ctx.rt, 'decision', `resume${ticket ? ` ${ticket}` : ''}: ${out.join(', ') || 'nothing stopped'}`, { ticket: ticket ?? null, jobs: out }, now);
  return out;
}

/** `clean`: cancel what waits; list worktrees of those jobs holding uncommitted work. Deletes nothing. */
export function cleanRun(ctx, now, deps) {
  const rep = { cancelled: [], dirty: [] };
  for (const j of readJobs(ctx.rt)) {
    if (!['queued', 'parked', 'stopped'].includes(j.state)) continue;
    Object.assign(j, { state: 'cancelled', ended: j.ended ?? now.toISOString() });
    writeJob(ctx.rt, j);
    rep.cancelled.push(j.id);
    if (j.own_worktree) { removeWorktree(ctx, j, deps); continue; } // a review's own, never the owner's work
    if (j.worktree && deps.exists(j.worktree) && !rep.dirty.some((d) => d.worktree === j.worktree)) {
      const st = git(['status', '--porcelain'], j.worktree, deps);
      if (st.status !== 0 || st.stdout.trim() !== '') rep.dirty.push({ job: j.id, worktree: j.worktree });
    }
  }
  appendEvent(ctx.rt, 'decision', `clean: cancelled ${rep.cancelled.length} jobs; ${rep.dirty.length} worktrees hold uncommitted work`, { jobs: rep.cancelled }, now);
  return rep;
}

/** Put a parked job back in the queue now. */
function unpark(ctx, j, now, why) {
  Object.assign(j, { state: 'queued', park_until: null });
  writeJob(ctx.rt, j);
  appendEvent(ctx.rt, 'resume', `${j.id} queued again (${why})`, { job: j.id }, now);
}

// ---------- launch ----------

/** Make a job's own worktree at origin/<branch>; false (job failed, owner alerted) when git refuses. */
function makeWorktree(ctx, job, now, deps) {
  if (!job.own_worktree || !job.worktree || deps.exists(job.worktree)) return true;
  git(['fetch', '-q', 'origin'], ctx.main, deps);
  const r = git(['worktree', 'add', '--detach', job.worktree, `origin/${job.branch}`], ctx.main ?? deps.cwd, deps);
  if (r.status === 0) return true;
  Object.assign(job, { state: 'failed', outcome: 'error', ended: now.toISOString() });
  writeJob(ctx.rt, job);
  alertOwner(ctx, `${job.id}: could not make its worktree ${job.worktree} at origin/${job.branch}: ${r.stderr.trim().slice(0, 160)}`, now);
  return false;
}

function removeWorktree(ctx, job, deps) {
  if (!job.own_worktree || !job.worktree) return; // git refuses harmlessly when it is gone
  git(['worktree', 'remove', '--force', job.worktree], ctx.main ?? deps.cwd, deps);
}

/** Launch a job; false when it could not start (it is then failed and the owner alerted). */
function launch(ctx, job, account, now, deps) {
  if (!makeWorktree(ctx, job, now, deps)) return false;
  const brief = path.join(ctx.rt, 'briefs', `${job.id}.md`);
  fs.mkdirSync(path.join(ctx.rt, 'out'), { recursive: true });
  fs.mkdirSync(path.join(ctx.rt, 'run'), { recursive: true });
  // STAX_RUNTIME_DIR: where the job's own record is, for the always-stop hook (its own branch and PR).
  const env = { ...deps.env, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0', STAX_JOB: job.id, STAX_RUNTIME_DIR: path.resolve(ctx.rt), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT };
  if (account) env.CLAUDE_CONFIG_DIR = ctx.s.accounts.find((a) => a.name === account).config_dir.replace(/^~(?=\/|$)/, os.homedir());
  const args = ['-p', '--output-format', 'json', '-n', job.id];
  if (job.agent) args.push('--agent', job.agent);
  const pid = deps.spawnDetached('claude', args, {
    cwd: job.worktree && deps.exists(job.worktree) ? job.worktree : deps.cwd,
    env,
    stdin: brief,
    stdout: path.join(ctx.rt, 'out', `${job.id}.json`),
    stderr: path.join(ctx.rt, 'out', `${job.id}.err`),
  });
  fs.writeFileSync(path.join(ctx.rt, 'run', `${job.id}.pid`), `${pid}\n`);
  Object.assign(job, { state: 'running', started: now.toISOString(), attempts: (job.attempts ?? 0) + 1, account: account ?? job.account, park_until: null });
  writeJob(ctx.rt, job);
  fs.writeFileSync(path.join(ctx.rt, 'last-launch'), now.toISOString() + '\n');
  appendEvent(ctx.rt, 'launch', `launched ${job.id}${account ? ` on ${account}` : ''}`, { job: job.id, pid }, now);
  heartbeat(ctx, job, now);
  return true;
}

/** `heartbeats.jsonl`: one line per ticket of a running job, at launch and every runner pass. */
function heartbeat(ctx, job, now) {
  const lines = (job.tickets ?? []).map((ticket) => JSON.stringify({ t: now.toISOString(), ticket, job: job.id }) + '\n').join('');
  if (lines) fs.appendFileSync(path.join(ctx.rt, 'heartbeats.jsonl'), lines);
}

function lastSample(rt) {
  const f = path.join(rt, 'last-sample.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}

function takeSample(ctx, now, deps) {
  const cur = sample({ run: (c, a) => { const r = deps.exec(c, a, {}); if (r.status !== 0) throw new Error(`${c} failed`); return r.stdout; }, readFile: (f) => fs.readFileSync(f, 'utf8'), platform: deps.platform, diskPath: ctx.rt, now });
  const prev = lastSample(ctx.rt);
  const holds = { demo: deps.exists(path.join(ctx.rt, 'lanes', 'demo')), reserved: deps.exists(path.join(ctx.rt, 'lanes', 'reserved')) };
  const g = gate(prev, cur, ctx.s.capacity, holds);
  fs.writeFileSync(path.join(ctx.rt, 'last-sample.json'), JSON.stringify(cur) + '\n');
  if (!prev || cur.t - prev.t >= 5 * 60000) fs.appendFileSync(path.join(ctx.rt, 'machine.jsonl'), JSON.stringify({ ...cur, t: now.toISOString(), gate: g.ok, reasons: g.reasons }) + '\n');
  return g;
}

export function tick(ctx, now, deps) {
  const prevTick = deps.exists(path.join(ctx.rt, 'last-tick')) ? Date.parse(fs.readFileSync(path.join(ctx.rt, 'last-tick'), 'utf8')) : null;
  if (slept(prevTick, now.getTime(), 20000)) appendEvent(ctx.rt, 'capacity', 'wall-clock jump (sleep?): re-checking every job and lane', {}, now);
  fs.writeFileSync(path.join(ctx.rt, 'last-tick'), now.toISOString() + '\n');
  reap(ctx, now, deps);
  reapLanes(ctx, now, deps);
  for (const j of readJobs(ctx.rt)) if (j.state === 'running') heartbeat(ctx, j, now);
  // While paused only released jobs (`hold: false`) launch.
  const paused = deps.exists(PAUSE(ctx));
  const jobs = readJobs(ctx.rt);
  if (paused && !jobs.some((j) => j.hold === false && ['queued', 'parked'].includes(j.state))) return { launched: null, why: 'paused' };
  const budget = budgetHold(ctx, jobs, now);
  if (budget.day) return { launched: null, why: budget.day };
  const g = takeSample(ctx, now, deps);
  const lastLaunch = deps.exists(path.join(ctx.rt, 'last-launch')) ? new Date(fs.readFileSync(path.join(ctx.rt, 'last-launch'), 'utf8').trim()) : null;
  const fit = jobs.filter((j) => !(['queued', 'parked'].includes(j.state) && j.tickets.some((t) => budget.tickets.has(t))));
  const pick = pickNext(fit, withReserved(ctx), { healthy: healthyAccounts(ctx, now), now, lastLaunch, gate: g, paused });
  if (!pick.job) return { launched: null, why: pick.why };
  if (!launch(ctx, pick.job, pick.account, now, deps)) return { launched: null, why: `${pick.job.id} could not start` };
  return { launched: pick.job.id, why: null };
}

/** The local date (YYYY-MM-DD) of `t` in the project's time zone (else the system's). */
function localDay(t, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz ?? undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

/**
 * Budgets from the project's `budgets.per_day_usd` and `budgets.per_ticket_usd`, enforced at
 * launch from the cost the runtime read from each ended job's report (`cost_usd`). Over the
 * day's cap nothing launches; over a ticket's cap that ticket's jobs wait. One alert each.
 * Returns { day: reason or null, tickets: Set of ticket ids over their cap }.
 */
function budgetHold(ctx, jobs, now) {
  const out = { day: null, tickets: new Set() };
  const { per_day_usd: dayCap, per_ticket_usd: ticketCap } = ctx.budgets ?? {};
  if (dayCap == null && ticketCap == null) return out;
  const file = path.join(ctx.rt, 'budget-alerted.json');
  const alerted = new Set(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
  const once = (key, text) => { if (!alerted.has(key)) { alerted.add(key); alertOwner(ctx, text, now); } };
  const costed = jobs.filter((j) => typeof j.cost_usd === 'number' && j.ended);
  // A job that ended with no cost in its report is spend the caps cannot see: say so once each.
  // Only jobs that ended with a report (ok, or failed with one): a stopped, killed, cancelled or
  // dead job has no report, so no cost is expected from it.
  const reported = (x) => ['finished', 'failed', 'superseded'].includes(x.state) && ['ok', 'error', 'network', 'auth', 'limit'].includes(x.outcome);
  for (const j of jobs.filter((x) => x.ended && x.started && reported(x) && typeof x.cost_usd !== 'number')) {
    once(`unknown-${j.id}`, `${j.id}: its cost is unknown (no cost in its report); the budget caps do not count it`);
  }
  const today = localDay(now, ctx.timezone);
  if (dayCap != null) {
    const spent = costed.filter((j) => localDay(new Date(j.ended), ctx.timezone) === today).reduce((a, j) => a + j.cost_usd, 0);
    if (spent >= dayCap) {
      out.day = `daily budget reached: $${spent.toFixed(2)} of $${dayCap}`;
      once(`day-${today}`, `${out.day}; nothing new launches today`);
    }
  }
  if (ticketCap != null) {
    const per = new Map();
    for (const j of costed) for (const t of j.tickets) per.set(t, (per.get(t) ?? 0) + j.cost_usd);
    for (const [t, spent] of per) {
      if (spent < ticketCap) continue;
      out.tickets.add(t);
      if (jobs.some((j) => ['queued', 'parked'].includes(j.state) && j.tickets.includes(t))) once(`ticket-${t}`, `${t}: ticket budget reached ($${spent.toFixed(2)} of $${ticketCap}); its jobs wait for the owner`);
    }
  }
  fs.writeFileSync(file, JSON.stringify([...alerted]) + '\n');
  return out;
}

function reapLanes(ctx, now, deps) {
  const dir = path.join(ctx.rt, 'lanes');
  if (!deps.exists(dir)) return [];
  const gone = [];
  const states = new Map(readJobs(ctx.rt).map((j) => [j.id, j.state]));
  for (const name of fs.readdirSync(dir)) {
    if (name === 'demo' || name === 'reserved') continue; // released only by their owner
    const d = path.join(dir, name);
    if (isStale(d, { alive: (pid) => deps.exec('kill', ['-0', String(pid)], {}).status === 0, jobState: (id) => states.get(id) ?? null, leaseS: ctx.s.lane_lease_s, now: now.getTime() })) {
      fs.rmSync(d, { recursive: true, force: true });
      appendEvent(ctx.rt, 'capacity', `lane ${name} was stale; removed`, {}, now);
      gone.push(name);
    }
  }
  return gone;
}

// ---------- autopilot ----------

function gh(args, deps) {
  const r = deps.exec('gh', args, { cwd: deps.cwd });
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout;
}

export function autopilot(ctx, now, deps, { dryRun = false } = {}) {
  if (!ctx.identity) throw new Usage('autopilot needs the build identity: identity.github in domain settings or STAX_IDENTITY');
  const raw = JSON.parse(gh(['pr', 'list', '--base', ctx.integration, '--state', 'open', '--json', 'number,title,body,headRefName,isDraft,author,mergeable,statusCheckRollup,headRefOid'], deps) || '[]');
  const prs = raw.map((p) => ({ number: p.number, title: p.title, body: p.body, branch: p.headRefName, isDraft: p.isDraft, author: p.author?.login, mergeable: p.mergeable, ci: ciState(p.statusCheckRollup), head: p.headRefOid }))
    .map((p) => ({ ...p, tickets: ticketsOf(p, ctx.s.ticket_id_pattern) }));
  if (ctx.s.frontend_paths.length) {
    git(['fetch', '-q', 'origin'], deps.cwd, deps);
    for (const p of prs) {
      const d = git(['diff', '--name-only', `origin/${ctx.integration}...origin/${p.branch}`], deps.cwd, deps);
      p.reviewers = reviewersFor(d.status === 0 ? d.stdout.split('\n').filter(Boolean) : [], ctx.s.frontend_paths);
    }
  }
  const runs = JSON.parse(gh(['run', 'list', '--branch', ctx.integration, '--event', 'push', '--limit', '1', '--json', 'status,conclusion,databaseId,headSha'], deps) || '[]');
  const devCi = runs.length === 0 ? 'green' : runs[0].status !== 'completed' ? 'running' : runs[0].conclusion === 'success' ? 'green' : 'red';
  const devRun = runs.length ? String(runs[0].databaseId ?? runs[0].headSha ?? 'unknown') : null;
  git(['fetch', '-q', 'origin'], deps.cwd, deps);
  const branchInfo = (pr) => {
    const contains = git(['merge-base', '--is-ancestor', `origin/${ctx.integration}`, `origin/${pr.branch}`], deps.cwd, deps).status === 0;
    if (contains) return { containsDev: true, mine: [], theirs: [] };
    const base = git(['merge-base', `origin/${ctx.integration}`, `origin/${pr.branch}`], deps.cwd, deps).stdout.trim();
    const names = (to) => git(['diff', '--name-only', base, to], deps.cwd, deps).stdout.split('\n').filter(Boolean);
    return { containsDev: false, mine: names(`origin/${pr.branch}`), theirs: names(`origin/${ctx.integration}`) };
  };
  const alertedFile = path.join(ctx.rt, 'autopilot-alerted.json');
  const alerted = new Set(deps.exists(alertedFile) ? JSON.parse(fs.readFileSync(alertedFile, 'utf8')) : []);
  // Green again: forget the red alerts, so the next red run alerts even with the same key.
  if (devCi === 'green') for (const k of [...alerted]) if (k.startsWith('dev-red')) alerted.delete(k);
  const jobs = readJobs(ctx.rt);
  // The coordinator's files: `fix-forward` names one PR that may merge while integration CI is
  // red; `blocked.txt` lists blocked tickets, one per line.
  const ffFile = path.join(ctx.rt, 'fix-forward');
  const ff = deps.exists(ffFile) ? Number(fs.readFileSync(ffFile, 'utf8').trim().replace(/^#/, '')) : null;
  const blockedFile = path.join(ctx.rt, 'blocked.txt');
  const blocked = new Set(deps.exists(blockedFile) ? fs.readFileSync(blockedFile, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : []);
  let actions = decide({ prs, jobs, devCi, devRun, branchInfo, identity: ctx.identity, riskyPaths: ctx.s.risky_paths, alerted, fixForward: Number.isInteger(ff) && ff > 0 ? ff : null, blocked });
  // Paused (or stopped): alerts only, except for the tickets the owner resumed alone
  // (`resume --ticket` released their jobs, hold: false), whose PRs go on: review, fix, catch-up
  // and merge. Otherwise a ticket resumed alone could never be reviewed or merged.
  const paused = deps.exists(PAUSE(ctx));
  const released = new Set([...jobs.filter((j) => j.hold === false).flatMap((j) => j.tickets ?? []), ...readReleased(ctx)]);
  if (paused) actions = actions.filter((a) => a.type === 'alert' || (a.tickets ?? []).some((t) => released.has(t)));
  const hold = paused ? { hold: false } : {}; // jobs queued for a released ticket launch while paused
  actions.paused = paused;
  actions.released = paused ? [...released].sort() : [];
  if (dryRun) return actions;
  for (const a of actions) {
    const pr = prs.find((p) => p.number === a.pr);
    const profile = jobs.find((j) => j.pr === a.pr && j.profile)?.profile ?? 'cpu';
    const worktree = jobs.find((j) => j.branch === a.branch && j.worktree && !j.own_worktree)?.worktree ?? null; // never a review's own
    if (a.type === 'alert') { alertOwner(ctx, a.text, now); alerted.add(a.key); continue; }
    if (a.type === 'merge') {
      // The code host's merge commit, refused when the head moved after this pass checked it.
      const r = deps.exec('gh', ['pr', 'merge', String(a.pr), '--merge', ...(a.head ? ['--match-head-commit', a.head] : []), '--delete-branch'], { cwd: deps.cwd });
      if (r.status !== 0) { alertOwner(ctx, `merge of #${a.pr} failed: ${r.stderr.trim().slice(0, 200)}`, now); continue; }
      appendEvent(ctx.rt, 'merge', `merged #${a.pr} (${a.tickets.join(', ')})`, { pr: a.pr, tickets: a.tickets }, now);
      fs.appendFileSync(path.join(ctx.rt, 'to-close.txt'), `${a.tickets.join(' ')} #${a.pr} ${now.toISOString()}\n`);
      if (a.pr === ff) fs.rmSync(ffFile, { force: true }); // fix forward is for one merge
      continue;
    }
    const all = readJobs(ctx.rt);
    if (a.type === 'review') {
      const frontend = a.reviewer === 'frontend';
      const id = freeId(all, `review-${a.pr}${frontend ? '-fe' : ''}`);
      const wt = reviewWorktree(ctx, id);
      const fields = { id, kind: 'review', tickets: a.tickets, pr: a.pr, branch: a.branch, profile, head: a.head ?? null, agent: frontend ? FRONTEND_VERIFIER : AGENTS.review, worktree: wt, own_worktree: Boolean(wt), ...hold };
      queueJob(ctx, fields, reviewBrief({ ...fields, reviewer: frontend ? 'frontend' : 'backend' }, pr), now, deps);
      appendEvent(ctx.rt, 'review', `queued verification of #${a.pr}`, { pr: a.pr }, now);
    } else if (a.type === 'fix') {
      const id = freeId(all, `fix-${a.pr}`);
      const out = path.join(ctx.rt, 'out', `${a.review}.json`);
      const reviewPath = path.join(ctx.rt, 'out', `${a.review}.txt`);
      fs.writeFileSync(reviewPath, classifyReport(fs.readFileSync(out, 'utf8')).result);
      queueJob(ctx, { id, kind: 'fix', tickets: a.tickets, pr: a.pr, branch: a.branch, worktree, profile, head: a.head ?? null, ...hold }, fixBrief({ id, pr: a.pr, tickets: a.tickets, branch: a.branch, worktree }, reviewPath), now, deps);
      appendEvent(ctx.rt, 'fix', `queued a fix round for #${a.pr}`, { pr: a.pr }, now);
    } else if (a.type === 'catchup') {
      const id = freeId(all, `catchup-${a.pr}`);
      queueJob(ctx, { id, kind: 'catchup', tickets: a.tickets, pr: a.pr, branch: a.branch, worktree, profile, head: a.head ?? null, ...hold }, catchupBrief({ id, pr: a.pr, tickets: a.tickets, branch: a.branch, worktree }, ctx.integration), now, deps);
      appendEvent(ctx.rt, 'catchup', `queued a catch-up for #${a.pr}`, { pr: a.pr }, now);
    }
  }
  fs.writeFileSync(alertedFile, JSON.stringify([...alerted]) + '\n');
  return actions;
}

// ---------- cleanup ----------

export function cleanup(ctx, now, deps, { apply = false } = {}) {
  const report = { removed: [], kept: [], outputs: 0, caches: [] };
  const jobs = readJobs(ctx.rt);
  const busy = jobs.some((j) => j.state === 'running');
  if (busy && apply) report.note = 'jobs are running: worktrees and caches are listed, not removed';
  const applyHeavy = apply && !busy; // never clean caches or worktrees under a running build
  const list = git(['worktree', 'list', '--porcelain'], deps.cwd, deps);
  if (list.status !== 0) throw new Usage('cleanup must run inside the project repo');
  const wts = parseWorktreeList(list.stdout);
  const main = wts[0]?.path;
  git(['fetch', '-q', 'origin'], deps.cwd, deps);
  const facts = (wt) => {
    // Untracked files count (only gitignored ones do not): a stopped job's new files are work.
    const st = git(['status', '--porcelain'], wt.path, deps);
    const dirty = st.status !== 0 || st.stdout.trim() !== '';
    const headInDev = wt.head ? git(['merge-base', '--is-ancestor', wt.head, `origin/${ctx.integration}`], deps.cwd, deps).status === 0 : false;
    let prState = null;
    if (wt.branch) {
      const r = deps.exec('gh', ['pr', 'list', '--state', 'all', '--head', wt.branch, '--json', 'state', '-q', '.[0].state'], { cwd: deps.cwd });
      prState = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
    }
    let unpushed = false;
    if (!headInDev && prState !== 'MERGED' && wt.branch) {
      const remote = git(['rev-parse', '-q', '--verify', `origin/${wt.branch}`], deps.cwd, deps);
      unpushed = remote.status !== 0 || git(['merge-base', '--is-ancestor', wt.head, remote.stdout.trim()], deps.cwd, deps).status !== 0;
    }
    const inUse = deps.exec('pgrep', ['-f', wt.path], {}).status === 0;
    return { dirty, headInDev, prState, unpushed, inUse };
  };
  const marked = wts.map((w, i) => ({ ...w, protected: i === 0 || w.bare || w.branch === ctx.integration }));
  const { remove, keep } = worktreeCandidates(marked, jobs, facts);
  report.kept = keep.map((k) => ({ path: k.wt.path, why: k.why }));
  for (const wt of remove) {
    if (!applyHeavy) { report.removed.push({ path: wt.path, dryRun: true }); continue; }
    // Never forced: when git refuses, the worktree and its branch are kept and reported.
    const r = git(['worktree', 'remove', wt.path], main, deps);
    if (r.status !== 0) { report.kept.push({ path: wt.path, why: r.stderr.trim().slice(0, 120) }); continue; }
    if (wt.branch) git(['branch', '-d', wt.branch], main, deps);
    report.removed.push({ path: wt.path });
  }
  if (applyHeavy) git(['worktree', 'prune'], main, deps);
  for (const j of staleOutputs(jobs, ctx.s.cleanup.keep_days, now)) {
    if (!apply) { report.outputs++; continue; }
    for (const f of [`out/${j.id}.json`, `out/${j.id}.err`, `briefs/${j.id}.md`, `jobs/${j.id}.json`]) fs.rmSync(path.join(ctx.rt, f), { force: true });
    report.outputs++;
  }
  for (const c of ctx.s.cleanup.commands) {
    const p = c.path.replace(/^~(?=\/|$)/, os.homedir());
    const du = deps.exec('du', ['-sk', p], {});
    const gb = du.status === 0 ? Number(du.stdout.split(/\s/)[0]) / 1048576 : 0;
    const entry = { command: c.command, path: c.path, gb: Math.round(gb * 10) / 10, ran: false };
    if (gb > c.max_gb && applyHeavy) {
      const r = deps.exec('sh', ['-c', c.command], { cwd: deps.cwd });
      entry.ran = r.status === 0;
    }
    report.caches.push(entry);
  }
  if (apply) appendEvent(ctx.rt, 'cleanup', `removed ${report.removed.length} worktrees, ${report.outputs} old outputs`, {}, now);
  return report;
}

// ---------- status ----------

export function status(ctx, now, deps) {
  return readJobs(ctx.rt).sort((a, b) => a.created.localeCompare(b.created)).map((j) => {
    const pidFile = path.join(ctx.rt, 'run', `${j.id}.pid`);
    const pid = deps.exists(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : null;
    const alive = j.state === 'running' && pidAlive(pid, deps);
    const times = ['err', 'json'].map((x) => path.join(ctx.rt, 'out', `${j.id}.${x}`)).filter((f) => deps.exists(f)).map((f) => fs.statSync(f).mtimeMs);
    const lastActivity = times.length ? Math.max(...times) : null;
    return {
      id: j.id, kind: j.kind, tickets: j.tickets, pr: j.pr, state: j.state, grade: grade(j, { alive, lastActivity, now: now.getTime() }),
      outcome: j.outcome, account: j.account, cost_usd: j.cost_usd, pid, started: j.started, ended: j.ended,
      last_activity: lastActivity === null ? null : new Date(lastActivity).toISOString(), resume_of: j.resume_of ?? null, park_until: j.park_until ?? null, hold: j.hold ?? true,
    };
  });
}

// ---------- CLI ----------

/**
 * One loop of each kind per run folder: `<what>.pid` names it, and it counts only while that
 * pid's command line is this script running that loop (a pid file, never a process pattern;
 * pids are reused). Takes the pid file for this process.
 */
function singleInstance(ctx, what, deps) {
  const pidFile = path.join(ctx.rt, `${what}.pid`);
  if (deps.exists(pidFile)) {
    const old = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (old && old !== process.pid) {
      const r = deps.exec('ps', ['-p', String(old), '-o', 'command='], {});
      if (r.status === 0 && /runtime\.mjs/.test(r.stdout) && new RegExp(`\\b${what}\\b`).test(r.stdout)) throw new Refused(`a ${what} loop already runs (pid ${old})`);
    }
  }
  fs.writeFileSync(pidFile, `${process.pid}\n`);
  return {};
}

function parseArgs(argv) {
  const o = { _: [], ticket: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '--apply' || a === '--json' || a === '--loop' || a === '--all') { o[a.slice(2).replace('-', '_')] = true; continue; }
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined) throw new Usage(`${a} needs a value`);
      i++;
      const k = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (k === 'ticket') o.ticket.push(v);
      else o[k] = v;
      continue;
    }
    o._.push(a);
  }
  return o;
}

export function realDeps() {
  return {
    cwd: process.cwd(),
    env: process.env,
    platform: process.platform,
    warn: (text) => process.stderr.write(`runtime: warning: ${text}\n`),
    exists: (p) => fs.existsSync(p),
    exec: (cmd, args, opts) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: opts.cwd, timeout: 120000 });
      return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error) : '') };
    },
    killGroup: (pid, signal) => {
      try {
        process.kill(-pid, signal); // the job's whole process group
      } catch (e) {
        if (e.code !== 'ESRCH') throw e;
      }
    },
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    spawnDetached: (cmd, args, o) => {
      const child = spawn(cmd, args, {
        cwd: o.cwd,
        env: o.env,
        detached: true, // its own process group, so a stop kills the whole tree
        stdio: [fs.openSync(o.stdin, 'r'), fs.openSync(o.stdout, 'w'), fs.openSync(o.stderr, 'w')],
      });
      child.unref();
      return child.pid;
    },
  };
}

export function main(argv, deps) {
  const o = parseArgs(argv);
  const cmd = o._[0];
  if (!cmd || cmd === 'help' || o.help) return { code: cmd ? 0 : 2, out: HELP };
  const now = o.now ? new Date(o.now) : new Date();
  // The owner's emergency stop must always work: stop, stop --ticket and kill fall back to the
  // runtime folder alone when the settings cannot be read, with a warning.
  const ctx = ['stop', 'kill'].includes(cmd) ? loadContextLoose(o, deps) : loadContext(o, deps);
  for (const w of ctx.warnings) deps.warn?.(`settings: ${w}`);
  switch (cmd) {
    case 'queue': {
      if (!o.kind || !KINDS.includes(o.kind)) throw new Usage(`--kind must be one of ${KINDS.join(', ')}`);
      if (!o.id || !o.brief) throw new Usage('queue needs --id and --brief');
      const text = fs.readFileSync(o.brief, 'utf8');
      const job = queueJob(ctx, { id: o.id, kind: o.kind, tickets: o.ticket, pr: o.pr ? Number(o.pr) : null, branch: o.branch ?? null, worktree: o.worktree ?? null, profile: o.profile ?? 'cpu', account: o.account ?? null, ...(o.agent ? { agent: o.agent === 'none' ? null : o.agent } : {}) }, text, now, deps);
      return { code: 0, out: `queued ${job.id}\n` };
    }
    case 'tick': {
      const r = tick(ctx, now, deps);
      return { code: 0, out: r.launched ? `launched ${r.launched}\n` : `nothing launched: ${r.why}\n` };
    }
    case 'autopilot': {
      if (o.loop) return { code: -1, what: 'autopilot', loop: Number(o.interval ?? 60) * 1000, ctx, ...singleInstance(ctx, 'autopilot', deps) };
      const acts = autopilot(ctx, now, deps, { dryRun: !!o.dry_run });
      return { code: 0, out: (acts.paused ? `paused: alerts only${acts.released.length ? `, except released tickets ${acts.released.join(', ')}` : ''}\n` : '') + acts.map((a) => `${a.type} ${a.pr ?? ''} ${a.text ?? ''}`.trim()).join('\n') + (acts.length ? '\n' : 'nothing to do\n') };
    }
    case 'status': {
      const rows = status(ctx, now, deps);
      if (o.json) return { code: 0, out: JSON.stringify({ runtime_dir: ctx.rt, paused: deps.exists(PAUSE(ctx)), jobs: rows }, null, 1) + '\n' };
      const idle = isIdle(readJobs(ctx.rt), 0) ? ' (idle)' : '';
      const paused = deps.exists(PAUSE(ctx)) ? ' (paused)' : '';
      return { code: 0, out: `runtime: ${ctx.rt}\n` + rows.map((r) => `${r.id}\t${r.kind}\t${r.state}/${r.grade}\t${r.tickets.join(',')}\t${r.pr ? '#' + r.pr : ''}${r.pid ? `\tpid ${r.pid}` : ''}${r.started ? `\tstarted ${r.started}` : ''}`).join('\n') + `${rows.length ? '\n' : ''}${rows.length} jobs${idle}${paused}\n` };
    }
    case 'event': {
      const [, type, ...words] = o._;
      if (!type || words.length === 0) throw new Usage('event <type> <text>');
      if (!EVENT_TYPES.includes(type)) throw new Usage(`unknown event type ${type} (one of ${EVENT_TYPES.join(', ')})`);
      appendEvent(ctx.rt, type, words.join(' '), { by: 'coordinator' }, now);
      return { code: 0, out: `logged ${type}\n` };
    }
    case 'result': {
      if (!o._[1]) throw new Usage('result <job id>');
      const j = readJob(ctx.rt, o._[1]);
      if (j.state !== 'finished' || j.outcome !== 'ok') throw new Refused(`${j.id} is ${j.state}${j.outcome ? ` (${j.outcome})` : ''}; only a job that finished ok has a result`);
      const f = path.join(ctx.rt, 'out', `${j.id}.json`);
      const text = classifyReport(deps.exists(f) ? fs.readFileSync(f, 'utf8') : null).result;
      return { code: 0, out: text.endsWith('\n') ? text : `${text}\n` };
    }
    case 'sample': {
      const g = takeSample(ctx, now, deps);
      return { code: g.ok ? 0 : 1, out: `${g.ok ? 'ok' : 'stop'}${g.reasons.length ? ': ' + g.reasons.join('; ') : ''}${g.warnings.length ? '\nwarning: ' + g.warnings.join('; ') : ''}\n` };
    }
    case 'pause': {
      // Already paused: change nothing, so a coordinator pass never undoes a ticket the owner
      // resumed alone (its release, hold: false, and released.txt stay).
      // `--all` (/ax:pause): also halt the tickets the owner resumed alone, even when paused.
      if (deps.exists(PAUSE(ctx)) && !o.all) return { code: 0, out: 'already paused; nothing changed\n' };
      fs.writeFileSync(PAUSE(ctx), now.toISOString() + '\n');
      clearReleased(ctx);
      for (const j of readJobs(ctx.rt).filter((x) => x.hold === false)) writeJob(ctx.rt, { ...j, hold: true }); // a pause holds everything
      appendEvent(ctx.rt, 'decision', 'paused new launches', {}, now);
      return { code: 0, out: 'paused\n' };
    }
    case 'unpause': fs.rmSync(path.join(ctx.rt, 'pause'), { force: true }); appendEvent(ctx.rt, 'decision', 'new launches allowed', {}, now); return { code: 0, out: 'unpaused\n' };
    case 'cancel': {
      const j = readJob(ctx.rt, o._[1]);
      if (!['queued', 'parked', 'stopped'].includes(j.state)) throw new Refused(`${j.id} is ${j.state}; only queued, parked or stopped jobs can be cancelled`);
      j.state = 'cancelled';
      writeJob(ctx.rt, j);
      removeWorktree(ctx, j, deps); // a review's own worktree goes when the review ends
      appendEvent(ctx.rt, 'decision', `cancelled ${j.id}`, { job: j.id }, now);
      return { code: 0, out: `cancelled ${j.id}\n` };
    }
    case 'stop': {
      if (o.ticket.length > 1) throw new Usage('stop [--ticket <id>]');
      if (o.ticket.length && ctx.loose) {
        const rep = { cancelled: [], worktrees: [], branches: [], prs: [], skipped: [] };
        for (const f of ctx.folders) for (const [k, v] of Object.entries(stopTicket({ ...ctx, rt: f.rt }, o.ticket[0], now, deps, f.filter))) rep[k].push(...v);
        return { code: 0, out: JSON.stringify(rep, null, 1) + '\n' };
      }
      if (o.ticket.length) return { code: 0, out: JSON.stringify(stopTicket(ctx, o.ticket[0], now, deps), null, 1) + '\n' };
      if (ctx.loose) {
        const lines = ctx.folders.map((f) => `${f.rt}: ${f.filter ? 'stopped this repo\'s' : 'paused; stopped'} ${stopAll({ ...ctx, rt: f.rt }, now, deps, f.filter).join(', ') || 'nothing'}`);
        return { code: 0, out: `${lines.join('\n')}\n` };
      }
      const ids = stopAll(ctx, now, deps);
      return { code: 0, out: `paused; stopped ${ids.join(', ') || 'nothing'}\n` };
    }
    case 'resume': {
      if (o._[1] || o.ticket.length > 1) throw new Usage('resume [--ticket <id>] (to put one parked job back, use unpark <id>)');
      const ids = resumeStopped(ctx, o.ticket[0] ?? null, now, deps);
      return { code: 0, out: `${o.ticket.length ? `resumed ${o.ticket[0]}` : 'unpaused'}; resuming ${ids.join(', ') || 'nothing'}\n` };
    }
    case 'clean': return { code: 0, out: JSON.stringify(cleanRun(ctx, now, deps), null, 1) + '\n' };
    case 'kill': {
      if (!o._[1]) throw new Usage('kill <job id>');
      if (ctx.loose) {
        // Settings unreadable: the folder that holds this job running.
        // Only this repo's job: in another repo's folder the folder's filter must accept it.
        const has = (x, ok) => readJobs(x.rt).some((j) => j.id === o._[1] && j.state === 'running' && (ok ? !x.filter || x.filter(j) : x.filter && !x.filter(j)));
        const f = ctx.folders.find((x) => has(x, true));
        if (!f) {
          const other = ctx.folders.find((x) => has(x, false));
          throw new Refused(other
            ? `settings unreadable; ${o._[1]} in ${other.rt} is not this repo's job (its worktree is elsewhere); not killed; pass --runtime-dir to kill it on purpose`
            : `settings unreadable; no running job ${o._[1]} found in ${ctx.folders.map((x) => x.rt).join(', ')}; pass --runtime-dir`);
        }
        ctx.rt = f.rt;
      }
      const j = readJob(ctx.rt, o._[1]);
      if (j.state !== 'running') throw new Refused(`${j.id} is ${j.state}; only a running job can be killed`);
      stopProcess(ctx, j, deps);
      Object.assign(j, { state: 'cancelled', ended: now.toISOString() });
      writeJob(ctx.rt, j);
      removeWorktree(ctx, j, deps);
      appendEvent(ctx.rt, 'decision', `killed ${j.id}`, { job: j.id }, now);
      return { code: 0, out: `killed ${j.id}\n` };
    }
    case 'launch': {
      if (!o._[1]) throw new Usage('launch <job id>');
      const j = readJob(ctx.rt, o._[1]);
      if (!['queued', 'parked'].includes(j.state)) throw new Refused(`${j.id} is ${j.state}; only a queued or parked job can be launched`);
      j.hold = false; // released: if it cannot start now, the runner starts it when it fits
      writeJob(ctx.rt, j);
      const g = takeSample(ctx, now, deps);
      if (!g.ok) throw new Refused(`${j.id} released but not launched: capacity: ${g.reasons.join('; ')}`);
      const running = readJobs(ctx.rt).filter((x) => x.state === 'running');
      const account = pickAccount(j, withReserved(ctx), healthyAccounts(ctx, now), running);
      if (account === undefined) throw new Refused(`${j.id} released but not launched: no healthy account`);
      if (!launch(ctx, j, account, now, deps)) throw new Refused(`${j.id} could not start (see alerts)`);
      return { code: 0, out: `launched ${j.id}\n` };
    }
    case 'unpark': {
      if (!o._[1]) throw new Usage('unpark <job id>');
      const j = readJob(ctx.rt, o._[1]);
      if (j.state !== 'parked') throw new Refused(`${j.id} is ${j.state}; only a parked job can be unparked`);
      unpark(ctx, j, now, 'by hand');
      return { code: 0, out: `queued ${j.id}\n` };
    }
    case 'account': {
      const [, verb, name] = o._;
      if (!['reserve', 'release', 'clear'].includes(verb)) throw new Usage('account reserve|release|clear <name>');
      const session = name === SESSION && ctx.s.accounts.length === 0 && verb === 'clear';
      if (!name || (!session && !ctx.s.accounts.some((a) => a.name === name))) {
        throw new Usage(`unknown account ${name ?? ''}${ctx.s.accounts.length === 0 ? ` (no accounts configured: use "${SESSION}" with clear)` : ''}`);
      }
      const a = readAccounts(ctx.rt);
      if (verb === 'reserve') a.reserved = [...new Set([...a.reserved, name])];
      else if (verb === 'release') a.reserved = a.reserved.filter((x) => x !== name);
      else delete a.unhealthy[name];
      writeAccounts(ctx.rt, a);
      appendEvent(ctx.rt, 'account', `${verb} ${name}`, {}, now);
      let out = `${verb} ${name}\n`;
      if (verb === 'clear') {
        const back = readJobs(ctx.rt).filter((j) => j.state === 'parked' && j.park_account === name);
        for (const j of back) unpark(ctx, j, now, `account ${name} cleared`);
        if (back.length) out += `queued again: ${back.map((j) => j.id).join(', ')}\n`;
      }
      return { code: 0, out };
    }
    case 'lane': {
      const [, verb, name] = o._;
      if (verb === 'reap') return { code: 0, out: `removed: ${reapLanes(ctx, now, deps).join(', ') || 'none'}\n` };
      // The owner is a job, not a process: the caller's parent pid is often a short-lived shell
      // (an agent's Bash tool), so a lane taken that way was reaped at the next tick.
      const owner = o.job ?? deps.env.STAX_JOB ?? null;
      if (!['take', 'renew', 'release'].includes(verb)) throw new Usage('lane take|renew|release|reap');
      if (!name || !/^[a-z0-9-]+$/.test(name)) throw new Usage('lane take|renew|release <name> [--job <id>]');
      if (!owner) throw new Usage('lane: pass --job <id> (or run inside a launched job, which sets STAX_JOB)');
      if (o.pid !== undefined && !/^[1-9]\d*$/.test(o.pid)) throw new Usage('--pid must be a process id');
      const d = path.join(ctx.rt, 'lanes', name);
      fs.mkdirSync(path.dirname(d), { recursive: true });
      if (verb === 'take') {
        if (!acquire(d, { job: owner, pid: o.pid ? Number(o.pid) : null, purpose: o.purpose ?? '' }, now)) throw new Refused(`lane ${name} is held by ${readOwner(d)?.job ?? 'unknown'}`);
        return { code: 0, out: `took ${name}\n` };
      }
      try {
        if (verb === 'renew') renew(d, owner, now);
        else release(d, owner);
      } catch (e) {
        throw new Refused(e.message); // only the owner may renew or release
      }
      return { code: 0, out: `${verb === 'renew' ? 'renewed' : 'released'} ${name}\n` };
    }
    case 'cleanup': {
      const r = cleanup(ctx, now, deps, { apply: !!o.apply });
      return { code: 0, out: JSON.stringify(r, null, 1) + '\n' };
    }
    case 'runner': return { code: -1, what: 'runner', loop: Number(o.interval ?? 20) * 1000, ctx, ...singleInstance(ctx, 'runner', deps) };
    default:
      throw new Usage(`unknown command ${cmd}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const deps = realDeps();
  try {
    const r = main(process.argv.slice(2), deps);
    if (r.code === -1) {
      const loop = () => {
        try {
          if (r.what === 'autopilot') {
            const acts = autopilot(r.ctx, new Date(), deps);
            for (const a of acts) process.stdout.write(`${new Date().toISOString()} ${a.type} ${a.pr ?? ''} ${a.text ?? ''}\n`);
          } else {
            const t = tick(r.ctx, new Date(), deps);
            if (t.launched) process.stdout.write(`${new Date().toISOString()} launched ${t.launched}\n`);
          }
        } catch (e) {
          process.stderr.write(`${new Date().toISOString()} ${r.what} pass failed: ${e.message}\n`);
        }
      };
      loop();
      setInterval(loop, r.loop);
    } else {
      process.stdout.write(r.out);
      process.exitCode = r.code;
    }
  } catch (e) {
    process.stderr.write(`runtime: ${e.message}\n`);
    process.exitCode = e instanceof Usage ? 2 : e instanceof Refused ? 1 : 2;
  }
}
