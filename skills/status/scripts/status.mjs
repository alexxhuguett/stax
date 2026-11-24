#!/usr/bin/env node
// /ax:status, the deterministic part: the accepted input grammar (W9), where the project's
// settings, run folder and digests are (docs/contracts/config.md, run-folder.md), reading the
// run log (run-log.md) and the tickets (through the adapter's `get` and `find ready` rows,
// verbs.md), and rendering each scope (W11). It only reads: it never writes a ticket, the run
// log, a digest or any other file.
//
// Command line (run from the project's repo or one of its worktrees):
//   node status.mjs scope '<argument>'
//       Exit 0 and the scope as JSON when the argument is in the grammar below; otherwise
//       the usage on stderr and exit 2. Reads nothing.
//   node status.mjs where
//       Prints JSON: main checkout, project, settings files, tracker adapter and its file,
//       tickets folder, run folder, digests folder, budgets. Exit 1 on unreadable settings.
//   node status.mjs show '<argument>' [--tickets <folder> | --get '<command with {id}>'] [--find-ready '<command>']
//                   [--jobs '<runtime status --json command>' [--sample '<runtime sample command>']]
//                   [--run-folder <dir>] [--digests <dir>] [--now <UTC timestamp>]
//       Checks the grammar first (usage and exit 2, nothing read), then reads and prints the
//       scope. Plain files: --tickets is the tickets folder, every entry of which is read
//       (as /ax:ship reads it). Other trackers: --get and --find-ready are the adapter's
//       rows for those verbs, with --json. Every scope but `digest` needs one of the two.
//       --jobs is the runtime's `status --json` (liveness: process check plus grade); with it,
//       every row shows the owner's five words (runtime-view.mjs), and the folder it names
//       (`runtime_dir`) is read for job records, accounts and lanes. --sample (agents only)
//       is the runtime's capacity sample, shown as printed.
//
// Accepted grammar (the whole argument, after trimming spaces at both ends):
//   (empty)      /^$/                          overview
//   agents       /^agents$/                    runtime jobs, queue, accounts, capacity, lanes, workers
//   digest       /^digest$/                    newest digest plus "Decided for you" since it
//   wave <n>     /^wave (0|[1-9][0-9]*)$/      roll-up of one wave
//   <id>         /^[A-Za-z0-9][A-Za-z0-9_-]*$/ one ticket, or the roll-up of a parent ticket;
//                                              never the bare word wave
// Anything else prints the usage and reads nothing.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';
import {
  ID_RE, WAVE_LINE_RE, LIST_LINE_RE, TreeInputError, shown, naturalCompare, expandRange, childIds, parseBody, otherEol,
  readTicketsFolder, walkTree, descendantsOf,
} from '../../../scripts/lib/tree.mjs';
import { runtimeSettings, mergeSettings, machineProblems } from '../../../scripts/lib/runtime/config.mjs';
import {
  parseJobsJson, readRuntime, jobsOf, ownerStatus, rowLine, otherJobs, runtimeIdle, runtimeSections, showDoneRow, jobPhrase, hasLiveJob, RuntimeError, LIVE_GRADES,
} from './runtime-view.mjs';

// The ticket tree (the "## Children" grammar, heading allow-list, ranges, whole-tree walk and
// line endings) is scripts/lib/tree.mjs, the same module /ax:ship's gate uses.
export { ID_RE, WAVE_LINE_RE, LIST_LINE_RE, shown, expandRange, childIds };

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// An id this command passes to an adapter starts with a letter or digit, so it can never be
// read as an option ("--json"); the same rule verify-ticket uses.
export const ARG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const WAVE_RE = /^wave (0|[1-9][0-9]*)$/;
export const NOT_RUNNING_MS = 10 * 60 * 1000; // decision 2026-11-11: "claimed, not running" after ~10 min
// Clock skew allowed between machines: a heartbeat up to 2 minutes after now still counts;
// one further in the future is not a heartbeat in the last 10 minutes, so it is invalid.
export const FUTURE_SKEW_MS = 2 * 60 * 1000;
const MAX_ARG = 100;
const SHOW_LINES = 8; // line numbers listed per run-log problem before "+k more"

export const USAGE = `usage: /ax:status [scope]
  (nothing)     one-screen overview
  <ticket id>   one ticket: state, worker, last milestones, evidence   (ACME-12)
  <parent id>   roll-up of a parent ticket's children                  (ACME-10)
  agents        runtime jobs, queue, accounts, capacity, lanes, workers
  wave <n>      roll-up of one wave                                    (wave 2)
  digest        the latest morning digest, and "Decided for you" since it`;

export class Fail extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Grammar

/** The scope for an argument, or null when it is outside the accepted grammar. */
export function parseScope(arg) {
  if (typeof arg !== 'string' || arg.length > MAX_ARG) return null;
  const a = arg.replace(/^ +| +$/g, '');
  if (a === '') return { kind: 'overview' };
  if (a === 'agents') return { kind: 'agents' };
  if (a === 'digest') return { kind: 'digest' };
  const w = WAVE_RE.exec(a);
  if (w) {
    const n = Number(w[1]);
    return Number.isSafeInteger(n) ? { kind: 'wave', wave: n } : null;
  }
  if (ARG_ID_RE.test(a) && a !== 'wave') return { kind: 'id', id: a }; // a bare "wave" lacks its number
  return null;
}

// ---------------------------------------------------------------------------
// Time

const TS_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?Z$/;

export function parseTs(s) {
  const m = typeof s === 'string' ? TS_RE.exec(s) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  const ms = Date.UTC(y, mo - 1, d, h, mi, se);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) return null;
  return ms;
}

/** A date-only or timestamp milestone prefix ("2026-11-10" or "2026-11-10T09:05Z"). */
function parseDateOrTs(s) {
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return parseTs(`${s}T00:00Z`);
  return parseTs(s);
}

