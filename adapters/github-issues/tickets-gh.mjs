#!/usr/bin/env node
// Ticket verbs (docs/contracts/verbs.md) on GitHub Issues, through the `gh` CLI.
// The mapping and the reasons behind it are in ADAPTER.md next to this file.
//
// Usage: node tickets-gh.mjs <verb> --repo <owner/repo> [--trust <login>[,<login>]] [args]
//   check                                  connection test
//   setup-labels                           create or update the ax: state labels
//   get <id>
//   find-ready [--parent <id>]
//   create --input <ticket.json>
//   claim <id> <holder>
//   heartbeat <id> <holder>
//   set-state <id> <state> <actor> [--reason <text>]
//   log <id> <milestone> <actor> [--detail <text>]
//   attach-evidence <id> <pass|fail> <verdict.md path> <bundle pointer> <actor>
//   link-pr <id> <PR URL or branch> <actor>
//   close <id> <merged|dropped> <actor>
//   stale [--at <UTC timestamp>]
//   merge <id> <40-hex commit SHA> --target <branch>    (code host; run inside a clone)
//
// Prints JSON on stdout. Fails loudly: one line on stderr and exit 1; exit 2 on bad usage.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../../scripts/lib/frontmatter.mjs';
import {
  AdapterError, HOLDER_RE, ID_RE, REPO_RE, MILESTONES, STATES, LABEL_SPECS, RELEASING,
  stateLabel, stateFromIssue, renderBody, parseBody, renderEvent, replay,
  transitionError, isReady, naturalCompare, linkedNumbers, stateSlug, parseTime,
  inFlight, interleaved, lastEventAnchor, toIso, stateLabelNames, stateCommentsAfter, labelState,
} from './model.mjs';

class UsageError extends Error {}

const ISSUE_FIELDS = 'number,title,body,labels,state,stateReason,assignees,parent,blockedBy,url';
// The plugin root's verdict validator (docs/contracts/evidence.md), two folders up.
const VALIDATOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'evidence.mjs');
const SUMMARY_MAX_LINES = 15;
const LIST_LIMIT = 1000;
// tickets.md, Claiming item 5: retry every 200 ms for at most 5 seconds, then "lock busy".
const LOCK_RETRY_MS = 200;
const LOCK_WAIT_MS = 5000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------------------------------------------------------------------------
// gh

export function gh(args, { input, okCodes = [0] } = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    throw new AdapterError(`could not run gh (${r.error.code || r.error.message}); install the GitHub CLI and run "gh auth login"`);
  }
  if (!okCodes.includes(r.status)) {
    const detail = (r.stderr || r.stdout || '').trim().split('\n')[0] || 'no output';
    throw new AdapterError(`gh ${args.slice(0, 2).join(' ')} failed (exit ${r.status}): ${detail}`);
  }
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function ghJson(args) {
  const { stdout } = gh(args);
  try {
    return JSON.parse(stdout);
  } catch {
    throw new AdapterError(`gh ${args.slice(0, 2).join(' ')} returned output that is not JSON`);
  }
}

function viewIssue(repo, id, fields = ISSUE_FIELDS) {
  return ghJson(['issue', 'view', id, '--repo', repo, '--json', fields]);
}

function listComments(repo, id) {
  const pages = ghJson(['api', `repos/${repo}/issues/${id}/comments`, '--paginate', '--slurp']);
  if (!Array.isArray(pages)) throw new AdapterError(`ticket ${id}: unexpected comments shape from gh api`);
  return pages.flat();
}

// Posts one event comment and returns its id, parsed from the URL gh prints.
function postEvent(repo, id, fields, text) {
  const { stdout } = gh(['issue', 'comment', id, '--repo', repo, '--body-file', '-'], { input: renderEvent(fields, text) });
  const m = /#issuecomment-(\d+)\s*$/.exec(stdout.trim());
  if (!m) throw new AdapterError(`ticket ${id}: gh issue comment did not print the new comment's URL`);
  return Number(m[1]);
}

// ---------------------------------------------------------------------------
// Reading a ticket

function readTicket(repo, id, trusted) {
  let issue = viewIssue(repo, id);
  let comments = listComments(repo, id);
  let repaired = null;
  if (stateLabelNames(issue).length > 1) {
    repaired = repairLabels(repo, id, trusted);
    issue = viewIssue(repo, id);
    comments = listComments(repo, id);
  }
  return { ...buildTicket(repo, id, issue, comments, trusted), comments, repaired };
}

// The one-label invariant: a ticket issue has exactly one ax:<state> label, the one its
// latest transition names. One rule for every label write (repair, settle, withdraw),
// T45 round 3:
// - the target is re-read immediately before each write: the state of the latest state
//   comment in GitHub's order, or of a later valid fresh claim (`lastTransition`);
// - the write sets exactly that label: it adds it and removes every other ax: state
//   label, whatever an earlier read showed, so a stale edit can never leave none;
// - it then re-reads, and repeats until the labels equal the latest target. A write that
//   a newer one overtook (and so put back an older state) is corrected by its own next
//   round; it never stops on an older state.
const REPAIR_ROUNDS = 5;
const ALL_STATE_LABELS = LABEL_SPECS.map((l) => l.name);

