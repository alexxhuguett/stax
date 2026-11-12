// session start: gives every session a short context (at most 20 lines): the project's
// start-here pointer and the run state (in-flight, paused and blocked tickets, the last
// run-log lines) from the run folder. Missing project settings: says to run /ax:onboard.
// Rules and registration: hooks/session/README.md.
//
// Event: SessionStart. Plain stdout becomes context. Fails open (P4): run.mjs turns any
// throw into exit 0 with a note on stderr.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ENV_AGENT, FIELD_CWD, LAST_LOG_LINES, LINE_MAX, MAX_LINES, MIN_CLAUDE_CODE } from './constants.mjs';
import { gitContext, loadProject, runFolder } from './project.mjs';

// docs/contracts/run-log.md, "Line format".
const EVENT_RE = /^(\S+) (\S+) (\S+)(?: (.*))?$/;
const IN_FLIGHT_EVENTS = new Set(['started', 'built', 'verifying', 'verified', 'failed']);
const DONE_EVENTS = new Set(['merged', 'dropped']);
const MAX_LISTED = 8; // tickets named on one line
const MAX_PAUSED_LINES = 4;

export function defaultDeps() {
  return {
    env: process.env,
    homedir: os.homedir,
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    exists: (p) => fs.existsSync(p),
    git: (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000 }),
  };
}

/**
 * Rebuilds the run state from the run log text. Lines that don't parse are skipped:
 * this is a convenience summary, and /ax:status is the place that reports them.
 */
export function readRunState(text) {
  const events = [];
  let last = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (line.startsWith('  ')) {
      if (last) last.cont.push(line.trim());
      continue;
    }
    const m = EVENT_RE.exec(line);
    if (!m) {
      last = null;
      continue;
    }
    last = { event: m[2], ticket: m[3], detail: m[4] ?? '', cont: [], raw: line };
    events.push(last);
  }

  const inFlight = new Map(); // id -> last event
  const paused = new Map(); // id -> resume note
  const blocked = new Map(); // id -> reason
  let runPaused = false;
  const forget = (id) => {
    inFlight.delete(id);
    paused.delete(id);
    blocked.delete(id);
  };
  for (const ev of events) {
    const id = ev.ticket;
    const whole = id === '-';
    if (IN_FLIGHT_EVENTS.has(ev.event) && !whole) {
      forget(id);
      inFlight.set(id, ev.event);
    } else if (DONE_EVENTS.has(ev.event) && !whole) {
      forget(id);
    } else if (ev.event === 'blocked' && !whole) {
      forget(id);
      blocked.set(id, ev.detail);
    } else if (ev.event === 'paused') {
      if (whole) runPaused = true;
      const notes = whole ? ev.cont : [`${id} ${ev.detail}`, ...ev.cont];
      for (const note of notes) {
        const [tid, ...rest] = note.split(' ');
        if (!tid || tid === '-') continue;
        forget(tid);
        paused.set(tid, rest.join(' '));
      }
    } else if (ev.event === 'resumed') {
      const ids = whole ? [...paused.keys()] : [id];
      if (whole) runPaused = false;
      for (const tid of ids) {
        forget(tid);
        inFlight.set(tid, 'resumed');
      }
    } else if (ev.event === 'stopped') {
      const ids = whole ? ev.cont.map((c) => c.split(' ')[0]) : [id];
      for (const tid of ids) {
        inFlight.delete(tid);
        paused.delete(tid);
      }
    }
  }
  return { inFlight, paused, blocked, runPaused, lastLines: events.slice(-LAST_LOG_LINES).map((e) => e.raw) };
}

function listLine(label, entries) {
  const shown = entries.slice(0, MAX_LISTED).join(', ');
  const more = entries.length > MAX_LISTED ? `, +${entries.length - MAX_LISTED} more` : '';
  return `${label}: ${shown}${more}`;
}

function clip(line) {
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 3)}...` : line;
}

/** The context lines for this session; [] when there is nothing to say. */
export function contextLines(payload, deps) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('the payload is not a JSON object');
  }
  const cwd = payload[FIELD_CWD];
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error(`"${FIELD_CWD}" must be an absolute path`);

  const git = gitContext(cwd, deps);
  if (git === null) return []; // not a project: nothing to say

  const project = loadProject(git, deps);
  if (project === null) {
    return [
      `stax (ax): no project settings for "${git.mainName}" yet.`,
      'Run /ax:onboard to set this project up: it explains how stax works, asks a few questions and writes the project settings.',
    ];
  }

  const lines = [`stax (ax): project ${project.project}, tickets in ${project.adapter}.`];
  const sh = project.docs.startHere;
  if (project.docs.location === 'repo') {
    if (deps.exists(path.join(git.top, sh))) lines.push(`Start here: read ${sh} before anything else.`);
    else lines.push(`Start here: the start-here note ${sh} is missing; run /ax:onboard to write it.`);
  } else {
    lines.push(`Start here: read the start-here note ${sh} in the ${project.docs.location} docs location.`);
  }

  let logText;
  try {
    logText = deps.readFile(path.join(runFolder(project, deps), 'run-log.md'));
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
    lines.push('Run state: no run log yet.');
    return lines;
  }
  const state = readRunState(logText);
  if (state.runPaused) lines.push('The run is paused: /ax:resume continues it.');
  if (state.inFlight.size) lines.push(listLine('In flight', [...state.inFlight].map(([id, ev]) => `${id} (${ev})`)));
  if (state.paused.size) {
    const paused = [...state.paused];
    for (const [id, note] of paused.slice(0, MAX_PAUSED_LINES)) lines.push(`Paused: ${id}${note ? ` ${note}` : ''}`);
    if (paused.length > MAX_PAUSED_LINES) lines.push(`Paused: +${paused.length - MAX_PAUSED_LINES} more`);
  }
  if (state.blocked.size) lines.push(listLine('Blocked', [...state.blocked.keys()]));
  if (!state.inFlight.size && !state.paused.size && !state.blocked.size) lines.push('Run state: no tickets in flight.');
  if (state.lastLines.length) {
    lines.push('Last run-log lines:');
    for (const l of state.lastLines) lines.push(`  ${l}`);
  }
  return lines;
}

/** The running Claude Code version as [major, minor, patch] from AI_AGENT, or null. */
export function runningVersion(env) {
  const v = env && typeof env[ENV_AGENT] === 'string' ? env[ENV_AGENT] : '';
  const m = /^claude-code_(\d+)-(\d+)-(\d+)(?:_|$)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** The warning line when the running version is known and below MIN_CLAUDE_CODE, else null. */
export function versionWarning(env) {
  const v = runningVersion(env);
  if (v === null) return null;
  const min = MIN_CLAUDE_CODE;
  const cmp = v[0] - min[0] || v[1] - min[1] || v[2] - min[2];
  if (cmp >= 0) return null;
  return `WARNING, tell the owner first: Claude Code ${v.join('.')} is older than ${min.join('.')}, so stax safety hooks can fail open (crash, Monitor). Update Claude Code before any /ax:build.`;
}

/**
 * SessionStart: plain stdout, at most MAX_LINES lines of at most LINE_MAX characters. A
 * version warning comes first, and is still printed when the rest of the context fails.
 */
export function handle(payload, deps) {
  const warning = versionWarning(deps.env);
  let lines;
  try {
    lines = contextLines(payload, deps);
  } catch (err) {
    if (warning === null) throw err;
    lines = [];
  }
  if (warning !== null) lines = [warning, ...lines];
  return { stdout: lines.map(clip).slice(0, MAX_LINES).join('\n') };
}
