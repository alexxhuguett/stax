#!/usr/bin/env node
// /ax:build's two background loops and its owner inbox (decision 2026-11-24, "A shared
// runtime under every command"): exactly one runtime runner and one autopilot loop per run
// folder, so the work goes on when the coordinator session crashes, runs out of context or
// hands over. The coordinator only reads their state; it never launches agents itself.
//
// Both loops are the runtime's own (runtime.md, "Launching" and "Autopilot"): `runtime.mjs
// runner` and `runtime.mjs autopilot --loop`, each guarding itself with its pid file in the
// runtime folder (runner.pid, autopilot.pid). This file only starts the missing one, reports
// them and stops the autopilot at the end of a run.
//
// Command line (every command takes --run <run folder>; the runtime's state is <run>/runtime;
// options may come before or after the command):
//   node loops.mjs ensure --run <dir> --main <dir> [--config <file>] [--interval <s>]
//       Starts whichever of the two loops is not running, detached from this session, with
//       output appended to <run>/loops/runner.log and autopilot.log (--interval: seconds
//       between autopilot passes, default 60). Prints "runner: ..." and "autopilot: ..."
//       lines saying what runs after a moment (a loop that refused is "did not start").
//       Exit 0, 1 when a loop did not start or the build identity (identity.github) is not
//       set (then nothing starts), 2 on bad usage.
//   node loops.mjs status --run <dir>
//       The same two lines without starting anything. Exit 0 when both run, else 1.
//   node loops.mjs stop-autopilot --run <dir>
//       Stops the runtime's autopilot loop recorded in <run>/runtime/autopilot.pid, only when
//       that pid's command line is the loop; never another process. Exit 0.
//   node loops.mjs inbox --run <dir> [--config <file>] [--ack <n>] [--now <iso>]
//       Owner alerts the runtime wrote (<run>/runtime/alerts.jsonl) after the last
//       acknowledged line, one "alert <n> <time> <text>" line each, then
//       "owner messages: send" or "owner messages: hold (quiet hours <window>)" for now.
//       --ack <n> marks lines up to <n> as handled. Exit 0, or 2 on bad input.
//
// Liveness is a pid plus its command line, never a pid alone (pids are reused): the runner
// must be `... runtime.mjs runner ...`, the autopilot loop `... runtime.mjs autopilot --loop ...`.

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';
import { runtimeSettings } from '../../../scripts/lib/runtime/config.mjs';
import { mayNotify } from '../../../scripts/lib/runtime/schedule.mjs';

const HERE = fileURLToPath(import.meta.url);
export const RUNTIME = path.resolve(path.dirname(HERE), '../../../scripts/runtime.mjs');

class UsageError extends Error {}

export function paths(run) {
  const loops = path.join(run, 'loops');
  const rt = path.join(run, 'runtime');
  return {
    rt,
    loops,
    runnerPid: path.join(rt, 'runner.pid'),
    autopilotPid: path.join(rt, 'autopilot.pid'),
    runnerLog: path.join(loops, 'runner.log'),
    autopilotLog: path.join(loops, 'autopilot.log'),
    alerts: path.join(rt, 'alerts.jsonl'),
    cursor: path.join(loops, 'alerts.cursor'),
  };
}