// Returns { from, to } when it changed the labels, else null. `onlyIfSeveral`: a reader
// acts only on two or more labels (one label that lags its comment is a write in flight).
function convergeLabels(repo, id, trusted, { onlyIfSeveral = false, fallback = null } = {}) {
  let first = null;
  for (let round = 0; round < REPAIR_ROUNDS; round++) {
    const log = replay(listComments(repo, id), { trusted, id });
    const target = log.lastTransition ?? fallback;
    const names = stateLabelNames(viewIssue(repo, id, 'number,labels,state'));
    if (round === 0 && onlyIfSeveral && names.length < 2) return null;
    if (!target) {
      if (names.length < 2) return null;
      throw new AdapterError(`ticket ${id} is malformed: several state labels (${names.join(', ')}) and no state comment says which is right; keep the right one by hand: gh issue edit ${id} --repo ${repo} --remove-label <each wrong one>`);
    }
    const keep = stateLabel(target);
    if (names.length === 1 && names[0] === keep) {
      if (first) process.stderr.write(`tickets-gh: repaired ticket ${id}: state labels ${first.join(', ')} -> ${keep} (the last state comment)\n`);
      return first ? { from: first, to: keep } : null;
    }
    first ||= names;
    const args = ['issue', 'edit', id, '--repo', repo, '--add-label', keep];
    for (const n of ALL_STATE_LABELS) if (n !== keep) args.push('--remove-label', n);
    gh(args);
  }
  const left = stateLabelNames(viewIssue(repo, id, 'number,labels,state'));
  throw new AdapterError(`ticket ${id}: repairing the state labels (${(first || []).join(', ')}) still left ${left.join(', ') || 'none'} after ${REPAIR_ROUNDS} rounds; fix them by hand: gh issue edit ${id} --repo ${repo} --remove-label <each wrong one>`);
}

function repairLabels(repo, id, trusted) {
  return convergeLabels(repo, id, trusted, { onlyIfSeveral: true });
}

// After a label edit: converge on a fresh read and return the state the label names
// (a final state on a still-open issue is a close in flight, not a failure here).
// Another writer's label edit can land between the converge and the view, so it loops
// until one view shows a single label.
function settledState(repo, id, trusted) {
  let names = [];
  for (let round = 0; round < REPAIR_ROUNDS; round++) {
    convergeLabels(repo, id, trusted, { onlyIfSeveral: true });
    names = stateLabelNames(viewIssue(repo, id, 'number,labels,state'));
    if (names.length === 1) return labelState(names[0]);
  }
  throw new AdapterError(`ticket ${id}: state labels ${names.join(', ') || 'none'} after the write; expected one`);
}

// An issue from a listing: repair two state labels first, and return the issue as it
// now reads (find-ready and stale), with what was repaired.
function listedIssue(repo, issue, trusted, fields) {
  if (stateLabelNames(issue).length < 2) return { issue, repaired: null };
  const id = String(issue.number);
  const repaired = repairLabels(repo, id, trusted);
  return { issue: viewIssue(repo, id, fields), repaired: repaired && { id, ...repaired } };
}

function deleteComment(repo, commentId) {
  gh(['api', '-X', 'DELETE', `repos/${repo}/issues/comments/${commentId}`]);
}

// ---------------------------------------------------------------------------
// "Lock busy" on GitHub (tickets.md, Claiming items 2 and 5; model.mjs explains the two
// checks). Every writing verb reads the ticket only once no other write is in flight, and
// a write whose comment another write beat is withdrawn (its comment deleted) and retried
// on a fresh read. After 5 seconds of either, it fails "lock busy after retry" and leaves
// the ticket as it found it.

function busy(verb, id, reason) {
  return new AdapterError(`${verb}: lock busy after retry: ticket ${id}: ${reason}; nothing was changed`);
}

// tickets.md, Claiming item 5: when the lock is busy, retry every 200 ms for at most
// 5 seconds in all. The 5 seconds start when a write first finds it busy, not when the
// verb starts, so a slow host before that does not eat the retries.
function waitBusy(budget, verb, id, reason) {
  if (budget.deadline === null) budget.deadline = Date.now() + LOCK_WAIT_MS;
  if (Date.now() + LOCK_RETRY_MS > budget.deadline) throw busy(verb, id, reason);
  sleep(LOCK_RETRY_MS);
}

function readSettled(repo, id, trusted, verb, budget = { deadline: null }) {
  for (;;) {
    let read;
    try {
      read = readTicket(repo, id, trusted);
    } catch (err) {
      // A merged or dropped label on a still-open issue: a close between its label edit
      // and `issue close` (model.mjs, stateFromIssue). Wait for it like any write in flight.
      if (!err.closePending) throw err;
      waitBusy(budget, verb, id, `another write is in flight or stopped halfway (${err.message})`);
      continue;
    }
    const why = inFlight(read.log, read.ticket.state);
    if (!why) return read;
    waitBusy(budget, verb, id, why);
  }
}

// `prepare(read)` checks the ticket and returns the event { fields, text } to post, or
// throws. Returns the read the write was decided on, our comment id and the comments as
// re-read after posting.
function lockedWrite(repo, id, trusted, verb, prepare) {
  const budget = { deadline: null };
  for (;;) {
    const read = readSettled(repo, id, trusted, verb, budget);
    const { fields, text } = prepare(read);
    const seen = lastEventAnchor(read.comments, { trusted });
    const mine = postEvent(repo, id, fields, text);
    const comments = listComments(repo, id);
    const first = interleaved(comments, { trusted, after: seen, mine });
    if (first === null) return { read, mine, comments };
    deleteComment(repo, mine);
    waitBusy(budget, verb, id, `another write (comment ${first}) landed first`);
  }
}

function buildTicket(repo, id, issue, comments, trusted) {
  const state = stateFromIssue(issue, id);
  const { meta, brief } = parseBody(issue.body, id);
  const parentNode = issue.parent && issue.parent.number != null ? issue.parent : null;
  if (parentNode && parentNode.repository && parentNode.repository.nameWithOwner
      && parentNode.repository.nameWithOwner.toLowerCase() !== repo.toLowerCase()) {
    throw new AdapterError(`ticket ${id}: parent is in ${parentNode.repository.nameWithOwner}; tickets must stay in ${repo}`);
  }
  const log = replay(comments, { trusted, id });
  const ticket = {
    id: String(issue.number ?? id),
    title: issue.title,
    state,
    wave: meta.wave,
    ...(parentNode ? { parent: String(parentNode.number) } : {}),
    owns: meta.owns,
    blocked_by: linkedNumbers(issue.blockedBy, { repo, id, what: 'blockedBy' }),
    size: meta.size,
    risk: meta.risk,
    taste: meta.taste,
    ...(meta.surface != null ? { surface: meta.surface } : {}),
  };
  if (log.claim) {
    ticket.claimed_by = log.claim.holder;
    ticket.claimed_at = log.claim.claimed_at;
    ticket.heartbeat_at = log.claim.heartbeat_at;
    ticket.lease_until = log.claim.lease_until;
  }
  if (state === 'blocked' && log.blockedReason) ticket.blocked_reason = log.blockedReason;
  if (log.pr) ticket.pr = log.pr;
  ticket.url = issue.url;
  ticket.body = brief;
  ticket.milestones = log.milestones.map((m) => m.line);
  return { ticket, log, issue };
}

