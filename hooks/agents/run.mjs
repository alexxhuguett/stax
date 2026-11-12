// Shared command-line entry for the agent hooks.
//
// Reads the hook payload as JSON from stdin, calls the hook's handle(payload, deps) and
// turns its result into an exit code. One top-level try/catch applies the safety crash
// policy: any error (bad JSON, a throw inside handle, an unexpected result) blocks with
// exit 2 and a message on stderr. There is no flag or environment variable that forces a
// pass or a crash.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_ALLOW, EXIT_BLOCK, stopBlockJson } from './constants.mjs';

// Claude Code reads "exit 2, empty stdout, stderr saying a file is missing" on Stop and
// SubagentStop as a non-blocking error, so that wording never reaches stderr.
export function scrub(message) {
  return String(message).replace(/no such file or directory/gi, 'not found');
}

/**
 * @param {string} name hook name used as the message prefix
 * @param {(payload: unknown, deps: object) => {decision: 'allow'} | {decision: 'block', reason: string}} handle
 * @param {object} deps
 * @param {{ stopJson?: boolean }} [opts] stopJson: on a block, also print the Stop
 *   decision JSON on stdout
 */
export function runHook(name, handle, deps, opts = {}) {
  let code = EXIT_BLOCK;
  let reason;
  try {
    const raw = fs.readFileSync(0, 'utf8');
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      throw new Error(`the hook payload on stdin is not valid JSON (${err.message})`);
    }
    const result = handle(payload, deps);
    if (result && result.decision === 'allow') {
      code = EXIT_ALLOW;
    } else if (result && result.decision === 'block' && typeof result.reason === 'string') {
      reason = scrub(`${name}: blocked: ${result.reason}`);
    } else {
      throw new Error('handle returned no decision');
    }
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    reason = scrub(`${name}: blocked because the hook failed (safety hooks fail closed): ${message}`);
    code = EXIT_BLOCK;
  }
  if (code === EXIT_BLOCK) {
    if (opts.stopJson) process.stdout.write(`${stopBlockJson(reason)}\n`);
    process.stderr.write(`${reason}\n`);
  }
  process.exitCode = code;
}

/**
 * True when the file at `metaUrl` is the script node was asked to run. Both sides are
 * resolved to real paths, because node loads the main module by its real path while
 * process.argv[1] keeps the path as typed: through a symlinked plugin root a plain
 * comparison is false and the hook would exit 0 without deciding anything.
 */
export function isEntry(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const self = fileURLToPath(metaUrl);
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(self);
  } catch {
    return path.resolve(argv1) === self;
  }
}
