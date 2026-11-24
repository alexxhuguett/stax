// Job records and scheduling (runtime.md, "Job record", "Launching"). Records are JSON files
// in <runtime>/jobs/, written whole and renamed into place so a reader never sees half a file.

import fs from 'node:fs';
import path from 'node:path';

export const KINDS = ['fix', 'catchup', 'review', 'build', 'batch', 'audit', 'prototype', 'research', 'ship'];
export const STATES = ['queued', 'running', 'finished', 'failed', 'parked', 'dead', 'cancelled', 'superseded', 'stopped'];
export const PROFILES = ['cpu', 'memory', 'light'];
const RANK = { fix: 0, catchup: 1, review: 2, build: 3, batch: 3, audit: 3, prototype: 4, research: 4, ship: 4 };
const ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** The agent definition each kind launches with (`claude --agent`); a review names its own. */
export const AGENTS = { review: 'ax:backend-verifier', research: 'ax:researcher', prototype: 'ax:prototyper', build: 'ax:worker', batch: 'ax:worker', fix: 'ax:worker', catchup: 'ax:worker' };
export const FRONTEND_VERIFIER = 'ax:frontend-verifier';

/** A new queued job record; throws on a bad field. */
export function newJob(fields, now = new Date()) {
  const job = {
    id: fields.id,
    kind: fields.kind,
    tickets: fields.tickets ?? [],
    pr: fields.pr ?? null,
    branch: fields.branch ?? null,
    worktree: fields.worktree ?? null,
    // true: the runtime makes this worktree before launch and removes it after the job ends
    // (verifier agents cannot run `git worktree add`).
    own_worktree: fields.own_worktree ?? false,
    agent: fields.agent !== undefined ? fields.agent : (AGENTS[fields.kind] ?? null),
    profile: fields.profile ?? 'cpu',
    account: fields.account ?? null,
    // The account named when the job was queued; a resume keeps only this one (a resume once
    // stayed on the account that had just hit its usage limit).
    pinned_account: fields.pinned_account !== undefined ? fields.pinned_account : (fields.account ?? null),
    // The PR head the job was queued against: the reviewed head for a review and a fix round.
    head: fields.head ?? null,
    state: 'queued',
    resume_of: fields.resume_of ?? null,
    park_until: fields.park_until ?? null,
    // The account whose health parked the job ("session" with no pool); clearing it requeues the job.
    park_account: fields.park_account ?? null,
    // true: waits while the run is paused; false: released, may launch while paused
    // (`resume --ticket`, `launch`).
    hold: fields.hold ?? true,
    attempts: 0,
    created: now.toISOString(),
    started: null,
    ended: null,
    cost_usd: null,
    turns: null,
    duration_ms: null,
    outcome: null,
    verdict: null,
  };
  const p = jobProblems(job);
  if (p.length) throw new Error(`job ${job.id ?? '?'}: ${p.join('; ')}`);
  return job;
}

export function jobProblems(j) {
  const p = [];
  if (typeof j.id !== 'string' || !ID_RE.test(j.id)) p.push('id must be lowercase letters, digits and hyphens');
  if (!KINDS.includes(j.kind)) p.push(`kind must be one of ${KINDS.join(', ')}`);
  if (!STATES.includes(j.state)) p.push(`state must be one of ${STATES.join(', ')}`);
  if (!PROFILES.includes(j.profile)) p.push(`profile must be one of ${PROFILES.join(', ')}`);
  if (!Array.isArray(j.tickets) || j.tickets.some((t) => typeof t !== 'string')) p.push('tickets must be a list of ids');
  if (j.pr !== null && !Number.isInteger(j.pr)) p.push('pr must be a number or null');
  if (j.head !== undefined && j.head !== null && typeof j.head !== 'string') p.push('head must be a commit id or null');
  if (j.kind === 'fix' && !j.pr) p.push('a fix job needs its pr');
  if (j.kind === 'catchup' && !j.pr) p.push('a catchup job needs its pr');
  return p;
}

