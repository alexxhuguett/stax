#!/usr/bin/env node
// /ax:retro's deterministic parts: the accepted input grammar (W9), where the run log and
// the docs are, and a read-only scan of the run log and evidence bundles. Grouping the
// findings into repeated problems and proposing fixes is the skill's job, not this one's.
//
// Command line:
//   node retro.mjs args [--today YYYY-MM-DD]      reads the argument text on stdin
//       Exit 0 and "args: ok since <date> (<why>)"; otherwise one usage line on stderr
//       and exit 2. Nothing else is read or changed.
//   node retro.mjs paths [--main <dir>] [--cfg <dir>] [--home <dir>]
//       --main defaults to the main checkout of the current repo, --cfg to
//       $CLAUDE_CONFIG_DIR, else ~/.claude. Prints RUN=, DOCS_LOCATION=, START_HERE=, DECISIONS= (absolute paths for a repo
//       docs location) from the project settings, as docs/contracts/config.md and
//       run-folder.md say. Exit 0, or 2 with a message on a settings problem.
//   node retro.mjs scan --log <run-log.md> --since <date> [--evidence <dir>]
//                       [--start-here <file>]
//       Prints the report input (sections below). Reads only. Exit 0, or 2 on bad usage
//       or a missing log.
//
// Accepted argument grammar (the whole text; leading and trailing spaces, tabs and line
// breaks are ignored, nothing else is trimmed):
//   ""                              -> since = today minus DEFAULT_DAYS days
//   "--since YYYY-MM-DD"            -> exactly one space; a real calendar date, not
//                                      after today
//   anything else                   -> usage line, exit 2

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';
import { parseFrontmatter } from '../../../scripts/lib/frontmatter.mjs';

export const USAGE = 'usage: /ax:retro [--since YYYY-MM-DD], for example: /ax:retro --since 2026-11-04';
export const DEFAULT_DAYS = 7;
export const START_HERE_MAX = 80;

const DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const SINCE_RE = /^--since ([0-9]{4}-[0-9]{2}-[0-9]{2})$/;
const TS_RE = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z$/;
const LINE_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
const SHA_RE = /^[0-9a-f]{40}$/;

// The events of docs/contracts/run-log.md, "Events".
export const EVENTS = new Set([
  'approved', 'started', 'built', 'verifying', 'verified', 'failed', 'merged', 'blocked',
  'dropped', 'needs-decision', 'decision', 'signal', 'proposed', 'granted', 'paused',
  'resumed', 'stopped', 'budget-hit', 'dev-broken', 'dev-fixed', 'digest', 'run-start',
  'run-end', 'revert', 'fix-forward', 'written-off', 'handover',
]);
const ASK_EVENTS = new Set(['blocked', 'needs-decision', 'granted', 'stopped', 'budget-hit', 'dev-broken', 'decision', 'revert', 'fix-forward', 'written-off', 'handover']);

// docs/contracts/run-log.md, "Decided for you".
const DFY_CHECKED_RE = /^decided[- ]for[- ]you/i;
const DFY_RE = /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) decided-for-you: (extra-round|merged-with-follow-up|blocked); (fail-safe|fail-open|-); follow-up ([A-Za-z0-9_-]+); (\S.*)$/;

class UsageError extends Error {}

