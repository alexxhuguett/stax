#!/usr/bin/env node
// verifier-cant-edit: when the acting agent is the verifier, blocks Write, Edit,
// MultiEdit, NotebookEdit and file-changing shell commands outside its evidence folder
// in the run folder (P3, P4, W7). Every other agent is let through untouched.
// Rules and limits: hooks/agents/README.md.
//
// Event: PreToolUse. Matcher: ^(Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell)$.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  FIELD_AGENT_TYPE,
  FIELD_CWD,
  FIELD_TOOL_INPUT,
  FIELD_TOOL_NAME,
  FILE_TOOLS,
  OTHER_SHELL_TOOLS,
  SHELL_TOOL,
  VERIFIER_TYPES,
} from './constants.mjs';
import { ID_RE, gitContext, loadSettings, realish, runFolder } from './context.mjs';
import { fileWrites } from './shell.mjs';
import { runHook } from './run.mjs';

const NAME = 'verifier-cant-edit';

// Shell targets that are not files.
const DEVICE_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty']);
const DEVICE_RE = /^\/dev\/fd\/[0-9]+$/;

/** The acting agent's type, or null in the main conversation. Throws on a malformed value. */
export function agentType(payload) {
  if (!Object.hasOwn(payload, FIELD_AGENT_TYPE) || payload[FIELD_AGENT_TYPE] === null) return null;
  const t = payload[FIELD_AGENT_TYPE];
  if (typeof t !== 'string') throw new Error(`"${FIELD_AGENT_TYPE}" in the payload must be a string`);
  return t;
}

function requireObject(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('the hook payload must be a JSON object');
}

/**
 * Where the verifier may write: <run folder>/evidence/<ticket>/<HEAD commit>/, for the
 * commit checked out in its working folder (evidence.md, run-folder.md).
 */
export function evidenceScope(cwd, deps) {
  const git = gitContext(cwd, deps);
  const settings = loadSettings(git, deps);
  const evidenceRoot = realish(path.join(runFolder(settings, deps), 'evidence'), deps);
  return { evidenceRoot, commit: git.head };
}

/** Is the (real, absolute) path inside <evidenceRoot>/<ticket>/<commit>/ (or that folder itself)? */
export function insideEvidence(real, scope) {
  const rel = path.relative(scope.evidenceRoot, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  return parts.length >= 2 && ID_RE.test(parts[0]) && parts[1] === scope.commit;
}

function hasDotDot(p) {
  return p.split(/[\\/]+/).includes('..');
}

function describeScope(scope) {
  return `${path.join(scope.evidenceRoot, '<ticket>', scope.commit)}/`;
}

/** Checks one shell target word. Returns null when allowed, else the reason. */
function checkShellTarget(t, cwd, home, changesDir, scope, deps) {
  const w = t.word;
  if (!w) return `${t.what} has no target`;
  if (w.dynamic) return `${t.what} writes to "${w.text}", a path built at run time`;
  let p = w.text;
  if (!p) return `${t.what} writes to an empty path`;
  if (DEVICE_TARGETS.has(p) || DEVICE_RE.test(p)) return null;
  if (w.tilde) {
    if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
    else return `${t.what} writes to "${w.text}", another user's home folder`;
  }
  if (hasDotDot(p)) return `${t.what} writes to "${w.text}", which uses ".."`;
  if (!path.isAbsolute(p) && changesDir) return `${t.what} writes to the relative path "${w.text}" in a command that changes folder`;
  let abs = path.resolve(cwd, p);
  if (w.glob) {
    // Only the part before the first wildcard is fixed; it must already be inside.
    const first = abs.search(/[*?[{}]/);
    if (first >= 0) abs = abs.slice(0, abs.lastIndexOf('/', first)) || '/';
  }
  if (insideEvidence(realish(abs, deps), scope)) return null;
  return `${t.what} writes to "${w.text}"`;
}

export function handle(payload, deps) {
  requireObject(payload);
  const tool = payload[FIELD_TOOL_NAME];
  if (typeof tool !== 'string' || tool === '') throw new Error(`"${FIELD_TOOL_NAME}" is missing from the payload`);
  const input = payload[FIELD_TOOL_INPUT];
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(`"${FIELD_TOOL_INPUT}" is missing from the payload`);
  const cwd = payload[FIELD_CWD];
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error(`"${FIELD_CWD}" must be an absolute path`);

  const type = agentType(payload);
  if (type === null || !VERIFIER_TYPES.includes(type)) return { decision: 'allow' };

  const advice = 'The verifier never changes source code (P3); it writes only its evidence folder.';
  if (OTHER_SHELL_TOOLS.includes(tool)) {
    return { decision: 'block', reason: `the verifier can't use ${tool}; use Bash. ${advice}` };
  }

  if (Object.hasOwn(FILE_TOOLS, tool)) {
    const field = FILE_TOOLS[tool];
    const p = input[field];
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error(`${tool} needs an absolute "${field}"`);
    const scope = evidenceScope(cwd, deps);
    if (!hasDotDot(p) && insideEvidence(realish(p, deps), scope)) return { decision: 'allow' };
    return {
      decision: 'block',
      reason: `${tool} on "${p}" is outside the verifier's evidence folder ${describeScope(scope)}. ${advice}`,
    };
  }

  if (tool === SHELL_TOOL) {
    const command = input.command;
    if (typeof command !== 'string') throw new Error('Bash needs a "command" string');
    let writes;
    try {
      writes = fileWrites(command);
    } catch (err) {
      return { decision: 'block', reason: `the verifier's command can't be read safely (${err.message}). ${advice}` };
    }
    if (writes.problems.length) {
      return { decision: 'block', reason: `the verifier's command changes files: ${writes.problems.join('; ')}. ${advice}` };
    }
    if (writes.targets.length === 0) return { decision: 'allow' };
    const scope = evidenceScope(cwd, deps);
    const home = deps.homedir();
    const refused = [];
    for (const t of writes.targets) {
      const why = checkShellTarget(t, cwd, home, writes.changesDir, scope, deps);
      if (why) refused.push(why);
    }
    if (refused.length === 0) return { decision: 'allow' };
    return {
      decision: 'block',
      reason: `${refused.join('; ')}: outside the verifier's evidence folder ${describeScope(scope)}. ${advice}`,
    };
  }

  // Not a tool that writes files (the matcher should not send it here).
  return { decision: 'allow' };
}

export const defaultDeps = {
  env: process.env,
  homedir: () => os.homedir(),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
  realpath: (p) => fs.realpathSync(p),
  git: (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runHook(NAME, handle, defaultDeps);
}