function blockerRecords(repo, ticket, cache) {
  return ticket.blocked_by.map((b) => {
    if (!cache.has(b)) {
      const issue = viewIssue(repo, b, 'number,body,labels,state');
      const { meta } = parseBody(issue.body, b);
      cache.set(b, { id: b, state: stateFromIssue(issue, b), surface: meta.surface ?? null });
    }
    return cache.get(b);
  });
}

// ---------------------------------------------------------------------------
// Verbs

function check(repo) {
  gh(['auth', 'status']);
  const info = ghJson(['repo', 'view', repo, '--json', 'nameWithOwner,hasIssuesEnabled']);
  if (!info.hasIssuesEnabled) throw new AdapterError(`${repo} has issues turned off; turn them on in the repo settings`);
  const labels = ghJson(['label', 'list', '--repo', repo, '--search', 'ax:', '--limit', '100', '--json', 'name']);
  const have = new Set(labels.map((l) => l.name));
  const missing = LABEL_SPECS.map((s) => s.name).filter((n) => !have.has(n));
  if (missing.length) throw new AdapterError(`${repo} is missing the state labels ${missing.join(', ')}; run "tickets-gh.mjs setup-labels --repo ${repo}"`);
  // Older gh versions reject these fields; sub-issues and issue dependencies are required.
  gh(['issue', 'list', '--repo', repo, '--limit', '1', '--json', 'number,parent,blockedBy']);
  return { ok: true, repo: info.nameWithOwner, labels: LABEL_SPECS.length };
}

function setupLabels(repo) {
  for (const s of LABEL_SPECS) {
    gh(['label', 'create', s.name, '--repo', repo, '--color', s.color, '--description', s.description, '--force']);
  }
  return { labels: LABEL_SPECS.map((s) => s.name) };
}

function get(repo, id, trusted) {
  const { ticket, repaired } = readTicket(repo, id, trusted);
  return repaired ? { ...ticket, repaired } : ticket;
}

function findReady(repo, parent, trusted) {
  const issues = ghJson(['issue', 'list', '--repo', repo, '--state', 'open', '--label', stateLabel('approved'),
    '--limit', String(LIST_LIMIT), '--json', 'number,title,body,labels,state,parent,blockedBy']);
  if (issues.length >= LIST_LIMIT) throw new AdapterError(`${repo} has ${LIST_LIMIT} or more approved tickets; find ready cannot see them all`);
  const cache = new Map();
  const ready = [];
  for (const listed of issues) {
    const { issue } = listedIssue(repo, listed, trusted, 'number,title,body,labels,state,parent,blockedBy');
    if (stateFromIssue(issue, String(issue.number)) !== 'approved') continue; // repaired to another state
    const id = String(issue.number);
    const parentNum = issue.parent && issue.parent.number != null ? String(issue.parent.number) : null;
    if (parentNum === null) continue; // a parent ticket is never ready
    if (parent != null && parentNum !== parent) continue;
    const { ticket } = buildTicket(repo, id, issue, [], trusted);
    if (isReady(ticket, blockerRecords(repo, ticket, cache))) {
      ready.push({ id, title: ticket.title, wave: ticket.wave, owns: ticket.owns, ...(ticket.surface ? { surface: ticket.surface } : {}) });
    }
  }
  ready.sort((a, b) => a.wave - b.wave || naturalCompare(a.id, b.id));
  return ready;
}

const CREATE_REQUIRED = ['title', 'wave', 'parent', 'owns', 'blocked_by', 'size', 'risk', 'taste', 'body'];

function create(repo, inputPath) {
  let input;
  try {
    input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  } catch (err) {
    throw new AdapterError(`create: cannot read ${inputPath} as JSON (${err.message})`);
  }
  for (const k of CREATE_REQUIRED) {
    if (!Object.hasOwn(input, k)) throw new AdapterError(`create: brief field "${k}" is missing (W2)`);
  }
  for (const k of Object.keys(input)) {
    if (![...CREATE_REQUIRED, 'surface'].includes(k)) throw new AdapterError(`create: unknown field "${k}"`);
  }
  if (typeof input.title !== 'string' || !input.title.trim()) throw new AdapterError('create: title must be a non-empty string');
  if (input.parent !== null && !ID_RE.test(String(input.parent))) throw new AdapterError('create: parent must be an issue number or null (for a parent ticket)');
  if (!Array.isArray(input.blocked_by) || input.blocked_by.some((b) => !ID_RE.test(String(b)))) {
    throw new AdapterError('create: blocked_by must be a list of issue numbers');
  }
  if (typeof input.body !== 'string' || !/^## Goal$/m.test(input.body) || !/^## Done when$/m.test(input.body)) {
    throw new AdapterError('create: body must contain "## Goal" and "## Done when" (W2)');
  }
  // tickets.md, Body: a parent ticket (parent null) lists its waves and child ids.
  if (input.parent === null && !/^## Children$/m.test(input.body)) {
    throw new AdapterError('create: a parent ticket needs a "## Children" section (its waves and child ids)');
  }
  const meta = { wave: input.wave, owns: input.owns, size: input.size, risk: input.risk, taste: input.taste };
  if (input.surface != null) meta.surface = input.surface;
  const body = renderBody(meta, input.body);
  const args = ['issue', 'create', '--repo', repo, '--title', input.title, '--body-file', '-', '--label', stateLabel('proposed')];
  const parent = input.parent === null ? null : String(input.parent);
  const blockers = input.blocked_by.map(String);
  if (parent) args.push('--parent', parent);
  if (blockers.length) args.push('--blocked-by', blockers.join(','));
  const { stdout } = gh(args, { input: body });
  const m = /\/issues\/(\d+)\s*$/.exec(stdout.trim());
  if (!m) throw new AdapterError('create: gh issue create did not print the new issue URL');
  const id = m[1];
  // Re-read: the links are what make it a child and set its blockers.
  const issue = viewIssue(repo, id);
  const gotParent = issue.parent && issue.parent.number != null ? String(issue.parent.number) : null;
  if (gotParent !== parent) throw new AdapterError(`create: issue ${id} was created but its parent is ${gotParent ?? 'none'}, expected ${parent ?? 'none'}`);
  const gotBlockers = linkedNumbers(issue.blockedBy, { repo, id, what: 'blockedBy' }).sort(naturalCompare);
  if (gotBlockers.join(',') !== [...blockers].sort(naturalCompare).join(',')) {
    throw new AdapterError(`create: issue ${id} was created but its blockers are [${gotBlockers}], expected [${blockers}]`);
  }
  if (stateFromIssue(issue, id) !== 'proposed') throw new AdapterError(`create: issue ${id} was created without the proposed label`);
  return { id, state: 'proposed', url: issue.url };
}

