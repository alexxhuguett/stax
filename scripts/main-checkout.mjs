#!/usr/bin/env node
// Prints the absolute path of the main checkout of the repo the current folder is in,
// also from a linked worktree, so that every worktree resolves to the same project
// (docs/contracts/config.md, "Where a session is"). With --tickets it prints the
// project's plain-files tickets folder instead: <main checkout>/<tracker.tickets_folder>,
// default work/tickets.
//
// It reads git's files and runs no git process, so skills can run it where the command
// hooks block git inside a command substitution (hooks/safety-commands/README.md):
// - a `.git` folder: the main checkout is the folder that holds it;
// - a `.git` file (`gitdir: <path>`) whose git dir has a `commondir` file (a linked
//   worktree): the main checkout is the parent of that common dir;
// - a `.git` file with no `commondir` (a submodule or a separate git dir): the folder
//   that holds the `.git` file.
//
// Usage: node scripts/main-checkout.mjs [--tickets]
// Exit 0: the path on stdout. Exit 1: not in a repo, or unreadable settings (stderr says
// which file). Exit 2: bad usage.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';

const USAGE = 'usage: node scripts/main-checkout.mjs [--tickets]';
const DEFAULT_TICKETS = 'work/tickets';

export class Fail extends Error {}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Fail(`main-checkout: ${file}: cannot read (${err.code || err.message})`);
  }
}

/** The main checkout for `cwd`, or a Fail when no repo encloses it. */
export function mainCheckout(cwd = process.cwd()) {
  let dir = path.resolve(cwd);
  try {
    dir = fs.realpathSync.native(dir);
  } catch {
    throw new Fail(`main-checkout: ${dir}: folder not found`);
  }
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let st = null;
    try {
      st = fs.statSync(dotGit);
    } catch {
      st = null;
    }
    if (st && st.isDirectory()) return dir;
    if (st && st.isFile()) return fromGitFile(dotGit, dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Fail(`main-checkout: not in a repository (no .git in ${path.resolve(cwd)} or any folder above it); run this from the project's repo`);
}

function fromGitFile(dotGit, holder) {
  const text = readText(dotGit);
  const m = /^gitdir: (.+?)\r?\n?$/.exec(text);
  if (!m) throw new Fail(`main-checkout: ${dotGit}: not a "gitdir: <path>" file`);
  const gitDir = path.resolve(holder, m[1]);
  // git refuses a .git file whose git dir is gone (a pruned worktree, or a main repo
  // that was moved). Never fall back to the folder itself: that would name a worktree
  // as the main checkout.
  if (!isGitDir(gitDir)) {
    throw new Fail(`main-checkout: ${dotGit} points to ${gitDir}, which is not a git dir (pruned worktree or moved repo?); repair it with "git worktree repair" from the main checkout`);
  }
  const commonFile = path.join(gitDir, 'commondir');
  if (!fs.existsSync(commonFile)) return holder;
  const common = readText(commonFile).replace(/\r?\n$/, '');
  if (!common) throw new Fail(`main-checkout: ${commonFile}: empty`);
  const commonDir = path.resolve(gitDir, common);
  if (!isGitDir(commonDir)) {
    throw new Fail(`main-checkout: ${commonFile} names ${commonDir}, which is not a git dir; the main checkout can't be found`);
  }
  return fs.realpathSync.native(path.dirname(commonDir));
}

/** A folder with a HEAD file, as git requires of a git dir. */
function isGitDir(dir) {
  try {
    return fs.statSync(dir).isDirectory() && fs.statSync(path.join(dir, 'HEAD')).isFile();
  } catch {
    return false;
  }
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