export function ago(ms) {
  if (ms < 60 * 1000) return 'under 1 min';
  const min = Math.floor(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** "7 min ago", or "16:15Z, after now" for a time later than now (a clock that is off). */
export function since(ms, now) {
  // A minute of slack: a heartbeat written while the view was being read is not "after now".
  return ms > now + FUTURE_SKEW_MS ? `${clock(ms, now)}, after now` : `${ago(Math.max(0, now - ms))} ago`;
}

/** "14:30Z" on the day of `now`, else "2026-11-10 14:30Z". */
export function clock(ms, now) {
  const iso = new Date(ms).toISOString();
  const same = iso.slice(0, 10) === new Date(now).toISOString().slice(0, 10);
  return same ? `${iso.slice(11, 16)}Z` : `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

// ---------------------------------------------------------------------------
// Run log (docs/contracts/run-log.md)

export const EVENTS = ['approved', 'started', 'built', 'verifying', 'verified', 'failed', 'merged', 'blocked', 'dropped',
  'needs-decision', 'decision', 'signal', 'proposed', 'granted', 'paused', 'resumed', 'stopped', 'budget-hit',
  'dev-broken', 'dev-fixed', 'digest', 'run-start', 'run-end', 'revert', 'fix-forward', 'written-off', 'handover'];
const LINE_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
const DFY_CHECKED = /^decided[- ]for[- ]you/i;
// Lines checked against DFY_RE: the contract's `decision` lines whose detail starts with
// DFY_CHECKED, widened so that a near miss in spacing or separators (two spaces, a tab,
// "decided_for_you", no ticket) is reported as malformed instead of skipped.
const DFY_LOOSE = /^\S+\s+decision(?:\s+(\S+))?\s*(.*)$/;
const DFY_LOOSE_WORDS = /^decided[\s_-]*for[\s_-]*you/i;

/** True for a run-log line that is, or tries to be, a decided-for-you decision. */
export function looksDecidedForYou(raw) {
  const m = DFY_LOOSE.exec(raw);
  if (!m) return false;
  return DFY_CHECKED.test((LINE_RE.exec(raw) ?? [])[4] ?? '') || DFY_LOOSE_WORDS.test(m[2]) || DFY_LOOSE_WORDS.test(m[1] ?? '');
}
export const DFY_RE = /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) decided-for-you: (extra-round|merged-with-follow-up|blocked); (fail-safe|fail-open|-); follow-up ([A-Za-z0-9_-]+); (\S.*)$/;

// Reasons a line is not read, or read with a warning. Keys group the footer.
const NOT_READ = {
  format: 'not in the line format "<timestamp> <event> <ticket> <detail>"',
  timestamp: 'timestamp is not YYYY-MM-DDTHH:MMZ (UTC)',
  ticket: 'ticket field is not a ticket id or "-"',
  orphan: 'continuation line with no event line above it',
  noticket: 'ticket field names no ticket in the tracker',
};
const WARN = {
  unknown: 'event not in the run-log contract, kept as is',
  future: 'dated after now',
  order: 'earlier than the line above it',
};

/**
 * Parses run-log text. Returns { lines, events, problems }: `events` are the event lines it
 * could read ({ n, ts, event, ticket, detail, raw, cont }), `problems` every line it could
 * not read or read with a warning ({ n, key, raw }). Line numbers are file line numbers.
 */
export function parseRunLog(text, now = Date.now()) {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const events = [];
  const problems = [];
  let last = null;
  let prevTs = null;
  lines.forEach((rawLine, i) => {
    const raw = rawLine.replace(/\r$/, '');
    const n = i + 1;
    if (raw.trim() === '' || raw.startsWith('#')) return;
    if (raw.startsWith('  ')) {
      if (last) last.cont.push(raw.slice(2));
      else problems.push({ n, key: 'orphan', raw });
      return;
    }
    last = null;
    const m = LINE_RE.exec(raw);
    if (!m) return problems.push({ n, key: 'format', raw });
    const ts = parseTs(m[1]);
    if (ts === null) return problems.push({ n, key: 'timestamp', raw });
    if (m[3] !== '-' && !ID_RE.test(m[3])) return problems.push({ n, key: 'ticket', raw });
    const ev = { n, ts, event: m[2], ticket: m[3], detail: m[4] ?? '', raw, cont: [] };
    if (!EVENTS.includes(ev.event)) problems.push({ n, key: 'unknown', raw });
    if (ts > now) problems.push({ n, key: 'future', raw });
    else if (prevTs !== null && ts < prevTs) problems.push({ n, key: 'order', raw });
    prevTs = ts;
    events.push(ev);
    last = ev;
  });
  return { lines: lines.length, events, problems };
}

export function readRunLog(file, now) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: file, lines: 0, events: [], problems: [] };
    throw new Fail(`${file}: ${err.message}`);
  }
  return { file, ...parseRunLog(text, now) };
}

/** Drops events whose ticket field names no ticket (gather found it is not one); records why. */
export function markNotTickets(log, notTickets) {
  const keep = [];
  for (const e of log.events) {
    if (e.ticket !== '-' && notTickets.has(e.ticket)) log.problems.push({ n: e.n, key: 'noticket', raw: e.raw });
    else keep.push(e);
  }
  log.events = keep;
  log.problems.sort((a, b) => a.n - b.n);
  return log;
}

/** Line numbers as "12, 40, 41 (+3 more)". */
function lineList(ns) {
  const head = ns.slice(0, SHOW_LINES).join(', ');
  return ns.length > SHOW_LINES ? `${head} (+${ns.length - SHOW_LINES} more)` : head;
}

/** The run-log footer: how many lines were not read, grouped by reason; warnings after. */
export function runLogFooter(log, now) {
  if (log.missing) return [`Run log: none yet at ${log.missing}.`];
  const out = [];
  const byKey = (keys) => keys.map((k) => [k, log.problems.filter((p) => p.key === k).map((p) => p.n)]).filter(([, ns]) => ns.length);
  const notRead = byKey(Object.keys(NOT_READ));
  const warn = byKey(Object.keys(WARN));
  const count = new Set(log.problems.filter((p) => NOT_READ[p.key]).map((p) => p.n)).size;
  if (!notRead.length && !warn.length) return [];
  out.push(count ? `Run log: ${count} line${count === 1 ? '' : 's'} not read (not in the contract's format; nothing guessed):` : 'Run log:');
  for (const [k, ns] of notRead) out.push(`- ${NOT_READ[k]}: line${ns.length === 1 ? '' : 's'} ${lineList(ns)}`);
  for (const [k, ns] of warn) {
    const what = k === 'future' ? `${WARN[k]} (${clock(now, now)})` : WARN[k];
    if (k === 'unknown') {
      const names = [...new Set(log.problems.filter((p) => p.key === k).map((p) => p.raw.split(' ')[1]))];
      out.push(`- ${what} (${names.join(', ')}): line${ns.length === 1 ? '' : 's'} ${lineList(ns)}`);
    } else out.push(`- read, but ${what}: line${ns.length === 1 ? '' : 's'} ${lineList(ns)}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Decided for you (digest.md, run-log.md)

// The coordinator's other decisions taken alone (run-log.md, "Merges and handovers"), each
// with its own accepted grammar, matched against the whole line.
const TS = '([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z)';
export const MERGE_EVENT_RES = {
  revert: new RegExp(`^${TS} revert - (#[1-9][0-9]*|-) ([0-9a-f]{7,40}); tickets ([A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*); ([^;]+); (\\S.*)$`),
  'fix-forward': new RegExp(`^${TS} fix-forward - (#[1-9][0-9]*|-) ([0-9a-f]{7,40}); tickets ([A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*); fix (#[1-9][0-9]*|-); (\\S.*)$`),
  'written-off': new RegExp(`^${TS} written-off ([A-Za-z0-9_][A-Za-z0-9_-]*) (#[1-9][0-9]*|-); ([^;]+); (\\S.*)$`),
  handover: new RegExp(`^${TS} handover - from ([A-Za-z0-9_.-]+); to ([A-Za-z0-9_.-]+); (\\S.*)$`),
};
const SHAPES = {
  revert: '"revert - <pr> <sha>; tickets <ids>; <failing check>; <note>"',
  'fix-forward': '"fix-forward - <pr> <sha>; tickets <ids>; fix <pr>; <note>"',
  'written-off': '"written-off <id> <pr>; <gap>; <reason>"',
  handover: '"handover - from <who>; to <who>; <note>"',
};

/** The digest line for one of those events, or { rule } when the line is malformed. */
export function mergeEventLine(event, raw) {
  const m = MERGE_EVENT_RES[event].exec(raw);
  if (!m) return { rule: `${event} line does not match ${SHAPES[event]}` };
  if (event === 'revert') return { line: `- Reverted ${m[2]} (${m[3]}; ${m[4].split(',').join(', ')}) after ${m[5].trim()} failed. ${sentence(m[6])}` };
  if (event === 'fix-forward') return { line: `- Fixed forward after ${m[2]} (${m[3]}; ${m[4].split(',').join(', ')}) instead of reverting; fix ${m[5] === '-' ? 'PR not open yet' : m[5]}. ${sentence(m[6])}` };
  // The same words as a gap read from a PR body's "## Written off" section (digest.md).
  if (event === 'written-off') return { line: `- ${m[2]}: written off (fails safe): ${m[4].trim()}. ${sentence(m[5])}` };
  return { line: `- Coordination handed over from ${m[2]} to ${m[3]}. ${sentence(m[4])}` };
}

/** The first rule a checked line breaks, or null when it is accepted. */
export function dfyRule(raw) {
  const m = DFY_RE.exec(raw);
  if (!m) return 'does not match the decided-for-you pattern';
  const [, , ticket, outcome, why, follow] = m;
  if (ticket === '-') return 'the ticket is "-"; these decisions are always about one ticket';
  if (outcome === 'extra-round') {
    if (why !== '-') return `extra-round needs why "-", not "${why}"`;
    if (follow !== '-') return `extra-round needs follow-up "-", not "${follow}"`;
  } else if (outcome === 'merged-with-follow-up') {
    if (why !== 'fail-safe') return `merged-with-follow-up needs "fail-safe", not "${why}"`;
    if (follow === '-') return 'merged-with-follow-up needs a follow-up ticket id, not "-"';
  } else if (outcome === 'blocked' && why !== 'fail-open') return `blocked needs "fail-open", not "${why}"`;
  return null;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The digest's "Decided for you" lines for run-log text after line `after`. */
export function decidedForYou(text, after = 0) {
  const decisions = [];
  const malformed = [];
  text.split('\n').forEach((rawLine, i) => {
    const n = i + 1;
    const raw = rawLine.replace(/\r$/, '');
    if (n <= after) return;
    const event = (LINE_RE.exec(raw) ?? [])[2];
    if (Object.hasOwn(MERGE_EVENT_RES, event ?? '')) {
      const r = mergeEventLine(event, raw);
      if (r.rule) malformed.push(`- Malformed run-log line ${n}: ${r.rule}.`);
      else decisions.push(r.line);
      return;
    }
    if (!looksDecidedForYou(raw)) return;
    const rule = dfyRule(raw);
    if (rule) return malformed.push(`- Malformed run-log line ${n}: ${rule}.`);
    const [, , ticket, outcome, , follow, note] = DFY_RE.exec(raw);
    if (outcome === 'extra-round') decisions.push(`- ${ticket}: extra round granted. ${sentence(note)}`);
    else if (outcome === 'merged-with-follow-up') decisions.push(`- ${ticket}: merged with follow-up ${follow} (fails safe). ${sentence(note)}`);
    else decisions.push(`- ${ticket}: blocked (fails open), see Needs you. ${sentence(note)}${follow === '-' ? '' : ` Follow-up ${follow}.`}`);
  });
  const lines = [...decisions, ...malformed];
  return lines.length ? lines : ['Nothing.'];
}

// ---------------------------------------------------------------------------
// Settings (docs/contracts/config.md)

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function readYamlFile(file) {
  let data;
  try {
    data = parseYaml(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Fail(`${file}: ${err.message}`);
  }
  if (data === null) return {};
  if (!isObj(data)) throw new Fail(`${file}: must be a mapping`);
  return data;
}

function dig(obj, ...keys) {
  let v = obj;
  for (const k of keys) {
    if (!isObj(v) || !Object.hasOwn(v, k) || v[k] === null) return null;
    v = v[k];
  }
  return v;
}

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const isMapping = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Where everything is, for the project the current directory belongs to. */
export function where(cwd = process.cwd(), env = process.env) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
  if (!common) throw new Fail('status: no project here (not a git repository); run it from the project\'s repo');
  const main = path.dirname(common);
  const repoName = path.basename(main);
  const cfg = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const warnings = [];
  const repoFile = path.join(main, '.stax', 'config.yml');
  const homeFile = path.join(cfg, 'stax', 'projects', `${repoName}.yml`);
  const domainFile = path.join(cfg, 'stax', 'domain.yml');
  let settingsFile = null;
  if (fs.existsSync(repoFile)) {
    settingsFile = repoFile;
    if (fs.existsSync(homeFile)) warnings.push(`using ${repoFile}; ignoring ${homeFile}`);
  } else if (fs.existsSync(homeFile)) settingsFile = homeFile;
  const p = settingsFile ? readYamlFile(settingsFile) : {};
  const d = fs.existsSync(domainFile) ? readYamlFile(domainFile) : {};
  const str = (v, what) => {
    if (v !== null && typeof v !== 'string') throw new Fail(`${settingsFile}: ${what} must be a string`);
    return v;
  };
  const project = str(dig(p, 'project'), 'project') ?? repoName;
  if (!/^[A-Za-z0-9._-]+$/.test(project) || project === '.' || project === '..') throw new Fail(`project name "${shown(project)}" can't be used as a folder name`);
  const adapter = str(dig(p, 'tracker', 'adapter'), 'tracker.adapter') ?? dig(d, 'defaults', 'tracker') ?? 'plain-files';
  if (typeof adapter !== 'string' || !/^[A-Za-z0-9_-]+$/.test(adapter)) throw new Fail(`tracker adapter "${shown(adapter)}" is not an adapter name`);
  const builtIn = ['plain-files', 'github-issues'].includes(adapter);
  const adapterFile = builtIn ? path.join(PLUGIN_ROOT, 'adapters', adapter, 'ADAPTER.md') : path.join(cfg, 'stax', 'adapters', adapter, 'ADAPTER.md');
  let runFolder = str(dig(p, 'run_folder'), 'run_folder');
  if (runFolder !== null) {
    if (runFolder === '~' || runFolder.startsWith('~/')) runFolder = path.join(os.homedir(), runFolder.slice(1));
    if (!path.isAbsolute(runFolder)) throw new Fail(`${settingsFile}: run_folder must be an absolute path`);
  } else runFolder = path.join(cfg, 'stax', 'runs', project);
  const docsLocation = str(dig(p, 'docs', 'location'), 'docs.location') ?? dig(d, 'defaults', 'docs', 'location') ?? 'repo';
  const docsPath = str(dig(p, 'docs', 'path'), 'docs.path') ?? dig(d, 'defaults', 'docs', 'path') ?? 'docs';
  const digestsRel = str(dig(p, 'docs', 'digests'), 'docs.digests') ?? `${docsPath}/digests`;
  const num = (v, what) => {
    if (v !== null && typeof v !== 'number') throw new Fail(`${settingsFile}: ${what} must be a number or null`);
    return v;
  };
  // The accounts the runtime uses: the same layers as the runtime (runtime.md, "Settings"):
  // domain defaults, the project file, then the machine file, which is where accounts live.
  const machineFile = path.join(cfg, 'stax', 'machine.yml');
  const machine = fs.existsSync(machineFile) ? readYamlFile(machineFile) : null;
  const mp = machineProblems(machine);
  if (mp.length) throw new Fail(`${machineFile}: ${mp.join('; ')}`);
  const layered = mergeSettings(isMapping(dig(d, 'defaults')) ? dig(d, 'defaults') : {}, p ?? {});
  let section = Object.hasOwn(layered, 'runtime') ? layered.runtime : null;
  if (isMapping(machine?.runtime)) section = mergeSettings(isMapping(section) ? section : {}, machine.runtime);
  let rs;
  try {
    rs = runtimeSettings(section);
  } catch (err) {
    throw new Fail(`${settingsFile ?? domainFile}${machine?.runtime ? ` (with ${machineFile})` : ''}: runtime: ${err.message}`);
  }
  return {
    main,
    project,
    config_dir: cfg,
    settings_file: settingsFile,
    domain_file: fs.existsSync(domainFile) ? domainFile : null,
    adapter,
    adapter_file: adapterFile,
    adapter_found: fs.existsSync(adapterFile),
    tickets_folder: path.join(main, str(dig(p, 'tracker', 'tickets_folder'), 'tracker.tickets_folder') ?? 'work/tickets'),
    space: str(dig(p, 'tracker', 'space'), 'tracker.space'),
    github: dig(d, 'identity', 'github'),
    run_folder: runFolder,
    runtime: { accounts: rs.accounts.map((a) => a.name), reserved: rs.reserved },
    docs_location: docsLocation,
    digests: docsLocation === 'repo' ? path.join(main, digestsRel) : null,
    digests_setting: digestsRel,
    budgets: {
      per_ticket_usd: num(dig(p, 'budgets', 'per_ticket_usd'), 'budgets.per_ticket_usd'),
      per_ticket_tokens: num(dig(p, 'budgets', 'per_ticket_tokens'), 'budgets.per_ticket_tokens'),
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Tickets, through the adapter's `get` and `find ready` rows

/** Runs one adapter command; resolves to { status, stdout, stderr }. */
function runShell(cmd) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => resolve({ status: 127, stdout, stderr: err.message }));
    child.on('close', (status) => resolve({ status, stdout, stderr: stderr.trim() }));
  });
}

/** Runs commands at most `limit` at a time; results in the order given. */
async function runAll(cmds, run, limit = 8) {
  const out = new Array(cmds.length);
  let next = 0;
  const worker = async () => {
    while (next < cmds.length) {
      const i = next++;
      out[i] = await run(cmds[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, cmds.length) }, worker));
  return out;
}

/** One ticket record in the field names of tickets.md, from either adapter's `get --json`. */
export function normalizeTicket(json) {
  const f = isObj(json.frontmatter) ? json.frontmatter : json;
  const ms = Array.isArray(json.milestones) ? json.milestones : [];
  const id = String(f.id);
  return {
    id,
    title: String(f.title ?? ''),
    state: f.state,
    wave: f.wave,
    parent: f.parent == null ? null : String(f.parent),
    owns: Array.isArray(f.owns) ? f.owns : [],
    blocked_by: Array.isArray(f.blocked_by) ? f.blocked_by.map(String) : [],
    size: f.size ?? null,
    taste: f.taste === true,
    surface: f.surface ?? null,
    claimed_by: f.claimed_by ?? null,
    claimed_at: f.claimed_at ?? null,
    heartbeat_at: f.heartbeat_at ?? null,
    lease_until: f.lease_until ?? null,
    blocked_reason: f.blocked_reason ?? null,
    pr: f.pr ?? null,
    body: typeof json.body === 'string' ? json.body : '',
    milestones: ms.map((m) => (typeof m === 'string' ? { line: m, summary: [] } : { line: String(m.line ?? ''), summary: m.summary ?? [] })),
  };
}

// ---------------------------------------------------------------------------
// The ticket tree. The rules and messages are scripts/lib/tree.mjs, shared with /ax:ship's
// gate (its header has the "## Children" grammar, the heading allow-list, the range rules,
// the whole-tree walk and the line-ending rule), so that status and ship never disagree.
// Status reports every problem under Needs you instead of blocking, and also looks up the
// ids under a Children-like heading other than the one exact section, so a child named only
// there is shown.

/**
 * A ticket body's "## Children": { has, ids, errors } where errors are the heading problems
 * then the grammar errors, each worded as /ax:ship words them after the ticket id. Ids under
 * other Children-like headings are included (each such heading is already an error).
 * `bodyLine` is the file line of the body's first line (1 when only the body is known).
 */
export function parseChildren(body, bodyLine = 1, id = null) {
  const p = parseBody(body, bodyLine, id);
  return {
    has: p.childrenText !== null,
    ids: [...new Set([...p.ids, ...p.extraIds])],
    errors: [...p.headingProblems, ...[...p.errors, ...p.extraErrors].map((e) => `## Children, ${e}`)],
  };
}

/** Milestone lines of a ticket body, as tickets-plain.mjs `get` returns them. */
function milestonesOf(body) {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''));
  let start = -1;
  let fence = null;
  lines.forEach((l, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
    } else if (fence === null && /^## +Milestone log *$/.test(l)) start = i;
  });
  const out = [];
  if (start < 0) return out;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('- ')) out.push({ line: line.slice(2), summary: [] });
    else if (line.startsWith('  ') && out.length) out[out.length - 1].summary.push(line.slice(2));
  }
  return out;
}

/**
 * Reads every entry of a plain-files tickets folder, read-only, with the shared reader.
 * Returns { tickets: Map, unreadable: [{ where, reason }], blockers: [text] }.
 */
export function readFolder(dir) {
  let r;
  try {
    r = readTicketsFolder(dir);
  } catch (e) {
    if (e instanceof TreeInputError) throw new Fail(`status: ${e.message}`);
    throw e;
  }
  const tickets = new Map();
  for (const f of r.files) {
    const t = normalizeTicket({ frontmatter: f.data, body: f.body, milestones: milestonesOf(f.body) });
    t.bodyLine = f.bodyLine;
    tickets.set(t.id, t);
  }
  return { tickets, unreadable: r.unreadable, blockers: r.blockers };
}

/**
 * The tree over every ticket read. Returns { edges, missing, problems }: `missing` are
 * [{ parent, id }] for ids a "## Children" lists with no readable ticket; `problems` are
 * { ids, text } with the ids each concerns ([] for an unreadable folder entry, which may
 * belong anywhere), worded as /ax:ship words them.
 */
export function buildTree(tickets, unreadable = [], blockers = []) {
  const problems = [
    ...blockers.map((text) => ({ ids: [], text })),
    ...unreadable.map((u) => ({ ids: [], text: `unreadable ticket ${u.where}: ${u.reason}` })),
  ];
  const list = [...tickets.values()].sort((a, b) => naturalCompare(a.id, b.id));
  for (const t of list) t.parsed = t.parsed ?? parseBody(t.body, t.bodyLine ?? 1, t.id);
  const w = walkTree(list, { extra: true });
  problems.push(...w.ticketProblems);
  const missing = [];
  for (const [p, set] of [...w.edges].sort((a, b) => naturalCompare(a[0], b[0]))) {
    for (const c of [...set].sort(naturalCompare)) {
      if (!tickets.has(c)) missing.push({ parent: p, id: c });
      else if (tickets.get(c).parent !== null && tickets.get(c).parent !== p && (w.listedBy.get(c) ?? []).includes(p)) {
        problems.push({ ids: [p, c], text: `${label(tickets.get(c))}: named in ${p}'s Children, but its parent field is ${tickets.get(c).parent}.`, own: true });
      }
    }
  }
  problems.push(...w.rootProblems);
  if (w.cycle) problems.push({ ids: w.cycle, text: `cycle in the ticket tree: ${w.cycle.join(' -> ')}` });
  return { edges: w.edges, missing, problems };
}

/** Every id below `id` at any depth, each once (a cycle ends the walk). */
export const descendants = descendantsOf;

/** Needs-you lines for the tree problems and missing children that concern `ids` (all when null). */
function treeLines(tree, ids = null, includeGlobal = true) {
  const hit = (p) => ids === null || (includeGlobal && p.ids.length === 0) || p.ids.some((x) => ids.has(x));
  const out = tree.problems.filter(hit).map((p) => `- ${p.text}`);
  for (const m of tree.missing) if (ids === null || ids.has(m.parent)) out.push(`- ${m.id} (listed in ${m.parent}'s ## Children, no readable ticket)`);
  return out;
}

/**
 * For trackers other than plain files (no list verb): reads every ticket it can reach with
 * `get` from `find ready`, the run log's ticket fields, then each ticket's parent, blockers
 * and "## Children", until nothing new turns up, each id once.
 * Returns { tickets: Map, ready: [ids], notTickets: Set, errors }.
 */
export async function gather({ getCmd, findReadyCmd, logIds = [], extraIds = [], run = runShell }) {
  if (typeof getCmd !== 'string' || !getCmd.includes('{id}')) throw new Fail('status: --get must be the adapter\'s get command with {id} where the ticket id goes', 2);
  const ready = await findReady(findReadyCmd, run);
  const tickets = new Map();
  const notTickets = new Set();
  const errors = [];
  const soft = new Set(); // run-log ticket fields: "not found" means not a ticket, not an error
  const seen = new Set(); // every id ever queued, so each is fetched once
  const queue = [];
  const notFound = (id, message = 'no such ticket') => ({ id, message, notFound: true });
  const add = (id, isSoft) => {
    if (!isSoft) {
      soft.delete(id);
      if (notTickets.has(id)) {
        notTickets.delete(id);
        errors.push(notFound(id));
      }
      if (!ARG_ID_RE.test(id) && !errors.some((e) => e.id === id)) errors.push(notFound(id, 'not a ticket id this command can read'));
    }
    if (seen.has(id)) return;
    seen.add(id);
    if (!ARG_ID_RE.test(id)) return;
    if (isSoft) soft.add(id);
    queue.push(id);
  };
  extraIds.forEach((id) => add(id, false));
  ready.forEach((id) => add(id, false));
  logIds.forEach((id) => add(id, true));
  while (queue.length) {
    const batch = queue.splice(0, queue.length);
    const results = await runAll(batch.map((id) => getCmd.split('{id}').join(id)), run);
    batch.forEach((id, i) => took(id, results[i]));
  }
  function took(id, r) {
    if (r.status !== 0) {
      const nf = /not found|could not resolve/i.test(r.stderr);
      if (soft.has(id) && nf) notTickets.add(id);
      else if (nf) errors.push(notFound(id, r.stderr.split('\n')[0]));
      else errors.push({ id, message: r.stderr.split('\n')[0] || `exit ${r.status}` });
      return;
    }
    let t;
    try {
      t = normalizeTicket(JSON.parse(r.stdout));
    } catch {
      errors.push({ id, message: 'get did not print a ticket as JSON; add --json to its command' });
      return;
    }
    // Line endings other than LF or CRLF: unreadable, as /ax:ship reads the same text.
    const eol = otherEol(t.body);
    if (eol) {
      errors.push({ id, message: eol, eol: true });
      return;
    }
    tickets.set(id, t);
    if (t.parent) add(t.parent, false);
    t.blocked_by.forEach((b) => add(b, false));
    t.parsed = parseBody(t.body, 1, t.id);
    [...t.parsed.ids, ...t.parsed.extraIds].forEach((c) => add(c, false));
  }
  return { tickets, ready, notTickets, errors };
}

/** The ids `find ready` prints, through the adapter's command. */
async function findReady(cmd, run) {
  if (typeof cmd !== 'string' || cmd === '') throw new Fail('status: --find-ready must be the adapter\'s find ready command', 2);
  const fr = await run(cmd);
  if (fr.status !== 0) throw new Fail(`status: find ready failed: ${fr.stderr || `exit ${fr.status}`}`);
  let frJson;
  try {
    frJson = JSON.parse(fr.stdout);
  } catch {
    throw new Fail('status: find ready did not print JSON; add --json to its command');
  }
  const readyList = Array.isArray(frJson) ? frJson : frJson.ready;
  if (!Array.isArray(readyList)) throw new Fail('status: find ready printed JSON without a ready list');
  return readyList.map((t) => String(t.id));
}

// ---------------------------------------------------------------------------
// Facts about tickets

const isParent = (t) => t.parent === null;

/**
 * For in-progress work: running, claimed but not running, or in progress with no claim.
 * Running comes only from a heartbeat (decision 2026-11-11): at most 10 minutes old and at
 * most FUTURE_SKEW_MS ahead. Any claimed ticket counts, with or without a parent field; only
 * an unclaimed parent in progress (its children carry the work) is not work itself.
 */
export function liveness(t, now) {
  if (t.state !== 'in progress' || (isParent(t) && !t.claimed_by)) return null;
  if (!t.claimed_by) return { kind: 'no-claim' };
  const hb = parseTs(t.heartbeat_at);
  if (hb === null) return { kind: 'not-running', why: `no readable heartbeat (${t.heartbeat_at == null ? 'missing' : `"${shown(t.heartbeat_at)}"`})` };
  const age = now - hb;
  if (-age > FUTURE_SKEW_MS) return { kind: 'not-running', age, why: `heartbeat in the future (${clock(hb, now)}), so not a real one` };
  if (age > NOT_RUNNING_MS) return { kind: 'not-running', age, why: `no heartbeat for ${ago(age)}` };
  return { kind: 'running', age };
}

/** Open verifier for a ticket: its last `verifying` event with nothing after it that ends it. */
export function openVerifier(id, events) {
  let open = null;
  for (const e of events) {
    if (e.ticket !== id) continue;
    if (e.event === 'verifying') open = e;
    else if (['verified', 'failed', 'merged', 'blocked', 'paused', 'stopped', 'dropped', 'started'].includes(e.event)) open = null;
  }
  return open;
}

/** The last evidence bundle pointer in the ticket's milestones (evidence/<id>/<40-hex>/). */
export function evidenceOf(t) {
  const re = new RegExp(`evidence/${t.id.replace(/[-]/g, '\\-')}/[0-9a-f]{40}/`, 'g');
  let found = null;
  for (const m of t.milestones) for (const hit of [m.line, ...m.summary].join('\n').match(re) ?? []) found = { pointer: hit, line: m.line };
  return found;
}

function proposedSince(t) {
  const m = t.milestones.find((x) => /^\S+ proposed\b/.test(x.line));
  return m ? m.line.split(' ')[0] : null;
}

/** Blockers not merged yet, grouped by state: "T31, T34 (in progress); T30 (approved)", or "". */
export function waitsFor(t, tickets) {
  const groups = new Map();
  for (const b of t.blocked_by) {
    const st = tickets.get(b)?.state ?? 'not found';
    if (st === 'merged' || st === 'taste pending') continue;
    groups.set(st, [...(groups.get(st) ?? []), b]);
  }
  return [...groups].map(([st, ids]) => `${ids.join(', ')} (${st})`).join('; ');
}

function label(t) {
  return `${t.id} ${t.title}`;
}

/**
 * The text for a ticket's stored state, as the "where" of its row when no runtime job says
 * more: running only from a heartbeat, a verifier from the run log, readiness from find ready.
 */
function ticketWhere(t, ctx) {
  const { events, now, ready, tickets } = ctx;
  const live = liveness(t, now);
  if (live?.kind === 'running') return `running (${t.claimed_by}), heartbeat ${since(now - live.age, now)}`;
  if (live?.kind === 'not-running') return `claimed, not running: ${live.why} (${t.claimed_by})`;
  if (live?.kind === 'no-claim') return 'in progress with no claim, so nobody is on it';
  if (t.state === 'verifying') {
    const v = openVerifier(t.id, events);
    return v ? `verifying, verifier launched ${since(v.ts, now)} (run log line ${v.n})` : 'verifying; no open verifier launch in the run log';
  }
  if (t.state === 'paused') return `paused (${t.claimed_by ?? 'no claim'})`;
  if (t.state === 'proposed') return 'proposed, not approved yet';
  if (t.state === 'approved') {
    if ((ready ?? []).includes(t.id)) return 'ready';
    const open = waitsFor(t, tickets);
    return `waits for ${open || 'a blocker on the same surface to clear taste'}`;
  }
  return t.state;
}

/** The owner's word, marks and where for a ticket, from its jobs (when read) and the ticket. */
function statusOf(t, ctx) {
  if (!ctx.st) ctx.st = new Map();
  if (!ctx.st.has(t.id)) {
    ctx.st.set(t.id, ownerStatus(t, ctx.rt ? jobsOf(ctx.rt.jobs, t.id) : [], { now: ctx.now, live: liveness(t, ctx.now), ticketWhere: ticketWhere(t, ctx), verifierOpen: openVerifier(t.id, ctx.events) !== null }));
  }
  return ctx.st.get(t.id);
}

const row = (t, ctx) => rowLine(t, statusOf(t, ctx));
const ACTIVE_WORDS = ['In progress', 'In review', 'Built'];

/** One section per active word, rows in wave and id order; empty words print nothing. */
function wordSections(list, ctx, out) {
  for (const w of ACTIVE_WORDS) {
    const rows = list.filter((t) => t.state !== 'dropped' && statusOf(t, ctx).word === w);
    section(`${w} (${rows.length})`, rows.map((t) => row(t, ctx)), out);
  }
}

/** Done rows merged in the last 30 minutes; older ones drop to the "Done (n)" summary. */
function freshDone(list, ctx, out) {
  const rows = list.filter((t) => statusOf(t, ctx).word === 'Done' && showDoneRow(t, ctx.events, ctx.now));
  section('Done in the last 30 min', rows.map((t) => row(t, ctx)), out);
}

/** The Needs-you line for in-progress work that is not running (no heartbeat, or no claim). */
function livenessLines(t, now, ctx = null) {
  // A live runtime job is the work itself: its process is checked, so a missing heartbeat is no alarm.
  if (ctx?.rt && hasLiveJob(ctx.rt.jobs, t.id)) return [];
  const live = liveness(t, now);
  if (live?.kind === 'not-running') return [`- ${label(t)}: claimed, not running. ${cap(live.why)} from ${t.claimed_by}; restart or release it.`];
  if (live?.kind === 'no-claim') return [`- ${label(t)}: in progress with no claim, so nobody is on it; claim it for a worker or move it back.`];
  return [];
}

/** Items that need the owner, over a set of tickets and the run log. */
function needsYou(list, all, events, errors, now, ctx = null) {
  const out = list.flatMap((t) => livenessLines(t, now, ctx));
  for (const t of list.filter((x) => x.state === 'blocked')) out.push(`- ${label(t)}: blocked. ${sentence(t.blocked_reason ?? 'No reason given')}`);
  for (const t of list.filter((x) => x.state === 'proposed')) {
    const day = proposedSince(t);
    const kids = [...all.values()].filter((c) => c.parent === t.id).length;
    const what = isParent(t) ? `Shape plan waiting for approval (${kids} ticket${kids === 1 ? '' : 's'})` : 'proposed, waiting for approval';
    out.push(`- ${label(t)}: ${what}${day ? `, since ${day}` : ''}.`);
  }
  // Run-log asks: needs-decision with no later decision for the same ticket field.
  events.forEach((e, i) => {
    if (e.event !== 'needs-decision') return;
    if (events.slice(i + 1).some((x) => x.event === 'decision' && x.ticket === e.ticket)) return;
    out.push(`- ${e.ticket === '-' ? 'Question' : e.ticket}: ${sentence(e.detail)} (run log line ${e.n})`);
  });
  const lastBroken = events.filter((e) => e.event === 'dev-broken').at(-1);
  if (lastBroken && !events.some((e) => e.event === 'dev-fixed' && e.n > lastBroken.n)) out.push(`- dev is broken: ${sentence(lastBroken.detail)} (run log line ${lastBroken.n})`);
  const lastStart = events.filter((e) => e.event === 'run-start' || e.event === 'resumed').at(-1)?.n ?? 0;
  for (const e of events.filter((x) => x.event === 'budget-hit' && x.n > lastStart)) out.push(`- ${e.ticket === '-' ? 'Run' : e.ticket} budget hit: ${sentence(e.detail)}`);
  for (const err of errors) {
    if (err.notFound) out.push(`- ${err.id}: no such ticket.`);
    else out.push(`- ${err.id}: unreadable, get failed: ${err.message}`);
  }
  return out;
}

function counts(list, ctx) {
  const c = { done: 0, taste: 0, 'In progress': 0, 'In review': 0, Built: 0, 'Not started': 0, blocked: 0, dropped: 0 };
  for (const t of list) {
    if (t.state === 'dropped') { c.dropped++; continue; }
    const w = statusOf(t, ctx).word;
    if (w === 'Done') {
      c.done++;
      if (t.state === 'taste pending') c.taste++;
    } else c[w]++;
    if (t.state === 'blocked') c.blocked++;
  }
  c.total = list.length - c.dropped;
  c.flight = c['In progress'] + c['In review'] + c.Built;
  return c;
}

function countLine(c) {
  const parts = [`${c.done} of ${c.total} done${c.taste ? ` (${c.taste} taste pending)` : ''}`,
    `${c['In progress']} in progress`, `${c['In review']} in review`, `${c.Built} built`, `${c['Not started']} not started`];
  if (c.blocked) parts.push(`${c.blocked} blocked`);
  if (c.unreadable) parts.push(`${c.unreadable} unreadable`);
  return parts.join(', ');
}

/** Ids wrapped to lines of at most ~92 characters. */
function wrapIds(prefix, ids) {
  const out = [];
  let line = prefix;
  for (const id of ids) {
    if (line.length + id.length + 1 > 92 && line !== prefix) {
      out.push(line);
      line = ' '.repeat(2);
    }
    line += (line.endsWith(' ') ? '' : ' ') + id;
  }
  out.push(line);
  return out;
}

const byOrder = (a, b) => (a.wave ?? 0) - (b.wave ?? 0) || naturalCompare(a.id, b.id);

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

// ---------------------------------------------------------------------------
// Views

function section(title, lines, out) {
  if (!lines.length) return;
  out.push('', title, ...lines);
}

export const SHORT_NOTE = 'Counts may be short: with no list verb, a ticket that no Children list, blocker, run-log line or find ready names is not seen.';

/** The descendant tickets of `id` at any depth, and how many listed descendants have no readable ticket. */
function subtree(id, ctx) {
  const ids = descendants(id, ctx.tree.edges);
  return {
    scope: new Set([id, ...ids]),
    list: ids.filter((x) => ctx.tickets.has(x)).map((x) => ctx.tickets.get(x)),
    missing: ids.filter((x) => !ctx.tickets.has(x)).length,
  };
}

/** Counts for a root's subtree; a listed child with no readable ticket counts as unreadable, never done. */
function subtreeCounts(id, ctx) {
  const s = subtree(id, ctx);
  const c = counts(s.list, ctx);
  c.unreadable = s.missing;
  c.total += s.missing;
  return c;
}

/**
 * A roll-up of `list`. `scope` (a Set of ids, or null for a wave) selects the tree problems
 * shown under Needs you: every problem of a ticket in it, every missing child it lists, and
 * every unreadable folder entry. `missing` is how many listed children have no ticket.
 */
function rollup(heading, list, ctx, scope = null, missing = 0, self = null) {
  const { tickets, ready, events, errors, now, tree } = ctx;
  list = [...list].sort(byOrder);
  const ids = scope ?? new Set(list.map((t) => t.id));
  const unreadable = errors.filter((e) => ids.has(e.id) || list.some((t) => t.blocked_by.includes(e.id)));
  const c = counts(list, ctx);
  c.unreadable = missing;
  c.total += missing;
  const out = [`${heading}: ${countLine(c)}.`];
  // The rolled-up ticket itself, when it is claimed work (a claimed parent): running only from its heartbeat.
  const own = self && liveness(self, now) ? [self] : [];
  const needs = [...own.flatMap((t) => livenessLines(t, now, ctx)), ...needsYou(list, tickets, events, unreadable, now, ctx), ...treeLines(tree, ids)];
  if (needs.length) section('Needs you', needs, out);
  else out.push('', 'Needs you: nothing.');
  wordSections([...own, ...list], ctx, out);
  section('Taste to try', list.filter((t) => t.state === 'taste pending').map((t) => `- ${label(t)}`), out);
  const left = list.filter((t) => t.state !== 'dropped' && statusOf(t, ctx).word === 'Not started');
  const readyFirst = [...left.filter((t) => ready.includes(t.id)).sort((x, y) => ready.indexOf(x.id) - ready.indexOf(y.id)), ...left.filter((t) => !ready.includes(t.id))];
  section(`Not started (${left.length})`, readyFirst.map((t) => row(t, ctx)), out);
  freshDone(list, ctx, out);
  const done = list.filter((t) => ['merged', 'taste pending'].includes(t.state)).map((t) => t.id);
  if (done.length) out.push('', ...wrapIds(`Done (${done.length}):`, done));
  const dropped = list.filter((t) => t.state === 'dropped').map((t) => t.id);
  if (dropped.length) out.push(`Dropped (${dropped.length}): ${dropped.join(', ')}`);
  // Pace: first `started` to first `merged` in the run log, per merged ticket of this set.
  const spans = [];
  for (const t of list) {
    const s = events.find((e) => e.ticket === t.id && e.event === 'started');
    const m = events.find((e) => e.ticket === t.id && e.event === 'merged');
    if (s && m && m.ts >= s.ts) spans.push(m.ts - s.ts);
  }
  if (left.length || c.flight) {
    const sizes = ['S', 'M', 'L'].map((s) => [s, left.filter((t) => t.size === s).length]).filter(([, k]) => k).map(([s, k]) => `${k} ${s}`);
    const m = median(spans);
    out.push(`Pace: ${left.length} not started${sizes.length ? ` (${sizes.join(', ')})` : ''}, ${c.flight} in progress, in review or built${m === null ? '; no merged ticket with a start in the run log yet' : `; a ticket took a median ${ago(m)} from start to merge (${spans.length} merged)`}.`);
  }
  if (ctx.gathered) out.push(SHORT_NOTE);
  return out;
}

function viewOverview(ctx) {
  const { tickets, ready, events, errors, now, log, tree } = ctx;
  const all = [...tickets.values()];
  const children = all.filter((t) => !isParent(t));
  const parents = all.filter((t) => isParent(t) && ['approved', 'in progress'].includes(t.state)).sort(byOrder);
  const out = [`Status at ${clock(now, now)}`];
  for (const p of parents) out.push(`${label(p)}: ${countLine(subtreeCounts(p.id, ctx))}.`);
  if (!parents.length && children.length) out.push(`${countLine(counts(children, ctx))}.`);
  const needs = [...needsYou(all, tickets, events, errors, now, ctx), ...treeLines(tree)];
  // Work comes from every ticket and every runtime job, so a new kind of work cannot fall off.
  const work = all.filter((t) => !isParent(t) || liveness(t, now)).sort(byOrder);
  if (ctx.rt) {
    if (ctx.rt.paused) out.push('Launches are paused; running jobs go on to their end. /ax:resume allows new ones.');
    const busy = work.some((t) => ['In progress', 'In review'].includes(statusOf(t, ctx).word));
    if (runtimeIdle(ctx.rt.jobs) && !busy) out.push(`Idle: nothing is queued or running.${needs.length ? ' What would unblock work is under Needs you.' : ''}`);
  }
  out.push('', needs.length ? 'Needs you' : 'Needs you: nothing.', ...needs);
  wordSections(work, ctx, out);
  section('Taste to try', children.filter((t) => t.state === 'taste pending').sort(byOrder).map((t) => `- ${label(t)}`), out);
  if (ready.length) {
    const first = ready.slice(0, 5).map((id) => tickets.get(id)).filter(Boolean).map((t) => `- ${label(t)}`);
    const more = parents.length === 1 ? `/ax:status ${parents[0].id}` : '/ax:status <parent id>';
    section(`Next up (${ready.length} ready)`, ready.length > 6 ? [...first, `- ... ${ready.length - 5} more: ${more}`] : ready.map((id) => tickets.get(id)).filter(Boolean).map((t) => `- ${label(t)}`), out);
  }
  freshDone(children.sort(byOrder), ctx, out);
  if (ctx.rt) {
    const other = otherJobs(ctx.rt.jobs, new Set(tickets.keys()), now);
    section(`Other jobs (${other.length})`, other.map((j) => `- ${sentence(cap(jobPhrase(j, now)))}${j.tickets.length ? ` Names ${j.tickets.join(', ')}, not in the tickets read.` : ''}`), out);
  }
  if (ctx.gathered) out.push('', SHORT_NOTE);
  const footer = runLogFooter(log, now);
  if (footer.length) out.push('', ...footer);
  return out;
}

function viewTicket(t, ctx) {
  const { tickets, events, now } = ctx;
  const live = liveness(t, now);
  const out = [row(t, ctx).slice(2), `Stored state: ${t.state}.`];
  const jobAlive = ctx.rt && hasLiveJob(ctx.rt.jobs, t.id);
  if (live?.kind === 'not-running' && !jobAlive) out.push(`Needs you: ${live.why} from ${t.claimed_by}; restart or release it.`);
  if (live?.kind === 'no-claim' && !jobAlive) out.push('Needs you: nobody holds it; claim it for a worker or move it back.');
  if (t.state === 'blocked') out.push(`Needs you: ${sentence(t.blocked_reason ?? 'no reason given')}`);
  if (t.state === 'taste pending') out.push('Needs you: taste to try; its code is on the integration branch.');
  if (t.state === 'proposed') out.push('Needs you: waiting for approval.');
  for (const l of treeLines(ctx.tree, new Set([t.id]), false)) out.push(`Needs you: ${l.slice(2)}`);
  out.push('');
  if (t.claimed_by) {
    const hb = parseTs(t.heartbeat_at);
    const ca = parseTs(t.claimed_at);
    out.push(`Worker: ${t.claimed_by}, claimed ${ca === null ? t.claimed_at : clock(ca, now)}, last heartbeat ${hb === null ? t.heartbeat_at : since(hb, now)}, lease until ${parseTs(t.lease_until) === null ? t.lease_until : clock(parseTs(t.lease_until), now)}.`);
  }
  const v = t.state === 'verifying' ? openVerifier(t.id, events) : null;
  if (t.state === 'verifying') out.push(v ? `Verifier: launched ${since(v.ts, now)} (run log line ${v.n}).` : 'Verifier: no open verifier launch in the run log.');
  out.push(`${t.parent ? `Parent ${t.parent}, wave ${t.wave}` : `Wave ${t.wave}`}. Size ${t.size ?? '?'}, taste: ${t.taste ? 'yes' : 'no'}${t.surface ? `, surface: ${t.surface}` : ''}.`);
  if (t.blocked_by.length) {
    const open = waitsFor(t, tickets);
    out.push(open ? `Waits for ${open}.` : `Blocked by ${t.blocked_by.length} ticket${t.blocked_by.length === 1 ? '' : 's'}, all merged.`);
  }
  if (t.pr) out.push(`PR: ${t.pr}`);
  const ev = evidenceOf(t);
  out.push(ev ? `Evidence: ${ev.pointer} (in the run folder)` : 'Evidence: none yet.');
  const ms = t.milestones.slice(-5);
  out.push('', `Last milestones (${ms.length} of ${t.milestones.length})`, ...ms.map((m) => `- ${m.line}`));
  const mine = events.filter((e) => e.ticket === t.id).slice(-5);
  if (mine.length) out.push('', `Run log (last ${mine.length})`, ...mine.map((e) => `- ${clock(e.ts, now)} ${e.event}${e.detail ? ` ${e.detail}` : ''}`));
  if (ctx.rt) {
    const js = jobsOf(ctx.rt.jobs, t.id);
    out.push('', `Runtime jobs (${js.length})`, ...(js.length ? js.map((j) => `- ${sentence(cap(jobPhrase(j, now)))}`) : ['- None.']));
  }
  return out;
}

export function readBudget(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Fail(`${file}: ${err.message}`);
  }
  const per = new Map();
  text.split('\n').forEach((line, i) => {
    if (line === '' && i === text.split('\n').length - 1) return;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      throw new Fail(`${file}: line ${i + 1} is not JSON; fix or remove that line`);
    }
    if (!isObj(r) || typeof r.ticket !== 'string' || !Number.isSafeInteger(r.tokens) || r.tokens < 0 || !(r.cost_usd === null || typeof r.cost_usd === 'number')) {
      throw new Fail(`${file}: line ${i + 1} is not a budget record (ticket, tokens, cost_usd)`);
    }
    const s = per.get(r.ticket) ?? { tokens: 0, usd: 0, unknown: false };
    s.tokens += r.tokens;
    if (r.cost_usd === null) s.unknown = true;
    else s.usd += r.cost_usd;
    per.set(r.ticket, s);
  });
  return per;
}

