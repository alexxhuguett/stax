#!/usr/bin/env node
// never-read: blocks Read, Grep, Glob and Bash calls that touch a file matching the
// domain's never_read patterns, and Bash commands that print a stored credential
// (credential-print.mjs). Rules and limits: hooks/safety-content/README.md.
//
// Event: PreToolUse. Matcher: Read|Grep|Glob|Bash.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseYaml } from '../../scripts/lib/yaml.mjs';
import { findCredentialPrint, hasCredentialUrl } from './credential-print.mjs';
import { FIELD_CWD, FIELD_TOOL_INPUT, FIELD_TOOL_NAME, POWERSHELL_REASON, POWERSHELL_TOOL, TOOL_FIELDS } from './constants.mjs';
import { isEntry, runHook } from './run.mjs';

const NAME = 'never-read';

// Used only when the domain has no domain.yml yet (before domain setup). A domain.yml
// that exists but can't be read or has no valid never_read list blocks every call.
export const FALLBACK_NEVER_READ = [
  '**/.env',
  '**/.env.*',
  '**/*.pem',
  '**/*.key',
  '**/id_rsa*',
  '**/id_ed25519*',
  '~/.ssh/**',
  '**/recovery-codes*',
];

/** Where the domain settings live: <config dir>/stax/domain.yml (docs/contracts/config.md). */
export function domainFile(env, home) {
  const configDir = env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude');
  return path.join(configDir, 'stax', 'domain.yml');
}

/** The never_read patterns for this domain. Throws when they can't be trusted. */
export function loadPatterns(deps) {
  const file = domainFile(deps.env, deps.homedir());
  let text;
  try {
    text = deps.readFile(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { patterns: FALLBACK_NEVER_READ, source: 'built-in list' };
    throw new Error(`cannot read ${file}: ${err && err.message ? err.message : err}`);
  }
  const data = parseYaml(text);
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'never_read')) {
    throw new Error(`${file} has no never_read list; add one (docs/contracts/config.md)`);
  }
  const list = data.never_read;
  if (!Array.isArray(list) || !list.every((p) => typeof p === 'string' && p.length > 0)) {
    throw new Error(`never_read in ${file} must be a list of non-empty quoted glob patterns`);
  }
  return { patterns: list, source: file };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turns one never_read glob into an anchored regular expression over absolute paths.
 * `**` is any number of folders (also none), `*` and `?` stay inside one folder, `[...]`
 * is a character class, a leading `~` is the home folder, and a pattern that is not
 * absolute matches at any depth (as if it started with `**\/`). A trailing `/**` also
 * matches the folder itself.
 */
