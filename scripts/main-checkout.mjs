#!/usr/bin/env node
// Prints the absolute path of the main checkout of the repo the current folder is in,
// also from a linked worktree, so that every worktree resolves to the same project
// (docs/contracts/config.md, "Where a session is"). With --tickets it prints the
// project's plain-files tickets folder instead: <main checkout>/<tracker.tickets_folder>,
// default work/tickets.
//
// It asks git, from node, and prints a plain path that a skill types into later git
// commands. A node script that runs git is not a command substitution, so skills can run
// it where the command hooks block git inside one (hooks/safety-commands/README.md).
// It prints a path only when git names a non-bare main worktree that exists and agrees
// with itself; every other layout exits 1 (T51), because a wrong path is worse than none:
// - Outside a linked worktree the current repo is the main one, and its checkout is git's
//   `--show-toplevel` (this follows a separate git dir and `core.worktree`).
// - Otherwise, or where git has no toplevel (the cwd is inside the git dir), the main
//   worktree is the first entry of `git worktree list --porcelain`. It is refused when git
//   marks it bare, or when git run there does not put the checkout at that same folder on
//   this same repo (a separate git dir, `core.worktree` elsewhere).
// - The main worktree must hold the checkout: every top-level entry of the index (sparse
//   entries aside; HEAD's tree when the index is empty) is there, as the kind git tracks. This refuses the parent of a separate git
//   dir named `.git` and a bare clone switched to `core.bare=false`, whatever else is in
//   the folder. With nothing tracked yet it is accepted only as git's own toplevel from
//   outside a linked worktree.
// - Where git refuses, or git is older than MIN_GIT, it refuses too.
//
// Usage: node scripts/main-checkout.mjs [--tickets]   (needs git 2.36 or later)
// Exit 0: the path on stdout. Exit 1: no main checkout git can prove, git too old or
// missing, or unreadable settings (stderr says which). Exit 2: bad usage.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';

// 2.31 added `rev-parse --path-format`, 2.36 `worktree list -z`.
const MIN_GIT = [2, 36];
const MIN_GIT_TEXT = `git ${MIN_GIT.join('.')} or later`;
const USAGE = `usage: node scripts/main-checkout.mjs [--tickets]  (needs ${MIN_GIT_TEXT})`;
const DEFAULT_TICKETS = 'work/tickets';

export class Fail extends Error {}

// Variables that point git somewhere other than the current folder. The main checkout is
// defined by the folder (docs/contracts/config.md), so they are dropped.
const GIT_ENV_DROP = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE'];

/** Runs git in `cwd`: `{ ok: true, out }`, or `{ ok: false, why }` with git's first error line. */
function tryGit(cwd, args) {
  const env = { ...process.env };
  for (const k of GIT_ENV_DROP) delete env[k];
  try {
    return { ok: true, out: execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (err) {
    if (err.code === 'ENOENT') throw new Fail('main-checkout: git is not installed or not on PATH');
    return { ok: false, why: String(err.stderr || '').trim().split('\n')[0] || `git exited ${err.status}` };
  }
}

function git(cwd, args) {
  const r = tryGit(cwd, args);
  if (!r.ok) throw new Fail(`main-checkout: not in a repository (git: ${r.why}); run this from the project's repo`);
  return r.out;
}

const lines = (out) => out.split('\n').filter((l) => l !== '');

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/** Refuses a git older than MIN_GIT, whose answers this script can't read. */
function checkGitVersion(cwd) {
  const r = tryGit(cwd, ['--version']);
  const found = r.ok ? r.out.trim() : '';
  const m = /^git version (\d+)\.(\d+)/.exec(found);
  const [major, minor] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])) {
    throw new Fail(`main-checkout: needs ${MIN_GIT_TEXT}, found ${JSON.stringify(found)}; update git`);
  }
}

/** The first entry of `git worktree list --porcelain -z`: git's main worktree. */
function mainEntry(cwd) {
  const out = git(cwd, ['worktree', 'list', '--porcelain', '-z']);
  const fields = out.split('\0\0')[0].split('\0');
  if (!fields[0].startsWith('worktree ')) {
    throw new Fail(`main-checkout: unexpected answer from git worktree list: ${JSON.stringify(fields[0])}`);
  }
  return { dir: fields[0].slice('worktree '.length), bare: fields.includes('bare') };
}

/** `dir`, once git run there confirms it is the checkout of the repo whose common dir is `common`. */
function confirmMain(dir, common) {
  if (!isDir(dir)) throw new Fail(`main-checkout: git names ${dir} as the main worktree, but that folder is missing`);
  const r = tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel']);
  if (!r.ok) {
    throw new Fail(`main-checkout: git names ${dir} as the main worktree, but it is not a checkout (git: ${r.why}); run this from the main checkout`);
  }
  const ans = lines(r.out);
  if (ans.length !== 3) throw new Fail(`main-checkout: unexpected answer from git rev-parse: ${JSON.stringify(ans)}`);
  const [gitDir, theirCommon, top] = ans.map(real);
  if (gitDir !== real(common) || theirCommon !== real(common)) {
    throw new Fail(`main-checkout: git names ${dir} as the main worktree, but git there uses ${gitDir}, not ${common}; run this from the main checkout`);
  }
  if (top !== real(dir)) {
    throw new Fail(`main-checkout: git names ${dir} as the main worktree, but its checkout is ${top}; run this from the main checkout`);
  }
  return dir;
}