function fmtTokens(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

function viewAgents(ctx) {
  const { tickets, events, now, budget, caps } = ctx;
  const children = [...tickets.values()].filter((t) => !isParent(t)).sort(byOrder);
  const workers = [...tickets.values()].filter((t) => liveness(t, now) !== null).sort(byOrder);
  const verifiers = children.filter((t) => t.state === 'verifying');
  // With the runtime read, "running" is its live jobs (process check plus grade, the same
  // count as the Runtime section below), and a ticket a live job works on is never flagged.
  const liveJob = (t) => Boolean(ctx.rt) && hasLiveJob(ctx.rt.jobs, t.id);
  const k = (kind) => workers.filter((t) => liveness(t, now).kind === kind && !(kind !== 'running' && liveJob(t))).length;
  const liveRt = ctx.rt ? ctx.rt.jobs.filter((j) => j.state === 'running' && LIVE_GRADES.has(j.grade)) : null;
  const nWorkers = liveRt ? liveRt.filter((j) => j.kind !== 'review').length : k('running');
  const head = [`${nWorkers} worker${nWorkers === 1 ? '' : 's'} running`];
  if (liveRt) {
    const nReviews = liveRt.length - nWorkers;
    head.push(`${nReviews} review${nReviews === 1 ? '' : 's'} running`);
  }
  if (k('not-running')) head.push(`${k('not-running')} claimed, not running`);
  if (k('no-claim')) head.push(`${k('no-claim')} in progress with no claim`);
  head.push(`${verifiers.length} ticket${verifiers.length === 1 ? '' : 's'} verifying`);
  const out = [`Agents at ${clock(now, now)}: ${head.join(', ')}.`];
  if (ctx.rt) out.push(...runtimeSections(ctx.rt, { now, accounts: ctx.runtimeCfg?.accounts ?? [], reserved: ctx.runtimeCfg?.reserved ?? [], sample: ctx.sample }), '', 'From ticket heartbeats');
  const spend = (id) => {
    if (!budget) return '';
    const s = budget.get(id);
    if (!s) return ', no budget records';
    const usd = s.unknown ? `at least $${s.usd.toFixed(2)}` : `$${s.usd.toFixed(2)}`;
    const cap = caps.per_ticket_usd !== null ? ` of $${caps.per_ticket_usd}` : caps.per_ticket_tokens !== null ? ` (cap ${fmtTokens(caps.per_ticket_tokens)} tokens)` : '';
    return `, ${fmtTokens(s.tokens)} tokens, ${usd}${cap}`;
  };
  const wl = workers.map((t) => {
    const live = liveness(t, now);
    const ca = parseTs(t.claimed_at);
    const onIt = ca === null || ca > now ? '' : `, on it ${ago(now - ca)}`;
    if (live.kind === 'running') return `- ${label(t)}: running (${t.claimed_by})${onIt}, heartbeat ${since(now - live.age, now)}${spend(t.id)}.`;
    if (live.kind === 'not-running') return `- ${label(t)}: claimed, not running. ${cap(live.why)} (${t.claimed_by})${spend(t.id)}.`;
    return `- ${label(t)}: in progress with no claim, not running${spend(t.id)}.`;
  });
  section('Workers', wl.length ? wl : ['- None.'], out);
  const vl = verifiers.map((t) => {
    const v = openVerifier(t.id, events);
    return v ? `- ${label(t)}: verifier launched ${since(v.ts, now)}${spend(t.id)}.`
      : `- ${label(t)}: verifying; no open verifier launch in the run log, so none may be running${spend(t.id)}.`;
  });
  section('Verifiers', vl.length ? vl : ['- None.'], out);
  if (!budget) out.push('', 'Budget: no budget.jsonl in the run folder yet.');
  out.push('', 'Running means a heartbeat in the last 10 minutes. Verifiers send none; their time comes from the run log.');
  return out;
}

/** Digest files in a folder, newest first: YYYY-MM-DD.md, then -2, -3 for later ones that day. */
export function digestFiles(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Fail(`${dir}: ${err.message}`);
  }
  return names
    .map((n) => /^([0-9]{4}-[0-9]{2}-[0-9]{2})(?:-([2-9]|[1-9][0-9]+))?\.md$/.exec(n))
    .filter(Boolean)
    .map((m) => ({ name: m[0], date: m[1], k: m[2] ? Number(m[2]) : 1 }))
    .sort((a, b) => (a.date === b.date ? b.k - a.k : a.date < b.date ? 1 : -1));
}