function setIssueState(repo, id, from, to) {
  gh(['issue', 'edit', id, '--repo', repo, '--add-label', stateLabel(to), '--remove-label', stateLabel(from)]);
  if (to === 'merged') gh(['issue', 'close', id, '--repo', repo, '--reason', 'completed']);
  if (to === 'dropped') gh(['issue', 'close', id, '--repo', repo, '--reason', 'not planned']);
}

function claim(repo, id, holder, trusted, now) {
  if (!HOLDER_RE.test(holder)) throw new AdapterError(`claim: holder "${holder}" must match ${HOLDER_RE}`);
  const { ticket, comments: seenComments } = readSettled(repo, id, trusted, 'claim');
  if (ticket.parent == null) throw new AdapterError(`claim: ticket ${id} is a parent ticket and is never claimed`);
  let text = `claimed: ${holder}`;
  if (ticket.state === 'in progress' && ticket.claimed_by && ticket.claimed_by !== holder) {
    if (now <= Date.parse(ticket.lease_until)) {
      throw new AdapterError(`claim: ticket ${id} has a live claim by ${ticket.claimed_by} until ${ticket.lease_until}`);
    }
    text += `, takeover from ${ticket.claimed_by}, lease expired ${ticket.lease_until}`;
  } else if (ticket.state === 'in progress' && !ticket.claimed_by) {
    // tickets.md, Claiming item 10: no claim means no live claim; only the coordinator
    // starts this takeover, by claiming for the worker it launches.
    text += ', takeover, no previous claim';
  } else if (ticket.state === 'approved') {
    if (!isReady(ticket, blockerRecords(repo, ticket, new Map()))) {
      throw new AdapterError(`claim: ticket ${id} is not ready (a blocker is not merged)`);
    }
  } else if (ticket.state !== 'in progress') {
    throw new AdapterError(`claim: ticket ${id} is not ready (state "${ticket.state}")`);
  }
  const seen = lastEventAnchor(seenComments, { trusted });
  const mine = postEvent(repo, id, { kind: 'claim', holder }, text);
  // From here on, every way out either keeps a claim that won, or withdraws everything
  // this claim added (its comment, and its label move) before it exits (T45).
  let moved = false;
  const withdraw = (message) => {
    withdrawClaim(repo, id, mine, moved, ticket.state, trusted);
    return new AdapterError(`${message}; the claim was withdrawn`);
  };
  let lease;
  try {
    // Re-read: the first claim GitHub recorded wins; a later one is ignored by replay.
    // The lease is the one our comment set; what came after it (a later release by
    // someone who saw the claim) does not undo that the claim was granted.
    const comments = listComments(repo, id);
    const after = replay(comments, { trusted, id });
    const upTo = replay(comments.filter((c) => !isAfter(c, comments.find((x) => x.id === mine))), { trusted, id });
    lease = upTo.claim && upTo.claim.holder === holder ? upTo.claim : null;
    const result = after.claims.find((c) => c.comment === mine);
    if (!result) throw new AdapterError(`claim: ticket ${id}: the claim comment ${mine} is missing on re-read`);
    if (!result.won) {
      // Lost to another holder's earlier claim: our comment stays as a record, marked
      // outcome=lost so replay ignores it for good, even if the winner withdraws later.
      markLost(repo, mine, holder, text);
      throw Object.assign(new AdapterError(`claim: ticket ${id} lost the claim to ${after.claim ? after.claim.holder : 'nobody'} (re-read after claiming)`), { keep: true });
    }
    if (ticket.state === 'approved') {
      moved = true;
      setIssueState(repo, id, 'approved', 'in progress');
    }
    const now = settledState(repo, id, trusted);
    // A state comment between our read and our claim comment: another coordinator or
    // the owner changed the ticket at the same time, so the claim was decided on stale
    // data. (One after our claim comment was written by someone who saw the claim, or
    // who withdraws it because of the claim, so it does not count.)
    const changed = stateCommentsAfter(listComments(repo, id), { trusted, after: seen, before: mine });
    if (now !== 'in progress') throw withdraw(`claim: ticket ${id} is "${now}" after the repair`);
    if (changed.length) throw withdraw(`claim: ticket ${id} left ${ticket.state} while claiming (state comment ${changed[0]})`);
  } catch (err) {
    if (err.keep || /the claim was withdrawn$/.test(err.message)) throw err;
    throw withdraw(err.message);
  }
  if (ticket.state === 'approved') gh(['issue', 'edit', id, '--repo', repo, '--add-assignee', '@me']);
  return { id, holder, claimed_at: lease.claimed_at, lease_until: lease.lease_until };
}

