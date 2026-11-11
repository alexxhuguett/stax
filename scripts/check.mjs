#!/usr/bin/env node
// The one check for this repo, run locally (`npm run check`) and in CI.
//
// 1. Runs every tests/**/*.test.mjs with `node --test`.
// 2. Lints every skills/*/SKILL.md (rules in scripts/lib/skill-lint.mjs).
//
// Prints one line per problem ("path:line: error|warning: message") and a summary.
// Exit 0: no errors (warnings allowed). Exit 1: any error or failing test.
// Exit 2: bad usage.
//
// It also prints one "check: warning:" line on stderr when the pre-push hook is not
// installed in the clone that contains this script (the definition in
// scripts/git-hooks/install-state.mjs), so that a drifted install, which lets pushes go
// through unchecked, is seen by whoever runs the check. The warning never changes the exit
// code and is not printed when CI is set (CI runs the check itself and has no hook).
//
// Usage: node scripts/check.mjs [--root <dir>] [--lint-only | --tests-only]

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lintSkills } from './lib/skill-lint.mjs';

function usage(message) {
  process.stderr.write(`check: ${message}\nusage: node scripts/check.mjs [--root <dir>] [--lint-only | --tests-only]\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), lint: true, tests: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') {
      if (!argv[i + 1]) usage('--root needs a directory');
      opts.root = path.resolve(argv[++i]);
    } else if (a === '--lint-only') opts.tests = false;
    else if (a === '--tests-only') opts.lint = false;
    else usage(`unknown option "${a}"`);
  }
  if (!opts.lint && !opts.tests) usage('--lint-only and --tests-only cannot be combined');
  if (!fs.existsSync(opts.root) || !fs.statSync(opts.root).isDirectory()) {
    usage(`root "${opts.root}" is not a directory`);
  }
  return opts;
}

// All tests/**/*.test.mjs, sorted, skipping node_modules and dot folders.
function findTests(root) {
  const found = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (d.isFile() && d.name.endsWith('.test.mjs')) found.push(p);
    }
  };
  const testsDir = path.join(root, 'tests');
  if (fs.existsSync(testsDir)) walk(testsDir);
  return found.sort();
}

function runTests(root) {
  const files = findTests(root);
  if (files.length === 0) {
    console.log('tests: none found');
    return true;
  }
  // When check.mjs itself runs under `node --test`, the inherited NODE_TEST_CONTEXT
  // makes the inner runner report to the outer one and exit 0 even on failure.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit', env });
  const ok = r.status === 0;
  console.log(`tests: ${files.length} file(s), ${ok ? 'passed' : 'FAILED'}`);
  return ok;
}

const HOOK_FIX = 'Run: node scripts/setup.mjs';

/**
 * The drift warning line, or null when the hook is installed, CI is set, or this script is
 * not in a git working tree (nothing to install into). Never throws: a broken state read is
 * itself reported as a warning, so drift cannot hide behind an error.
 */
export async function hookWarning(env = process.env) {
  if (env.CI !== undefined) return null;
  let state;
  try {
    const { installState } = await import('./git-hooks/install-state.mjs');
    state = installState();
  } catch (err) {
    if (err && err.code === 'NOT_A_GIT_TREE') return null;
    const why = err && err.message ? err.message.split('\n')[0] : String(err);
    return `check: warning: could not tell whether the pre-push hook is installed (${why}), so pushes may not be checked. ${HOOK_FIX}`;
  }
  if (state.problems.length === 0) return null;
  return `check: warning: the pre-push hook is not installed in this clone, so pushes are not checked (${state.problems.join('; ')}). ${HOOK_FIX}`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let failed = false;

  if (opts.tests && !runTests(opts.root)) failed = true;

  if (opts.lint) {
    const { skills, problems } = lintSkills(opts.root);
    for (const p of problems) console.log(`${p.file}:${p.line}: ${p.severity}: ${p.message}`);
    const errors = problems.filter((p) => p.severity === 'error').length;
    const warnings = problems.length - errors;
    console.log(`lint: ${skills} skill(s) linted, ${errors} error(s), ${warnings} warning(s)`);
    if (errors > 0) failed = true;
  }

  // Printed last before the summary, so it is not scrolled away by the test output.
  const warning = await hookWarning();
  if (warning) fs.writeSync(2, `${warning}\n`);

  console.log(failed ? 'check: FAILED' : 'check: OK');
  process.exit(failed ? 1 : 0);
}

await main();