function viewDigest(ctx) {
  const { digests, digestsSetting, log, logText, now } = ctx;
  const out = [];
  if (digests === null) {
    throw new Fail(`status: digests live in the docs location "${ctx.docsLocation}", which this command cannot read yet; open ${digestsSetting} there`);
  }
  const files = digestFiles(digests);
  const shownDir = ctx.main && !path.relative(ctx.main, digests).startsWith('..') ? path.relative(ctx.main, digests) : digests;
  if (files.length) {
    const f = path.join(digests, files[0].name);
    out.push(`Newest digest: ${path.join(shownDir, files[0].name)}`, '', fs.readFileSync(f, 'utf8').replace(/\n+$/, ''), '');
  }
  if (log.missing) {
    out.push(files.length ? 'No run log yet, so nothing has happened since.' : `No digest written yet in ${shownDir}/, and no run log yet.`);
    return out;
  }
  const lastDigest = log.events.filter((e) => e.event === 'digest').at(-1);
  const after = lastDigest ? lastDigest.n : 0;
  const count = log.events.filter((e) => e.n > after).length;
  const dfy = decidedForYou(logText, after);
  const decided = dfy.filter((l) => l.startsWith('- ') && !l.startsWith('- Malformed')).length;
  const bad = dfy.filter((l) => l.startsWith('- Malformed')).length;
  const what = `${count} event${count === 1 ? '' : 's'}, ${decided} decided for you${bad ? `, ${bad} malformed decided-for-you line${bad === 1 ? '' : 's'}` : ''}`;
  out.push(files.length ? `Since this digest (run log after line ${after}): ${what}.` : `No digest written yet in ${shownDir}/. Since the start of the run log: ${what}.`);
  out.push('', '## Decided for you', ...dfy);
  return out;
}

