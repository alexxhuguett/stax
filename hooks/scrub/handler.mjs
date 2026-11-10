#!/usr/bin/env node
// scrub-writes: keeps secrets out of the run folder (evidence bundles, logs, the run log).
// Write and Edit into the run folder are rewritten with the secrets redacted; a Bash
// command that names the run folder and carries a secret is blocked. Rules, patterns and
// limits: hooks/scrub/README.md. Safety hook: fails closed.
//
// Event: PreToolUse. Matcher: ^(Write|Edit|Bash)$

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../scripts/lib/yaml.mjs';
import { scrub, loadDomainPatterns } from '../../scripts/scrub.mjs';
import { FIELD_CWD, FIELD_TOOL_INPUT, FIELD_TOOL_NAME, TOOL_FIELDS } from './constants.mjs';
import { runHook } from './run.mjs';

const NAME = 'scrub-writes';

// The default run folder lives under this, whatever the project (docs/contracts/run-folder.md).
export const RUNS_SEGMENT = '/stax/runs/';
export const PROJECT_CONFIG = path.join('.stax', 'config.yml');

function configDir(env, home) {
  return env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude');
}

function expandHome(p, home) {
  return p === '~' || p.startsWith('~/') ? home + p.slice(1) : p;
}

/**
 * The folders whose writes are scrubbed: <config dir>/stax/runs, and `run_folder` from the
 * repo's .stax/config.yml when it sets one. Throws when that file exists but can't be used.
 */
export function protectedRoots(cwd, deps) {
  const home = deps.homedir();
  const roots = [path.resolve(configDir(deps.env, home), 'stax', 'runs')];
  const file = path.join(cwd, PROJECT_CONFIG);
  let text = null;
  try {
    text = deps.readFile(file);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${err && err.message ? err.message : err}`);
  }
  if (text !== null) {
    let data;
    try {
      data = parseYaml(text);
    } catch (err) {
      throw new Error(`${file}: ${err.message}`);
    }
    if (data && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data, 'run_folder') && data.run_folder !== null) {
      if (typeof data.run_folder !== 'string' || data.run_folder === '') throw new Error(`run_folder in ${file} must be a path or null`);
      roots.push(path.resolve(cwd, expandHome(data.run_folder, home)));
    }
  }
  return roots;
}

function within(p, root) {
  return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** True when the absolute path is inside the run folder. */
export function isProtectedPath(abs, roots) {
  return roots.some((r) => within(abs, r)) || abs.split(path.sep).join('/').includes(RUNS_SEGMENT);
}

function requiredString(input, key, tool) {
  if (!Object.hasOwn(input, key) || typeof input[key] !== 'string') throw new Error(`${tool} tool_input.${key} is missing or not a string`);
  return input[key];
}

function ids(report) {
  return [...new Set(report.map((r) => r.id))].join(', ');
}

/**
 * @param {object} payload the PreToolUse payload
 * @param {{ env: object, homedir: () => string, cwd: () => string, readFile: (p: string) => string }} deps
 * @returns {{ decision: 'allow' } | { decision: 'block', reason: string } | { decision: 'rewrite', updatedInput: object, context: string }}
 */
export function handle(payload, deps) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('the payload is not a JSON object');
  const tool = payload[FIELD_TOOL_NAME];
  const input = payload[FIELD_TOOL_INPUT];
  if (typeof tool !== 'string') throw new Error('the payload has no tool_name');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('the payload has no tool_input object');
  if (!Object.hasOwn(TOOL_FIELDS, tool)) return { decision: 'allow' };

  const cwd = typeof payload[FIELD_CWD] === 'string' && payload[FIELD_CWD] ? payload[FIELD_CWD] : deps.cwd();
  const f = TOOL_FIELDS[tool];

  if (tool === 'Bash') {
    const command = requiredString(input, f.command, tool);
    const roots = protectedRoots(cwd, deps);
    const names = command.includes('stax/runs') || roots.some((r) => command.includes(r)) || isProtectedPath(path.resolve(cwd), roots);
    if (!names) return { decision: 'allow' };
    const { report } = scrub(command, { extra: loadDomainPatterns(deps) });
    if (report.length === 0) return { decision: 'allow' };
    return {
      decision: 'block',
      reason: `the command writes into or runs in the run folder and contains a secret (${ids(report)}, line ${report[0].line} of the command). Evidence and logs never hold secrets; write the file with the Write tool (which scrubs it) or remove the secret, then run node scripts/scrub.mjs over any file you already wrote.`,
    };
  }

  const file = requiredString(input, f.path, tool);
  const text = requiredString(input, f.text, tool);
  const abs = path.resolve(cwd, file);
  if (!isProtectedPath(abs, protectedRoots(cwd, deps))) return { decision: 'allow' };
  const r = scrub(text, { extra: loadDomainPatterns(deps) });
  if (r.report.length === 0) return { decision: 'allow' };
  return {
    decision: 'rewrite',
    updatedInput: { ...input, [f.text]: r.text },
    context: `scrub-writes: ${r.report.length} secret${r.report.length === 1 ? '' : 's'} (${ids(r.report)}) redacted from the ${tool} to ${abs}; the file holds [REDACTED:<pattern>] markers instead. Keep secrets out of evidence and logs.`,
  };
}

export const defaultDeps = {
  env: process.env,
  homedir: () => os.homedir(),
  cwd: () => process.cwd(),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runHook(NAME, handle, defaultDeps);
}
