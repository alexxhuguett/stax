// Pure logic of the GitHub Issues adapter: state labels, the issue body's metadata block,
// the event comments that carry claims, leases and milestones, the replay that turns
// those comments into a ticket's claim, and the transition and readiness rules of
// docs/contracts/tickets.md. No I/O here, so every rule is testable without `gh`.

import { parseYaml } from '../../scripts/lib/yaml.mjs';

export class AdapterError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AdapterError';
  }
}

export const LEASE_MS = 60 * 60 * 1000; // tickets.md: lease_until = heartbeat_at + 1 hour

export const STATES = [
  'proposed', 'approved', 'in progress', 'verifying', 'merged',
  'taste pending', 'blocked', 'paused', 'dropped',
];

// tickets.md, "Milestone log": exactly these words, no others.
export const MILESTONES = [
  'claimed', 'built', 'verifying', 'verdict', 'merged', 'blocked', 'paused', 'resumed',
  'dropped', 'proposed', 'approved', 'in progress', 'taste pending', 'pr', 'decision',
];

// tickets.md, Claiming item 1: the holder (and actor) format.
export const HOLDER_RE = /^[A-Za-z0-9._/-]+$/;
export const ID_RE = /^[1-9][0-9]*$/; // a GitHub issue number, kept as a string
export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// ---------------------------------------------------------------------------
// State labels: exactly one `ax:<state>` label per ticket issue.

export const LABEL_PREFIX = 'ax:';

const LABEL_COLORS = {
  proposed: 'c5def5', approved: '0e8a16', 'in progress': 'fbca04', verifying: '1d76db',
  merged: '5319e7', 'taste pending': 'd876e3', blocked: 'b60205', paused: 'bfd4f2',
  dropped: 'cccccc',
};

export function stateLabel(state) {
  if (!STATES.includes(state)) throw new AdapterError(`unknown state "${state}"`);
  return LABEL_PREFIX + state.replace(/ /g, '-');
}

export function labelState(name) {
  if (!name.startsWith(LABEL_PREFIX)) return null;
  const state = name.slice(LABEL_PREFIX.length).replace(/-/g, ' ');
  return STATES.includes(state) ? state : null;
}

export const LABEL_SPECS = STATES.map((s) => ({
  name: stateLabel(s),
  color: LABEL_COLORS[s],
  description: `ax ticket state: ${s}`,
}));

