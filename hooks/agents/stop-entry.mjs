#!/usr/bin/env node
// stop-entry: the registered command for no-finish-without-evidence on Stop and
// SubagentStop (hooks/agents/README.md, "Registration").
//
// "onFailure": "block" has no effect on Stop and SubagentStop, so a stop hook that fails
// before its own code runs (a missing or broken module) would let the agent stop. This
// wrapper has no static imports, so nothing can fail before its try/catch: it loads the
// hook dynamically and runs it, and any failure on the way blocks with exit 2 and the
// Stop decision JSON on stdout. The literals below are written here on purpose; importing
// them from constants.mjs could itself fail. It is never imported, so it has no
// "am I the main script" check that a symlinked plugin root could fool.

const EXIT_BLOCK = 2;
const NAME = 'no-finish-without-evidence';

function failClosed(err) {
  const message = err && err.message ? err.message : String(err);
  // Claude Code reads "No such file or directory" on stderr as a non-blocking error here.
  const reason = `${NAME}: blocked because the hook failed (safety hooks fail closed): ${message}`.replace(/no such file or directory/gi, 'not found');
  try {
    process.stdout.write(`${JSON.stringify({ decision: 'block', reason })}\n`);
    process.stderr.write(`${reason}\n`);
  } finally {
    process.exit(EXIT_BLOCK);
  }
}

process.on('uncaughtException', failClosed);
process.on('unhandledRejection', failClosed);

try {
  const { main } = await import('./no-finish-without-evidence.mjs');
  main();
  if (process.exitCode !== 0 && process.exitCode !== EXIT_BLOCK) throw new Error(`unexpected exit code ${process.exitCode}`);
} catch (err) {
  failClosed(err);
}