function realDate(s) {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A rejected value as a message shows it: printable ASCII only, at most 40 characters. */
function shown(s) {
  const clean = s.replace(/[^\x20-\x7E]/g, '?');
  return JSON.stringify(clean.length > 40 ? `${clean.slice(0, 40)}...` : clean);
}

/** The argument grammar above. Returns { since, why } or { reason }. */
export function checkArgs(text, today) {
  const t = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (t === '') return { since: addDays(today, -DEFAULT_DAYS), why: `default, last ${DEFAULT_DAYS} days` };
  const m = SINCE_RE.exec(t);
  if (!m) return { reason: `expected nothing or "--since YYYY-MM-DD", got ${shown(t)}` };
  if (!realDate(m[1])) return { reason: `${m[1]} is not a calendar date` };
  if (m[1] > today) return { reason: `${m[1]} is after today (${today})` };
  return { since: m[1], why: 'given' };
}

/** The first rule a checked decided-for-you line breaks, or null when it is accepted. */
export function dfyProblem(line) {
  const m = DFY_RE.exec(line);
  if (!m) return 'decided-for-you line does not match the accepted pattern';
  const [, , ticket, outcome, why, followUp] = m;
  if (ticket === '-') return 'decided-for-you needs a ticket id, not "-"';
  if (outcome === 'extra-round' && why !== '-') return `extra-round needs why "-", got "${why}"`;
  if (outcome === 'extra-round' && followUp !== '-') return `extra-round needs follow-up "-", got "${followUp}"`;
  if (outcome === 'merged-with-follow-up' && why !== 'fail-safe') return `merged-with-follow-up needs "fail-safe", got "${why}"`;
  if (outcome === 'merged-with-follow-up' && followUp === '-') return 'merged-with-follow-up needs a follow-up ticket id';
  if (outcome === 'blocked' && why !== 'fail-open') return `blocked needs "fail-open", got "${why}"`;
  return null;
}

/** Event lines and the lines that break the run-log contract, in file order. */
export function parseLog(text) {
  const events = [];
  const problems = [];
  let latest = null;
  let lastEvent = 0;
  let early = null; // the current run of out-of-order lines
  text.split('\n').forEach((raw, i) => {
    const n = i + 1;
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '' || line.startsWith('#') || line.startsWith('  ')) return;
    const m = LINE_RE.exec(line);
    if (!m) { problems.push({ line: n, date: null, rule: 'not an event line (timestamp event ticket detail)' }); return; }
    const [, ts, event, ticket, detail = ''] = m;
    const tm = TS_RE.exec(ts);
    if (!tm) { problems.push({ line: n, date: null, rule: `timestamp ${shown(ts)} is not YYYY-MM-DDTHH:MMZ` }); return; }
    const e = { line: n, ts, date: tm[1], event, ticket, detail, text: line };
    events.push(e);
    const at = ts.length === 17 ? `${ts.slice(0, 16)}:00Z` : ts; // seconds are optional
    if (latest && at < latest.at) {
      // One problem per run of lines earlier than the same line, so one mistyped time
      // does not flood the report.
      if (early?.behind === latest.line && early.last === lastEvent) {
        early.last = n;
        early.count += 1;
        early.rule = `${early.count} timestamps (lines ${early.line}-${n}) are earlier than line ${latest.line} (${latest.ts})`;
      } else {
        early = { line: n, last: n, count: 1, behind: latest.line, date: e.date, rule: `timestamp ${ts} is earlier than line ${latest.line} (${latest.ts})` };
        problems.push(early);
      }
    }
    if (!latest || at >= latest.at) latest = { at, line: n, ts };
    lastEvent = n;
    if (!EVENTS.has(event)) problems.push({ line: n, date: e.date, rule: `unknown event "${event}"` });
    if (event === 'decision' && DFY_CHECKED_RE.test(detail)) {
      const p = dfyProblem(line);
      if (p) problems.push({ line: n, date: e.date, rule: p });
    }
  });
  return { events, problems };
}

function failedRound(e) {
  return e.event === 'failed' || (e.event === 'verified' && /^fail\b/i.test(e.detail));
}

/** Verdicts under <evidence>/<ticket>/<commit>/verdict.md. */
export function readEvidence(dir) {
  const verdicts = [];
  const problems = [];
  if (!dir || !fs.existsSync(dir)) return { verdicts, problems };
  for (const ticket of fs.readdirSync(dir).sort()) {
    const tdir = path.join(dir, ticket);
    if (!fs.statSync(tdir).isDirectory()) continue;
    for (const commit of fs.readdirSync(tdir).sort()) {
      const rel = `evidence/${ticket}/${commit}`;
      const file = path.join(tdir, commit, 'verdict.md');
      if (!fs.existsSync(file)) { problems.push({ where: rel, rule: 'no verdict.md' }); continue; }
      let data;
      try { ({ data } = parseFrontmatter(fs.readFileSync(file, 'utf8'))); }
      catch (err) { problems.push({ where: `${rel}/verdict.md`, rule: err.message }); continue; }
      const date = typeof data.date === 'string' ? data.date.slice(0, 10) : null;
      verdicts.push({ where: rel, ticket, commit, date, round: data.round, verdict: data.verdict, items_fail: data.items_fail, tampering: data.tampering, fullSha: SHA_RE.test(commit) });
    }
  }
  return { verdicts, problems };
}

