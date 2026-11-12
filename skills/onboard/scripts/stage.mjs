#!/usr/bin/env node
// Shows and installs the files onboarding drafted in its staging folder, so the skill
// needs no shell function, subshell or loop (the command hooks can't read those and
// block them).
//
// Usage:
//   node stage.mjs diff    <staged folder> <target folder>
//   node stage.mjs install <staged folder> <target folder>
//
// Both walk every regular file under <staged folder>, in sorted order of its path
// relative to that folder.
// - diff: for a file that exists under <target folder>, prints `diff -u <target file>
//   <staged file>`; for a new one, prints "new file: <target file>" and then
//   `diff -u /dev/null <staged file>`. No output means nothing would change.
// - install: copies each file to the same relative path under <target folder>, creating
//   its folders, and prints "installed <target file>" for each.
// Exit 0 when done; 1 with a message on stderr when a folder can't be read, `diff` fails
// (exit above 1) or a copy fails; 2 on bad usage.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

class UsageError extends Error {}

/** Every regular file under `dir`, as sorted paths relative to it ("a/b.yml"). */
export function stagedFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

function diff(staged, target, { stdout, stderr }) {
  for (const rel of stagedFiles(staged)) {
    const from = path.join(staged, rel);
    const to = path.join(target, rel);
    let args;
    if (fs.existsSync(to)) args = ['-u', to, from];
    else {
      stdout.write(`new file: ${to}\n`);
      args = ['-u', '/dev/null', from];
    }
    const r = spawnSync('diff', args, { encoding: 'utf8' });
    if (r.error || r.status === null || r.status > 1) {
      stderr.write(`stage diff: diff ${args.join(' ')} failed: ${r.error ? r.error.message : (r.stderr || `exit ${r.status}`).trim()}\n`);
      return 1;
    }
    stdout.write(r.stdout);
  }
  return 0;
}

function install(staged, target, { stdout }) {
  for (const rel of stagedFiles(staged)) {
    const to = path.join(target, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(staged, rel), to);
    stdout.write(`installed ${to}\n`);
  }
  return 0;
}

export function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  try {
    const [cmd, staged, target, ...rest] = argv;
    if (!['diff', 'install'].includes(cmd) || !staged || !target || rest.length) {
      throw new UsageError('usage: stage.mjs diff|install <staged folder> <target folder>');
    }
    if (!fs.statSync(staged, { throwIfNoEntry: false })?.isDirectory()) {
      io.stderr.write(`stage ${cmd}: ${staged} is not a folder; run the "Stage" block first\n`);
      return 1;
    }
    return cmd === 'diff' ? diff(staged, target, io) : install(staged, target, io);
  } catch (e) {
    if (e instanceof UsageError) {
      io.stderr.write(`stage: ${e.message}\n`);
      return 2;
    }
    io.stderr.write(`stage: ${e.message}\n`);
    return 1;
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
