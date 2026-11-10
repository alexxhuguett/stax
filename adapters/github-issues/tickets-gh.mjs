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
//   attach-evidence <id> <bundle dir> <summary file>
//   link-pr <id> <PR URL or branch> <actor>
//   close <id> <merged|dropped> <actor>
//   stale [--at <UTC timestamp>]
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
} from './model.mjs';

class UsageError extends Error {}

const ISSUE_FIELDS = 'number,title,body,labels,state,stateReason,assignees,parent,blockedBy,url';
const LIST_LIMIT = 1000;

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
  const issue = viewIssue(repo, id);
  return buildTicket(repo, id, issue, listComments(repo, id), trusted);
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
  return readTicket(repo, id, trusted).ticket;
}

function findReady(repo, parent, trusted) {
  const issues = ghJson(['issue', 'list', '--repo', repo, '--state', 'open', '--label', stateLabel('approved'),
    '--limit', String(LIST_LIMIT), '--json', 'number,title,body,labels,state,parent,blockedBy']);
  if (issues.length >= LIST_LIMIT) throw new AdapterError(`${repo} has ${LIST_LIMIT} or more approved tickets; find ready cannot see them all`);
  const cache = new Map();
  const ready = [];
  for (const issue of issues) {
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
  const { ticket } = readTicket(repo, id, trusted);
  if (ticket.parent == null) throw new AdapterError(`claim: ticket ${id} is a parent ticket and is never claimed`);
  let text = `claimed: ${holder}`;
  if (ticket.state === 'in progress' && ticket.claimed_by && ticket.claimed_by !== holder) {
    if (now <= Date.parse(ticket.lease_until)) {
      throw new AdapterError(`claim: ticket ${id} has a live claim by ${ticket.claimed_by} until ${ticket.lease_until}`);
    }
    text += `, takeover from ${ticket.claimed_by}, lease expired ${ticket.lease_until}`;
  } else if (ticket.state === 'in progress' && !ticket.claimed_by) {
    throw new AdapterError(`claim: ticket ${id} is in progress with no claim in its comments; the coordinator must fix it`);
  } else if (ticket.state === 'approved') {
    if (!isReady(ticket, blockerRecords(repo, ticket, new Map()))) {
      throw new AdapterError(`claim: ticket ${id} is not ready (a blocker is not merged)`);
    }
  } else if (ticket.state !== 'in progress') {
    throw new AdapterError(`claim: ticket ${id} is not ready (state "${ticket.state}")`);
  }
  const mine = postEvent(repo, id, { kind: 'claim', holder }, text);
  // Re-read: the first claim GitHub recorded wins; a later one is ignored by replay.
  const after = replay(listComments(repo, id), { trusted, id });
  const result = after.claims.find((c) => c.comment === mine);
  if (!result) throw new AdapterError(`claim: ticket ${id}: the claim comment ${mine} is missing on re-read`);
  if (!result.won || !after.claim || after.claim.holder !== holder) {
    throw new AdapterError(`claim: ticket ${id} lost the claim to ${after.claim ? after.claim.holder : 'nobody'} (re-read after claiming)`);
  }
  if (ticket.state === 'approved') {
    setIssueState(repo, id, 'approved', 'in progress');
    gh(['issue', 'edit', id, '--repo', repo, '--add-assignee', '@me']);
    const issue = viewIssue(repo, id, 'number,labels,state');
    if (stateFromIssue(issue, id) !== 'in progress') throw new AdapterError(`claim: ticket ${id} won the claim but its label did not change to in progress`);
  }
  return { id, holder, claimed_at: after.claim.claimed_at, lease_until: after.claim.lease_until };
}

function heartbeat(repo, id, holder, trusted) {
  if (!HOLDER_RE.test(holder)) throw new AdapterError(`heartbeat: holder "${holder}" must match ${HOLDER_RE}`);
  const before = replay(listComments(repo, id), { trusted, id });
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
  const { ticket } = readTicket(repo, id, trusted);
  const isChild = ticket.parent != null;
  const err = transitionError(ticket.state, to, isChild);
  if (err) throw new AdapterError(`${verb}: ticket ${id}: ${err}`);
  if (isChild && ticket.state === 'approved' && to === 'in progress') {
    throw new AdapterError(`${verb}: ticket ${id}: approved -> in progress happens only through claim`);
  }
  const text = `${to}${reason ? `: ${reason}` : ''} (by ${actor})`;
  postEvent(repo, id, { kind: 'state', to: stateSlug(to), actor }, text);
  setIssueState(repo, id, ticket.state, to);
  if (RELEASING.includes(to) && ticket.claimed_by) gh(['issue', 'edit', id, '--repo', repo, '--remove-assignee', '@me']);
  const issue = viewIssue(repo, id, 'number,labels,state');
  const now = stateFromIssue(issue, id);
  if (now !== to) throw new AdapterError(`${verb}: ticket ${id} re-read shows state "${now}", expected "${to}"`);
  return { id, state: now };
}

function logMilestone(repo, id, milestone, actor, detail, trusted) {
  checkActor('log milestone', actor);
  if (!MILESTONES.includes(milestone)) throw new AdapterError(`log milestone: unknown milestone "${milestone}" (allowed: ${MILESTONES.join(', ')})`);
  if (detail) oneLine('log milestone', 'detail', detail);
  readTicket(repo, id, trusted); // not found or malformed fails here
  const mine = postEvent(repo, id, { kind: 'milestone', name: stateSlug(milestone), actor }, `${milestone}${detail ? `: ${detail}` : ''} (by ${actor})`);
  const after = replay(listComments(repo, id), { trusted, id });
  const line = after.milestones.find((m) => m.comment === mine);
  if (!line) throw new AdapterError(`log milestone: ticket ${id}: the milestone comment is missing on re-read`);
  return { id, line: line.line };
}

function linkPr(repo, id, link, actor, trusted) {
  checkActor('link PR', actor);
  if (!/^[A-Za-z0-9._/:-]+$/.test(link)) throw new AdapterError(`link PR: "${link}" is not a PR URL or branch name`);
  readTicket(repo, id, trusted);
  postEvent(repo, id, { kind: 'pr', link, actor }, `pr: ${link} (by ${actor})`);
  const { ticket } = readTicket(repo, id, trusted);
  if (ticket.pr !== link) throw new AdapterError(`link PR: ticket ${id} re-read shows pr ${ticket.pr ?? 'none'}`);
  return { id, pr: ticket.pr };
}

function close(repo, id, outcome, actor, trusted) {
  if (outcome !== 'merged' && outcome !== 'dropped') throw new AdapterError(`close: outcome must be merged or dropped, not "${outcome}"`);
  return setState(repo, id, outcome, actor, null, trusted, { verb: 'close' });
}

const SHA_RE = /^[0-9a-f]{40}$/;

function attachEvidence(repo, id, bundle, summaryPath, trusted) {
  const summary = fs.readFileSync(summaryPath, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const lines = summary.split('\n');
  if (!summary || lines.length > 15) throw new AdapterError(`attach evidence: the summary must have 1 to 15 lines, it has ${summary ? lines.length : 0}`);
  const verdictPath = path.join(bundle, 'verdict.md');
  if (!fs.existsSync(verdictPath)) throw new AdapterError(`attach evidence: ${verdictPath} does not exist`);
  let data;
  try {
    ({ data } = parseFrontmatter(fs.readFileSync(verdictPath, 'utf8')));
  } catch (err) {
    throw new AdapterError(`attach evidence: ${verdictPath} is not valid (${err.message})`);
  }
  if (String(data.ticket) !== id) throw new AdapterError(`attach evidence: ${verdictPath} is for ticket ${data.ticket}, not ${id}`);
  if (!SHA_RE.test(String(data.commit))) throw new AdapterError(`attach evidence: ${verdictPath} has no full 40-character commit`);
  if (data.verdict !== 'pass' && data.verdict !== 'fail') throw new AdapterError(`attach evidence: ${verdictPath} verdict must be pass or fail`);
  if (data.round !== 1 && data.round !== 2) throw new AdapterError(`attach evidence: ${verdictPath} round must be 1 or 2`);
  readTicket(repo, id, trusted);
  const pointer = `evidence/${id}/${data.commit}/`;
  const text = [`verdict: ${data.verdict}, round ${data.round}; bundle ${pointer}`, ...lines.map((l) => `  ${l}`)].join('\n');
  postEvent(repo, id, { kind: 'evidence' }, text);
  return { id, pointer, summary_lines: lines.length };
}

function stale(repo, at, trusted) {
  const issues = ghJson(['issue', 'list', '--repo', repo, '--state', 'open', '--label', stateLabel('in progress'),
    '--limit', String(LIST_LIMIT), '--json', 'number,labels,state,parent']);
  if (issues.length >= LIST_LIMIT) throw new AdapterError(`${repo} has ${LIST_LIMIT} or more tickets in progress; stale cannot see them all`);
  const out = [];
  for (const issue of issues) {
    const id = String(issue.number);
    if (!issue.parent || issue.parent.number == null) continue; // parents are never stale
    if (stateFromIssue(issue, id) !== 'in progress') continue;
    const { claim: c } = replay(listComments(repo, id), { trusted, id });
    if (!c) throw new AdapterError(`stale: ticket ${id} is in progress with no claim in its comments; the coordinator must fix it`);
    if (at > Date.parse(c.lease_until)) out.push({ id, claimed_by: c.holder, heartbeat_at: c.heartbeat_at, lease_until: c.lease_until });
  }
  out.sort((a, b) => naturalCompare(a.id, b.id));
  return out;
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
  'set-state': 3, log: 3, 'attach-evidence': 3, 'link-pr': 3, close: 3, stale: 0,
};

export function run(argv, { now = Date.now() } = {}) {
  const [verb, ...rest] = argv;
  if (!verb || !Object.hasOwn(ARITY, verb)) throw new UsageError(`unknown verb "${verb ?? ''}"`);
  const o = parseArgs(rest);
  const p = o.positional;
  if (p.length !== ARITY[verb]) throw new UsageError(`${verb} takes ${ARITY[verb]} argument(s), got ${p.length}`);
  if (!o.repo || !REPO_RE.test(o.repo)) throw new UsageError('--repo <owner/repo> is required (tracker.space)');
  const repo = o.repo;
  if (['get', 'claim', 'heartbeat', 'set-state', 'log', 'attach-evidence', 'link-pr', 'close'].includes(verb) && !ID_RE.test(p[0])) {
    throw new UsageError(`"${p[0]}" is not an issue number`);
  }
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
    case 'attach-evidence': return attachEvidence(repo, p[0], p[1], p[2], trusted);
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
    if (err instanceof UsageError) {
      process.stderr.write(`tickets-gh: ${err.message}\nusage: node tickets-gh.mjs <verb> --repo <owner/repo> [--trust <login>] [args]; see the header of this file\n`);
      process.exit(2);
    }
    process.stderr.write(`tickets-gh: ${err instanceof AdapterError ? err.message : `unexpected error: ${err.stack || err}`}\n`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

