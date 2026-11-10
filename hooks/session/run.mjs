#!/usr/bin/env node
// Command-line entry for the session hooks: `node run.mjs <hook>`, where <hook> is
// `session-start` or `heartbeat`.
//
// Convenience hooks fail open (P4). This file imports only Node built-ins at the top and
// loads the hook module inside one try/catch, so a missing or broken module, bad JSON on
// stdin, or any throw inside the hook exits 0, prints nothing on stdout and notes the
// error on stderr. There is no flag or environment variable that forces a crash or a pass.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const HOOKS = ['session-start', 'heartbeat'];
const EXIT_OK = 0; // constants.mjs is loaded later, inside the try, so it can't crash this file.

function note(stderr, name, err) {
  const message = err && err.message ? err.message : String(err);
  stderr.write(`ax ${name}: skipped, the hook failed (convenience hooks fail open): ${message.split('\n')[0]}\n`);
}

/**
 * Runs one hook on a raw payload. Always resolves to exit code 0.
 * @param {string} name hook name, for messages
 * @param {(payload: unknown, deps: object) => Promise<{stdout?: string}>|{stdout?: string}} handle
 * @param {string} raw the payload text from stdin
 * @param {object} deps
 * @param {{stdout: {write: Function}, stderr: {write: Function}}} io
 */
export async function runHandle(name, handle, raw, deps, io) {
  try {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      throw new Error(`the hook payload on stdin is not valid JSON (${err.message})`);
    }
    const result = await handle(payload, deps);
    const out = result && typeof result.stdout === 'string' ? result.stdout : '';
    if (out !== '') io.stdout.write(out.endsWith('\n') ? out : `${out}\n`);
  } catch (err) {
    note(io.stderr, name, err);
  }
  return EXIT_OK;
}

/** Loads the named hook and runs it on stdin. Always resolves to exit code 0. */
export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  const name = argv[0];
  try {
    if (!HOOKS.includes(name)) throw new Error(`unknown hook "${name}"; use one of: ${HOOKS.join(', ')}`);
    const mod = await import(new URL(`./${name}.mjs`, import.meta.url).href);
    const raw = fs.readFileSync(0, 'utf8');
    return await runHandle(name, mod.handle, raw, mod.defaultDeps(), io);
  } catch (err) {
    note(io.stderr, name ?? 'session hook', err);
    return EXIT_OK;
  }
}

let invoked = '';
try {
  invoked = process.argv[1] ? fs.realpathSync(process.argv[1]) : '';
} catch {
  invoked = '';
}
if (invoked === fileURLToPath(import.meta.url) || invoked === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    () => { process.exitCode = EXIT_OK; },
  );
}
