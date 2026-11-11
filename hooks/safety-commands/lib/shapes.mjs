// The accepted command shapes (owner decision 2026-11-11, "Command hooks check accepted
// shapes"). The hooks do not interpret arbitrary shell. If a Bash command's raw text
// contains git or gh anywhere, it must be one of these shapes, or both hooks block it.
// See README.md, "Accepted shapes".

import path from 'node:path';
import { parseShell, ShellParseError } from './shell.mjs';

/** Quotes, backslashes and line continuations removed: what the shell would join. */
export function normalizeRaw(text) {
  return text.replace(/\\\r?\n/g, '').replace(/['"\\]/g, '');
}

// `git` or `gh` as a word, in any letter case (on a case-insensitive file system `GIT`
// runs git). A word ends at anything that can't be part of a command name; `.git`,
// `github`, `gh-pages`, `GIT_DIR` and `digit` are not mentions.
const MENTION_RE = /(^|[^A-Za-z0-9_.-])(git|gh)(?=$|[^A-Za-z0-9_.-])/i;

/** How to write a command that passes: quoted in every shape block message. */
export const SHAPE_HELP = 'Accepted shape: git and gh run by name as simple commands joined only by && or ;, with literal arguments; no env prefixes (NAME=value git ...), wrappers (find -exec, xargs, watch, ssh, sh -c, python -c, ...), pipes, variables or substitutions, and no git config or remote change before a push or fetch';

/** True when the command's raw text contains git or gh as a word. */
export function mentionsGit(command) {
  return MENTION_RE.test(normalizeRaw(command));
}

// Commands that change the shell's environment or run other text.
const ENV_CHANGERS = new Set(['export', 'unset', 'set', 'alias', 'unalias', 'source', '.', 'eval', 'exec', 'declare',
  'typeset', 'local', 'readonly', 'builtin', 'command', 'env', 'shopt', 'trap', 'hash', 'enable', 'pushd', 'popd']);

// git subcommands that talk to a remote.
const GIT_NETWORK = new Set(['push', 'fetch', 'pull', 'clone', 'ls-remote', 'submodule', 'request-pull']);
// git global options that point git somewhere else.
const GIT_ELSEWHERE_RE = /^--(git-dir|work-tree|namespace|exec-path|bare|super-prefix)(=|$)/;
// A path into a git dir or a git config file.
const GIT_FILES_RE = /(^|\/)\.git(\/|$)|(^|\/)\.gitconfig$|(^|\/)\.config\/git(\/|$)|(^|\/)\.gitmodules$/;

/**
 * Check a command against the accepted shapes. Returns null when it doesn't mention git
 * or gh, or when it is an accepted shape; otherwise a reason it is not.
 */
export function checkShape(command) {
  if (!mentionsGit(command)) return null;
  let parsed;
  try {
    parsed = parseShell(command);
  } catch (err) {
    if (err instanceof ShellParseError) return `it can't be read as simple commands (${err.reason})`;
    throw err;
  }
  if (parsed.compound) return 'it uses a shell keyword (if, for, while, !, time, ...); write simple commands joined by && or ;';
  let configChanged = false;
  for (const c of parsed.commands) {
    if (c.nested) return 'it runs a command substitution';
    if (!['&&', ';', '\n', ''].includes(c.sep)) return `it joins commands with "${c.sep}"; only && and ; may join commands`;
    if (c.assigns.length) return 'it sets an environment variable before a command (NAME=value command) or on its own';
    if (c.stdin || c.stdinUnknown || c.redirects.some((r) => r.op.startsWith('<'))) return 'it feeds input into a command';
    if (c.redirects.some((r) => r.target.unknown)) return 'a redirection target is only known when the shell runs it';
    if (c.words.some((w) => w.unknown || w.glob)) {
      return 'it has an argument only known when the shell runs it (a variable, substitution or glob)';
    }
    if (c.words.length === 0) continue;
    const name = c.words[0].text;
    const base = path.basename(name).toLowerCase();
    if ((base === 'git' || base === 'gh') && name !== base) return `run ${base} by name, as "${base}", not "${name}"`;
    if (name === 'git' || name === 'gh') {
      const r = gitShape(c.words, name, configChanged);
      if (r.reason) return r.reason;
      if (r.changes) configChanged = true;
      continue;
    }
    if (c.words.some((w) => MENTION_RE.test(normalizeRaw(w.text)))) {
      return `git or gh appears as an argument of another command ("${name}"): no wrappers such as find -exec, xargs, watch, ssh, sh -c or python -c`;
    }
    if (ENV_CHANGERS.has(name)) return `"${name}" changes the shell's environment or runs other text`;
    if (c.words.slice(1).some((w) => GIT_FILES_RE.test(w.text))) configChanged = true;
  }
  return null;
}

// Returns { reason } or { changes: true } when this git command changes config or remotes.
function gitShape(words, name, configChanged) {
  if (name === 'gh') {
    return configChanged ? { reason: 'it changes git config or remotes before a gh command' } : {};
  }
  let k = 1;
  let override = false;
  for (; k < words.length; k += 1) {
    const t = words[k].text;
    if (GIT_ELSEWHERE_RE.test(t)) return { reason: `"git ${t}" points git somewhere else` };
    if (t === '-C') { k += 1; continue; }
    if (t === '-c' || t === '--config-env') { override = true; k += 1; continue; }
    if (t.startsWith('--config-env=')) { override = true; continue; }
    if (t.startsWith('-')) continue;
    break;
  }
  const sub = words[k] ? words[k].text : null;
  const args = words.slice(k + 1).map((w) => w.text);
  const network = GIT_NETWORK.has(sub) || (sub === 'remote' && args.length > 0) ||
    (sub === 'archive' && args.some((a) => a.startsWith('--remote')));
  if (network && (configChanged || override)) {
    return { reason: 'it changes git config or remotes before a push or fetch (git config, git remote, git branch -u, git -c, or editing .git files)' };
  }
  if (override) return {}; // -c on a local command changes nothing persistent
  if (sub === 'config') {
    const readOnly = args.some((a) => /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l)$/.test(a)) || args[0] === 'get' || args[0] === 'list';
    return readOnly ? {} : { changes: true };
  }
  if (sub === 'remote' && args.length && !['-v', '--verbose', 'show', 'get-url', 'update', 'prune'].includes(args[0])) return { changes: true };
  if (sub === 'branch' && args.some((a) => /^(-u|--set-upstream-to.*|--unset-upstream|-m|-M|--move|-c|-C|--copy|-t|--track.*)$/.test(a) || /^-[a-zA-Z]*u/.test(a) && !a.startsWith('--'))) {
    return { changes: true };
  }
  if ((sub === 'checkout' || sub === 'switch') && args.some((a) => /^(-t|--track.*)$/.test(a))) return { changes: true };
  if (sub === 'submodule' || sub === 'worktree') return { changes: sub === 'submodule' };
  return {};
}