/** The scan report, as lines of text. */
export function scan({ logText, logName, since, evidenceDir, startHere }) {
  const { events, problems } = parseLog(logText);
  const inWindow = events.filter((e) => e.date >= since);
  const out = [];
  const section = (title, rows) => { out.push('', `## ${title} (${rows.length})`, ...(rows.length ? rows : ['None.'])); };
  const row = (e) => `L${e.line} ${e.ts} ${e.event} ${e.ticket} ${e.detail}`.trimEnd();

  out.push(`retro scan: ${logName} since ${since}: ${inWindow.length} of ${events.length} event lines`);
  section('Signals', inWindow.filter((e) => e.event === 'signal').map(row));
  section('Asks and decisions', inWindow.filter((e) => (ASK_EVENTS.has(e.event) && !(e.event === 'decision' && DFY_CHECKED_RE.test(e.detail))) || !EVENTS.has(e.event)).map(row));
  section('Decided for you', inWindow.filter((e) => e.event === 'decision' && DFY_CHECKED_RE.test(e.detail)).map(row));

  const fails = new Map();
  for (const e of inWindow.filter(failedRound)) {
    if (!fails.has(e.ticket)) fails.set(e.ticket, []);
    fails.get(e.ticket).push(`L${e.line}`);
  }
  const failRows = [...fails.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([t, ls]) => `${t}: ${ls.length} failed round${ls.length === 1 ? '' : 's'} (${ls.join(' ')})`);
  section('Failed verification rounds, by ticket', failRows);

  const { verdicts, problems: evProblems } = readEvidence(evidenceDir);
  const vIn = verdicts.filter((v) => v.date !== null && v.date >= since);
  const vFail = vIn.filter((v) => v.verdict === 'fail');
  const vRows = vFail.map((v) => `${v.where}: ${v.ticket} round ${v.round} fail, items_fail ${v.items_fail}, tampering ${v.tampering}`);
  if (vIn.length) vRows.push(`total: ${vIn.length} verdicts, ${vFail.length} fail (${Math.round((100 * vFail.length) / vIn.length)}%), ${vIn.filter((v) => v.tampering === 'found').length} with tampering found`);
  section('Failed verdicts in the evidence bundles', evidenceDir ? vRows : ['not read (no --evidence)']);

  const sh = [];
  if (startHere) {
    if (!fs.existsSync(startHere)) sh.push(`${startHere}: missing`);
    else {
      const n = fs.readFileSync(startHere, 'utf8').replace(/\n$/, '').split('\n').length;
      sh.push(`${startHere}: ${n} lines, limit ${START_HERE_MAX}: ${n > START_HERE_MAX ? 'OVER' : 'ok'}`);
    }
  }
  section('Start-here size', startHere ? sh : ['not read (no --start-here)']);

  const pRows = problems.filter((p) => p.date === null || p.date >= since).map((p) => `L${p.line}: ${p.rule}`);
  for (const v of vIn) if (!v.fullSha) pRows.push(`${v.where}: folder is not a full 40-character SHA`);
  for (const p of evProblems) pRows.push(`${p.where}: ${p.rule}`);
  section('Outside the contracts', pRows);
  return out;
}

