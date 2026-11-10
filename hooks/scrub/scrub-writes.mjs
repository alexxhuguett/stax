#!/usr/bin/env node
// scrub-writes: the registered command for the scrub hook (hooks/scrub/README.md).
//
// A wrapper with no static imports, so nothing can fail before its try/catch: it loads
// handler.mjs dynamically and runs it, and any failure on the way (a missing or broken
// module, a throw, an unhandled error) exits 2, which blocks the tool call. Exit 2 is
// written here as a literal on purpose; importing it from constants.mjs could itself fail.
// Register it with "onFailure": "block" as well, so a hook that can't start or times
// out also blocks.
//
// Event: PreToolUse. Matcher: ^(Write|Edit|Bash)$

const EXIT_BLOCK = 2;

function failClosed(err) {
  const message = err && err.message ? err.message : String(err);
  try {
    process.stderr.write(`scrub-writes: blocked because the hook failed (safety hooks fail closed): ${message}\n`);
  } finally {
    process.exit(EXIT_BLOCK);
  }
}

process.on('uncaughtException', failClosed);
process.on('unhandledRejection', failClosed);

try {
  const { main } = await import('./handler.mjs');
  const code = main();
  if (code !== 0 && code !== EXIT_BLOCK) throw new Error(`unexpected exit code ${code}`);
} catch (err) {
  failClosed(err);
}