// GitHub's order: is comment a after comment b (created_at, then id)?
function isAfter(a, b) {
  if (!b) return false;
  const ta = Date.parse(a.created_at);
  const tb = Date.parse(b.created_at);
  return ta > tb || (ta === tb && Number(a.id) > Number(b.id));
}

// Removes what a claim added: its comment and, if it moved the label, the label move. The
// label goes back to the state of the last state comment before the claim (the rival's,
// if a rival's came first; otherwise the state the claim read), so no claim, no stray
// in-progress label and no write in flight is left behind.
function withdrawClaim(repo, id, mine, moved, readState, trusted) {
  try {
    deleteComment(repo, mine);
  } catch (err) {
    if (!/404|Not Found/.test(err.message)) throw err;
  }
  if (!moved) return;
  // Our claim comment is gone, so the latest transition is now what came before it, or a
  // rival's newer state: converge to that, never to an older state (T45 round 3, N1/N5).
  convergeLabels(repo, id, trusted, { fallback: readState });
}

function markLost(repo, commentId, holder, text) {
  const body = renderEvent({ kind: 'claim', holder, outcome: 'lost' }, `${text} (lost)`);
  gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${commentId}`, '--input', '-'], { input: JSON.stringify({ body }) });
}

function heartbeat(repo, id, holder, trusted) {
  if (!HOLDER_RE.test(holder)) throw new AdapterError(`heartbeat: holder "${holder}" must match ${HOLDER_RE}`);
  const { log: before, ticket } = readSettled(repo, id, trusted, 'heartbeat');
  if (ticket.state !== 'in progress') throw new AdapterError(`heartbeat: ticket ${id} is "${ticket.state}"; heartbeat needs in progress`);
  if (!before.claim || before.claim.holder !== holder) {
    throw new AdapterError(`heartbeat: ${holder} is not the claimant of ticket ${id} (claimant: ${before.claim ? before.claim.holder : 'none'}); stop work on it`);
  }
  postEvent(repo, id, { kind: 'heartbeat', holder }, `heartbeat: ${holder}`);
  const after = replay(listComments(repo, id), { trusted, id });
  if (!after.claim || after.claim.holder !== holder) {
    throw new AdapterError(`heartbeat: ticket ${id} was taken over by ${after.claim ? after.claim.holder : 'nobody'}; stop work on it`);
  }
  return { id, holder, lease_until: after.claim.lease_until };
}

function checkActor(verb, actor) {
  if (!actor || !HOLDER_RE.test(actor)) throw new AdapterError(`${verb}: actor "${actor ?? ''}" is missing or malformed (expected a branch, coordinator or owner)`);
}

function oneLine(verb, what, text) {
  if (/[\r\n]/.test(text)) throw new AdapterError(`${verb}: ${what} must be one line`);
}

function setState(repo, id, to, actor, reason, trusted, { verb = 'set state' } = {}) {
  checkActor(verb, actor);
  if (!STATES.includes(to)) throw new AdapterError(`${verb}: unknown state "${to}"`);
  if (to === 'blocked' && !reason) throw new AdapterError(`${verb}: a reason is required for blocked`);
  if (reason) oneLine(verb, 'reason', reason);
  const { read, mine } = lockedWrite(repo, id, trusted, verb, ({ ticket }) => {
    const isChild = ticket.parent != null;
    const err = transitionError(ticket.state, to, isChild);
    if (err) throw new AdapterError(`${verb}: ticket ${id}: ${err}`);
    if (isChild && ticket.state === 'approved' && to === 'in progress') {
      throw new AdapterError(`${verb}: ticket ${id}: approved -> in progress happens only through claim`);
    }
    // tickets.md, Claiming item 9: a resume keeps an existing claim; with none there is no
    // holder to resume, so the ticket goes back to approved and is claimed.
    if (isChild && to === 'in progress' && !ticket.claimed_by) {
      throw new AdapterError(`${verb}: ticket ${id}: "${ticket.state}" -> "in progress" needs an existing claim to resume; move it to approved and claim it`);
    }
    return { fields: { kind: 'state', to: stateSlug(to), actor }, text: `${to}${reason ? `: ${reason}` : ''} (by ${actor})` };
  });
  const { ticket } = read;
  setIssueState(repo, id, ticket.state, to);
  if (RELEASING.includes(to) && ticket.claimed_by) gh(['issue', 'edit', id, '--repo', repo, '--remove-assignee', '@me']);
  const now = settledState(repo, id, trusted);
  if (now !== to) {
    // Decided on a fresh read: if our state comment stands and a newer state comment
    // follows it, our write landed and was then superseded, which is a success.
    const comments = listComments(repo, id);
    const ours = comments.find((c) => c.id === mine);
    const anchor = ours && { id: ours.id, at: Date.parse(ours.created_at) };
    if (!ours || !stateCommentsAfter(comments, { trusted, after: anchor }).length) {
      throw new AdapterError(`${verb}: ticket ${id} re-read shows state "${now}", expected "${to}"`);
    }
  }
  return { id, state: now };
}

function logMilestone(repo, id, milestone, actor, detail, trusted) {
  checkActor('log milestone', actor);
  if (!MILESTONES.includes(milestone)) throw new AdapterError(`log milestone: unknown milestone "${milestone}" (allowed: ${MILESTONES.join(', ')})`);
  if (detail) oneLine('log milestone', 'detail', detail);
  const { mine, comments } = lockedWrite(repo, id, trusted, 'log milestone', () => ({
    fields: { kind: 'milestone', name: stateSlug(milestone), actor },
    text: `${milestone}${detail ? `: ${detail}` : ''} (by ${actor})`,
  }));
  const after = replay(comments, { trusted, id });
  const line = after.milestones.find((m) => m.comment === mine);
  if (!line) throw new AdapterError(`log milestone: ticket ${id}: the milestone comment is missing on re-read`);
  return { id, line: line.line };
}

function linkPr(repo, id, link, actor, trusted) {
  checkActor('link PR', actor);
  if (!/^[A-Za-z0-9._/:-]+$/.test(link)) throw new AdapterError(`link PR: "${link}" is not a PR URL or branch name`);
  lockedWrite(repo, id, trusted, 'link PR', () => ({ fields: { kind: 'pr', link, actor }, text: `pr: ${link} (by ${actor})` }));
  const { ticket } = readTicket(repo, id, trusted);
  if (ticket.pr !== link) throw new AdapterError(`link PR: ticket ${id} re-read shows pr ${ticket.pr ?? 'none'}`);
  return { id, pr: ticket.pr };
}

function close(repo, id, outcome, actor, trusted) {
  if (outcome !== 'merged' && outcome !== 'dropped') throw new AdapterError(`close: outcome must be merged or dropped, not "${outcome}"`);
  return setState(repo, id, outcome, actor, null, trusted, { verb: 'close' });
}

const SHA_RE = /^[0-9a-f]{40}$/;

// tickets.md, Milestone log ("Attach evidence"); evidence.md for verdict.md and the summary.
// Same rules as the plain-files script: validate first, check that the verdict, ticket and
// commit agree, then one write (here, one comment).
function attachEvidence(repo, id, verdict, verdictPath, bundle, actor, trusted, validator = VALIDATOR) {
  checkActor('attach evidence', actor);
  const verdictFile = path.resolve(verdictPath);
  if (!fs.existsSync(validator)) {
    throw new AdapterError(`validator missing: ${validator} not found, so ${verdictFile} cannot be validated; attach evidence only once scripts/evidence.mjs is installed`);
  }
  const v = spawnSync(process.execPath, [validator, 'validate', verdictFile], { encoding: 'utf8' });
  if (v.error) throw new AdapterError(`${validator}: cannot run the validator: ${v.error.message}`);
  if (v.status !== 0) {
    const out = `${v.stdout}${v.stderr}`.trim().split('\n')[0];
    if (v.status === 1) throw new AdapterError(`attach evidence: ${verdictFile}: verdict.md is not valid: ${out}`);
    throw new AdapterError(`attach evidence: ${validator} failed with exit ${v.status}: ${out}`);
  }
  // The summary is what the validator prints (evidence.md, Summary).
  const summary = v.stdout.replace(/\r/g, '').replace(/\n+$/, '').split('\n');
  if (summary.length > SUMMARY_MAX_LINES) throw new AdapterError(`attach evidence: ${verdictFile}: summary has ${summary.length} lines; at most ${SUMMARY_MAX_LINES}`);
  if (summary.some((l) => l.trim() === '')) throw new AdapterError(`attach evidence: ${verdictFile}: the validator printed an empty summary line`);
  let fm;
  try {
    fm = parseFrontmatter(fs.readFileSync(verdictFile, 'utf8')).data;
  } catch (err) {
    throw new AdapterError(`attach evidence: ${verdictFile}: cannot read the verdict frontmatter: ${err.message}`);
  }
  if (fm.ticket !== id) throw new AdapterError(`attach evidence: ${verdictFile}: verdict.md names ticket "${fm.ticket}", not "${id}"`);
  if (fm.verdict !== verdict) throw new AdapterError(`attach evidence: ${verdictFile}: verdict "${verdict}" does not match verdict.md (${fm.verdict})`);
  if (typeof fm.commit !== 'string' || !SHA_RE.test(fm.commit)) throw new AdapterError(`attach evidence: ${verdictFile}: commit must be a full 40-character SHA`);
  if (!Number.isInteger(fm.round)) throw new AdapterError(`attach evidence: ${verdictFile}: round must be an integer`);
  if (!summary[0].startsWith(`${id} ${verdict} `)) throw new AdapterError(`attach evidence: ${verdictFile}: the summary's first line does not start with "${id} ${verdict}"`);
  // The pointer is relative to the run folder (run-folder.md): evidence/<id>/<full sha>/.
  const pointer = bundle.endsWith('/') ? bundle : `${bundle}/`;
  const expected = `evidence/${id}/${fm.commit}/`;
  if (pointer !== expected) throw new AdapterError(`attach evidence: bundle pointer "${bundle}" must be "${expected}", relative to the run folder`);
  if (!verdictFile.split(path.sep).join('/').endsWith(`/${expected}verdict.md`)) {
    throw new AdapterError(`attach evidence: ${verdictFile}: the verdict file is not inside the bundle ${expected}`);
  }
  const text = [`verdict: ${verdict}, round ${fm.round}; bundle ${pointer} (by ${actor})`, ...summary.map((l) => `  ${l}`)].join('\n');
  const { mine, comments } = lockedWrite(repo, id, trusted, 'attach evidence', ({ ticket }) => {
    if (ticket.parent == null) throw new AdapterError(`attach evidence: ticket ${id} is a parent ticket; evidence goes on its children`);
    if (ticket.state !== 'verifying') throw new AdapterError(`attach evidence: ticket ${id} needs state "verifying", the ticket is "${ticket.state}"`);
    return { fields: { kind: 'evidence', actor }, text };
  });
  const after = replay(comments, { trusted, id });
  if (!after.milestones.some((m) => m.comment === mine)) throw new AdapterError(`attach evidence: ticket ${id}: the verdict comment is missing on re-read`);
  return { id, verdict, pointer, summary_lines: summary.length };
}