const readPid = (file) => {
  if (!fs.existsSync(file)) return null;
  const n = Number(fs.readFileSync(file, 'utf8').trim());
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** True when `cmd` (a process command line) is the runtime's runner loop. */
export const isRunner = (cmd) => /runtime\.mjs(\s.*)?\srunner(\s|$)/.test(cmd ?? '');
/** True when `cmd` is the runtime's autopilot loop (a single pass is not a loop). */
export const isAutopilotLoop = (cmd) => /runtime\.mjs(\s.*)?\sautopilot(\s.*)?\s--loop(\s|$)/.test(cmd ?? '');

/** The state of both loops: { runner: pid|null, autopilot: pid|null } (null = not running). */
export function loopState(run, deps) {
  const p = paths(run);
  const live = (file, is) => {
    const pid = readPid(file);
    return pid !== null && is(deps.commandOf(pid)) ? pid : null;
  };
  return { runner: live(p.runnerPid, isRunner), autopilot: live(p.autopilotPid, isAutopilotLoop) };
}

function common(o) {
  return o.config ? ['--config', o.config] : [];
}

/**
 * Starts what is missing, then reports what actually runs: each loop writes its own pid file
 * once it runs and refuses when another one does, so a spawn alone proves nothing. Returns
 * { lines, ok }; ok is false when a loop it started is not running a moment later.
 */
export function ensure(o, deps) {
  const p = paths(o.run);
  fs.mkdirSync(p.loops, { recursive: true });
  fs.mkdirSync(p.rt, { recursive: true });
  const s = loopState(o.run, deps);
  const started = {};
  if (!s.runner) started.runner = deps.spawnDetached(process.execPath, [RUNTIME, 'runner', '--runtime-dir', p.rt, ...common(o)], { cwd: o.main, log: p.runnerLog });
  if (!s.autopilot) {
    const args = [RUNTIME, 'autopilot', '--loop', '--runtime-dir', p.rt, ...common(o), ...(o.interval ? ['--interval', String(o.interval)] : [])];
    started.autopilot = deps.spawnDetached(process.execPath, args, { cwd: o.main, log: p.autopilotLog });
  }
  if (Object.keys(started).length) deps.sleep(SETTLE_MS); // let them take their pid files
  const after = loopState(o.run, deps);
  const lines = [];
  let ok = true;
  for (const [what, log] of [['runner', p.runnerLog], ['autopilot', p.autopilotLog]]) {
    if (s[what]) lines.push(`${what}: running, pid ${s[what]}`);
    else if (after[what]) lines.push(`${what}: started, pid ${after[what]}`);
    else {
      ok = false;
      lines.push(`${what}: did not start (pid ${started[what]} exited); see ${log}`);
    }
  }
  return { lines, ok };
}

/** How long ensure waits for a started loop to take its pid file. */
const SETTLE_MS = 1500;

export function statusLines(run, deps) {
  const s = loopState(run, deps);
  return {
    ok: Boolean(s.runner && s.autopilot),
    lines: [
      `runner: ${s.runner ? `running, pid ${s.runner}` : 'not running'}`,
      `autopilot: ${s.autopilot ? `running, pid ${s.autopilot}` : 'not running'}`,
    ],
  };
}

/** Stops the autopilot loop recorded in its pid file, only when its command line is the loop. */
export function stopAutopilot(run, deps) {
  const p = paths(run);
  const pid = readPid(p.autopilotPid);
  if (pid === null) return 'autopilot: not running';
  if (!isAutopilotLoop(deps.commandOf(pid))) {
    fs.rmSync(p.autopilotPid, { force: true });
    return `autopilot: not running (pid ${pid} is another process; its stale pid file was removed)`;
  }
  deps.kill(pid);
  fs.rmSync(p.autopilotPid, { force: true });
  return `autopilot: stopped, pid ${pid}`;
}

/** Owner-message policy now: { send: boolean, window: string|null }. */
export function ownerPolicy(configText, now) {
  let data = {};
  if (configText !== null) data = parseYaml(configText) ?? {};
  const s = runtimeSettings(Object.hasOwn(data, 'runtime') ? data.runtime : null);
  const tz = Object.hasOwn(data, 'timezone') ? data.timezone : null;
  return { send: mayNotify(s.guard, now, tz), window: s.guard.quiet_hours };
}

/** New alerts after the cursor: [{ n, t, text }]. A malformed line fails loudly. */
export function readInbox(run) {
  const p = paths(run);
  if (!fs.existsSync(p.alerts)) return [];
  const seen = fs.existsSync(p.cursor) ? Number(fs.readFileSync(p.cursor, 'utf8').trim()) || 0 : 0;
  const out = [];
  fs.readFileSync(p.alerts, 'utf8').split('\n').forEach((line, i) => {
    if (line.trim() === '' || i + 1 <= seen) return;
    let a;
    try {
      a = JSON.parse(line);
    } catch {
      throw new UsageError(`${p.alerts}:${i + 1}: not a JSON line; the runtime writes one object per line`);
    }
    out.push({ n: i + 1, t: a.t, text: String(a.text ?? '').replace(/[\r\n]+/g, ' ') });
  });
  return out;
}

export function ack(run, n) {
  const p = paths(run);
  fs.mkdirSync(p.loops, { recursive: true });
  const seen = fs.existsSync(p.cursor) ? Number(fs.readFileSync(p.cursor, 'utf8').trim()) || 0 : 0;
  fs.writeFileSync(p.cursor, `${Math.max(seen, n)}\n`);
}

function parse(argv) {
  const o = { cmd: null, run: null, main: null, config: null, interval: null, ack: null, now: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (o.cmd === null && !String(a).startsWith('--')) {
      o.cmd = a; // the command may come before or after the options
      continue;
    }
    if (!['--run', '--main', '--config', '--interval', '--ack', '--now'].includes(a)) throw new UsageError(`unknown option "${String(a).slice(0, 40)}"`);
    if (v === undefined) throw new UsageError(`${a} needs a value`);
    i++;
    o[a.slice(2)] = v;
  }
  if (!o.run || !path.isAbsolute(o.run)) throw new UsageError('--run <absolute run folder> is required');
  if (o.cmd === 'ensure' && (!o.main || !path.isAbsolute(o.main))) throw new UsageError(`${o.cmd} needs --main <absolute main checkout>`);
  if (o.interval !== null && !/^[1-9][0-9]*$/.test(o.interval)) throw new UsageError('--interval must be a whole number of seconds');
  if (o.ack !== null && !/^[0-9]+$/.test(o.ack)) throw new UsageError('--ack must be a line number');
  if (o.now !== null && Number.isNaN(Date.parse(o.now))) throw new UsageError('--now must be an ISO time');
  return o;
}

export function realDeps() {
  return {
    commandOf: (pid) => {
      const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    kill: (pid) => {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already gone
      }
    },
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    // The runtime's lookup of the build identity: the project file given with --config, then
    // domain.yml in the config dir, then STAX_IDENTITY.
    identity: (o) => {
      const dig = (f) => {
        try {
          return parseYaml(fs.readFileSync(f, 'utf8'))?.identity?.github ?? null;
        } catch {
          return null;
        }
      };
      const cfgDir = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME ?? '', '.claude');
      return (o.config ? dig(o.config) : null) ?? dig(path.join(cfgDir, 'stax', 'domain.yml')) ?? process.env.STAX_IDENTITY ?? null;
    },
    spawnDetached: (cmd, args, { cwd, log }) => {
      const fd = fs.openSync(log, 'a');
      const child = spawn(cmd, args, { cwd, detached: true, stdio: ['ignore', fd, fd], env: process.env });
      child.unref();
      return child.pid;
    },
  };
}

