#!/usr/bin/env node
// Onboarding's "Skill shell lines" step: which skills run shell lines, and Claude Code's
// disableSkillShellExecution setting. A script, so the skill needs no loop or inline
// program in a shell block, and so its output is fixed words, paths and names: it never
// prints a line of a skill or a value from a settings file.
//
// Usage:
//   node skill-shell.mjs scan --config <dir> [--plugins <dir>] [--project <dir>]
//   node skill-shell.mjs get <settings file> [<settings file> ...]
//   node skill-shell.mjs set <settings file>
//
// scan: looks, in the skill locations of the Claude Code skills docs, for skills and
//   custom commands that hold a shell line: `!` followed by a backtick at the start of a
//   line or after whitespace, or a fenced block opened with ```! . Locations:
//   - user:    <config>/skills/<name>/SKILL.md and <config>/commands/**/*.md;
//   - project: <project>/.claude/skills/<name>/SKILL.md and <project>/.claude/commands/**/*.md;
//   - plugin:  each plugin root (every `installPath` in <plugins>/installed_plugins.json,
//     every <plugins>/cache/<marketplace>/<plugin>/<version>/ without `.orphaned_at`,
//     every <plugins>/synced/<plugin>/, and every skills-directory plugin, a skill folder
//     with .claude-plugin/plugin.json), then <root>/skills/<name>/SKILL.md and
//     <root>/commands/**/*.md. <plugins> defaults to <config>/plugins.
//   Symlinks are followed (Claude Code loads linked skills), each real folder once.
//   Prints one line per finding, `uses <source> <name> <path>` or
//   `unreadable <source> <name> <path>`, sorted, then `found: N use, M unreadable`; with
//   no finding at all it prints `none`. An unreadable file or folder is a finding, never
//   skipped, because it may hold shell lines. Names and paths are printed with control
//   characters escaped, so a crafted file name can't forge a line.
// get: prints `<file>: <word>` per file, the word one of `true`, `false`, `not set`,
//   `no file`, `not valid JSON` or `invalid` (a value that is not a boolean, never echoed).
// set: adds "disableSkillShellExecution": true to the file, keeping every other key
//   (written with two-space indents), creating the file and its folder if missing.
//   Refuses, writing nothing, when the file is not valid JSON or not a JSON object.
// Exit 0 when done; 1 when set or a read for get fails; 2 on bad usage.

import fs from 'node:fs';
import path from 'node:path';

export const KEY = 'disableSkillShellExecution';
const MAX_DEPTH = 6;
const MAX_FILES = 20000;

class UsageError extends Error {}

/** True when the text holds a shell line Claude Code would run while loading the skill. */
export function hasShellLine(text) {
  return /(^|\s)!`/m.test(text) || /^[ \t]*```!/m.test(text);
}

/** A name or path made safe for one output line. */
export function clean(s) {
  return String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\\]/g, (c) => (c === '\\' ? '\\\\' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
}