function stale(repo, at, trusted) {
  const issues = ghJson(['issue', 'list', '--repo', repo, '--state', 'open', '--label', stateLabel('in progress'),
    '--limit', String(LIST_LIMIT), '--json', 'number,labels,state,parent']);
  if (issues.length >= LIST_LIMIT) throw new AdapterError(`${repo} has ${LIST_LIMIT} or more tickets in progress; stale cannot see them all`);
  const out = [];
  const noClaim = [];
  const repairs = [];
  for (const listed of issues) {
    const { issue, repaired } = listedIssue(repo, listed, trusted, 'number,labels,state,parent');
    if (repaired) repairs.push(repaired);
    const id = String(issue.number);
    if (!issue.parent || issue.parent.number == null) continue; // parents are never stale
    if (stateFromIssue(issue, id) !== 'in progress') continue;
    const { claim: c } = replay(listComments(repo, id), { trusted, id });
    // tickets.md, Staleness: no claim means no lease to judge; reported apart.
    if (!c) noClaim.push(id);
    else if (at > Date.parse(c.lease_until)) out.push({ id, claimed_by: c.holder, heartbeat_at: c.heartbeat_at, lease_until: c.lease_until });
  }
  out.sort((a, b) => naturalCompare(a.id, b.id));
  noClaim.sort(naturalCompare);
  return { at: toIso(at), stale: out, no_claim: noClaim, ...(repairs.length ? { repaired: repairs } : {}) };
}

