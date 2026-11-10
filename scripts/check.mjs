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

function main() {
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

  console.log(failed ? 'check: FAILED' : 'check: OK');
  process.exit(failed ? 1 : 0);
}

main();