// ---------------------------------------------------------------------------
// show

export async function show(arg, opts = {}) {
  const scope = parseScope(arg);
  if (!scope) throw new Fail(`status: "${shown(arg)}" is not a scope; nothing was read.\n${USAGE}`, 2);
  const now = opts.now ?? Date.now();
  const w = opts.where ?? where(opts.cwd);
  const runFolder = opts.runFolder ?? w.run_folder;
  const logFile = path.join(runFolder, 'run-log.md');
  const log = readRunLog(logFile, now);
  if (scope.kind === 'digest') {
    const logText = log.missing ? '' : fs.readFileSync(logFile, 'utf8');
    return viewDigest({ main: w.main, digests: opts.digests ?? w.digests, digestsSetting: w.digests_setting, docsLocation: w.docs_location, log, logText, now }).join('\n');
  }
  const logIds = [...new Set(log.events.map((e) => e.ticket).filter((x) => x !== '-'))];
  let g;
  let tree;
  if (opts.tickets !== undefined) {
    // Plain files: every entry of the tickets folder is read, as /ax:ship reads it.
    const f = readFolder(opts.tickets);
    const ready = opts.findReady === undefined ? [] : await findReady(opts.findReady, opts.run ?? runShell);
    tree = buildTree(f.tickets, f.unreadable, f.blockers);
    g = { tickets: f.tickets, ready, errors: [], notTickets: new Set(logIds.filter((id) => !f.tickets.has(id))), gathered: false };
  } else {
    const extraIds = scope.kind === 'id' ? [scope.id] : [];
    const got = await gather({ getCmd: opts.get, findReadyCmd: opts.findReady, logIds, extraIds, run: opts.run });
    // Structural reads (a parent, a Children id) that failed are named by the tree; others stay errors.
    const bad = got.errors.filter((e) => !e.notFound).map((e) => ({ where: e.id, reason: e.eol ? e.message : `get failed: ${e.message}` }));
    tree = buildTree(got.tickets, bad);
    const named = new Set([...tree.missing.map((m) => m.id), ...bad.map((b) => b.where)]);
    g = { ...got, errors: got.errors.filter((e) => !named.has(e.id) && !(scope.kind === 'id' && e.id === scope.id)), gathered: true, failedScope: got.errors.find((e) => e.id === scope.id) };
  }
  markNotTickets(log, g.notTickets);
  const run = opts.run ?? runShell;
  let rt = null;
  if (opts.jobs !== undefined) {
    // Liveness comes from the runtime's own status (process check plus grade), never memory.
    const r = await run(opts.jobs);
    if (r.status !== 0) throw new Fail(`status: the runtime status failed: ${(r.stderr || '').split('\n')[0] || `exit ${r.status}`}`);
    try {
      rt = readRuntime(parseJobsJson(r.stdout));
    } catch (err) {
      if (err instanceof RuntimeError) throw new Fail(err.message);
      throw err;
    }
  }
  const ctx = { ...g, tree, events: log.events, log, now, rt };
  if (scope.kind === 'overview') return viewOverview(ctx).join('\n');
  if (scope.kind === 'agents') {
    let sample = null;
    if (rt && opts.sample !== undefined) {
      // `runtime.mjs sample` exits 0 (launches may go on) or 1 (the gate says stop); both are answers.
      const r = await run(opts.sample);
      sample = (r.status === 0 || r.status === 1) && r.stdout.trim() ? { lines: r.stdout.trim().split('\n') } : { error: (r.stderr || '').split('\n')[0] || `exit ${r.status}` };
    }
    return viewAgents({ ...ctx, sample, runtimeCfg: w.runtime ?? null, budget: readBudget(path.join(runFolder, 'budget.jsonl')), caps: w.budgets ?? { per_ticket_usd: null, per_ticket_tokens: null } }).join('\n');
  }
  if (scope.kind === 'wave') {
    const list = [...g.tickets.values()].filter((t) => !isParent(t) && t.wave === scope.wave);
    if (!list.length) throw new Fail(`status: no ticket in wave ${scope.wave}`);
    return [...rollup(`Wave ${scope.wave}`, list, ctx), ...['', ...runLogFooter(log, now)].filter((_, i, a) => a.length > 1)].join('\n');
  }
  const t = g.tickets.get(scope.id);
  if (!t) {
    const err = g.failedScope;
    throw new Fail(`status: ${scope.id}: ${err ? err.message : `no ticket ${scope.id} in ${opts.tickets ?? 'the tracker'}`}`);
  }
  // A parent, or any ticket with a "## Children" or children naming it: the roll-up of its
  // whole subtree, at any depth.
  if (isParent(t) || (tree.edges.get(t.id)?.size ?? 0) > 0 || (t.parsed?.childrenText ?? null) !== null) {
    const s = subtree(t.id, ctx);
    return [...rollup(`${label(t)} (${t.state})`, s.list, ctx, s.scope, s.missing, t), ...['', ...runLogFooter(log, now)].filter((_, i, a) => a.length > 1)].join('\n');
  }
  return viewTicket(t, ctx).join('\n');
}