function settingsPaths({ main, cfg, home }) {
  const die = (m) => { throw new UsageError(m); };
  const load = (f) => {
    if (!fs.existsSync(f)) return null;
    try { return parseYaml(fs.readFileSync(f, 'utf8')) ?? {}; } catch (err) { return die(`${f}: ${err.message}`); }
  };
  const folder = path.basename(main);
  const proj = load(path.join(main, '.stax/config.yml')) ?? load(path.join(cfg, 'stax/projects', `${folder}.yml`)) ?? {};
  const dom = load(path.join(cfg, 'stax/domain.yml')) ?? {};
  const get = (o, ...ks) => { for (const k of ks) { if (o === null || typeof o !== 'object' || !Object.hasOwn(o, k)) return null; o = o[k]; } return o; };
  const pick = (...vals) => vals.find((v) => v !== null && v !== undefined) ?? null;
  const SEG = '[A-Za-z0-9_][A-Za-z0-9._-]*';
  const rel = (key, v, md) => {
    const s = String(v).replace(/\/+$/, '');
    if (!new RegExp(`^${SEG}(?:/${SEG})*$`).test(s) || (md && !s.endsWith('.md'))) die(`setting ${key} is ${JSON.stringify(v)}: expected a relative path of plain folder names${md ? ' ending in .md' : ''}`);
    return s;
  };
  const location = String(pick(get(proj, 'docs', 'location'), get(dom, 'defaults', 'docs', 'location'), 'repo'));
  const docsPath = rel('docs.path', pick(get(proj, 'docs', 'path'), get(dom, 'defaults', 'docs', 'path'), 'docs'), false);
  const startHere = rel('docs.start_here', pick(get(proj, 'docs', 'start_here'), `${docsPath}/start-here.md`), true);
  const decisions = rel('docs.decisions', pick(get(proj, 'docs', 'decisions'), `${docsPath}/decisions.md`), true);
  let run = get(proj, 'run_folder');
  if (run !== null) {
    run = String(run).replace(/^~(?=\/)/, home);
    if (!path.isAbsolute(run)) die(`setting run_folder is ${JSON.stringify(get(proj, 'run_folder'))}: expected an absolute path or one starting with ~/`);
  } else run = path.join(cfg, 'stax/runs', String(pick(get(proj, 'project'), folder)));
  const abs = (p) => (location === 'repo' ? path.join(main, p) : p);
  return { RUN: run, DOCS_LOCATION: location, START_HERE: abs(startHere), DECISIONS: abs(decisions) };
}

// The main checkout of the repo the current folder is in, also from a worktree, so every
// worktree of a repo reads the same run folder.
function mainCheckout() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  if (r.status !== 0) throw new UsageError("not in a git repository; run this from the project's repo");
  return path.dirname(r.stdout.trim());
}

function options(argv, allowed) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!allowed.includes(k) || i + 1 >= argv.length) throw new UsageError(`unexpected option ${shown(String(k))}; accepted: ${allowed.join(' ')}`);
    o[k.slice(2)] = argv[i + 1];
  }
  return o;
}

function todayUtc() { return new Date().toISOString().slice(0, 10); }

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'args') {
    const o = options(rest, ['--today']);
    const today = o.today ?? todayUtc();
    if (!realDate(today)) throw new UsageError(`--today ${shown(today)} is not a calendar date`);
    const r = checkArgs(fs.readFileSync(0, 'utf8'), today);
    if (r.reason) { process.stderr.write(`retro: ${r.reason}; ${USAGE}\n`); return 2; }
    process.stdout.write(`args: ok since ${r.since} (${r.why})\n`);
    return 0;
  }
  if (cmd === 'paths') {
    const o = options(rest, ['--main', '--cfg', '--home']);
    const home = o.home ?? os.homedir();
    const p = settingsPaths({ main: o.main ?? mainCheckout(), cfg: o.cfg ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'), home });
    for (const [k, v] of Object.entries(p)) process.stdout.write(`${k}=${v}\n`);
    return 0;
  }
  if (cmd === 'scan') {
    const o = options(rest, ['--log', '--since', '--evidence', '--start-here']);
    if (!o.log || !o.since) throw new UsageError('scan needs --log <run-log.md> and --since <YYYY-MM-DD>');
    if (!realDate(o.since)) throw new UsageError(`--since ${shown(o.since)} is not a calendar date`);
    if (!fs.existsSync(o.log)) throw new UsageError(`no run log at ${o.log}; there is nothing to read yet`);
    const lines = scan({ logText: fs.readFileSync(o.log, 'utf8'), logName: path.basename(o.log), since: o.since, evidenceDir: o.evidence, startHere: o['start-here'] });
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }
  throw new UsageError('commands: args, paths, scan');
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`retro: ${err.message}\n`);
    process.exitCode = 2;
  }
}