// ---------------------------------------------------------------------------
// Code host: merge (verbs.md; decisions W8, P5)
//
// The coordinator has already rebased the verified commit onto the target's head in a
// scratch worktree and re-run the checks there. `merge` only moves the target to that
// exact commit with a plain push, which git and the host accept only as a fast-forward.
// It never rebases, merges, pushes or force-pushes the worker's branch, and never makes
// a merge commit. Run it from any checkout of the project (the commit must be in it).

export function git(args, { okCodes = [0] } = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new AdapterError(`could not run git (${r.error.code || r.error.message})`);
  if (!okCodes.includes(r.status)) {
    const detail = (r.stderr || r.stdout || '').split('\n').find((l) => l.trim()) || 'no output';
    throw new AdapterError(`git ${args[0]} failed (exit ${r.status}): ${detail.trim()}`);
  }
  return r;
}

const short = (sha) => sha.slice(0, 7);

function targetHead(repo, target) {
  const { stdout, status, stderr } = gh(['api', `repos/${repo}/git/ref/heads/${target}`], { okCodes: [0, 1] });
  if (status !== 0) {
    if (/404|Not Found/.test(stderr)) throw new AdapterError(`merge: target branch ${target} not found on ${repo}`);
    throw new AdapterError(`merge: cannot read ${target} on ${repo}: ${stderr.trim().split('\n')[0]}`);
  }
  let sha;
  try {
    sha = JSON.parse(stdout).object.sha;
  } catch {
    throw new AdapterError(`merge: gh api returned an unexpected shape for ${target}`);
  }
  if (!SHA_RE.test(String(sha))) throw new AdapterError(`merge: gh api returned "${sha}" as the head of ${target}`);
  return sha;
}

// origin must be the tracker's repo, so the push can never land in another one.
function remoteIsRepo(url, repo) {
  const tail = url.trim().replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();
  return tail.endsWith(`/${repo.toLowerCase()}`) || tail.endsWith(`:${repo.toLowerCase()}`);
}

const hasCommit = (sha) => git(['cat-file', '-e', `${sha}^{commit}`], { okCodes: [0, 1, 128] }).status === 0;

function merge(repo, id, sha, target, trusted) {
  const { ticket } = readTicket(repo, id, trusted);
  if (ticket.parent == null) throw new AdapterError(`merge: ticket ${id} is a parent ticket; only verified child tickets are merged`);
  if (ticket.state !== 'verifying') throw new AdapterError(`merge: ticket ${id} is "${ticket.state}"; only a ticket in verifying is merged (W8)`);
  const before = targetHead(repo, target);
  if (before === sha) return { id, target, commit: sha, previous: before };
  const url = git(['remote', 'get-url', 'origin']).stdout.trim();
  if (!remoteIsRepo(url, repo)) throw new AdapterError(`merge: origin is ${url}, not ${repo}; run merge from a clone of ${repo}`);
  if (!hasCommit(sha)) throw new AdapterError(`merge: commit ${short(sha)} is not in this clone; run merge from the checkout whose scratch worktree made it`);
  if (!hasCommit(before)) {
    throw new AdapterError(`merge: the head of ${target} (${short(before)}) is not in this clone; sync ${target}, rebase again in a scratch worktree and re-run the checks (W8)`);
  }
  if (git(['merge-base', '--is-ancestor', before, sha], { okCodes: [0, 1] }).status === 1) {
    throw new AdapterError(`merge: ${short(sha)} is not rebased on the latest ${target} (${short(before)}); rebase it onto that head in a scratch worktree, re-run the checks and call merge again (W8). The worker's branch is not touched.`);
  }
  const push = git(['push', 'origin', `${sha}:refs/heads/${target}`], { okCodes: [0, 1] });
  if (push.status !== 0) {
    const now = targetHead(repo, target);
    if (now !== before) throw new AdapterError(`merge: ${target} moved to ${short(now)} while merging; sync it and rebase again (W8)`);
    const why = (push.stderr || '').split('\n').find((l) => l.trim()) || 'no output';
    throw new AdapterError(`merge: the host refused a direct push to ${target} (${why.trim()}); merging through a pull request is not supported by this adapter: stop and report`);
  }
  const after = targetHead(repo, target);
  if (after !== sha) throw new AdapterError(`merge: re-read shows ${target} at ${short(after)}, expected ${short(sha)}`);
  return { id, target, commit: sha, previous: before };
}

// The accepted grammar of merge, and nothing else (W9): exactly two positionals, a
// ticket id (issue number) and a full lowercase 40-hex commit SHA, plus --target, --repo
// and --trust once each. Anything else is one usage line, before any gh or git call.
const MERGE_USAGE = 'usage: tickets-gh.mjs merge <ticket id> <40-hex commit SHA> --target <branch> --repo <owner/repo> --trust <login>';
const BRANCH_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;

