#!/usr/bin/env node
// Copies the project's `worktree.copy` files (docs/contracts/config.md) from the main
// checkout into a worktree, so that no skill types a copy command that names them. Those
// files often match never_read (`.env.test` and `**/.env.*`), and the never-read hook
// blocks any command that names one. The script reads the settings itself, copies byte
// for byte and prints paths only: the contents never reach the transcript, so the
// never-read intent (an agent never sees a secret file's contents) still holds.
//
// Usage:
//   node worktree-copy.mjs --main <main checkout> --to <worktree> [--config-dir <dir>]
//
// Settings: `worktree.copy` from <main>/.stax/config.yml, else from
// <config dir>/stax/projects/<folder name of main>.yml (config dir: --config-dir, else
// $CLAUDE_CONFIG_DIR, else ~/.claude); no setting means an empty list.
//
// Symlinks are refused on both sides, by construction (T50 round 3), so a secret is never
// copied out of the main checkout or written through a link to a path never-read does not
// guard:
// - source: every component of <main>/<path> is checked with lstat; none may be a
//   symlink, the file must be a regular file, and its real path must be inside the real
//   path of <main>; it is opened with O_NOFOLLOW;
// - destination: every folder between <to> and the file is checked with lstat and must
//   be a real folder (missing ones are created one at a time); an existing file must be
//   a regular file, not a symlink. The bytes go to a new temporary file in the same
//   folder, opened exclusively ("wx"), which is then renamed over the destination: the
//   destination itself is never opened for writing.
//
// Prints "copied <path>" per file, or "worktree-copy: nothing listed in worktree.copy".
// Exit 1 with one line on stderr naming paths only, before copying anything, when a
// settings file does not parse, the list is not a list of repo-relative paths, a listed
// file is not a regular file in <main> (or a symlink is on the way), a destination is a
// symlink or not a regular file, or <to> is not a folder. Exit 2 on bad usage.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';

export class UsageError extends Error {}
export class Failure extends Error {}

const SEG_RE = /^(?!\.{1,2}$)[^/\\\x00-\x1F\x7F]+$/;

/** The settings file in use and its parsed value, or nulls when there is none. */
export function loadSettings(main, configDir) {
  const files = [path.join(main, '.stax', 'config.yml'), path.join(configDir, 'stax', 'projects', `${path.basename(main)}.yml`)];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    try {
      return { file, data: parseYaml(fs.readFileSync(file, 'utf8')) ?? {} };
    } catch (err) {
      throw new Failure(`${file}: ${err.message}`);
    }
  }
  return { file: null, data: {} };
}

/** The `worktree.copy` list, each entry checked as a repo-relative path. */
export function copyList({ file, data }) {
  const wt = data && typeof data === 'object' && Object.hasOwn(data, 'worktree') ? data.worktree : null;
  const list = wt && typeof wt === 'object' && Object.hasOwn(wt, 'copy') ? wt.copy : null;
  if (list === null) return [];
  if (!Array.isArray(list)) throw new Failure(`${file}: worktree.copy must be a list of repo-relative paths`);
  return list.map((p) => {
    if (typeof p !== 'string' || p === '' || path.isAbsolute(p) || !p.replace(/\/+$/, '').split('/').every((s) => SEG_RE.test(s))) {
      throw new Failure(`${file}: worktree.copy entry ${JSON.stringify(p)} is not a repo-relative path (no "..", no absolute path)`);
    }
    return p.replace(/\/+$/, '');
  });
}

export function copyFiles({ main, to, configDir }) {
  const mainAbs = path.resolve(main);
  const toAbs = path.resolve(to);
  if (!fs.statSync(mainAbs, { throwIfNoEntry: false })?.isDirectory()) throw new Failure(`--main ${mainAbs} is not a folder`);
  if (!fs.statSync(toAbs, { throwIfNoEntry: false })?.isDirectory()) throw new Failure(`--to ${toAbs} is not a folder`);
  if (fs.realpathSync(mainAbs) === fs.realpathSync(toAbs)) throw new Failure('--to is the main checkout itself; give the worktree');
  const mainReal = fs.realpathSync(mainAbs);
  const toReal = fs.realpathSync(toAbs);
  const list = copyList(loadSettings(mainAbs, configDir));
  // Check every file on both sides before copying any, so a bad entry never leaves half
  // a copy; the copy checks again right before it writes.
  for (const rel of list) {
    checkSource(mainReal, rel);
    checkDestination(toReal, rel, { create: false });
  }
  const done = [];
  for (const rel of list) {
    copyOne(mainReal, toReal, rel);
    done.push(rel);
  }
  return done;
}