/**
 * The top-level entries git tracks for the main worktree, as `{ name, type }`: those of
 * the index, leaving out sparse-checkout (skip-worktree) entries, which are absent by
 * design; or, when the index is empty (a bare clone never wrote one), those of HEAD's
 * tree. `from` is a folder whose HEAD and index are the main worktree's.
 */
function trackedTop(from) {
  const types = new Map();
  let sparse = false;
  for (const rec of git(from, ['ls-files', '-z', '-t', '--full-name', ':/']).split('\0')) {
    if (rec === '') continue;
    if (rec.startsWith('S ')) {
      sparse = true;
      continue;
    }
    const file = rec.slice(2);
    const slash = file.indexOf('/');
    if (slash === -1) types.set(file, types.get(file) || 'leaf');
    else types.set(file.slice(0, slash), 'tree');
  }
  if (types.size || sparse) return [...types].map(([name, type]) => ({ name, type }));
  const tree = tryGit(from, ['rev-parse', '-q', '--verify', 'HEAD^{tree}']);
  if (!tree.ok) return [];
  const entries = [];
  for (const rec of git(from, ['ls-tree', '-z', '--full-tree', tree.out.trim()]).split('\0')) {
    if (rec === '') continue;
    const tab = rec.indexOf('\t');
    entries.push({ name: rec.slice(tab + 1), type: rec.slice(0, tab).split(' ')[1] });
  }
  return entries;
}

/** Whether `main` holds the tracked top-level entry, as the kind git tracks. */
function holds(main, { name, type }) {
  let st;
  try {
    st = fs.lstatSync(path.join(main, name));
  } catch {
    return false;
  }
  // A tracked folder that holds a `.git` is a linked worktree or another repo placed there.
  if (type === 'tree') return st.isDirectory() && !fs.existsSync(path.join(main, name, '.git'));
  if (type === 'commit') return st.isDirectory();
  if (type === 'blob') return st.isFile() || st.isSymbolicLink();
  return true; // 'leaf': a file, a link, or a submodule folder
}

/**
 * Refuses a main worktree that does not hold the checkout. With files tracked, every
 * top-level entry of the index (or of HEAD) must be there, as the same kind, so a stray
 * `.DS_Store` or note in the parent of a separate `x/.git` proves nothing.
 * With nothing tracked there is nothing to look for, so `main` is accepted only as git's
 * own toplevel for this git dir, run from inside `main`; from a linked worktree or the
 * git dir (`viaToplevel` false) that can't tell a new repo from the parent of a separate
 * `x/.git`, so it refuses. `from` is a folder whose HEAD and index are the main worktree's.
 */
function checkHoldsCheckout(main, from, viaToplevel, gitDir) {
  const entries = trackedTop(from);
  if (entries.length) {
    const missing = entries.filter((e) => !holds(main, e)).map((e) => e.name);
    if (missing.length === 0) return;
    if (missing.length === entries.length) {
      throw new Fail(`main-checkout: ${main} holds none of the files git tracks, so it is not the checkout; run this from the main checkout`);
    }
    const shown = missing.slice(0, 3).join(', ') + (missing.length > 3 ? `, and ${missing.length - 3} more` : '');
    throw new Fail(`main-checkout: ${main} lacks tracked ${shown}, so it can't be confirmed as the checkout; restore them (or git rm them) in the main checkout`);
  }
  if (viaToplevel) {
    const r = tryGit(main, [`--git-dir=${gitDir}`, 'rev-parse', '--show-toplevel']);
    if (r.ok && real(r.out.replace(/\n$/, '')) === real(main)) return;
  }
  throw new Fail(`main-checkout: git tracks no files yet, so ${main} can't be confirmed as the main checkout; run this from the main checkout`);
}

/** The main checkout for `cwd`, or a Fail where git refuses or the answer is unclear. */
export function mainCheckout(cwd = process.cwd()) {
  const dir = path.resolve(cwd);
  if (!isDir(dir)) throw new Fail(`main-checkout: ${dir}: folder not found`);
  checkGitVersion(dir);
  const ans = lines(git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--is-bare-repository']));
  if (ans.length !== 3) throw new Fail(`main-checkout: unexpected answer from git rev-parse: ${JSON.stringify(ans)}`);
  const [gitDir, common, bare] = ans;
  if (!isDir(common)) throw new Fail(`main-checkout: git named ${common} as the common dir, which is not a folder`);
  const entry = mainEntry(dir);
  if (bare !== 'false' || entry.bare) {
    throw new Fail(`main-checkout: ${common} is a bare repository, which has no main checkout`);
  }
  const top = gitDir === common ? tryGit(dir, ['rev-parse', '--show-toplevel']) : { ok: false };
  const main = top.ok ? top.out.replace(/\n$/, '') : confirmMain(entry.dir, common);
  if (!isDir(main)) throw new Fail(`main-checkout: ${main}: main checkout not found`);
  checkHoldsCheckout(main, top.ok ? dir : main, top.ok, common);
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
