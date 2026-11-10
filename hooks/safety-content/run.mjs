// Shared command-line entry for the safety-content hooks.
//
// Reads the PreToolUse payload as JSON from stdin, calls the hook's handle(payload, deps)
// and turns its result into an exit code. One top-level try/catch applies the safety
// crash policy: any error (bad JSON, a throw inside handle, an unexpected result) blocks
// the tool call with exit 2 and a message on stderr. There is no flag or environment
// variable that forces a pass or a crash.

import fs from 'node:fs';
import { EXIT_ALLOW, EXIT_BLOCK } from './constants.mjs';

export function runHook(name, handle, deps) {
  let code = EXIT_BLOCK;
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
      process.stderr.write(`${name}: blocked: ${result.reason}\n`);
    } else {
      throw new Error('handle returned no decision');
    }
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    process.stderr.write(
      `${name}: blocked because the hook failed (safety hooks fail closed): ${message}\n`,
    );
    code = EXIT_BLOCK;
  }
  process.exitCode = code;
}