// The one state of an issue, from its labels and open/closed status. Anything else is
// malformed and fails loudly, so a hand-edited label never turns into a guess.
export function stateLabelNames(issue) {
  return (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter((n) => n.startsWith(LABEL_PREFIX));
}

export function stateFromIssue(issue, id) {
  const names = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  const states = names.filter((n) => n.startsWith(LABEL_PREFIX)).map((n) => [n, labelState(n)]);
  const unknown = states.filter(([, s]) => s === null).map(([n]) => n);
  if (unknown.length) throw new AdapterError(`ticket ${id} is malformed: unknown state label(s) ${unknown.join(', ')}`);
  if (states.length === 0) throw new AdapterError(`ticket ${id} is malformed: no ax: state label (run setup-labels, then set one)`);
  if (states.length > 1) throw new AdapterError(`ticket ${id} is malformed: several state labels (${states.map(([n]) => n).join(', ')}); keep exactly one`);
  const state = states[0][1];
  const closed = String(issue.state || '').toUpperCase() === 'CLOSED';
  const final = state === 'merged' || state === 'dropped';
  if (closed && !final) throw new AdapterError(`ticket ${id} is malformed: the issue is closed but its state label is "${state}"; reopen it or close it through the adapter`);
  // `merged` and `dropped` are a label edit, then `issue close`: between the two, the
  // label is final and the issue still open. A writer treats that as a write in flight
  // (tickets-gh.mjs, readSettled) and waits; only if it lasts is it malformed.
  if (!closed && final) {
    throw Object.assign(new AdapterError(`ticket ${id} is malformed: state "${state}" but the issue is still open`), { closePending: true });
  }
  return state;
}

// ---------------------------------------------------------------------------
// The metadata block at the top of the issue body: the W2 brief fields GitHub has no
// field for. Hidden in an HTML comment, written in the stax YAML subset.

const META_OPEN = '<!-- ax:meta';
const META_CLOSE = '-->';
const META_KEYS = ['wave', 'owns', 'size', 'risk', 'taste', 'surface'];

function quote(value, what) {
  if (typeof value !== 'string' || value === '') throw new AdapterError(`${what} must be a non-empty string`);
  if (value.includes('-->')) throw new AdapterError(`${what} must not contain "-->"`);
  if (/[\x00-\x08\x0A-\x1F\x7F-\x9F\u2028\u2029]/u.test(value)) throw new AdapterError(`${what} must be one line without control characters`);
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function validateMeta(meta, where) {
  for (const k of Object.keys(meta)) {
    if (!META_KEYS.includes(k)) throw new AdapterError(`${where}: unknown key "${k}"`);
  }
  if (!Number.isInteger(meta.wave) || meta.wave < 0) throw new AdapterError(`${where}: wave must be an integer >= 0`);
  if (!Array.isArray(meta.owns) || meta.owns.some((p) => typeof p !== 'string' || p === '')) {
    throw new AdapterError(`${where}: owns must be a list of repo-relative paths (or [])`);
  }
  if (!['S', 'M', 'L'].includes(meta.size)) throw new AdapterError(`${where}: size must be S, M or L`);
  if (!['normal', 'risky'].includes(meta.risk)) throw new AdapterError(`${where}: risk must be normal or risky`);
  if (typeof meta.taste !== 'boolean') throw new AdapterError(`${where}: taste must be true or false`);
  if (Object.hasOwn(meta, 'surface') && meta.surface !== null && (typeof meta.surface !== 'string' || meta.surface === '')) {
    throw new AdapterError(`${where}: surface must be a non-empty string when present`);
  }
}

export function renderBody(meta, brief) {
  validateMeta(meta, 'ticket');
  const lines = [META_OPEN, `wave: ${meta.wave}`];
  if (meta.owns.length === 0) lines.push('owns: []');
  else {
    lines.push('owns:');
    for (const p of meta.owns) lines.push(`  - ${quote(p, 'owns entry')}`);
  }
  lines.push(`size: ${meta.size}`, `risk: ${meta.risk}`, `taste: ${meta.taste}`);
  if (meta.surface != null) lines.push(`surface: ${quote(meta.surface, 'surface')}`);
  lines.push(META_CLOSE, '');
  return `${lines.join('\n')}\n${brief.replace(/^\n+/, '')}`;
}

export function parseBody(body, id) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  if (!text.startsWith(`${META_OPEN}\n`)) {
    throw new AdapterError(`ticket ${id} is malformed: the issue body does not start with the "${META_OPEN}" block`);
  }
  const end = text.indexOf(`\n${META_CLOSE}\n`);
  const endAtEof = text.endsWith(`\n${META_CLOSE}`) ? text.length - META_CLOSE.length - 1 : -1;
  const close = end >= 0 ? end : endAtEof;
  if (close < 0) throw new AdapterError(`ticket ${id} is malformed: the "${META_OPEN}" block is not closed with "${META_CLOSE}"`);
  const yaml = text.slice(META_OPEN.length + 1, close + 1);
  let meta;
  try {
    meta = parseYaml(yaml, { startLine: 2 });
  } catch (err) {
    throw new AdapterError(`ticket ${id} is malformed: metadata block, ${err.message}`);
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new AdapterError(`ticket ${id} is malformed: the metadata block is not a mapping`);
  }
  validateMeta(meta, `ticket ${id} is malformed: metadata block`);
  const brief = text.slice(close + META_CLOSE.length + 2).replace(/^\n+/, '');
  return { meta, brief };
}

// ---------------------------------------------------------------------------
// Event comments. Every write the adapter makes to a ticket is one issue comment whose
// first line is a marker and whose second line is the milestone as people read it:
//
//   <!-- ax:event kind=claim holder=t/ACME-12-search-box -->
//   claimed: t/ACME-12-search-box
//
// Comments are append-only and GitHub orders them (created_at, then id), so every
// reader replays the same sequence and reaches the same claim: that order is what makes
// the claim race safe (see `replay`).

const EVENT_RE = /^<!-- ax:event((?: [a-z]+=[A-Za-z0-9._/:-]+)+) -->$/;
export const EVENT_KINDS = ['claim', 'heartbeat', 'milestone', 'state', 'pr', 'evidence'];

export function renderEvent(fields, text) {
  if (!EVENT_KINDS.includes(fields.kind)) throw new AdapterError(`unknown event kind "${fields.kind}"`);
  const parts = Object.entries(fields).map(([k, v]) => {
    if (!/^[a-z]+$/.test(k) || !/^[A-Za-z0-9._/:-]+$/.test(String(v))) throw new AdapterError(`bad event field ${k}=${v}`);
    return `${k}=${v}`;
  });
  return `<!-- ax:event ${parts.join(' ')} -->\n${text}`;
}

export function parseEvent(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const nl = text.indexOf('\n');
  const first = nl < 0 ? text : text.slice(0, nl);
  const m = EVENT_RE.exec(first);
  if (!m) return null;
  const fields = {};
  for (const part of m[1].trim().split(' ')) {
    const eq = part.indexOf('=');
    fields[part.slice(0, eq)] = part.slice(eq + 1);
  }
  if (!EVENT_KINDS.includes(fields.kind)) return null;
  return { fields, text: nl < 0 ? '' : text.slice(nl + 1) };
}

export const stateSlug = (s) => s.replace(/ /g, '-');
const slugState = (s) => s.replace(/-/g, ' ');

// States whose arrival clears the claim fields (tickets.md, States).
export const RELEASING = ['approved', 'merged', 'taste pending', 'dropped'];

export function toIso(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function parseTime(s, what) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(s)) {
    throw new AdapterError(`${what} is not a UTC timestamp (YYYY-MM-DDTHH:MM[:SS]Z): ${s}`);
  }
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new AdapterError(`${what} is not a valid time: ${s}`);
  return ms;
}

