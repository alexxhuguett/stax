// Command-line entry for the scrub hook.
//
// Reads the PreToolUse payload as JSON from stdin, calls handle(payload, deps) and turns
// its result into the hook output:
//   allow   -> exit 0, nothing on stdout (normal permission flow);
//   rewrite -> exit 0, one JSON object on stdout with hookSpecificOutput.updatedInput;
//   block   -> exit 2, the reason on stderr.
// One top-level try/catch applies the safety crash policy: any error (bad JSON, a throw
// inside handle, an unexpected result) blocks with exit 2. No flag or environment
// variable forces a pass or a crash.

import fs from 'node:fs';
import { EVENT, EXIT_ALLOW, EXIT_BLOCK, OUT_CONTEXT, OUT_EVENT, OUT_SPECIFIC, OUT_UPDATED_INPUT } from './constants.mjs';

/** The stdout JSON for a rewrite: no permissionDecision, so nothing is auto-approved. */
export function rewriteOutput(result) {
  return JSON.stringify({
    [OUT_SPECIFIC]: {
      [OUT_EVENT]: EVENT,
      [OUT_UPDATED_INPUT]: result.updatedInput,
      [OUT_CONTEXT]: result.context,
    },
  });
}

/**
 * @param {string} name hook name for messages
 * @param {Function} handle
 * @param {object} deps
 * @param {{ stdin?: () => string, stdout?: (s: string) => void, stderr?: (s: string) => void }} [io]
 * @returns {number} the exit code, also set on process.exitCode
 */
export function runHook(name, handle, deps, io = {}) {
  const readIn = io.stdin || (() => fs.readFileSync(0, 'utf8'));
  const out = io.stdout || ((s) => process.stdout.write(s));
  const err = io.stderr || ((s) => process.stderr.write(s));
  let code = EXIT_BLOCK;
  let stdout = '';
  try {
    const raw = readIn();
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (e) {
      throw new Error(`the hook payload on stdin is not valid JSON (${e.message})`);
    }
    const result = handle(payload, deps);
    if (result && result.decision === 'allow') {
      code = EXIT_ALLOW;
    } else if (result && result.decision === 'rewrite' && result.updatedInput && typeof result.updatedInput === 'object' && typeof result.context === 'string') {
      stdout = `${rewriteOutput(result)}\n`;
      code = EXIT_ALLOW;
    } else if (result && result.decision === 'block' && typeof result.reason === 'string') {
      err(`${name}: blocked: ${result.reason}\n`);
    } else {
      throw new Error('handle returned no decision');
    }
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    err(`${name}: blocked because the hook failed (safety hooks fail closed): ${message}\n`);
    code = EXIT_BLOCK;
    stdout = '';
  }
  if (stdout) out(stdout);
  process.exitCode = code;
  return code;
}
