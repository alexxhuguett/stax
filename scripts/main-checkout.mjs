#!/usr/bin/env node
// Prints the absolute path of the main checkout of the repo the current folder is in,
// also from a linked worktree, so that every worktree resolves to the same project
// (docs/contracts/config.md, "Where a session is"). With --tickets it prints the
// project's plain-files tickets folder instead: <main checkout>/<tracker.tickets_folder>,
// default work/tickets.
//
// It asks git where the repository is (`git rev-parse --git-common-dir`), so it agrees
// with git on every repo layout, and prints a plain path that a skill types into later
// git commands. A node script that runs git is not a command substitution, so skills can
// run it where the command hooks block git inside one (hooks/safety-commands/README.md).
// - The main checkout is the parent of the common dir when that is named `.git`.
// - A common dir with another name (a submodule or a separate git dir) is accepted only
//   outside a linked worktree; then the main checkout is git's `--show-toplevel`.
// - Where git refuses, the repo is bare, or the result is not a folder, it refuses too.
//
// Usage: node scripts/main-checkout.mjs [--tickets]
// Exit 0: the path on stdout. Exit 1: not in a repo, or unreadable settings (stderr says
// which file). Exit 2: bad usage.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';

const USAGE = 'usage: node scripts/main-checkout.mjs [--tickets]';
const DEFAULT_TICKETS = 'work/tickets';

export class Fail extends Error {}

// Variables that point git somewhere other than the current folder. The main checkout is
// defined by the folder (docs/contracts/config.md), so they are dropped.
const GIT_ENV_DROP = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'];

function git(cwd, args) {
  const env = { ...process.env };
  for (const k of GIT_ENV_DROP) delete env[k];
  try {
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Fail('main-checkout: git is not installed or not on PATH');
    const why = String(err.stderr || '').trim().split('\n')[0] || `git exited ${err.status}`;
    throw new Fail(`main-checkout: not in a repository (git: ${why}); run this from the project's repo`);
  }
}

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The main checkout for `cwd`, or a Fail where git refuses or the answer is unclear. */
export function mainCheckout(cwd = process.cwd()) {
  const dir = path.resolve(cwd);
  if (!isDir(dir)) throw new Fail(`main-checkout: ${dir}: folder not found`);
  const lines = git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--is-bare-repository'])
    .split('\n').filter((l) => l !== '');
  if (lines.length !== 3) throw new Fail(`main-checkout: unexpected answer from git rev-parse: ${JSON.stringify(lines)}`);
  const [gitDir, common, bare] = lines;
  if (bare !== 'false') throw new Fail(`main-checkout: ${common} is a bare repository, which has no main checkout`);
  if (!isDir(common)) throw new Fail(`main-checkout: git named ${common} as the common dir, which is not a folder`);
  let main;
  if (path.basename(common) === '.git') main = path.dirname(common);
  else if (gitDir === common) {
    // A submodule or a separate git dir, not a linked worktree: its work tree is the checkout.
    main = git(dir, ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
  } else {
    throw new Fail(`main-checkout: the common dir ${common} is not named .git, so the main checkout of this linked worktree can't be told; run this from the main checkout`);
  }
  if (!isDir(main)) throw new Fail(`main-checkout: ${main}: main checkout not found`);
  return fs.realpathSync.native(main);
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function loadSettings(file) {
  let data;
  try {
    data = parseYaml(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Fail(`main-checkout: ${file}: ${err.message}`);
  }
  if (data === null) return {};
  if (!isObj(data)) throw new Fail(`main-checkout: ${file}: must be a mapping`);
  return data;
}

/** The plain-files tickets folder of the project `main` belongs to. */
export function ticketsFolder(main, env = process.env, home = os.homedir()) {
  const cfg = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const repoFile = path.join(main, '.stax', 'config.yml');
  const homeFile = path.join(cfg, 'stax', 'projects', `${path.basename(main)}.yml`);
  const file = fs.existsSync(repoFile) ? repoFile : fs.existsSync(homeFile) ? homeFile : null;
  const settings = file ? loadSettings(file) : {};
  const tracker = settings.tracker;
  let folder = isObj(tracker) && tracker.tickets_folder !== null && tracker.tickets_folder !== undefined
    ? tracker.tickets_folder : DEFAULT_TICKETS;
  if (typeof folder !== 'string') throw new Fail(`main-checkout: ${file}: tracker.tickets_folder must be a string`);
  folder = folder.replace(/\/+$/, '');
  const segs = folder.split('/');
  if (!folder || path.isAbsolute(folder) || segs.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Fail(`main-checkout: ${file}: tracker.tickets_folder is ${JSON.stringify(folder)}: expected a path inside the repo, such as work/tickets`);
  }
  return path.join(main, ...segs);
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== '--tickets')) {
    process.stderr.write(`main-checkout: unexpected argument${argv.length > 1 ? 's' : ''} ${argv.map((a) => JSON.stringify(a)).join(' ')}\n${USAGE}\n`);
    return 2;
  }
  try {
    const top = mainCheckout();
    process.stdout.write(`${argv.length ? ticketsFolder(top) : top}\n`);
    return 0;
  } catch (err) {
    if (!(err instanceof Fail)) throw err;
    process.stderr.write(`${err.message}\n`);
    return 1;
  }
}

const self = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
if (process.argv[1] && self(process.argv[1]) === self(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
