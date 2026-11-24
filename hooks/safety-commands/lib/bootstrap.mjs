// The commands a repo without project settings may run (decision 2026-11-25, "A repo
// without settings allows onboarding's read-only commands"). Until settings exist the
// always-stop hook can't know the project's deploy commands, so it blocks every command
// except the short list /ax:onboard needs to read the repo and stage its files. Every
// simple command in the line, joined by ;, &&, ||, a pipe or inside $(...), must be on the
// list; one outside it blocks the whole line. See ../README.md, "No project settings".

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShell, ShellParseError } from './shell.mjs';

/** The plugin folder this hook was loaded from. */
export const OWN_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// The shell variables onboarding's blocks set. Any other name blocks, so a line can never
// point CLAUDE_PLUGIN_ROOT, CLAUDE_SKILL_DIR, PATH or NODE_OPTIONS somewhere else.
const VARS = new Set(['MAIN', 'REPO', 'CFG', 'AX', 'DOMAIN_CFG', 'REPO_CFG', 'HOME_CFG', 'STAGE']);

// ${NAME} or ${NAME:-default}, where the default holds only literal text and $NAME.
// Rejected: ${NAME:=x} and ${NAME=x} (they set NAME), ${NAME:?}, substrings, arrays.
const PARAM_RE = /^[A-Za-z_][A-Za-z0-9_]*(?::-(?:[^$`{}'"\\]|\$[A-Za-z_][A-Za-z0-9_]*)*)?$/;

// The only value AX may hold: the plugin root.
const AX_VALUE_RE = /^"?\$(?:\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT)"?$/;

// A script named from a plugin variable: "${CLAUDE_SKILL_DIR}/scripts/x.mjs" and the like.
const SCRIPT_REF_RE = /^\$(?:\{(CLAUDE_SKILL_DIR|CLAUDE_PLUGIN_ROOT|AX)\}|(CLAUDE_SKILL_DIR|CLAUDE_PLUGIN_ROOT|AX))\/([A-Za-z0-9._/-]+)$/;
const SCRIPT_EXT_RE = /\.(mjs|cjs|js)$/;

const BRANCH_LIST_FLAGS = new Set(['-a', '--all', '-r', '--remotes', '-l', '--list', '-v', '-vv', '--verbose',
  '--show-current', '--no-color', '--column', '--no-column']);
const SYMREF_FLAGS = new Set(['--short', '-q', '--quiet', '--no-recurse']);

/** The plugin folders a literal script path may be in: this hook's own, and $CLAUDE_PLUGIN_ROOT. */
export function pluginRoots(deps) {
  const roots = [OWN_PLUGIN_ROOT];
  const env = (deps && deps.env) || {};
  if (typeof env.CLAUDE_PLUGIN_ROOT === 'string' && path.isAbsolute(env.CLAUDE_PLUGIN_ROOT)) {
    roots.push(path.resolve(env.CLAUDE_PLUGIN_ROOT));
  }
  return roots;
}

/**
 * Check a command line against the bootstrap list.
 * Returns null when every simple command in it is on the list, else the reason.
 */
export function checkBootstrap(command, { roots }) {
  let parsed;
  try {
    parsed = parseShell(command);
  } catch (err) {
    if (err instanceof ShellParseError) return `it can't be read as simple commands (${err.reason})`;
    throw err;
  }
  if (parsed.compound) return 'it uses a shell keyword (if, for, while, !, ...)';
  for (const m of command.matchAll(/\$\{([^}]*)\}?/g)) {
    if (!PARAM_RE.test(m[1])) return `"\${${m[1]}}" is not a plain variable read`;
  }
  let axSet = false;
  let prevSep = '';
  for (const c of parsed.commands) {
    if (c.sep === '&') return 'it runs a command in the background';
    const why = checkOne(c, { roots, axSet: axSet && !c.nested });
    if (why) return why;
    if (!c.nested) {
      // AX counts as the plugin root from here on only when this assignment runs in this
      // shell for sure: not in a pipeline and not after || .
      if (c.words.length === 0 && c.assigns.some((a) => a.name === 'AX') &&
        !['|', '&', '||'].includes(c.sep) && !['|', '||'].includes(prevSep)) axSet = true;
      prevSep = c.sep;
    }
  }
  return null;
}

