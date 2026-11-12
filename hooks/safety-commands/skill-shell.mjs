#!/usr/bin/env node
// skill-shell: a PreToolUse safety hook (P4, W12) for shell commands that skills inject.
// A skill's !`command` lines (and ```! blocks) run in a shell before the skill content
// reaches Claude, and no PreToolUse hook sees them (checked live, T40 round 2). So:
//
// - On use (tool Skill): the hook finds the skill's file in the documented locations,
//   extracts every injected command with the call's arguments substituted, and runs each
//   one through the Bash safety checks: always-stop, repo-limits, never-read and
//   no-ai-attribution. Any block, or an ask (an injected command can't ask), blocks the
//   Skill call. A skill that can't be found or read blocks too.
// - On write (tools Write and Edit): a write to a SKILL.md, or to a file under a `skills/`
//   or `commands/` folder, that adds an injected command runs the same checks on it.
//
// Event PreToolUse, matcher ^(Skill|Write|Edit)$, "onFailure": "block". Fails closed: a
// crash, bad input or any error blocks. The grammar is in README.md ("skill-shell").

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handle as alwaysStop } from './always-stop.mjs';
import { handle as repoLimits } from './repo-limits.mjs';
import { handle as neverRead, defaultDeps as neverReadDeps } from '../safety-content/never-read.mjs';
import { handle as noAiAttribution, defaultDeps as attributionDeps } from '../safety-content/no-ai-attribution.mjs';
import { allow, block, defaultDeps as commandDeps, isEntry, runCli } from './lib/protocol.mjs';

const NAME = 'skill-shell';
export const SKILL_TOOL = 'Skill';
const WRITE_TOOLS = { Write: { path: 'file_path', text: 'content' }, Edit: { path: 'file_path', text: 'new_string' } };

// ---------------------------------------------------------------------------------------
// Reading a skill file