// Comments in the order GitHub created them. REST comments: { id, user: { login },
// created_at, body }.
export function sortComments(comments) {
  return [...comments].sort((a, b) => {
    const ta = Date.parse(a.created_at);
    const tb = Date.parse(b.created_at);
    return ta - tb || Number(a.id) - Number(b.id);
  });
}

// Replays the event comments of one ticket into its claim and milestone log.
//
// The claim rules (tickets.md, Claiming), applied at each comment's server time:
// - claim by nobody-holds, by the current holder (renew), or after the current lease
//   expired (takeover): the claim becomes this holder's; otherwise the comment lost and
//   is ignored. So of two claimers, the one whose comment GitHub created first wins, and
//   both see the same answer when they re-read.
// - heartbeat by the current holder renews, even after lease_until; anyone else's is ignored.
// - a milestone renews the lease only when its actor is the holder and the ticket is in
//   progress (tickets.md, Claiming item 7: a coordinator's line never keeps a dead
//   worker's lease alive); a state event to a releasing state clears the claim; a state
//   event back to `in progress` renews it (the resume exception, item 8).
//
// Only comments by `trusted` logins count, so nobody else can claim by commenting.
export function replay(comments, { trusted, id }) {
  if (!Array.isArray(trusted) || trusted.length === 0) throw new AdapterError('replay needs at least one trusted login');
  const trust = new Set(trusted.map((l) => l.toLowerCase()));
  let claim = null;
  const milestones = [];
  const claims = [];
  let pr = null;
  let blockedReason = null;
  let current = null; // the state the events say, when they say one
  let lastStateTo = null; // the `to` of the latest state event, until a fresh claim
  let lastStateComment = null; // the `to` of the latest state event, always
  let claimPending = false; // the latest transition is a fresh claim (approved -> in progress)
  let lastTransition = null; // the state the latest state comment or valid fresh claim names
  for (const c of sortComments(comments)) {
    const login = c.user && c.user.login ? String(c.user.login).toLowerCase() : '';
    if (!trust.has(login)) continue;
    const ev = parseEvent(c.body);
    if (!ev) continue;
    const at = parseTime(c.created_at, `ticket ${id}: comment ${c.id} created_at`);
    const atIso = toIso(at);
    const renew = () => {
      if (claim) claim = { ...claim, heartbeat_at: atIso, lease_until: toIso(at + LEASE_MS) };
    };
    const { kind } = ev.fields;
    if (kind === 'claim') {
      const holder = ev.fields.holder;
      // A claim its writer marked lost (outcome=lost) never counts, whatever is deleted
      // before it later: the holder was told it lost (T45 round 3, N2).
      if (ev.fields.outcome === 'lost') {
        claims.push({ comment: c.id, holder, won: false });
        continue;
      }
      const fresh = !claim; // nobody held it: the approved -> in progress transition
      let won = false;
      if (!claim || claim.holder === holder) {
        claim = { holder, claimed_at: claim ? claim.claimed_at : atIso, heartbeat_at: atIso, lease_until: toIso(at + LEASE_MS) };
        won = true;
      } else if (at > Date.parse(claim.lease_until)) {
        claim = { holder, claimed_at: atIso, heartbeat_at: atIso, lease_until: toIso(at + LEASE_MS) };
        won = true;
      }
      if (won) current = 'in progress';
      // A fresh claim (nobody held the ticket) is a complete transition of its own: it
      // moves the label without a state comment, so the state comments before it no
      // longer say what the label should show. A renewal or a takeover is not a
      // transition, so a state write in flight before it stays visible.
      if (won && fresh) {
        lastStateTo = null;
        claimPending = true;
        // The claim is the ticket's latest transition (to in progress) only when it
        // follows `approved` (or nothing, or an in progress ticket with no claim); a claim
        // comment after a blocked or dropped state comment does not move the state.
        if (lastTransition === null || lastTransition === 'approved' || lastTransition === 'in progress') lastTransition = 'in progress';
      }
      claims.push({ comment: c.id, holder, won });
      if (won) milestones.push({ comment: c.id, line: `- ${atIso} ${ev.text}` });
      continue;
    }
    if (kind === 'heartbeat') {
      if (claim && claim.holder === ev.fields.holder) renew();
      continue;
    }
    milestones.push({ comment: c.id, line: `- ${atIso} ${ev.text}` });
    if (kind === 'milestone') {
      if (claim && ev.fields.actor === claim.holder && current === 'in progress') renew();
    } else if (kind === 'state') {
      const to = slugState(ev.fields.to || '');
      current = to;
      lastStateTo = to;
      lastStateComment = to;
      lastTransition = to;
      claimPending = false;
      if (RELEASING.includes(to)) claim = null;
      else if (to === 'in progress') renew();
      if (to === 'blocked') {
        const m = /^blocked: (.*?)(?: \(by [A-Za-z0-9._/-]+\))?$/.exec(ev.text.split('\n')[0]);
        blockedReason = m ? m[1] : null;
      } else blockedReason = null;
    } else if (kind === 'pr') {
      pr = ev.fields.link || null;
    }
  }
  return { claim, milestones, claims, pr, blockedReason, lastStateTo, lastStateComment, claimPending, lastTransition };
}