function checkOne(c, ctx) {
  if (c.stdin || c.stdinUnknown) return 'it feeds input into a command';
  for (const r of c.redirects) {
    if (!['>', '>>', '&>'].includes(r.op) || r.target.unknown || r.target.text !== '/dev/null') {
      return `a redirection other than to /dev/null ("${r.op} ${r.target.text}")`;
    }
  }
  if (c.words.length === 0) {
    for (const a of c.assigns) {
      if (!VARS.has(a.name)) return `it sets "${a.name}", which onboarding never sets`;
      if (a.name === 'AX' && !AX_VALUE_RE.test(a.value.src)) return 'AX may only be set to "${CLAUDE_PLUGIN_ROOT}"';
    }
    return null;
  }
  if (c.assigns.length) return 'it sets a variable before a command (NAME=value command)';
  const head = c.words[0];
  if (head.unknown || head.glob) return 'the program name is only known when the shell runs it';
  const args = c.words.slice(1);
  const texts = args.map((w) => w.text);
  switch (head.text) {
    case 'git': return gitOk(texts);
    case 'ls':
    case 'echo':
      return null;
    case 'printf':
      // printf -v NAME sets a variable.
      return args.length && !args[0].unknown && !args[0].text.startsWith('-') ? null : 'printf needs a literal format first (no options)';
    case 'mktemp':
      return texts.length === 1 && texts[0] === '-d' && !args[0].unknown ? null : 'only "mktemp -d" is on the list';
    case 'mkdir':
      return args.every((w) => w.text === '-p' || !w.text.startsWith('-')) ? null : 'only "mkdir -p <folders>" is on the list';
    case 'node':
      return args.length && scriptInPlugin(args[0], ctx) ? null : 'node runs only a script inside the stax plugin (no options, no -e)';
    default:
      return `"${head.text}" is not one of onboarding's commands`;
  }
}

// Read-only git: rev-parse, ls-files, status, remote -v, branch listing, symbolic-ref read.
function gitOk(args) {
  let k = 0;
  while (k < args.length && args[k].startsWith('-')) {
    if (args[k] !== '-C' || k + 1 >= args.length) return `git option "${args[k]}" is not on the list`;
    k += 2;
  }
  const sub = args[k];
  const rest = args.slice(k + 1);
  const no = `"git ${sub || ''}" in that form is not on the list`;
  switch (sub) {
    case 'rev-parse':
    case 'ls-files':
    case 'status':
      return null;
    case 'remote':
      return rest.length === 0 || (rest.length === 1 && ['-v', '--verbose'].includes(rest[0])) ? null : no;
    case 'branch': {
      const listing = rest.includes('-l') || rest.includes('--list');
      const ok = rest.every((a) => BRANCH_LIST_FLAGS.has(a) || a.startsWith('--format=') || a.startsWith('--sort=') ||
        (listing && !a.startsWith('-')));
      return ok ? null : no;
    }
    case 'symbolic-ref': {
      const flags = rest.filter((a) => a.startsWith('-'));
      const refs = rest.filter((a) => !a.startsWith('-'));
      return flags.every((a) => SYMREF_FLAGS.has(a)) && refs.length === 1 ? null : no;
    }
    default:
      return no;
  }
}

// A script path that can only resolve inside the plugin: a plugin variable plus a plain
// relative path, or a literal absolute path under a plugin root. No "..", no "." and no
// other variable anywhere in it.
function scriptInPlugin(word, ctx) {
  let src = word.src;
  if (src.length >= 2 && src.startsWith('"') && src.endsWith('"')) src = src.slice(1, -1);
  const m = SCRIPT_REF_RE.exec(src);
  if (m) {
    const name = m[1] || m[2];
    if (name === 'AX' && !ctx.axSet) return false;
    return plainRelative(m[3]);
  }
  if (word.unknown || word.glob || !path.isAbsolute(word.text)) return false;
  const rel = word.text;
  if (!plainRelative(rel.slice(1))) return false;
  return ctx.roots.some((root) => rel.startsWith(`${root}/`));
}

function plainRelative(rel) {
  return SCRIPT_EXT_RE.test(rel) && rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}