/** Scans the skill locations. Returns { findings: [{ status, source, name, path }], truncated }. */
export function scan({ config, plugins, project }, fsx = fs) {
  const findings = [];
  const seenFiles = new Set();
  const seenDirs = new Set();
  let files = 0;
  let truncated = false;
  const add = (status, source, name, p) => findings.push({ status, source, name, path: p });

  const realOf = (p) => { try { return fsx.realpathSync(p); } catch { return null; } };
  const statOf = (p) => { try { return fsx.statSync(p); } catch (e) { return e; } };

  function checkFile(source, name, file) {
    const real = realOf(file);
    if (real && seenFiles.has(real)) return;
    if (real) seenFiles.add(real);
    if (++files > MAX_FILES) { truncated = true; return; }
    let text;
    try { text = fsx.readFileSync(file, 'utf8'); } catch { add('unreadable', source, name, file); return; }
    if (hasShellLine(text)) add('uses', source, name, file);
  }

  // Entries of a folder; a missing folder is nothing, any other failure a finding.
  function list(source, name, dir) {
    try { return fsx.readdirSync(dir).sort(); } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      add('unreadable', source, name, dir);
      return [];
    }
  }

  function skillsDir(source, prefix, dir, pluginRoots) {
    const real = realOf(dir);
    if (!real) { const st = statOf(dir); if (st instanceof Error && st.code !== 'ENOENT') add('unreadable', source, `${prefix}*`, dir); return; }
    if (seenDirs.has(`s:${real}`)) return;
    seenDirs.add(`s:${real}`);
    for (const entry of list(source, `${prefix}*`, dir)) {
      const folder = path.join(dir, entry);
      const st = statOf(folder);
      if (st instanceof Error) { add('unreadable', source, prefix + entry, folder); continue; }
      if (!st.isDirectory()) continue;
      if (pluginRoots && fsx.existsSync(path.join(folder, '.claude-plugin', 'plugin.json'))) pluginRoots.push({ root: folder });
      const skill = path.join(folder, 'SKILL.md');
      const sst = statOf(skill);
      if (sst instanceof Error) { if (sst.code !== 'ENOENT') add('unreadable', source, prefix + entry, skill); continue; }
      checkFile(source, prefix + entry, skill);
    }
  }

  function commandsDir(source, prefix, dir, rel = [], depth = 0) {
    const real = realOf(dir);
    if (!real) { const st = statOf(dir); if (st instanceof Error && st.code !== 'ENOENT') add('unreadable', source, `${prefix}*`, dir); return; }
    if (seenDirs.has(`c:${real}`) || depth > MAX_DEPTH) return;
    seenDirs.add(`c:${real}`);
    for (const entry of list(source, prefix + [...rel, '*'].join(':'), dir)) {
      const p = path.join(dir, entry);
      const st = statOf(p);
      if (st instanceof Error) { add('unreadable', source, prefix + [...rel, entry].join(':'), p); continue; }
      if (st.isDirectory()) commandsDir(source, prefix, p, [...rel, entry], depth + 1);
      else if (st.isFile() && entry.endsWith('.md')) checkFile(source, prefix + [...rel, entry.slice(0, -3)].join(':'), p);
    }
  }

  function pluginRoot({ root, hint }) {
    const real = realOf(root);
    if (!real) { add('unreadable', 'plugin', hint || path.basename(root), root); return; }
    if (seenDirs.has(`p:${real}`)) return;
    seenDirs.add(`p:${real}`);
    let name = hint || path.basename(root);
    let skills = ['skills'];
    let commands = ['commands'];
    const manifest = path.join(root, '.claude-plugin', 'plugin.json');
    if (fsx.existsSync(manifest)) {
      let m;
      try { m = JSON.parse(fsx.readFileSync(manifest, 'utf8')); } catch { add('unreadable', 'plugin', name, manifest); return; }
      if (m && typeof m === 'object' && typeof m.name === 'string' && m.name) name = m.name;
      const extra = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
      skills = skills.concat(extra(m && m.skills));
      commands = commands.concat(extra(m && m.commands));
    }
    const inside = (rel) => { const p = path.resolve(root, rel); return p === root || p.startsWith(root + path.sep) ? p : null; };
    for (const rel of skills) { const p = inside(rel); if (p) skillsDir('plugin', `${name}:`, p); }
    for (const rel of commands) {
      const p = inside(rel);
      if (!p) continue;
      const st = statOf(p);
      if (!(st instanceof Error) && st.isFile()) { if (p.endsWith('.md')) checkFile('plugin', `${name}:${path.basename(p, '.md')}`, p); }
      else commandsDir('plugin', `${name}:`, p);
    }
  }

  const pluginRoots = [];
  if (config) {
    skillsDir('user', '', path.join(config, 'skills'), pluginRoots);
    commandsDir('user', '', path.join(config, 'commands'));
  }
  if (project) {
    skillsDir('project', '', path.join(project, '.claude', 'skills'), pluginRoots);
    commandsDir('project', '', path.join(project, '.claude', 'commands'));
  }
  const pdir = plugins || (config ? path.join(config, 'plugins') : null);
  if (pdir) {
    const installed = path.join(pdir, 'installed_plugins.json');
    const ist = statOf(installed);
    if (!(ist instanceof Error)) {
      try {
        const walk = (v) => {
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'installPath' && typeof x === 'string') pluginRoots.push({ root: x }); else walk(x); }
        };
        walk(JSON.parse(fsx.readFileSync(installed, 'utf8')));
      } catch { add('unreadable', 'plugin', 'installed_plugins.json', installed); }
    } else if (ist.code !== 'ENOENT') add('unreadable', 'plugin', 'installed_plugins.json', installed);
    const cache = path.join(pdir, 'cache');
    for (const mk of list('plugin', '*', cache)) {
      for (const pl of list('plugin', `${mk}:*`, path.join(cache, mk))) {
        for (const ver of list('plugin', pl, path.join(cache, mk, pl))) {
          const root = path.join(cache, mk, pl, ver);
          const st = statOf(root);
          if (st instanceof Error) { add('unreadable', 'plugin', pl, root); continue; }
          if (st.isDirectory() && !fsx.existsSync(path.join(root, '.orphaned_at'))) pluginRoots.push({ root, hint: pl });
        }
      }
    }
    const synced = path.join(pdir, 'synced');
    for (const e of list('plugin', '*', synced)) {
      const root = path.join(synced, e);
      const st = statOf(root);
      if (st instanceof Error) add('unreadable', 'plugin', e, root);
      else if (st.isDirectory()) pluginRoots.push({ root, hint: e });
    }
  }
  for (const root of pluginRoots) pluginRoot(root);

  findings.sort((a, b) => (a.status === b.status ? 0 : a.status === 'uses' ? -1 : 1) || a.source.localeCompare(b.source) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  return { findings, truncated };
}