export function globToRegExp(glob, home) {
  let g = glob;
  if (g === '~' || g.startsWith('~/')) g = home.replace(/\/+$/, '') + g.slice(1);
  if (!g.startsWith('/')) g = g.startsWith('**/') ? `/${g}` : `/**/${g}`;
  let re = '';
  let i = 0;
  while (i < g.length) {
    if (g.startsWith('/**/', i)) {
      re += '(?:/.*)?/';
      i += 4;
    } else if (g.startsWith('/**', i) && i + 3 === g.length) {
      re += '(?:/.*)?';
      i += 3;
    } else if (g.startsWith('**', i)) {
      re += '.*';
      i += 2;
    } else if (g[i] === '*') {
      re += '[^/]*';
      i += 1;
    } else if (g[i] === '?') {
      re += '[^/]';
      i += 1;
    } else if (g[i] === '[' && g.indexOf(']', i + 2) !== -1) {
      const end = g.indexOf(']', i + 2);
      let body = g.slice(i + 1, end);
      const negate = body.startsWith('!') || body.startsWith('^');
      if (negate) body = body.slice(1);
      re += `[${negate ? '^' : ''}${body.replace(/[\\\]^]/g, '\\$&')}]`;
      i = end + 1;
    } else {
      re += escapeRe(g[i]);
      i += 1;
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * The absolute paths a raw path-like string may refer to: the string resolved against
 * cwd (after `~`, `$HOME` and `${HOME}`), and the same with glob wildcards removed, so a
 * tool glob such as `.env*` is caught by `**\/.env`.
 */
export function candidates(raw, cwd, home) {
  let s = raw.trim();
  if (s === '') return [];
  if (s === '~' || s.startsWith('~/')) s = home + s.slice(1);
  s = s.replace(/^\$\{HOME\}|^\$HOME(?![A-Za-z0-9_])/, home);
  const abs = (p) => {
    const r = path.posix.resolve(cwd, p);
    return r.length > 1 ? r.replace(/\/+$/, '') : r;
  };
  const out = new Set([abs(s)]);
  const stripped = s.replace(/\*\*\//g, '').replace(/[*?]/g, '');
  if (stripped !== s && stripped !== '') out.add(abs(stripped));
  return [...out];
}

// Characters that separate words in a shell command, for the text match. This is a
// split, not a parse: it never fails, whatever the command looks like.
const SHELL_SPLIT_RE = /[\s;|&<>()`'"=,]+/;

/** Path-like words in a raw shell command. */
export function commandWords(command, home) {
  const expanded = command.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home);
  return expanded.split(SHELL_SPLIT_RE).filter((w) => w !== '');
}

function firstMatch(raws, cwd, home, regexes) {
  for (const raw of raws) {
    for (const c of candidates(raw, cwd, home)) {
      for (const { pattern, re } of regexes) {
        if (re.test(c)) return { raw, pattern };
      }
    }
  }
  return null;
}

function optionalString(input, key, tool) {
  if (!Object.hasOwn(input, key) || input[key] === undefined || input[key] === null) return null;
  if (typeof input[key] !== 'string') throw new Error(`${tool} tool_input.${key} is not a string`);
  return input[key];
}

function requiredString(input, key, tool) {
  const v = optionalString(input, key, tool);
  if (v === null) throw new Error(`${tool} tool_input.${key} is missing`);
  return v;
}

const INCLUDE_RE = /^\s*\[\s*include/im;
const GIT_TARGET_ENV_RE = /^GIT_(?:DIR|COMMON_DIR|WORK_TREE|CONFIG|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_COUNT|CONFIG_PARAMETERS)$/;

// Errors that mean "not here" while looking for a repo's git config.
const NOT_HERE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

function readIfThere(readFile, file) {
  try {
    return readFile(file);
  } catch (err) {
    if (err && NOT_HERE.has(err.code)) return null;
    throw new Error(`cannot read ${file}: ${err && err.message ? err.message : err}`);
  }
}

// System-wide git configs: /etc/gitconfig and the share/etc folders of the common git
// installs (Apple's Command Line Tools and Xcode, Homebrew, /usr/local).
export const SYSTEM_GIT_CONFIGS = [
  '/etc/gitconfig',
  '/usr/local/etc/gitconfig',
  '/opt/homebrew/etc/gitconfig',
  '/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig',
  '/Applications/Xcode.app/Contents/Developer/usr/share/git-core/gitconfig',
];

/**
 * The git config texts a git command run in `repo` reads, found the way git finds them:
 * - the git dir: named by --git-dir, or found by walking up from the -C folder (or cwd),
 *   at each folder first `<d>/.git` (a folder, or a file with `gitdir:`), then `<d>`
 *   itself when it is a bare repo (it has `HEAD` and `config`);
 * - in that git dir, `config` from the common dir (`commondir`, for a linked worktree),
 *   and `config.worktree` from both the worktree's git dir and the common dir;
 * - the user's ~/.gitconfig and $XDG_CONFIG_HOME/git/config, and the system configs.
 * Missing files are skipped; any other read error throws (fail closed).
 */
export function gitConfigTexts(repo, cwd, home, env, readFile) {
  const expand = (p) => (p === '~' || p.startsWith('~/') ? home + p.slice(1) : p);
  let base = cwd;
  for (const d of repo.dirs) base = path.posix.resolve(base, expand(d));
  const texts = [];
  const add = (file) => {
    const text = readIfThere(readFile, file);
    if (text !== null) texts.push(text);
    return text;
  };
  const fromGitDir = (gitDir) => {
    const common = readIfThere(readFile, path.posix.join(gitDir, 'commondir'));
    const dir = common !== null ? path.posix.resolve(gitDir, common.trim()) : gitDir;
    add(path.posix.join(dir, 'config'));
    add(path.posix.join(gitDir, 'config.worktree'));
    if (dir !== gitDir) add(path.posix.join(dir, 'config.worktree'));
  };
  if (repo.gitDir) {
    fromGitDir(path.posix.resolve(base, expand(repo.gitDir)));
  } else {
    for (let d = base; ; d = path.posix.dirname(d)) {
      const dotGitDir = path.posix.join(d, '.git');
      if (readIfThere(readFile, path.posix.join(dotGitDir, 'config')) !== null
        || readIfThere(readFile, path.posix.join(dotGitDir, 'HEAD')) !== null) {
        fromGitDir(dotGitDir);
        break;
      }
      const dotGit = readIfThere(readFile, dotGitDir);
      if (dotGit !== null) {
        const m = /^gitdir:\s*(.+)$/m.exec(dotGit);
        if (m) fromGitDir(path.posix.resolve(d, m[1].trim()));
        break;
      }
      if (readIfThere(readFile, path.posix.join(d, 'HEAD')) !== null
        && readIfThere(readFile, path.posix.join(d, 'config')) !== null) {
        fromGitDir(d); // a bare repo
        break;
      }
      if (d === '/') break;
    }
  }
  const xdg = env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : path.posix.join(home, '.config');
  for (const f of [path.posix.join(home, '.gitconfig'), path.posix.join(xdg, 'git', 'config'), ...SYSTEM_GIT_CONFIGS]) {
    add(f);
  }
  return texts;
}

/**
 * @param {object} payload the PreToolUse payload
 * @param {{ env: object, homedir: () => string, cwd: () => string, readFile: (p: string) => string }} deps
 * @returns {{ decision: 'allow' } | { decision: 'block', reason: string }}
 */
export function handle(payload, deps) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('the payload is not a JSON object');
  }
  const tool = payload[FIELD_TOOL_NAME];
  const input = payload[FIELD_TOOL_INPUT];
  if (typeof tool !== 'string') throw new Error('the payload has no tool_name');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('the payload has no tool_input object');
  }
  if (tool === POWERSHELL_TOOL) return { decision: 'block', reason: `${POWERSHELL_REASON}.` };
  if (!Object.hasOwn(TOOL_FIELDS, tool)) return { decision: 'allow' };

  const home = deps.homedir();
  const cwd = typeof payload[FIELD_CWD] === 'string' && payload[FIELD_CWD] ? payload[FIELD_CWD] : deps.cwd();
  const { patterns } = loadPatterns(deps);
  const regexes = patterns.map((pattern) => ({ pattern, re: globToRegExp(pattern, home) }));
  const f = TOOL_FIELDS[tool];

  let raws;
  if (tool === 'Read') {
    raws = [requiredString(input, f.path, tool)];
  } else if (tool === 'Grep') {
    const p = optionalString(input, f.path, tool);
    const glob = optionalString(input, f.glob, tool);
    raws = [];
    if (p !== null) raws.push(p);
    if (glob !== null) raws.push(path.posix.join(p !== null ? p : cwd, glob));
  } else if (tool === 'LSP') {
    // Every path-like field the call carries is checked; a call with none can't be
    // checked, so it blocks.
    raws = f.paths
      .map((k) => optionalString(input, k, tool))
      .filter((v) => v !== null)
      .map((v) => (v.startsWith('file://') ? decodeURIComponent(v.slice('file://'.length)) : v));
    if (raws.length === 0) {
      return { decision: 'block', reason: `the LSP call names no file (${f.paths.join(', ')}), so never-read can't check it. Read the file with Read instead.` };
    }
  } else if (tool === 'Glob') {
    const pattern = requiredString(input, f.pattern, tool);
    const p = optionalString(input, f.path, tool);
    raws = [path.posix.isAbsolute(pattern) ? pattern : path.posix.join(p !== null ? p : cwd, pattern)];
    if (p !== null) raws.push(p);
  } else {
    const command = requiredString(input, f.command, tool);
    // True (block) when a config the command reads holds a credential URL, or when the
    // hook can't see everything git would read: an [include] / [includeIf] section, or a
    // GIT_* variable in the environment that moves the repo or adds config.
    const repoHasCredentialUrl = (repo) => {
      if (Object.keys(deps.env).some((k) => GIT_TARGET_ENV_RE.test(k))) return true;
      const texts = gitConfigTexts(repo, cwd, home, deps.env, deps.readFile);
      return texts.some((t) => hasCredentialUrl(t) || INCLUDE_RE.test(t));
    };
    const printed = findCredentialPrint(command, { repoHasCredentialUrl });
    if (printed) {
      return {
        decision: 'block',
        reason: `Bash would print a stored credential into the transcript (${printed.form}: "${printed.text}"). Agents never print credentials; check that you are signed in without showing the token (for example \`gh auth status\`), or ask the engineer.`,
      };
    }
    raws = commandWords(command, home);
  }

  const hit = firstMatch(raws, cwd, home, regexes);
  if (!hit) return { decision: 'allow' };
  return {
    decision: 'block',
    reason: `${tool} would touch "${hit.raw}", which matches the never-read pattern "${hit.pattern}" in the domain settings. Agents never read secret files; ask the engineer for what you need instead.`,
  };
}

export const defaultDeps = {
  env: process.env,
  homedir: () => os.homedir(),
  cwd: () => process.cwd(),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
};

if (isEntry(import.meta.url)) {
  runHook(NAME, handle, defaultDeps);
}