export function main(argv, { stdout = process.stdout, stderr = process.stderr, deps = realDeps(), readFile = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  let o;
  try {
    o = parse(argv);
    switch (o.cmd) {
      case 'ensure': {
        // The autopilot handles only PRs by the build's login; without it every pass would fail.
        if (!deps.identity(o)) {
          stderr.write('build loops: no build identity: set identity.github in <config dir>/stax/domain.yml (or STAX_IDENTITY); no loop was started\n');
          return 1;
        }
        const r = ensure(o, deps);
        stdout.write(`${r.lines.join('\n')}\n`);
        return r.ok ? 0 : 1;
      }
      case 'status': {
        const s = statusLines(o.run, deps);
        stdout.write(`${s.lines.join('\n')}\n`);
        return s.ok ? 0 : 1;
      }
      case 'stop-autopilot':
        stdout.write(`${stopAutopilot(o.run, deps)}\n`);
        return 0;
      case 'inbox': {
        if (o.ack !== null) {
          ack(o.run, Number(o.ack));
          stdout.write(`acknowledged up to line ${o.ack}\n`);
          return 0;
        }
        const items = readInbox(o.run);
        for (const a of items) stdout.write(`alert ${a.n} ${a.t} ${a.text}\n`);
        if (items.length === 0) stdout.write('no new alerts\n');
        const pol = ownerPolicy(o.config ? readFile(o.config) : null, o.now ? new Date(o.now) : new Date());
        stdout.write(pol.send ? 'owner messages: send\n' : `owner messages: hold (quiet hours ${pol.window})\n`);
        return 0;
      }
      default:
        throw new UsageError(`unknown command "${String(o.cmd ?? '').slice(0, 40)}"; use ensure, status, stop-autopilot or inbox`);
    }
  } catch (e) {
    // Bad usage, unreadable settings or a malformed alert line: one line saying which.
    stderr.write(`build loops: ${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(HERE)) {
  process.exitCode = main(process.argv.slice(2));
}
