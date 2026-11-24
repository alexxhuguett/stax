// The runtime side of /ax:status (docs/contracts/runtime.md, "Liveness and status"; decision
// 2026-11-24, "Status words"): reading the runtime's jobs, accounts, lanes and pause file,
// read-only, and turning a ticket plus its jobs into the owner's five words, marks and a
// "where" line. In field run 1 "13 tickets being built" alarmed the owner when most were
// queued or in review, and a dashboard showed 10 builders when 4 ran because pids are
// reused; so a ticket is "In progress" only when a live job builds it, and "live" comes from
// the runtime's own process check and grade (`runtime.mjs status --json`), never from memory.
//
// Nothing here writes a file. status.mjs imports these functions; they have no command line.

import fs from 'node:fs';
import path from 'node:path';
import { byPriority } from '../../../scripts/lib/runtime/jobs.mjs';

/** Finished rows drop from views after this long (decision 2026-11-24, "Status words"). */
export const FINISHED_KEEP_MS = 30 * 60 * 1000;
/** Grades of a running job whose process is alive. `stopped` means it ended without a report. */
export const LIVE_GRADES = new Set(['working', 'quiet', 'stalled']);
export const WORDS = ['Not started', 'In progress', 'Built', 'In review', 'Done'];
const BUILD_KINDS = new Set(['build', 'batch']);
const KIND_NAME = {
  build: 'build', batch: 'batch', fix: 'fix round', catchup: 'catch-up', review: 'review',
  audit: 'audit', prototype: 'prototype', research: 'research', ship: 'ship',
};
const ENDED = new Set(['finished', 'failed', 'dead', 'cancelled']);