/** The source <mainReal>/<rel>: no symlink anywhere on the way, a regular file inside main. */
export function checkSource(mainReal, rel) {
  const segs = rel.split('/');
  let cur = mainReal;
  for (const [i, seg] of segs.entries()) {
    cur = path.join(cur, seg);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    const shown = segs.slice(0, i + 1).join('/');
    if (!st) throw new Failure(`${rel} is listed in worktree.copy but is not a file in ${mainReal}; nothing copied`);
    if (st.isSymbolicLink()) throw new Failure(`${shown} in ${mainReal} is a symlink; worktree.copy copies only regular files inside the main checkout; nothing copied`);
    if (i < segs.length - 1 ? !st.isDirectory() : !st.isFile()) {
      throw new Failure(`${rel} is listed in worktree.copy but is not a file in ${mainReal}; nothing copied`);
    }
  }
  const real = fs.realpathSync(cur);
  if (!real.startsWith(mainReal + path.sep)) throw new Failure(`${rel} resolves outside ${mainReal}; nothing copied`);
  return cur;
}

/**
 * The destination <toReal>/<rel>: every folder on the way a real folder (never a
 * symlink), created one at a time when `create` is set; an existing file a regular file.
 */
export function checkDestination(toReal, rel, { create }) {
  const segs = rel.split('/');
  let cur = toReal;
  for (const [i, seg] of segs.entries()) {
    cur = path.join(cur, seg);
    const shown = segs.slice(0, i + 1).join('/');
    const last = i === segs.length - 1;
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (st && st.isSymbolicLink()) throw new Failure(`${shown} in ${toReal} is a symlink; refusing to write through it; nothing copied there`);
    if (last) {
      if (st && !st.isFile()) throw new Failure(`${shown} in ${toReal} exists and is not a regular file; nothing copied there`);
    } else if (st && !st.isDirectory()) {
      throw new Failure(`${shown} in ${toReal} is not a folder; nothing copied there`);
    } else if (!st && create) {
      fs.mkdirSync(cur);
    }
  }
  return cur;
}

function copyOne(mainReal, toReal, rel) {
  const src = checkSource(mainReal, rel);
  const dest = checkDestination(toReal, rel, { create: true });
  const fd = fs.openSync(src, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let data;
  let mode;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Failure(`${rel} in ${mainReal} is not a regular file; nothing copied`);
    mode = st.mode & 0o777;
    data = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.stax-copy-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const out = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeFileSync(out, data);
    fs.fchmodSync(out, mode);
  } catch (err) {
    fs.closeSync(out);
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.closeSync(out);
  // The last check before the rename: the destination name must still be no symlink.
  try {
    checkDestination(toReal, rel, { create: false });
    fs.renameSync(tmp, dest);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function main(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  try {
    const o = {};
    for (let i = 0; i < argv.length; i += 2) {
      const k = argv[i];
      if (!['--main', '--to', '--config-dir'].includes(k) || i + 1 >= argv.length || Object.hasOwn(o, k)) {
        throw new UsageError('usage: worktree-copy.mjs --main <main checkout> --to <worktree> [--config-dir <dir>]');
      }
      o[k] = argv[i + 1];
    }
    if (!o['--main'] || !o['--to']) throw new UsageError('usage: worktree-copy.mjs --main <main checkout> --to <worktree> [--config-dir <dir>]');
    const configDir = o['--config-dir'] ?? (env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
    const done = copyFiles({ main: o['--main'], to: o['--to'], configDir });
    if (done.length === 0) stdout.write('worktree-copy: nothing listed in worktree.copy\n');
    for (const rel of done) stdout.write(`copied ${rel}\n`);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      stderr.write(`worktree-copy: ${e.message}\n`);
      return 2;
    }
    // Messages hold paths only (ours, or the fs error's), never file contents.
    stderr.write(`worktree-copy: ${e.message}\n`);
    return 1;
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
