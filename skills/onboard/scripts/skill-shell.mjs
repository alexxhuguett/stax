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
// scan: lists the skills and custom commands that hold a shell line, in the locations of
//   the Claude Code skills and plugin docs. It fails safe: anything it can't read or
//   doesn't recognise is a finding, never skipped, and it never says "none" without
//   naming what it covered.
//   - Detection: `!` followed by a backtick anywhere, or ```! anywhere on a line. This
//     over-reports on purpose; missing one would understate the cost.
//   - user:    <config>/skills/<name>/SKILL.md, <config>/commands/**/*.md
//   - project: <project>/.claude/skills/<name>/SKILL.md, <project>/.claude/commands/**/*.md,
//              and every nested <dir>/.claude/skills and .claude/commands under <project>
//              (not inside .git or node_modules, which are named as not scanned)
//   - plugin:  each plugin root: every `installPath` in <plugins>/installed_plugins.json;
//              <plugins>/cache/<marketplace>/<plugin>/<version>/ without `.orphaned_at`;
//              <plugins>/synced/<plugin>/; every relative-path plugin of a marketplace in
//              <plugins>/known_marketplaces.json; every skills-directory plugin (a skill
//              folder with .claude-plugin/plugin.json). In each root: SKILL.md at the root,
//              skills/, the manifest's `skills` paths (a folder of <name>/SKILL.md or one
//              holding SKILL.md, "." for the root), commands/, and the manifest's
//              `commands` (path, array, or object map with `source` or inline `content`).
//              <plugins> defaults to <config>/plugins.
//   Every path is checked with lstat first, and only regular files are opened (non-
//   blocking), so a FIFO, socket or device is listed as not checked instead of hanging.
//   Symlinks are followed, each real folder once, so loops end.
//   Output, in order:
//     `scanned: <what> <path>` or `absent: <what> <path>` for each location;
//     `not scanned: <what>` for each documented location it does not cover;
//     findings, sorted: `uses <source> <name> <path>`, `unreadable <source> <name> <path>`,
//       `not checked: <path> (<why>)`;
//     then `none found in those locations`, or `found: N use, M unreadable, K not checked`.
//   Names and paths have control characters and backslashes escaped, so a crafted file
//   name can't forge a line.
// get: prints `<file>: <word>` per file, the word one of `true`, `false`, `not set`,
//   `no file`, `not valid JSON`, `invalid` (a value that is not a boolean, never echoed)
//   or `unreadable` (also anything that is not a regular file; exit 1).
// set: adds "disableSkillShellExecution": true to the file, keeping every other key
//   (written with two-space indents), creating the file and its folder if missing.
//   Refuses, writing nothing, when the file is not a regular file, not valid JSON or not
//   a JSON object.
// Exit 0 when done; 1 when set or a read for get fails; 2 on bad usage.

import fs from 'node:fs';
import path from 'node:path';

export const KEY = 'disableSkillShellExecution';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 50000;
const MAX_DEPTH = 12;
const SKIP_NESTED = new Set(['.git', 'node_modules']);

class UsageError extends Error {}

/** True when the text may hold a shell line Claude Code runs while loading the skill. */
export function hasShellLine(text) {
  return text.includes('!`') || text.includes('```!');
}

/** A name or path made safe for one output line. */
export function clean(s) {
  let out = '';
  for (const c of String(s)) {
    const n = c.codePointAt(0);
    if (c === '\\') out += '\\\\';
    else if (n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029) out += `\\u${n.toString(16).padStart(4, '0')}`;
    else out += c;
  }
  return out;
}

/**
 * Reads a file only if it is a regular file. Returns { text } or { kind, why }, where
 * kind is 'missing', 'unreadable' or 'not-checked'. Never opens a FIFO, socket or device.
 */