// A value echoed in a usage message: JSON-escaped (so a newline or any line separator
// stays on the one line) and cut to 60 characters.
function show(value) {
  const v = String(value);
  return JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}...` : v)
    .replace(/[\u0080-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// merge's accepted grammar, one rule per input (W9):
const MERGE_ID_RE = /^[1-9][0-9]{0,9}$/; // an issue number
const MERGE_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/; // owner/repo
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/; // a GitHub login
const TARGET_MAX = 200;

function parseMerge(argv) {
  const bad = (why) => Object.assign(new UsageError(`merge: ${why}; ${MERGE_USAGE}`), { oneLine: true });
  const o = {};
  const p = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('-')) {
      const key = a.slice(2);
      if (!a.startsWith('--') || !['target', 'repo', 'trust'].includes(key)) throw bad(`unknown option ${show(a)}`);
      if (Object.hasOwn(o, key)) throw bad(`${show(a)} given twice`);
      if (argv[i + 1] === undefined) throw bad(`${show(a)} needs a value`);
      o[key] = argv[++i];
    } else p.push(a);
  }
  if (p.length !== 2) throw bad(`takes 2 arguments, got ${p.length}`);
  if (!MERGE_ID_RE.test(p[0])) throw bad(`${show(p[0])} is not an issue number`);
  if (!SHA_RE.test(p[1])) throw bad(`${show(p[1])} is not a full 40-character lowercase commit SHA`);
  if (o.target === undefined) throw bad('--target is required');
  if (o.target.length > TARGET_MAX || !BRANCH_RE.test(o.target) || o.target.includes('..') || o.target.endsWith('.lock')) {
    throw bad(`--target ${show(o.target)} is not a branch name (at most ${TARGET_MAX} characters)`);
  }
  if (o.repo === undefined) throw bad('--repo <owner/repo> is required (tracker.space)');
  if (!MERGE_REPO_RE.test(o.repo)) throw bad(`--repo ${show(o.repo)} is not owner/repo`);
  if (o.trust === undefined) throw bad('--trust <login> is required (identity.github in domain.yml)');
  const trusted = o.trust.split(',');
  if (trusted.length > 10 || !trusted.every((l) => LOGIN_RE.test(l))) {
    throw bad(`--trust ${show(o.trust)} is not 1 to 10 GitHub logins separated by commas`);
  }
  return { id: p[0], sha: p[1], target: o.target, repo: o.repo, trusted };
}

// ---------------------------------------------------------------------------
// CLI

function parseArgs(argv) {
  const opts = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (!['repo', 'trust', 'parent', 'input', 'reason', 'detail', 'at'].includes(key)) throw new UsageError(`unknown option "${a}"`);
      if (argv[i + 1] === undefined) throw new UsageError(`${a} needs a value`);
      opts[key] = argv[++i];
    } else opts.positional.push(a);
  }
  return opts;
}

const ARITY = {
  check: 0, 'setup-labels': 0, get: 1, 'find-ready': 0, create: 0, claim: 2, heartbeat: 2,
  'set-state': 3, log: 3, 'attach-evidence': 5, 'link-pr': 3, close: 3, stale: 0,
};

export function run(argv, { now = Date.now() } = {}) {
  const [verb, ...rest] = argv;
  if (verb === 'merge') {
    const m = parseMerge(rest);
    return merge(m.repo, m.id, m.sha, m.target, m.trusted);
  }
  if (!verb || !Object.hasOwn(ARITY, verb)) throw new UsageError(`unknown verb "${verb ?? ''}"`);
  const o = parseArgs(rest);
  const p = o.positional;
  if (p.length !== ARITY[verb]) throw new UsageError(`${verb} takes ${ARITY[verb]} argument(s), got ${p.length}`);
  if (!o.repo || !REPO_RE.test(o.repo)) throw new UsageError('--repo <owner/repo> is required (tracker.space)');
  const repo = o.repo;
  if (['get', 'claim', 'heartbeat', 'set-state', 'log', 'attach-evidence', 'link-pr', 'close'].includes(verb) && !ID_RE.test(p[0])) {
    throw new UsageError(`"${p[0]}" is not an issue number`);
  }
  if (verb === 'attach-evidence' && p[1] !== 'pass' && p[1] !== 'fail') throw new UsageError(`attach-evidence: verdict must be pass or fail, got "${p[1]}"`);
  if (o.parent !== undefined && !ID_RE.test(o.parent)) throw new UsageError(`--parent "${o.parent}" is not an issue number`);
  const needsTrust = !['check', 'setup-labels', 'create'].includes(verb);
  const trusted = o.trust ? o.trust.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (needsTrust && trusted.length === 0) throw new UsageError('--trust <login> is required (identity.github in domain.yml)');
  switch (verb) {
    case 'check': return check(repo);
    case 'setup-labels': return setupLabels(repo);
    case 'get': return get(repo, p[0], trusted);
    case 'find-ready': return findReady(repo, o.parent ?? null, trusted);
    case 'create':
      if (!o.input) throw new UsageError('create needs --input <ticket.json>');
      return create(repo, o.input);
    case 'claim': return claim(repo, p[0], p[1], trusted, now);
    case 'heartbeat': return heartbeat(repo, p[0], p[1], trusted);
    case 'set-state': return setState(repo, p[0], p[1], p[2], o.reason ?? null, trusted);
    case 'log': return logMilestone(repo, p[0], p[1], p[2], o.detail ?? null, trusted);
    case 'attach-evidence': return attachEvidence(repo, p[0], p[1], p[2], p[3], p[4], trusted);
    case 'link-pr': return linkPr(repo, p[0], p[1], p[2], trusted);
    case 'close': return close(repo, p[0], p[1], p[2], trusted);
    case 'stale': return stale(repo, o.at === undefined ? now : parseTime(o.at, '--at'), trusted);
    default: throw new UsageError(`unknown verb "${verb}"`);
  }
}

function main() {
  try {
    const out = run(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  } catch (err) {
    if (err instanceof UsageError && err.oneLine) {
      process.stderr.write(`tickets-gh: ${err.message}\n`);
      process.exit(2);
    }
    if (err instanceof UsageError) {
      process.stderr.write(`tickets-gh: ${err.message}\nusage: node tickets-gh.mjs <verb> --repo <owner/repo> [--trust <login>] [args]; see the header of this file\n`);
      process.exit(2);
    }
    process.stderr.write(`tickets-gh: ${err instanceof AdapterError ? err.message : `unexpected error: ${err.stack || err}`}\n`);
    process.exit(1);
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) main();