/** Order for launching: kind rank, then oldest first. */
export function byPriority(a, b) {
  return RANK[a.kind] - RANK[b.kind] || a.created.localeCompare(b.created) || a.id.localeCompare(b.id);
}

/**
 * The next job to launch, or null with the reason nothing fits.
 * @param {object[]} jobs all records
 * @param {object} s runtime settings
 * @param {{healthy: string[], now: Date, lastLaunch: Date|null, gate: {ok: boolean, reasons: string[]}, paused?: boolean}} ctx
 *   paused: only released jobs (`hold: false`) may launch
 */
export function pickNext(jobs, s, ctx) {
  if (!ctx.gate.ok) return { job: null, why: `capacity: ${ctx.gate.reasons.join('; ')}` };
  if (ctx.lastLaunch && (ctx.now - ctx.lastLaunch) / 1000 < s.launch_gap_s) return { job: null, why: 'launch gap' };
  const running = jobs.filter((j) => j.state === 'running');
  const reviews = running.filter((j) => j.kind === 'review').length;
  const others = running.length - reviews;
  const perProfile = Object.fromEntries(PROFILES.map((p) => [p, running.filter((j) => j.kind !== 'review' && j.profile === p).length]));
  const busyBranches = new Set(running.filter((j) => j.branch).map((j) => j.branch));
  const ready = jobs
    .filter((j) => j.state === 'queued' || (j.state === 'parked' && j.park_until && new Date(j.park_until) <= ctx.now))
    .sort(byPriority);
  let why = ready.length ? 'no job fits its caps' : 'nothing queued';
  if (ctx.paused && !ready.some((j) => j.hold === false)) return { job: null, why: 'paused' };
  for (const j of ready) {
    if (ctx.paused && j.hold !== false) continue;
    if (j.kind === 'review') {
      if (reviews >= s.max_reviews) continue;
    } else {
      if (others >= s.max_jobs) continue;
      if (perProfile[j.profile] >= (s.profiles[j.profile] ?? 0)) continue;
      // Two writers on one branch collide (field run: a fix round started while the builder ran).
      if (j.branch && busyBranches.has(j.branch)) continue;
    }
    const account = pickAccount(j, s, ctx.healthy, running);
    if (account === undefined) { why = 'no healthy account'; continue; }
    return { job: j, account, why: null };
  }
  return { job: null, why };
}

/** An account for a job: its own if set and usable, else the least busy healthy one; undefined when none. */
export function pickAccount(job, s, healthy, running) {
  const usable = (name) => healthy.includes(name) && !s.reserved.includes(name);
  if (s.accounts.length === 0) return null; // the session's own config
  if (job.account) return usable(job.account) ? job.account : undefined;
  const load = (n) => running.filter((r) => r.account === n).length;
  const options = s.accounts.map((a) => a.name).filter(usable).sort((a, b) => load(a) - load(b) || a.localeCompare(b));
  return options.length ? options[0] : undefined;
}

// ---- storage ----

export function jobsDir(rt) { return path.join(rt, 'jobs'); }

export function readJobs(rt) {
  const dir = jobsDir(rt);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    const file = path.join(dir, f);
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`${file}: unreadable job record (${e.message})`);
    }
  });
}

export function readJob(rt, id) {
  const file = path.join(jobsDir(rt), `${id}.json`);
  if (!fs.existsSync(file)) throw new Error(`no job ${id}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJob(rt, job) {
  const p = jobProblems(job);
  if (p.length) throw new Error(`job ${job.id}: ${p.join('; ')}`);
  const dir = jobsDir(rt);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${job.id}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(job, null, 1) + '\n');
  fs.renameSync(tmp, path.join(dir, `${job.id}.json`));
}

/** A free id based on `base` (`base`, `base-2`, `base-3`, ...). */
export function freeId(jobs, base) {
  const ids = new Set(jobs.map((j) => j.id));
  if (!ids.has(base)) return base;
  for (let n = 2; ; n++) if (!ids.has(`${base}-${n}`)) return `${base}-${n}`;
}