export function readRegular(p, fsx = fs) {
  let st;
  try { st = fsx.lstatSync(p); } catch (e) { return e && e.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable' }; }
  if (st.isSymbolicLink()) {
    try { st = fsx.statSync(p); } catch { return { kind: 'unreadable', why: 'broken link' }; }
  }
  if (!st.isFile()) return { kind: 'not-checked', why: st.isDirectory() ? 'a folder, not a file' : 'not a regular file' };
  if (st.size > MAX_BYTES) return { kind: 'not-checked', why: 'too large to read' };
  let fd;
  try {
    fd = fsx.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const fst = fsx.fstatSync(fd);
    if (!fst.isFile()) return { kind: 'not-checked', why: 'not a regular file' };
    if (fst.size > MAX_BYTES) return { kind: 'not-checked', why: 'too large to read' };
    return { text: fsx.readFileSync(fd, 'utf8') };
  } catch {
    return { kind: 'unreadable' };
  } finally {
    if (fd !== undefined) try { fsx.closeSync(fd); } catch { /* closed */ }
  }
}

/** lstat, following a link: 'missing' | 'broken' | 'dir' | 'file' | 'other' | 'unreadable'. */
function kindOf(p, fsx) {
  let st;
  try { st = fsx.lstatSync(p); } catch (e) { return e && e.code === 'ENOENT' ? 'missing' : 'unreadable'; }
  if (st.isSymbolicLink()) {
    try { st = fsx.statSync(p); } catch (e) { return e && e.code === 'ENOENT' ? 'broken' : 'unreadable'; }
  }
  return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
}

/** Scans every location. Returns { locations: [string], findings: [...] }. */
export function scan({ config, plugins, project }, fsx = fs) {
  const locations = [];
  const findings = [];
  const seen = new Set();
  let entries = 0;

  const uses = (source, name, p) => findings.push({ status: 'uses', source, name, path: p });
  const unreadable = (source, name, p) => findings.push({ status: 'unreadable', source, name, path: p });
  const notChecked = (p, why) => findings.push({ status: 'not checked', source: '', name: '', path: p, why });
  const once = (tag, p) => {
    let real;
    try { real = fsx.realpathSync(p); } catch { real = path.resolve(p); }
    if (seen.has(`${tag}:${real}`)) return false;
    seen.add(`${tag}:${real}`);
    return true;
  };

  // A file that Claude Code would render as a skill or command.
  function checkFile(source, name, p) {
    if (!once('f', p)) return;
    const r = readRegular(p, fsx);
    if (r.kind === 'missing') return;
    if (r.kind === 'unreadable') return unreadable(source, name, p);
    if (r.kind === 'not-checked') return notChecked(p, r.why);
    if (hasShellLine(r.text)) uses(source, name, p);
  }

  // Entries of a folder that must be a folder, or null after recording why not.
  function list(source, name, dir) {
    const k = kindOf(dir, fsx);
    if (k === 'missing') return null;
    if (k === 'broken' || k === 'unreadable') { unreadable(source, name, dir); return null; }
    if (k !== 'dir') { notChecked(dir, 'expected a folder'); return null; }
    if (++entries > MAX_ENTRIES) { notChecked(dir, 'scan limit reached'); return null; }
    try {
      const names = fsx.readdirSync(dir).sort();
      entries += names.length;
      return names;
    } catch { unreadable(source, name, dir); return null; }
  }

  // A folder of <name>/SKILL.md skills, or one folder holding SKILL.md itself.
  function skillsFolder(source, prefix, dir, pluginRoots, selfName, strict = true) {
    if (!once('s', dir)) return;
    const names = list(source, `${prefix}*`, dir);
    if (!names) return;
    if (names.includes('SKILL.md')) checkFile(source, selfName || prefix + path.basename(dir), path.join(dir, 'SKILL.md'));
    for (const n of names) {
      if (n === 'SKILL.md' || n.startsWith('.')) continue;
      const folder = path.join(dir, n);
      const k = kindOf(folder, fsx);
      if (k === 'broken' || k === 'unreadable') { unreadable(source, prefix + n, folder); continue; }
      if (k === 'other') { notChecked(folder, 'not a regular file or folder'); continue; }
      if (k !== 'dir') continue;
      if (source === 'user' && n === 'synced') continue; // claude.ai skills never run shell lines locally
      const mk = kindOf(path.join(folder, '.claude-plugin', 'plugin.json'), fsx);
      const isPlugin = mk !== 'missing' && mk !== 'unreadable';
      if (isPlugin && pluginRoots) pluginRoots.push({ root: folder });
      const skill = path.join(folder, 'SKILL.md');
      const sk = kindOf(skill, fsx);
      if (sk === 'missing') {
        if (!isPlugin && strict) notChecked(folder, 'no SKILL.md');
        continue;
      }
      checkFile(source, prefix + n, skill);
    }
  }

  // A folder of command files, nested folders giving colon names.
  function commandsFolder(source, prefix, dir, rel = [], depth = 0) {
    if (depth > MAX_DEPTH) { notChecked(dir, 'too deep'); return; }
    if (!once('c', dir)) return;
    const names = list(source, prefix + [...rel, '*'].join(':'), dir);
    if (!names) return;
    for (const n of names) {
      const p = path.join(dir, n);
      const k = kindOf(p, fsx);
      const name = prefix + [...rel, n.replace(/\.md$/, '')].join(':');
      if (k === 'broken' || k === 'unreadable') unreadable(source, name, p);
      else if (k === 'dir') commandsFolder(source, prefix, p, [...rel, n], depth + 1);
      else if (k === 'other') notChecked(p, 'not a regular file');
      else if (n.endsWith('.md')) checkFile(source, name, p);
    }
  }

  function location(what, p) {
    const k = kindOf(p, fsx);
    locations.push(`${k === 'missing' ? 'absent' : 'scanned'}: ${what} ${clean(p)}`);
    return k;
  }

  // Nested .claude/skills and .claude/commands under the project, at any depth.
  function nested(dir, depth) {
    if (depth > MAX_DEPTH) { notChecked(dir, 'too deep'); return; }
    if (!once('n', dir)) return;
    const names = list('project', '*', dir);
    if (!names) return;
    for (const n of names) {
      if (SKIP_NESTED.has(n)) continue;
      const p = path.join(dir, n);
      const k = kindOf(p, fsx);
      if (k === 'unreadable' || k === 'broken') { if (n === '.claude') unreadable('project', n, p); continue; }
      if (n === '.claude') {
        if (depth > 0) {
          skillsFolder('project', '', path.join(p, 'skills'), null);
          commandsFolder('project', '', path.join(p, 'commands'));
        }
        continue;
      }
      if (k === 'dir') nested(p, depth + 1);
    }
  }

  // One plugin root, with extra components from a marketplace entry when known.
  function pluginRoot({ root, hint, entry }) {
    const k = kindOf(root, fsx);
    if (k === 'missing') return;
    if (k !== 'dir') { if (k === 'other') notChecked(root, 'plugin root is not a folder'); else unreadable('plugin', hint || path.basename(root), root); return; }
    if (!once('p', root)) return;
    let name = hint || path.basename(root);
    const extraSkills = [];
    const extraCommands = [];
    const manifestPath = path.join(root, '.claude-plugin', 'plugin.json');
    const manifests = [];
    const r = readRegular(manifestPath, fsx);
    if (r.kind === 'unreadable') unreadable('plugin', name, manifestPath);
    else if (r.kind === 'not-checked') notChecked(manifestPath, r.why);
    else if (r.text !== undefined) {
      let m;
      try { m = JSON.parse(r.text); } catch { notChecked(manifestPath, 'not valid JSON, so its skills and commands are unknown'); }
      if (m && typeof m === 'object' && !Array.isArray(m)) {
        if (typeof m.name === 'string' && m.name) name = m.name;
        manifests.push([m, manifestPath]);
      } else if (m !== undefined) notChecked(manifestPath, 'not a JSON object');
    }
    locations.push(`scanned: plugin ${clean(name)} ${clean(root)}`);
    if (entry) manifests.push(entry);
    const inside = (rel, from) => {
      if (typeof rel !== 'string') { notChecked(from, 'a path that is not a string'); return null; }
      const p = path.resolve(root, rel);
      if (p === root || p.startsWith(root + path.sep)) return p;
      notChecked(from, `a path outside the plugin: ${rel}`);
      return null;
    };
    for (const [m, from] of manifests) {
      if (Object.hasOwn(m, 'skills')) {
        const v = m.skills;
        for (const s of Array.isArray(v) ? v : [v]) { const p = inside(s, from); if (p) extraSkills.push(p); }
      }
      if (Object.hasOwn(m, 'commands')) {
        const v = m.commands;
        if (typeof v === 'string' || Array.isArray(v)) {
          for (const c of Array.isArray(v) ? v : [v]) { const p = inside(c, from); if (p) extraCommands.push(p); }
        } else if (v && typeof v === 'object') {
          for (const [cname, spec] of Object.entries(v)) {
            const label = `${name}:${cname}`;
            if (spec && typeof spec === 'object' && typeof spec.content === 'string') {
              if (hasShellLine(spec.content)) uses('plugin', label, `${from}#commands.${cname}`);
            } else if (spec && typeof spec === 'object' && typeof spec.source === 'string') {
              const p = inside(spec.source, from);
              if (p) checkFile('plugin', label, p);
            } else notChecked(`${from}#commands.${cname}`, 'neither source nor content');
          }
        } else notChecked(from, 'commands in an unknown form');
      }
    }
    // SKILL.md at the root, skills/ and the extra skill folders.
    const rootSkill = path.join(root, 'SKILL.md');
    if (kindOf(rootSkill, fsx) !== 'missing') checkFile('plugin', name, rootSkill);
    skillsFolder('plugin', `${name}:`, path.join(root, 'skills'), null);
    for (const p of extraSkills) {
      const sk = kindOf(p, fsx);
      if (sk === 'file' && path.basename(p) === 'SKILL.md') checkFile('plugin', name, p);
      else skillsFolder('plugin', `${name}:`, p, null, p === root ? name : undefined, p !== root);
    }
    commandsFolder('plugin', `${name}:`, path.join(root, 'commands'));
    for (const p of extraCommands) {
      const ck = kindOf(p, fsx);
      if (ck === 'file') checkFile('plugin', `${name}:${path.basename(p, '.md')}`, p);
      else if (ck === 'other') notChecked(p, 'not a regular file');
      else commandsFolder('plugin', `${name}:`, p);
    }
  }

  const pluginRoots = [];
  if (config) {
    location('user skills', path.join(config, 'skills'));
    skillsFolder('user', '', path.join(config, 'skills'), pluginRoots);
    location('user commands', path.join(config, 'commands'));
    commandsFolder('user', '', path.join(config, 'commands'));
  }
  if (project) {
    location('project skills', path.join(project, '.claude', 'skills'));
    skillsFolder('project', '', path.join(project, '.claude', 'skills'), pluginRoots);
    location('project commands', path.join(project, '.claude', 'commands'));
    commandsFolder('project', '', path.join(project, '.claude', 'commands'));
    if (location('nested project skills and commands under', project) !== 'missing') nested(project, 0);
  }
  const pdir = plugins || (config ? path.join(config, 'plugins') : null);
  if (pdir) {
    location('plugins', pdir);
    const readJson = (file, what) => {
      const r = readRegular(file, fsx);
      if (r.kind === 'missing') return undefined;
      if (r.kind === 'unreadable') { unreadable('plugin', what, file); return undefined; }
      if (r.kind === 'not-checked') { notChecked(file, r.why); return undefined; }
      try { return JSON.parse(r.text); } catch { notChecked(file, 'not valid JSON, so the plugins it lists are unknown'); return undefined; }
    };
    const installed = readJson(path.join(pdir, 'installed_plugins.json'), 'installed_plugins.json');
    const walk = (v) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'installPath' && typeof x === 'string') pluginRoots.push({ root: x }); else walk(x); }
    };
    walk(installed);
    const cache = path.join(pdir, 'cache');
    for (const mk of list('plugin', '*', cache) || []) {
      for (const pl of list('plugin', `${mk}:*`, path.join(cache, mk)) || []) {
        for (const ver of list('plugin', pl, path.join(cache, mk, pl)) || []) {
          const root = path.join(cache, mk, pl, ver);
          if (kindOf(path.join(root, '.orphaned_at'), fsx) === 'missing') pluginRoots.push({ root, hint: pl });
        }
      }
    }
    for (const e of list('plugin', '*', path.join(pdir, 'synced')) || []) pluginRoots.push({ root: path.join(pdir, 'synced', e), hint: e });
    // Marketplaces: relative-path plugins load in place; entries can add skills or commands.
    const known = readJson(path.join(pdir, 'known_marketplaces.json'), 'known_marketplaces.json');
    if (known && typeof known === 'object') {
      for (const m of Object.values(known)) {
        const loc = m && typeof m === 'object' ? m.installLocation : undefined;
        if (typeof loc !== 'string') continue;
        const mfile = path.join(loc, '.claude-plugin', 'marketplace.json');
        const mj = readJson(mfile, 'marketplace.json');
        if (!mj || typeof mj !== 'object' || !Array.isArray(mj.plugins)) continue;
        for (const ent of mj.plugins) {
          if (!ent || typeof ent !== 'object') continue;
          const adds = Object.hasOwn(ent, 'skills') || Object.hasOwn(ent, 'commands');
          if (typeof ent.source === 'string') {
            const root = path.resolve(loc, ent.source);
            pluginRoots.push({ root, hint: typeof ent.name === 'string' ? ent.name : undefined, entry: adds ? [ent, mfile] : undefined });
          } else if (adds) notChecked(mfile, `entry ${typeof ent.name === 'string' ? ent.name : '?'} adds skills or commands to a fetched plugin`);
        }
      }
    }
  }
  for (const r of pluginRoots) pluginRoot(r);

  const order = { uses: 0, unreadable: 1, 'not checked': 2 };
  findings.sort((a, b) => order[a.status] - order[b.status] || a.source.localeCompare(b.source) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  locations.push('not scanned: managed skills (the setting does not affect them)');
  locations.push('not scanned: folders added with --add-dir (they belong to one session)');
  if (project) locations.push('not scanned: .git and node_modules folders under the project');
  return { locations, findings };
}