// ---------------------------------------------------------------------------
// "Lock busy" on GitHub (tickets.md, Claiming items 2 and 5). There is no lock: a write
// is one comment, then label edits. Two checks stand in for the lock:
// - in flight: the latest state comment after the latest fresh claim names a state the
//   label does not show yet, so another write is between its comment and its label
//   edit; wait for it. A fresh claim moves the label without a state comment, so it
//   resets this check; a renewal or takeover does not. The other way round, a fresh
//   claim whose label still says `approved` is itself in flight.
// A race these checks miss can still leave two state labels; the adapter then repairs
// them to the last state comment (`lastStateComment`), see tickets-gh.mjs.
// - interleaved: after posting, another write's comment sits between what we read and
//   our comment, so we decided on stale data; withdraw ours and retry.

export function inFlight(log, labelState) {
  if (log.lastStateTo && log.lastStateTo !== labelState) {
    return `another write is in flight (its state comment says "${log.lastStateTo}" but the label is "${labelState}")`;
  }
  if (log.claimPending && labelState === 'approved') {
    return 'a claim is in flight (its claim comment is in but the label is still "approved")';
  }
  return null;
}

// The id of the newest trusted event comment (heartbeats aside), or null.
export function lastEventId(comments, { trusted }) {
  const writes = eventWrites(comments, trusted);
  return writes.length ? writes[writes.length - 1].id : null;
}

// The newest trusted event (heartbeats aside) as a position in GitHub's order,
// { id, at }, or null. Unlike an id, a position still works when that comment is
// deleted later (a withdrawn write), so "after what we read" keeps its meaning.
export function lastEventAnchor(comments, { trusted }) {
  const writes = eventWrites(comments, trusted);
  if (!writes.length) return null;
  const c = writes[writes.length - 1];
  return { id: c.id, at: Date.parse(c.created_at) };
}

// Is comment `c` after the anchor (an id that must still exist, or a { id, at } position)?
function afterAnchor(c, anchor, writes) {
  if (anchor == null) return true;
  if (typeof anchor === 'object') {
    const at = Date.parse(c.created_at);
    return at > anchor.at || (at === anchor.at && Number(c.id) > Number(anchor.id));
  }
  return writes.findIndex((w) => w.id === c.id) > writes.findIndex((w) => w.id === anchor);
}