export function formatScan({ findings, truncated }) {
  const lines = findings.map((f) => `${f.status} ${f.source} ${clean(f.name)} ${clean(f.path)}`);
  if (truncated) lines.push(`truncated: more than ${MAX_FILES} files; the list is incomplete`);
  if (!findings.length && !truncated) return 'none\n';
  const uses = findings.filter((f) => f.status === 'uses').length;
  lines.push(`found: ${uses} use, ${findings.length - uses} unreadable`);
  return `${lines.join('\n')}\n`;
}

/** The word for one settings file. Never returns a value read from the file. */
export function getWord(file, fsx = fs) {
  let text;
  try { text = fsx.readFileSync(file, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return 'no file'; throw e; }
  let s;
  try { s = JSON.parse(text); } catch { return 'not valid JSON'; }
  if (s === null || typeof s !== 'object' || Array.isArray(s)) return 'not valid JSON';
  if (!Object.hasOwn(s, KEY)) return 'not set';
  return s[KEY] === true ? 'true' : s[KEY] === false ? 'false' : 'invalid';
}

export function setKey(file, fsx = fs) {
  let s = {};
  let text = null;
  try { text = fsx.readFileSync(file, 'utf8'); } catch (e) { if (!e || e.code !== 'ENOENT') throw new Error(`${clean(file)}: can't be read; nothing written`); }
  if (text !== null) {
    try { s = JSON.parse(text); } catch { throw new Error(`${clean(file)}: not valid JSON; nothing written`); }
    if (s === null || typeof s !== 'object' || Array.isArray(s)) throw new Error(`${clean(file)}: not a JSON object; nothing written`);
  }
  s[KEY] = true;
  fsx.mkdirSync(path.dirname(file), { recursive: true });
  fsx.writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
}

const USAGE = 'usage: skill-shell.mjs scan --config <dir> [--plugins <dir>] [--project <dir>] | get <file>... | set <file>';

function parseScan(args) {
  const o = {};
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    const v = args[i + 1];
    if (!['--config', '--plugins', '--project'].includes(k) || v === undefined || v === '') throw new UsageError(`bad argument ${clean(k)}`);
    const key = k.slice(2);
    if (Object.hasOwn(o, key)) throw new UsageError(`${k} given twice`);
    o[key] = path.resolve(v);
  }
  if (!o.config) throw new UsageError('--config is required');
  return o;
}

export function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  try {
    const [cmd, ...rest] = argv;
    if (cmd === 'scan') { io.stdout.write(formatScan(scan(parseScan(rest)))); return 0; }
    if (cmd === 'get') {
      if (!rest.length) throw new UsageError('get needs at least one file');
      let code = 0;
      for (const f of rest) {
        try { io.stdout.write(`${clean(f)}: ${getWord(f)}\n`); } catch { io.stdout.write(`${clean(f)}: unreadable\n`); code = 1; }
      }
      return code;
    }
    if (cmd === 'set') {
      if (rest.length !== 1) throw new UsageError('set needs exactly one file');
      setKey(rest[0]);
      io.stdout.write(`set ${clean(rest[0])}\n`);
      return 0;
    }
    throw new UsageError(cmd === undefined ? 'no command' : `unknown command ${clean(cmd)}`);
  } catch (e) {
    if (e instanceof UsageError) { io.stderr.write(`skill-shell: ${e.message}\n${USAGE}\n`); return 2; }
    io.stderr.write(`skill-shell: ${e.message}\n`);
    return 1;
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main().
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