/** Frontmatter keys this hook needs, read leniently (third-party skills use full YAML). */
export function frontmatterInfo(text) {
  const info = { shell: null, args: [] };
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return info;
  for (let i = 1; i < lines.length && lines[i] !== '---'; i++) {
    const shell = /^shell:\s*["']?([A-Za-z]+)["']?\s*$/.exec(lines[i]);
    if (shell) info.shell = shell[1].toLowerCase();
    const flow = /^arguments:\s*\[(.*)\]\s*$/.exec(lines[i]);
    if (flow) info.args = flow[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    if (/^arguments:\s*$/.test(lines[i])) {
      for (let j = i + 1; j < lines.length && /^\s+-\s+/.test(lines[j]); j++) {
        info.args.push(lines[j].replace(/^\s+-\s+/, '').trim().replace(/^["']|["']$/g, ''));
      }
    }
  }
  return info;
}

/**
 * Every injected command in a skill or command file: inline !`cmd` where the `!` starts
 * the line or follows whitespace (skills docs), and the body of each ```! fenced block.
 */
export function bangCommands(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```!\s*$/.test(lines[i])) {
      const body = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) body.push(lines[j++]);
      out.push(body.join('\n'));
      i = j;
      continue;
    }
    for (const m of lines[i].matchAll(/(?:^|\s)!`([^`]*)`/g)) out.push(m[1]);
  }
  return out;
}

/** Shell-style split of the arguments ("Indexed arguments use shell-style quoting"). */
export function splitArgs(args) {
  const out = [];
  let cur = null;
  let quote = null;
  for (const ch of args) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur = cur ?? '';
    } else if (/\s/.test(ch)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else {
      cur = (cur ?? '') + ch;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

/** The command as it runs: $ARGUMENTS, $ARGUMENTS[N], $N and declared $name substituted. */
export function substitute(command, args, names) {
  const tokens = splitArgs(args);
  return command.replace(/\\\$|\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS|\$(\d+)|\$([A-Za-z_][A-Za-z0-9_-]*)/g, (m, idx, n, name) => {
    if (m === '\\$') return '$';
    if (idx !== undefined) return tokens[Number(idx)] ?? '';
    if (m === '$ARGUMENTS') return args;
    if (n !== undefined) return tokens[Number(n)] ?? '';
    const at = names.indexOf(name);
    return at >= 0 ? (tokens[at] ?? '') : m;
  });
}

// ---------------------------------------------------------------------------------------
// Finding a skill (skills docs, "Choose where skills load"; plugin loading reference)

function configDir(deps) {
  return deps.env.CLAUDE_CONFIG_DIR || path.join(deps.homedir(), '.claude');
}

const MANAGED_DIRS = ['/Library/Application Support/ClaudeCode/.claude', '/etc/claude-code/.claude'];

/** Skill files in one skills folder for `name`: <dir>/<name>/SKILL.md, or a frontmatter name. */
function inSkillsDir(dir, name, deps) {
  const found = [];
  const direct = path.join(dir, name, 'SKILL.md');
  if (deps.exists(direct)) found.push(direct);
  for (const entry of deps.readdir(dir)) {
    const file = path.join(dir, entry, 'SKILL.md');
    if (file === direct || !deps.exists(file)) continue;
    let text;
    try {
      text = deps.readFile(file);
    } catch {
      continue; // Claude Code can't load an unreadable sibling either; the named one is read later.
    }
    const m = /^name:\s*["']?([^"'\s]+)["']?\s*$/m.exec(text.split(/\n---/)[0]);
    if (m && m[1] === name) found.push(file);
  }
  return found;
}

function inCommandsDir(dir, parts, deps) {
  const file = `${path.join(dir, ...parts)}.md`;
  return deps.exists(file) ? [file] : [];
}

/** Folders from cwd up to the root, for project (and parent) .claude folders. */
function upward(cwd) {
  const dirs = [];
  let d = path.resolve(cwd);
  for (;;) {
    dirs.push(d);
    const up = path.dirname(d);
    if (up === d) return dirs;
    d = up;
  }
}

function manifestName(root, deps) {
  const file = path.join(root, '.claude-plugin', 'plugin.json');
  if (!deps.exists(file)) return null;
  try {
    const n = JSON.parse(deps.readFile(file)).name;
    return typeof n === 'string' ? n : null;
  } catch {
    return null;
  }
}

function installPaths(value, out) {
  if (Array.isArray(value)) for (const v of value) installPaths(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'installPath' && typeof v === 'string') out.push(v);
      else installPaths(v, out);
    }
  }
  return out;
}

/** Plugin roots whose manifest name (or cache entry name) is `plugin`. */
function pluginRoots(plugin, cwd, deps) {
  const candidates = [];
  if (deps.env.CLAUDE_PLUGIN_ROOT) candidates.push({ root: deps.env.CLAUDE_PLUGIN_ROOT, entry: null });
  const pluginsRoot = deps.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(configDir(deps), 'plugins');
  const cache = path.join(pluginsRoot, 'cache');
  for (const m of deps.readdir(cache)) {
    for (const p of deps.readdir(path.join(cache, m))) {
      for (const v of deps.readdir(path.join(cache, m, p))) candidates.push({ root: path.join(cache, m, p, v), entry: p });
    }
  }
  for (const s of deps.readdir(path.join(pluginsRoot, 'synced'))) candidates.push({ root: path.join(pluginsRoot, 'synced', s), entry: s });
  try {
    for (const p of installPaths(JSON.parse(deps.readFile(path.join(pluginsRoot, 'installed_plugins.json'))), [])) candidates.push({ root: p, entry: null });
  } catch {
    // No install record: nothing more to add.
  }
  for (const base of [path.join(configDir(deps), 'skills'), path.join(cwd, '.claude', 'skills')]) {
    for (const d of deps.readdir(base)) candidates.push({ root: path.join(base, d), entry: null });
  }
  const seen = new Set();
  return candidates
    .filter(({ root, entry }) => manifestName(root, deps) === plugin || entry === plugin)
    .map(({ root }) => root)
    .filter((r) => !seen.has(r) && seen.add(r));
}

/**
 * Every file that could be the skill or command `ref` (a Skill call's `skill` value),
 * from every documented location; the caller checks them all.
 */
export function resolveSkill(ref, cwd, deps) {
  const name = ref.replace(/^\//, '');
  if (!/^[A-Za-z0-9_.:-]+$/.test(name) || name.split(':').some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`"${ref}" is not a skill name`);
  }
  const parts = name.split(':');
  const files = [];
  const claudeDirs = [...MANAGED_DIRS, configDir(deps), ...upward(cwd).map((d) => path.join(d, '.claude'))];
  if (parts.length === 1) {
    for (const d of claudeDirs) files.push(...inSkillsDir(path.join(d, 'skills'), name, deps));
  } else {
    const [plugin, ...rest] = parts;
    for (const root of pluginRoots(plugin, cwd, deps)) {
      if (rest.length === 1) files.push(...inSkillsDir(path.join(root, 'skills'), rest[0], deps));
      files.push(...inCommandsDir(path.join(root, 'commands'), rest, deps));
      const single = path.join(root, 'SKILL.md');
      if (rest.length === 1 && deps.exists(single)) files.push(single);
    }
  }
  for (const d of claudeDirs) files.push(...inCommandsDir(path.join(d, 'commands'), parts, deps));
  return [...new Set(files)];
}

// ---------------------------------------------------------------------------------------
// Checking commands

/** The Bash safety checks, each given a Bash payload. */
export function defaultChecks() {
  return [
    { name: 'always-stop', run: (p) => alwaysStop(p, commandDeps()) },
    { name: 'repo-limits', run: (p) => repoLimits(p, commandDeps()) },
    { name: 'never-read', run: (p) => neverRead(p, neverReadDeps) },
    { name: 'no-ai-attribution', run: (p) => noAiAttribution(p, attributionDeps) },
  ];
}

/** null when every check allows the command, else the reason it is blocked. */
function checkCommand(command, payload, deps) {
  const bash = { ...payload, tool_name: 'Bash', tool_input: { command } };
  for (const c of deps.checks) {
    const r = c.run(bash);
    if (!r || typeof r.decision !== 'string') throw new Error(`${c.name} returned no decision`);
    if (r.decision === 'allow') continue;
    const why = r.reason || `${c.name}: ${r.decision}`;
    if (r.decision === 'ask') return `${why} (an injected command can't ask, so it is blocked)`;
    return why;
  }
  return null;
}

function checkFileCommands(file, text, args, payload, deps) {
  const info = frontmatterInfo(text);
  const commands = bangCommands(text);
  if (commands.length && info.shell !== null && info.shell !== 'bash') {
    return `${file} runs its injected commands with shell "${info.shell}", which stax safety hooks don't parse; use Bash`;
  }
  for (const raw of commands) {
    const command = substitute(raw, args, info.args);
    const why = checkCommand(command, payload, deps);
    if (why) return `the injected command !\`${command.split('\n')[0]}\` in ${file} would be blocked: ${why}`;
  }
  return null;
}

function onSkill(payload, input, cwd, deps) {
  const ref = input.skill;
  if (typeof ref !== 'string' || ref === '') throw new Error('the Skill payload has no tool_input.skill');
  const args = input.args === undefined || input.args === null ? '' : input.args;
  if (typeof args !== 'string') throw new Error('Skill tool_input.args is not a string');
  const files = resolveSkill(ref, cwd, deps);
  if (files.length === 0) {
    return block(`${NAME}: can't find the skill "${ref}" in the documented skill locations, so its injected commands can't be checked. Blocked (fail closed); run its steps yourself with Bash, or ask the owner.`);
  }
  for (const file of files) {
    let text;
    try {
      text = deps.readFile(file);
    } catch (err) {
      return block(`${NAME}: can't read ${file} (${err && err.code ? err.code : err}), so its injected commands can't be checked. Blocked (fail closed).`);
    }
    const why = checkFileCommands(file, text, args, payload, deps);
    if (why) return block(`${NAME}: ${why}.`);
  }
  return allow();
}

/** True for a SKILL.md, or a file under a `skills/` or `commands/` folder. */
export function isSkillPath(file) {
  const segs = path.resolve(file).split(path.sep);
  return segs[segs.length - 1] === 'SKILL.md' || segs.slice(0, -1).some((s) => s === 'skills' || s === 'commands');
}

function onWrite(tool, payload, input, cwd, deps) {
  const f = WRITE_TOOLS[tool];
  const file = input[f.path];
  if (typeof file !== 'string' || file === '') throw new Error(`${tool} tool_input.${f.path} is missing or not a string`);
  if (!isSkillPath(path.resolve(cwd, file))) return allow();
  const text = input[f.text];
  if (typeof text !== 'string') throw new Error(`${tool} tool_input.${f.text} is missing or not a string`);
  const abs = path.resolve(cwd, file);
  let old = '';
  if (deps.exists(abs)) old = deps.readFile(abs);
  let next = text;
  if (tool === 'Edit') {
    const from = input.old_string;
    if (typeof from !== 'string') throw new Error('Edit tool_input.old_string is missing or not a string');
    next = input.replace_all === true ? old.split(from).join(text) : old.includes(from) ? old.slice(0, old.indexOf(from)) + text + old.slice(old.indexOf(from) + from.length) : old;
    // The new text alone too: a fragment that only becomes a command line in context.
    next = `${next}\n${text}`;
  }
  const before = new Set(bangCommands(old));
  const added = bangCommands(next).filter((c) => !before.has(c));
  if (added.length === 0) return allow();
  // Arguments aren't known yet: placeholders become empty here and are checked with the
  // real arguments when the skill is used.
  const info = frontmatterInfo(next.startsWith('---') ? next : old);
  if (info.shell !== null && info.shell !== 'bash') return block(`${NAME}: ${abs} runs injected commands with shell "${info.shell}", which stax safety hooks don't parse; use Bash.`);
  for (const raw of added) {
    const command = substitute(raw, '', info.args);
    const why = checkCommand(command, payload, deps);
    if (why) return block(`${NAME}: the injected command !\`${command.split('\n')[0]}\` written to ${abs} would be blocked: ${why}.`);
  }
  return allow();
}

/** Decide one PreToolUse payload. Never throws: any error blocks (fail closed). */
export function handle(payload, deps) {
  try {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('the payload is not a JSON object');
    const tool = payload.tool_name;
    const input = payload.tool_input;
    if (typeof tool !== 'string') throw new Error('the payload has no tool_name');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('the payload has no tool_input object');
    if (tool !== SKILL_TOOL && !Object.hasOwn(WRITE_TOOLS, tool)) return allow();
    if (typeof payload.cwd !== 'string' || !path.isAbsolute(payload.cwd)) throw new Error('the payload has no absolute cwd');
    if (tool === SKILL_TOOL) return onSkill(payload, input, payload.cwd, deps);
    return onWrite(tool, payload, input, payload.cwd, deps);
  } catch (err) {
    return block(`${NAME} hook failed, so the action is blocked (fail closed): ${err && err.message ? err.message : String(err)}`);
  }
}

export function skillDeps() {
  return {
    env: process.env,
    homedir: () => os.homedir(),
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    readdir: (p) => {
      try {
        return fs.readdirSync(p);
      } catch {
        return [];
      }
    },
    exists: (p) => {
      try {
        return fs.statSync(p).isFile() || fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    checks: defaultChecks(),
  };
}

if (isEntry(import.meta.url)) {
  await runCli(NAME, (payload) => handle(payload, skillDeps()));
}