function eventWrites(comments, trusted) {
  const trust = new Set(trusted.map((l) => l.toLowerCase()));
  return sortComments(comments).filter((c) => {
    const login = c.user && c.user.login ? String(c.user.login).toLowerCase() : '';
    const ev = trust.has(login) ? parseEvent(c.body) : null;
    return ev && ev.fields.kind !== 'heartbeat';
  });
}

// The trusted state comments GitHub ordered after `after` (the newest event we had read,
// or null for none), ours included if it is one: what changed the state since our read.
export function stateCommentsAfter(comments, { trusted, after, before = null }) {
  const writes = eventWrites(comments, trusted);
  const end = before == null ? writes.length : writes.findIndex((c) => c.id === before);
  return writes.slice(0, end < 0 ? writes.length : end)
    .filter((c) => afterAnchor(c, after, writes) && parseEvent(c.body).fields.kind === 'state')
    .map((c) => c.id);
}

// The first trusted write (heartbeats aside) that GitHub ordered after `after` (the newest
// one we had read, or null for none) and before our own comment `mine`; null if none.
export function interleaved(comments, { trusted, after, mine }) {
  const writes = eventWrites(comments, trusted);
  const ids = writes.map((c) => c.id);
  const end = ids.indexOf(mine);
  if (end < 0) throw new AdapterError(`comment ${mine} is missing on re-read`);
  const between = writes.slice(0, end).filter((c) => afterAnchor(c, after, writes));
  return between.length ? between[0].id : null;
}

// ---------------------------------------------------------------------------
// Transitions (tickets.md, States and Parents).

const CHILD_TRANSITIONS = [
  ['proposed', 'approved'],
  ['approved', 'in progress'],
  ['in progress', 'verifying'],
  ['verifying', 'in progress'],
  ['verifying', 'merged'],
  ['verifying', 'taste pending'],
  ['taste pending', 'merged'],
  ['in progress', 'blocked'],
  ['verifying', 'blocked'],
  ['approved', 'blocked'],
  ['blocked', 'approved'],
  ['blocked', 'in progress'],
  ['in progress', 'paused'],
  ['verifying', 'paused'],
  ['paused', 'in progress'],
  ['in progress', 'approved'],
];

const PARENT_TRANSITIONS = [
  ['proposed', 'approved'],
  ['approved', 'in progress'],
  ['in progress', 'merged'],
];

export function transitionError(from, to, isChild) {
  if (!STATES.includes(to)) return `unknown state "${to}"`;
  if (to === 'dropped' && from !== 'merged' && from !== 'dropped') return null;
  const table = isChild ? CHILD_TRANSITIONS : PARENT_TRANSITIONS;
  if (table.some(([f, t]) => f === from && t === to)) return null;
  return `transition "${from}" -> "${to}" is not allowed for a ${isChild ? 'child' : 'parent'} ticket (tickets.md)`;
}

// ---------------------------------------------------------------------------
// Readiness (tickets.md, States): approved, and every blocker merged, or taste pending
// on a different surface.

export function blockerCounts(dependent, blocker) {
  if (blocker.state === 'merged') return true;
  if (blocker.state === 'taste pending') {
    return !(dependent.surface != null && blocker.surface != null && dependent.surface === blocker.surface);
  }
  return false;
}

export function isReady(ticket, blockers) {
  if (ticket.state !== 'approved' || ticket.parent == null) return false;
  return blockers.every((b) => blockerCounts(ticket, b));
}

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), 'en', { numeric: true });
}

// GitHub returns linked issues as a plain array or as a GraphQL connection
// ({ nodes, totalCount }); accept both and fail when the list was truncated.
export function linkedNumbers(value, { repo, id, what }) {
  if (value == null) return [];
  const nodes = Array.isArray(value) ? value : value.nodes;
  if (!Array.isArray(nodes)) throw new AdapterError(`ticket ${id}: unexpected ${what} shape from gh`);
  if (!Array.isArray(value) && Number.isInteger(value.totalCount) && value.totalCount > nodes.length) {
    throw new AdapterError(`ticket ${id}: ${what} has ${value.totalCount} entries but gh returned ${nodes.length}; split the ticket`);
  }
  return nodes.map((n) => {
    const other = n.repository && n.repository.nameWithOwner;
    if (other && other.toLowerCase() !== repo.toLowerCase()) {
      throw new AdapterError(`ticket ${id}: ${what} #${n.number} is in ${other}; tickets must stay in ${repo}`);
    }
    return String(n.number);
  });
}