export class RuntimeError extends Error {}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function ms(iso) {
  if (typeof iso !== 'string') return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

function hhmm(t) {
  const d = new Date(t);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
}

export function agoText(diff) {
  const m = Math.max(0, Math.round(diff / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min ago` : `${h} h ago`;
}

/**
 * What `runtime.mjs status --json` printed, checked: `{runtime_dir, paused, jobs}`. Anything
 * else fails loudly, so a broken runtime is never shown as "nothing running". The runtime
 * names its own folder, so status keeps no second lookup that could disagree with it.
 */
export function parseJobsJson(text) {
  let st;
  try {
    st = JSON.parse(text);
  } catch {
    throw new RuntimeError('status: the runtime status did not print JSON; run it by hand to see why');
  }
  if (!isObj(st) || typeof st.runtime_dir !== 'string' || typeof st.paused !== 'boolean') {
    throw new RuntimeError('status: the runtime status printed JSON without runtime_dir, paused and jobs');
  }
  const rows = st.jobs;
  if (!Array.isArray(rows)) throw new RuntimeError('status: the runtime status printed JSON that is not a list of jobs');
  rows.forEach((r, i) => {
    if (!isObj(r) || typeof r.id !== 'string' || typeof r.kind !== 'string' || typeof r.state !== 'string'
      || typeof r.grade !== 'string' || !Array.isArray(r.tickets)) {
      throw new RuntimeError(`status: runtime job ${i + 1} lacks id, kind, state, grade or tickets`);
    }
  });
  return { runtime_dir: st.runtime_dir, paused: st.paused, jobs: rows };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new RuntimeError(`status: ${file}: ${err.message}`);
  }
}

/**
 * The runtime's state for the views, from its parsed `status --json` (parseJobsJson): each
 * job row merged with its job record (branch and the rest), whether launches are paused, the
 * accounts file and the held lanes, read from the folder the runtime named. Reads only; a
 * missing folder reads as an empty runtime.
 */
export function readRuntime(status) {
  const dir = status.runtime_dir;
  const jobs = status.jobs.map((r) => {
    const rec = dir ? readJson(path.join(dir, 'jobs', `${r.id}.json`)) : null;
    return { ...(isObj(rec) ? rec : {}), ...r, tickets: r.tickets.map(String) };
  });
  const out = { jobs, paused: status.paused === true, accounts: { reserved: [], unhealthy: {} }, lanes: [] };
  if (!dir || !fs.existsSync(dir)) return out;
  const acc = readJson(path.join(dir, 'accounts.json'));
  if (isObj(acc)) out.accounts = { reserved: Array.isArray(acc.reserved) ? acc.reserved : [], unhealthy: isObj(acc.unhealthy) ? acc.unhealthy : {} };
  const lanes = path.join(dir, 'lanes');
  if (fs.existsSync(lanes)) {
    for (const name of fs.readdirSync(lanes).sort()) {
      if (name.startsWith('.')) continue;
      const o = readJson(path.join(lanes, name, 'owner.json'));
      out.lanes.push({ name, ...(isObj(o) ? o : {}) });
    }
  }
  return out;
}

/** Jobs that name ticket `id`. */
export function jobsOf(jobs, id) {
  return jobs.filter((j) => j.tickets.includes(id));
}

/** True when a running job of ticket `id` has a live process (the runtime's grade says so). */
export function hasLiveJob(jobs, id) {
  return jobsOf(jobs, id).some((j) => j.state === 'running' && LIVE_GRADES.has(j.grade));
}

/** True when an ended job ended within FINISHED_KEEP_MS of now. A job with no end time is old. */
export function recentlyEnded(j, now) {
  const e = ms(j.ended);
  return ENDED.has(j.state) && e !== null && now - e <= FINISHED_KEEP_MS;
}

/** When the ticket was merged, from its milestone log or the run log; null when unknown. */
export function mergedAt(t, events = []) {
  let at = null;
  for (const m of t.milestones ?? []) {
    const hit = /^(?:- )?([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) (merged|taste pending)\b/.exec(m.line);
    if (hit) at = Date.parse(hit[1]);
  }
  for (const e of events) if (e.ticket === t.id && e.event === 'merged') at = Math.max(at ?? 0, e.ts);
  return at;
}

/** A done row stays in the views for 30 minutes after the merge, then drops to the summary. */
export function showDoneRow(t, events, now) {
  const at = mergedAt(t, events);
  return at !== null && now - at <= FINISHED_KEEP_MS && now >= at;
}

function prText(pr) {
  if (pr === null || pr === undefined) return null;
  const m = /\/pull\/([0-9]+)\/?$/.exec(String(pr));
  return m ? `PR #${m[1]}` : `PR ${pr}`;
}

/** One job in owner words: "build job build-acme-12 working, started 20 min ago". */
export function jobPhrase(j, now) {
  const pr = j.pr ? `PR #${j.pr}, ` : '';
  const batch = j.tickets.length > 1 ? ` (batch of ${j.tickets.length}: ${j.tickets.join(', ')})` : '';
  const name = `${pr}${KIND_NAME[j.kind] ?? j.kind} job ${j.id}${batch}`;
  const started = ms(j.started);
  if (j.state === 'running') {
    const since = started === null ? '' : `, started ${agoText(now - started)}`;
    if (j.grade === 'working') return `${name} working${since}`;
    if (j.grade === 'quiet') return `${name} quiet (no activity for 15 min or more)${since}`;
    if (j.grade === 'stalled') return `${name} stalled (no activity for 45 min or more)${since}; check it or stop it`;
    return `${name} ended without a report; the runner requeues it`;
  }
  const resumes = j.resume_of ? `, resumes ${j.resume_of}` : '';
  if (j.state === 'queued') return `${name} queued${resumes}`;
  if (j.state === 'parked') {
    const until = ms(j.park_until);
    return `${name} parked${until === null ? ' until its account is logged in again' : ` until ${hhmm(until)}`}${resumes}`;
  }
  const ended = ms(j.ended);
  return `${name} ${j.state}${j.outcome ? ` (${j.outcome})` : ''}${ended === null ? '' : ` ${agoText(now - ended)}`}`;
}

/** The milestone words of a ticket's log, in order ("approved", "claimed", "built", "verdict", ...). */
function milestoneWords(t) {
  const out = [];
  for (const m of t.milestones ?? []) {
    const hit = /^(?:- )?\S+ ([a-z]+(?: (?:progress|pending))?)\b/.exec(m.line);
    if (hit) out.push({ word: hit[1], line: m.line });
  }
  return out;
}

/**
 * The owner's word for a ticket (docs/contracts/tickets.md, "What the owner sees"):
 * Not started (proposed, approved), In progress (being built for the first time: nothing
 * pushed yet, or a live job still building it), Built (pushed, no live build job, no review
 * started), In review (a review started, or a fix round), Done (merged, taste pending).
 * A blocked or paused ticket gets the word of where its work is.
 */
export function ownerWord(t, tjobs, { live = null, verifierOpen = false } = {}) {
  if (['merged', 'taste pending'].includes(t.state)) return 'Done';
  if (['proposed', 'approved', 'dropped'].includes(t.state)) return 'Not started';
  const alive = tjobs.filter((j) => j.state === 'running' && LIVE_GRADES.has(j.grade));
  const active = tjobs.filter((j) => ['queued', 'running', 'parked'].includes(j.state));
  const ms = milestoneWords(t);
  const verdicts = ms.filter((m) => m.word === 'verdict');
  const pushed = ms.some((m) => m.word === 'built' || m.word === 'pr') || (t.pr !== null && t.pr !== undefined)
    || tjobs.some((j) => BUILD_KINDS.has(j.kind) && j.state === 'finished' && j.outcome === 'ok');
  const fixRound = active.some((j) => j.kind === 'fix' || j.kind === 'catchup')
    || (t.state === 'in progress' && verdicts.length > 0 && /verdict: fail\b/.test(verdicts.at(-1).line));
  const reviewStarted = verifierOpen || tjobs.some((j) => j.kind === 'review' && ((j.state === 'running' && LIVE_GRADES.has(j.grade)) || j.state === 'finished'));
  if (fixRound || ((pushed || t.state === 'verifying') && reviewStarted)) return 'In review';
  const building = alive.some((j) => BUILD_KINDS.has(j.kind)) || live?.kind === 'running';
  if (building) return 'In progress';
  if (pushed || t.state === 'verifying') return 'Built';
  const started = t.state === 'in progress' || Boolean(t.claimed_by) || tjobs.some((j) => BUILD_KINDS.has(j.kind))
    || ms.some((m) => m.word === 'in progress' || m.word === 'claimed');
  return started ? 'In progress' : 'Not started';
}

/**
 * The owner's view of one ticket: { word, marks, where, grade }.
 * `live` is the ticket's heartbeat liveness (status.mjs `liveness`), kept so work started
 * outside the runtime still shows; `ticketWhere` is the old one-line text for the ticket's
 * stored state, used when no job says more.
 */
export function ownerStatus(t, tjobs, { now, live = null, ticketWhere = '', verifierOpen = false }) {
  const running = tjobs.filter((j) => j.state === 'running');
  const alive = running.filter((j) => LIVE_GRADES.has(j.grade));
  const dead = running.filter((j) => !LIVE_GRADES.has(j.grade));
  const waiting = tjobs.filter((j) => j.state === 'queued' || j.state === 'parked').sort(byPriority);
  const word = ownerWord(t, tjobs, { live, verifierOpen });
  const grade = alive.some((j) => j.grade === 'stalled') ? 'stalled' : !alive.length && dead.length ? 'stopped' : null;
  // Marks, not more words (tickets.md, "What the owner sees").
  const m = ['taste pending', 'blocked', 'paused', 'dropped'].filter((x) => t.state === x);
  if (grade) m.push(grade);
  let where;
  if (word === 'Done') {
    where = t.state === 'taste pending' ? 'on the integration branch, waits for your taste review' : `merged${t.pr ? ` (${prText(t.pr)})` : ''}`;
  } else if (alive.length) {
    where = jobPhrase(alive.sort(byPriority)[0], now);
  } else if (dead.length) {
    where = jobPhrase(dead[0], now);
  } else if (waiting.length && word !== 'Built') {
    where = jobPhrase(waiting[0], now);
  } else if (word === 'Built') {
    where = t.pr ? `${prText(t.pr)}, not reviewed yet` : 'pushed, no PR yet';
    if (waiting.length) where += `; ${jobPhrase(waiting[0], now)}`;
  } else {
    where = ticketWhere || t.state;
  }
  if (t.state === 'blocked') {
    const proto = tjobs.filter((j) => j.kind === 'prototype' && !['cancelled'].includes(j.state));
    const reason = t.blocked_reason ? String(t.blocked_reason) : 'no reason given';
    where = proto.length ? `${reason}; waits for your choice between prototypes (${proto.map((j) => `${j.id} ${j.state}`).join(', ')})` : reason;
  }
  return { word, marks: m, where, grade };
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const end = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** One row: "- ACME-12 Search box: In progress, stalled. Build job ... ." */
export function rowLine(t, st) {
  return `- ${t.id} ${t.title}: ${st.word}${st.marks.length ? `, ${st.marks.join(', ')}` : ''}. ${end(cap(st.where))}`;
}

/** Jobs that are active, or ended in the last 30 minutes, and name no ticket in `known`. */
export function otherJobs(jobs, known, now) {
  return jobs.filter((j) => (['running', 'queued', 'parked'].includes(j.state) || recentlyEnded(j, now))
    && !j.tickets.some((id) => known.has(id)));
}

/** Idle: nothing queued, running or parked (runtime.md, "Schedules"). */
export function runtimeIdle(jobs) {
  return !jobs.some((j) => ['queued', 'running', 'parked'].includes(j.state));
}

/** The agents view's runtime sections, as lines. */
export function runtimeSections(rt, { now, accounts = [], reserved = [], sample = null }) {
  const out = [];
  const running = rt.jobs.filter((j) => j.state === 'running');
  const alive = running.filter((j) => LIVE_GRADES.has(j.grade));
  const queue = rt.jobs.filter((j) => j.state === 'queued' || j.state === 'parked').sort(byPriority);
  const ended = rt.jobs.filter((j) => recentlyEnded(j, now)).sort((a, b) => String(b.ended).localeCompare(String(a.ended)));
  const byKind = {};
  for (const j of alive) byKind[j.kind] = (byKind[j.kind] ?? 0) + 1;
  const kinds = Object.entries(byKind).map(([k, n]) => `${n} ${KIND_NAME[k] ?? k}`).join(', ');
  const head = [`${alive.length} job${alive.length === 1 ? '' : 's'} running${kinds ? ` (${kinds})` : ''}`];
  if (running.length > alive.length) head.push(`${running.length - alive.length} ended without a report`);
  head.push(`${queue.filter((j) => j.state === 'queued').length} queued`);
  const parked = queue.filter((j) => j.state === 'parked').length;
  if (parked) head.push(`${parked} parked`);
  out.push(`Runtime: ${head.join(', ')}. Launches ${rt.paused ? 'paused (/ax:resume allows them again)' : 'allowed'}.`);
  if (runtimeIdle(rt.jobs)) out.push('Idle: nothing is queued or running.');
  const jobLine = (j) => {
    const t = j.tickets.length ? ` for ${j.tickets.join(', ')}` : '';
    const acct = j.account ? `, on ${j.account}` : '';
    const cost = typeof j.cost_usd === 'number' ? `, $${j.cost_usd.toFixed(2)}` : '';
    return `- ${end(`${cap(jobPhrase(j, now))}${t}${acct}${cost}`)}`;
  };
  out.push('', 'Jobs', ...(running.length ? running.map(jobLine) : ['- None running.']));
  out.push('', 'Queue (launch order)', ...(queue.length ? queue.map(jobLine) : ['- Empty.']));
  if (ended.length) out.push('', 'Ended in the last 30 min', ...ended.map(jobLine));
  out.push('', 'Accounts');
  if (!accounts.length) out.push('- The session\'s own account (no pool set in runtime.accounts).');
  for (const name of accounts) {
    const u = rt.accounts.unhealthy[name];
    let s = 'healthy';
    if (reserved.includes(name) || rt.accounts.reserved.includes(name)) s = 'reserved by the owner; the runtime never uses it';
    else if (u) {
      const until = ms(u.until);
      const why = u.reason === 'auth' ? 'login expired' : u.reason === 'limit' ? 'usage limit' : String(u.reason);
      s = until !== null && until <= now ? `${why}, cleared at ${hhmm(until)}` : `${why}${until === null ? ', waits for the owner to log in again' : `, until ${hhmm(until)}`}`;
    }
    const busy = alive.filter((j) => j.account === name).length;
    out.push(`- ${name}: ${s}${busy ? `, ${busy} job${busy === 1 ? '' : 's'} running` : ''}.`);
  }
  out.push('', 'Capacity');
  if (sample === null) out.push('- Not sampled.');
  else if (sample.error) out.push(`- Could not sample: ${sample.error}`);
  else out.push(...sample.lines.map((l) => `- ${l}`));
  out.push('', 'Lanes');
  if (!rt.lanes.length) out.push('- None held.');
  for (const l of rt.lanes) {
    const renewed = ms(l.renewed);
    out.push(`- ${l.name}: held by ${l.job ?? 'unknown'}${l.purpose ? ` (${l.purpose})` : ''}${renewed === null ? '' : `, renewed ${agoText(now - renewed)}`}.`);
  }
  return out;
}