// ---------------------------------------------------------------------------
// CLI

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'scope') {
    if (rest.length !== 1) throw new Fail(`status: give the whole argument as one quoted word; nothing was read.\n${USAGE}`, 2);
    const s = parseScope(rest[0]);
    if (!s) throw new Fail(`status: "${shown(rest[0])}" is not a scope; nothing was read.\n${USAGE}`, 2);
    process.stdout.write(`${JSON.stringify(s)}\n`);
    return 0;
  }
  if (cmd === 'where' && rest.length === 0) {
    process.stdout.write(`${JSON.stringify(where(), null, 2)}\n`);
    return 0;
  }
  if (cmd === 'show') {
    if (rest.length === 0) throw new Fail(`status: show needs the argument ('' for the overview).\n${USAGE}`, 2);
    const [arg, ...flags] = rest;
    if (!parseScope(arg)) throw new Fail(`status: "${shown(arg)}" is not a scope; nothing was read.\n${USAGE}`, 2);
    const opts = {};
    const names = {
      '--tickets': 'tickets', '--get': 'get', '--find-ready': 'findReady', '--run-folder': 'runFolder', '--digests': 'digests', '--now': 'now',
      '--jobs': 'jobs', '--sample': 'sample',
    };
    for (let i = 0; i < flags.length; i += 2) {
      const key = names[flags[i]];
      if (!key || flags[i + 1] === undefined) throw new Fail(`status: unknown or incomplete option "${shown(flags[i])}"`, 2);
      opts[key] = flags[i + 1];
    }
    if (opts.now !== undefined) {
      const ms = parseTs(opts.now);
      if (ms === null) throw new Fail(`status: --now must be a UTC timestamp like 2026-11-10T09:05Z, got "${shown(opts.now)}"`, 2);
      opts.now = ms;
    }
    process.stdout.write(`${await show(arg, opts)}\n`);
    return 0;
  }
  throw new Fail(`status: usage: status.mjs scope '<argument>' | where | show '<argument>' --get '<cmd {id}>' --find-ready '<cmd>' [--run-folder <dir>] [--digests <dir>] [--now <ts>]`, 2);
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err instanceof Fail ? err.message : `status: ${err.stack}`}\n`);
    process.exit(err instanceof Fail ? err.code : 1);
  }
}