export function formatScan({ locations, findings }) {
  const lines = [...locations];
  for (const f of findings) {
    if (f.status === 'not checked') lines.push(`not checked: ${clean(f.path)} (${f.why})`);
    else lines.push(`${f.status} ${f.source} ${clean(f.name)} ${clean(f.path)}`);
  }
  if (!findings.length) lines.push('none found in those locations');
  else {
    const n = (s) => findings.filter((f) => f.status === s).length;
    lines.push(`found: ${n('uses')} use, ${n('unreadable')} unreadable, ${n('not checked')} not checked`);
  }
  return `${lines.join('\n')}\n`;
}

/** The word for one settings file. Never returns a value read from the file. */
export function getWord(file, fsx = fs) {
  const r = readRegular(file, fsx);
  if (r.kind === 'missing') return 'no file';
  if (r.kind) return 'unreadable';
  let s;
  try { s = JSON.parse(r.text); } catch { return 'not valid JSON'; }
  if (s === null || typeof s !== 'object' || Array.isArray(s)) return 'not valid JSON';
  if (!Object.hasOwn(s, KEY)) return 'not set';
  return s[KEY] === true ? 'true' : s[KEY] === false ? 'false' : 'invalid';
}

export function setKey(file, fsx = fs) {
  let s = {};
  const r = readRegular(file, fsx);
  if (r.kind && r.kind !== 'missing') throw new Error(`${clean(file)}: can't be read as a regular file; nothing written`);
  if (r.text !== undefined) {
    try { s = JSON.parse(r.text); } catch { throw new Error(`${clean(file)}: not valid JSON; nothing written`); }
    if (s === null || typeof s !== 'object' || Array.isArray(s)) throw new Error(`${clean(file)}: not a JSON object; nothing written`);
  }
  s[KEY] = true;
  try {
    fsx.mkdirSync(path.dirname(file), { recursive: true });
    fsx.writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
  } catch (e) {
    throw new Error(`${clean(file)}: write failed (${clean(e && e.code ? e.code : 'error')})`);
  }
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
        const w = getWord(f);
        if (w === 'unreadable') code = 1;
        io.stdout.write(`${clean(f)}: ${w}\n`);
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
    io.stderr.write(`skill-shell: ${clean(e && e.message ? e.message : 'error')}\n`);
    return 1;
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main().
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
