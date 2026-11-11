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
export const SHAPE_HELP = 'Accepted shape: git and gh run by name as simple commands joined only by && or ;, with literal arguments; every push names its remote and branch (git push <remote> <branch>); no env prefixes (NAME=value git ...), wrappers (find -exec, xargs, watch, ssh, sh -c, python -c, ...), pipes, variables or substitutions, no writes into .git, no git config or remote change before a push or fetch, and no branch switch before a command that acts on the current branch';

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

// An output redirection into a git dir or git config file, in raw text (used when the
// command can't be parsed).
const RAW_GIT_REDIRECT_RE = /(>>?|>\||&>>?)\s*['"]?[^\s;&|<>'"]*(\.git(\/|['"\s;&|<>]|$)|\.gitconfig|\.config\/git\/|\.gitmodules)/;

const PUSH_RULE = 'every git push must name a remote and a branch: write "git push <remote> <branch>" or "git push <remote> <src>:<dst>" (no bare "git push", no HEAD or @)';

/**
 * Check a command against the accepted shapes. Returns null when it is an accepted shape
 * or (apart from writes into .git) doesn't mention git or gh; otherwise a reason.
 */
export function checkShape(command) {
  // Any output redirection into a git dir or git config file, git mentioned or not.
  let early = null;
  try {
    early = parseShell(command);
  } catch (err) {
    if (!(err instanceof ShellParseError)) throw err;
  }
  const writesGit = early
    ? early.commands.some((c) => c.redirects.some((r) => !r.op.startsWith('<') && GIT_FILES_RE.test(r.target.text)))
    : RAW_GIT_REDIRECT_RE.test(normalizeRaw(command));
  if (writesGit) return 'it writes into a git directory or git config file with a redirection (> .git/...)';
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
  let switched = false;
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
      const r = gitShape(c.words, name, configChanged, switched);
      if (r.reason) return r.reason;
      if (r.changes) configChanged = true;
      if (r.switches) switched = true;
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

// git subcommands whose effect depends on the branch checked out.
const ON_CURRENT_BRANCH = new Set(['merge', 'rebase', 'reset', 'pull', 'cherry-pick', 'revert', 'am']);

// Returns { reason }, or flags: changes (config or remotes changed), switches (the
// checked-out branch changed).
function gitShape(words, name, configChanged, switched) {
  if (name === 'gh') {
    if (configChanged) return { reason: 'it changes git config or remotes before a gh command' };
    if (switched) return { reason: 'it switches branches before a gh command, which acts on the current branch; run them as separate commands' };
    const sub = words.slice(1).filter((w) => !w.text.startsWith('-')).map((w) => w.text);
    if (sub[0] === 'pr' && sub[1] === 'checkout') return { switches: true, changes: true };
    return {};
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
  if (switched) {
    const amend = sub === 'commit' && args.includes('--amend');
    const implicitFetch = sub === 'fetch' && !args.some((a) => !a.startsWith('-'));
    if (ON_CURRENT_BRANCH.has(sub) || amend || implicitFetch) {
      return { reason: `it switches branches and then runs "git ${sub}${amend ? ' --amend' : ''}", which acts on the current branch; run them as separate commands` };
    }
  }
  const network = GIT_NETWORK.has(sub) || (sub === 'remote' && args.length > 0) ||
    (sub === 'archive' && args.some((a) => a.startsWith('--remote')));
  if (network && (configChanged || override)) {
    return { reason: 'it changes git config or remotes before a push or fetch (git config, git remote, git branch -u, git -c, or editing .git files)' };
  }
  if (override) return {}; // -c on a local command changes nothing persistent
  if (sub === 'push') {
    const r = pushShape(args);
    if (r) return { reason: r };
  }
  if (sub === 'config') {
    const readOnly = args.some((a) => /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l)$/.test(a)) || args[0] === 'get' || args[0] === 'list';
    return readOnly ? {} : { changes: true };
  }
  if (sub === 'remote' && args.length && !['-v', '--verbose', 'show', 'get-url', 'update', 'prune'].includes(args[0])) return { changes: true };
  if (sub === 'branch' && args.some((a) => /^(-u|--set-upstream-to.*|--unset-upstream|-m|-M|--move|-c|-C|--copy|-t|--track.*)$/.test(a) || /^-[a-zA-Z]*u/.test(a) && !a.startsWith('--'))) {
    return { changes: true };
  }
  if (sub === 'checkout' || sub === 'switch') return checkoutShape(sub, args);
  if (sub === 'branch') {
    // `git branch NEW START` may record START's remote as NEW's upstream.
    const pos = args.filter((a) => !a.startsWith('-'));
    if (pos.length >= 2 && !args.some((a) => /^(-d|-D|--delete|-l|--list)$/.test(a))) return { changes: true };
  }
  if (sub === 'bisect') return { switches: true };
  if (sub === 'submodule' || sub === 'worktree') return { changes: sub === 'submodule' };
  return {};
}

// git checkout/switch: does it change the branch, and does it write an upstream?
function checkoutShape(sub, args) {
  const dashdash = args.indexOf('--');
  const before = dashdash === -1 ? args : args.slice(0, dashdash);
  // `git checkout -- paths` and `git checkout -p` only touch files.
  if (sub === 'checkout' && (dashdash === 0 || before.some((a) => a === '-p' || a === '--patch'))) return {};
  const creates = before.some((a) => /^(-b|-B|--orphan|-c|-C|--create|--force-create)$/.test(a));
  const tracks = before.some((a) => /^(-t|--track.*)$/.test(a));
  const pos = [];
  for (let i = 0; i < before.length; i += 1) {
    const a = before[i];
    if (/^(-b|-B|--orphan|-c|-C|--create|--force-create)$/.test(a)) { i += 1; continue; }
    if (!a.startsWith('-')) pos.push(a);
  }
  // A new branch from a start point gets that start point's remote as its upstream.
  return { switches: true, changes: tracks || (creates && pos.length >= 1) };
}

// git push must name a remote and a branch, with no HEAD or @. Returns a reason or null.
function pushShape(args) {
  const pos = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') { pos.push(...args.slice(i + 1)); break; }
    if (a === '--repo' || a.startsWith('--repo=')) return `${PUSH_RULE}; "--repo" is not accepted`;
    if (/^(-o|--push-option|--receive-pack|--exec)$/.test(a)) { i += 1; continue; }
    if (a.startsWith('-')) continue;
    pos.push(a);
  }
  if (pos.length < 2) return PUSH_RULE;
  const head = (x) => /^(HEAD|@)([~^@{]|$)/.test(x);
  for (const spec of pos.slice(1)) {
    const r = spec.startsWith('+') ? spec.slice(1) : spec;
    const colon = r.indexOf(':');
    if (colon === -1) {
      if (r === '' || head(r)) return PUSH_RULE;
      continue;
    }
    const src = r.slice(0, colon);
    const dst = r.slice(colon + 1);
    if ((src !== '' && head(src)) || dst === '' || head(dst)) return PUSH_RULE;
  }
  return null;
}
