// Applies the command grammar in ../README.md to a parsed Bash command (or an MCP tool
// call) and reports:
// - asks:    always-stop actions found (each a reason string), and
// - targets: the repos and orgs the command touches on a code host, for repo limits.
// It never decides allow/ask/block itself; always-stop.mjs and repo-limits.mjs do.

import path from 'node:path';
import { parseShell, ShellParseError } from './shell.mjs';
import { loadJobRecord } from './config.mjs';

/** A value the grammar needs is only known when the shell runs (variable, glob, ...). */
export class Unknown extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Unknown';
    this.reason = reason;
  }
}

/**
 * A command whose real text is only known at run time (eval of a variable, xargs into
 * git, a variable as the command, a shell reading unseen code, ...). always-stop asks;
 * repo-limits blocks, because git or gh could run behind it with any target.
 */
export class Indirect extends Unknown {
  constructor(reason) {
    super(reason);
    this.name = 'Indirect';
  }
}

const isUnknown = (w) => Boolean(w && (w.unknown || w.glob));

// ---- Fixed lists (the README names each one) ----

// Environment variables that point git at another repository or config.
const GIT_REDIRECT_ENV = /^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_NAMESPACE|GIT_CONFIG.*|GIT_INDEX_FILE)$/;

// Commands that only run the rest of their words as a command.
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'exec', 'nice', 'timeout', 'stdbuf', 'xargs']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

// git subcommands with no always-stop form (local work, reads, fetches).
const GIT_ALLOWED = new Set([
  'add', 'am', 'apply', 'archive', 'bisect', 'blame', 'bundle', 'cat-file', 'check-attr', 'check-ignore',
  'check-mailmap', 'check-ref-format', 'cherry', 'cherry-pick', 'clean', 'clone', 'commit-graph',
  'commit-tree', 'config', 'count-objects', 'describe', 'diff', 'diff-files', 'diff-index', 'diff-tree',
  'difftool', 'fetch', 'for-each-ref', 'format-patch', 'fsck', 'gc', 'grep', 'hash-object', 'help', 'init',
  'log', 'ls-files', 'ls-remote', 'ls-tree', 'maintenance', 'merge-base', 'merge-file', 'merge-tree',
  'mergetool', 'mktree', 'mv', 'name-rev', 'notes', 'prune', 'range-diff', 'read-tree', 'remote', 'repack',
  'rerere', 'restore', 'rev-list', 'rev-parse', 'revert', 'rm', 'shortlog', 'show', 'show-branch',
  'show-ref', 'sparse-checkout', 'stash', 'status', 'stripspace', 'update-index', 'var', 'verify-commit',
  'verify-tag', 'version', 'whatchanged', 'worktree', 'write-tree',
]);

// git subcommands with their own rules below (local unless listed in GIT_NETWORK).
const GIT_HANDLED = new Set(['push', 'branch', 'tag', 'reset', 'rebase', 'commit', 'merge', 'pull', 'checkout', 'switch',
  'fetch', 'ls-remote', 'clone', 'remote', 'reflog', 'symbolic-ref', 'update-ref', 'filter-branch', 'filter-repo', 'replace']);

// git global options that take no value and change nothing we check.
const GIT_GLOBAL_FLAGS = new Set([
  '-p', '--paginate', '-P', '--no-pager', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs',
  '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-advice',
]);

// gh: per command group, the subcommands that only read. Everything else in a known
// group asks; an unknown group asks.
const GH_READ = {
  pr: ['view', 'list', 'diff', 'checks', 'status', 'checkout'],
  issue: ['view', 'list', 'status'],
  run: ['view', 'list', 'watch', 'download'],
  workflow: ['view', 'list'],
  release: ['view', 'list', 'download', 'verify', 'verify-asset'],
  repo: ['view', 'list', 'clone'],
  secret: ['list'],
  variable: ['list', 'get'],
  label: ['list'],
  cache: ['list'],
  gist: ['view', 'list'],
  auth: ['status'],
  config: ['get', 'list'],
  extension: ['list'],
  org: ['list'],
  ruleset: ['view', 'list', 'check'],
  project: ['view', 'list', 'field-list', 'item-list'],
  codespace: ['list', 'view'],
  'ssh-key': ['list'],
  'gpg-key': ['list'],
  attestation: ['verify', 'download'],
};
// gh groups that read only, whatever follows.
const GH_READ_GROUPS = new Set(['search', 'status', 'browse', 'help', 'version', 'completion']);
// gh groups that act on one repository (the -R repo, or the current repo).
const GH_REPO_SCOPED = new Set(['pr', 'issue', 'run', 'workflow', 'release', 'secret', 'variable', 'label', 'cache', 'browse', 'ruleset']);

// Destructive SQL and database commands.
export const DESTRUCTIVE_SQL_RE = /\b(?:drop\s+(?:table|database|schema|view|materialized\s+view|index|user|role|owner)|truncate\b|delete\s+from|alter\s+table\s+\S+\s+drop)\b/i;
const MONGO_DESTRUCTIVE_RE = /dropDatabase|\.drop\s*\(|deleteMany|deleteOne|\.remove\s*\(/;
const REDIS_DESTRUCTIVE_RE = /\b(flushall|flushdb)\b/i;
const SQL_CLIS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'clickhouse-client', 'clickhouse', 'cockroach', 'duckdb', 'bq', 'snowsql']);
const MONGO_CLIS = new Set(['mongosh', 'mongo']);
const MAIL_CLIS = new Set(['mail', 'mailx', 'sendmail', 'mutt', 'msmtp', 'swaks']);

// MCP tool-name words that send something to people or change shared state.
const MCP_ASK_WORDS = new Set([
  'send', 'post', 'reply', 'forward', 'publish', 'share', 'invite', 'notify', 'broadcast', 'announce',
  'comment', 'respond', 'deploy', 'release', 'delete', 'destroy', 'drop', 'purge', 'trash', 'merge',
  'migrate', 'migration', 'rollback',
]);

// ---- Entry points ----

/**
 * Analyse a Bash command.
 * ctx: { cwd, settings: { integration, production, deployCommands }, deps, homedir }
 * Returns { unparsable: string|null, asks: string[], targets: object[] }.
 */
export function analyzeBash(command, ctx) {
  let parsed;
  try {
    parsed = parseShell(command);
  } catch (err) {
    if (err instanceof ShellParseError) return { unparsable: err.reason, asks: [], targets: [] };
    throw err;
  }
  const st = newState(ctx);
  runCommands(parsed.commands, st);
  return { unparsable: null, asks: st.asks, targets: st.targets };
}

/** Analyse an MCP tool call by its name and input. Returns { asks, targets }. */
export function analyzeMcp(toolName, toolInput) {
  const asks = [];
  const targets = [];
  const toolPart = toolName.split('__').slice(2).join('__') || toolName;
  const words = toolPart
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const hit = words.find((w) => MCP_ASK_WORDS.has(w));
  if (hit) asks.push(`MCP tool "${toolName}" can ${hit} something other people see or rely on`);
  const strings = [];
  collectStrings(toolInput, strings, 0);
  if (strings.some((v) => DESTRUCTIVE_SQL_RE.test(v))) asks.push(`MCP tool "${toolName}" input contains destructive SQL`);

  if (toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    const owner = typeof toolInput.owner === 'string' ? toolInput.owner : null;
    for (const key of ['repo', 'repository', 'full_name', 'repo_full_name', 'repository_full_name']) {
      const v = toolInput[key];
      if (typeof v !== 'string' || v === '') continue;
      if (/^[^/\s]+\/[^/\s]+$/.test(v)) targets.push({ kind: 'slug', owner: v.split('/')[0], repo: v.split('/')[1], source: `${toolName} ${key}` });
      else if (owner && key === 'repo') targets.push({ kind: 'slug', owner, repo: v, source: `${toolName} owner/repo` });
    }
    if (owner && !targets.length && typeof toolInput.repo !== 'string') {
      targets.push({ kind: 'owner', owner, source: `${toolName} owner` });
    }
  }
  return { asks, targets };
}

function collectStrings(v, out, depth) {
  if (depth > 20) return;
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out, depth + 1));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, out, depth + 1));
}

// ---- State ----

function newState(ctx) {
  return {
    sessionCwd: ctx.cwd,
    cwd: ctx.cwd,
    cwdKnown: true,
    gitRedirect: false,
    ghRepo: null,
    settings: ctx.settings,
    deps: ctx.deps,
    homedir: ctx.homedir || '',
    asks: [],
    targets: [],
    branchCache: new Map(),
    configCache: new Map(),
  };
}

function branchAt(st, dir) {
  if (!st.branchCache.has(dir)) {
    const r = st.deps.git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    st.branchCache.set(dir, r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null);
  }
  return st.branchCache.get(dir);
}

function gitConfig(st, dir, key) {
  const k = `${dir}\0${key}`;
  if (!st.configCache.has(k)) {
    const r = st.deps.git(dir, ['config', '--get', key]);
    st.configCache.set(k, r.code === 0 ? r.stdout.trim() : null);
  }
  return st.configCache.get(k);
}

/** The runtime's record of this session's job ($STAX_JOB), read once per command. */
function jobOf(st) {
  if (st.job === undefined) st.job = loadJobRecord(st.settings, st.deps);
  return st.job;
}

/**
 * The agent's own branch: the session folder's current branch, when it is a ticket
 * branch and neither the integration nor the production branch. In a runtime job
 * ($STAX_JOB) whose record names a branch, only that branch is own (a batch branch need
 * not start with t/); a job record that can't be read right means no own branch (fail
 * closed: everything that needs one asks). With no job or no record, a ticket branch is
 * one that starts with t/.
 */
function ownBranch(st) {
  if (st.own !== undefined) return st.own;
  const b = branchAt(st, st.sessionCwd);
  let own = null;
  if (b && b !== st.settings.production && b !== st.settings.integration) {
    const job = jobOf(st);
    if (job.state === 'error') own = null;
    else if (job.state === 'ok' && typeof job.job.branch === 'string') own = job.job.branch === b ? b : null;
    else own = b.startsWith('t/') ? b : null;
  }
  st.own = own;
  return own;
}

function kindOf(st, b) {
  if (b === st.settings.production) return 'production';
  if (b === st.settings.integration) return 'integration';
  const own = ownBranch(st);
  if (own && b === own) return 'own';
  return 'other';
}

function describe(st, b) {
  const k = kindOf(st, b);
  if (k === 'production') return `the production branch "${b}"`;
  if (k === 'integration') return `the integration branch "${b}"`;
  if (k === 'own') return `your own branch "${b}"`;
  return `"${b}", which is not your own t/ branch`;
}

function expandPath(st, base, text) {
  let p = text;
  if (p === '~' || p.startsWith('~/')) p = path.join(st.homedir, p.slice(1));
  return path.resolve(base, p);
}

// ---- Command walk ----

function runCommands(commands, st) {
  commands.forEach((c, n) => {
    const fromPipe = n > 0 && commands[n - 1].sep === '|' && !c.nested;
    try {
      runCommand(c, st, fromPipe ? commands[n - 1] : null);
    } catch (err) {
      if (err instanceof Unknown) {
        st.asks.push(err.reason);
        st.targets.push({ kind: err instanceof Indirect ? 'unproven' : 'unknown', reason: err.reason });
      } else if (err instanceof ShellParseError) {
        st.asks.push(`part of the command can't be read: ${err.reason}`);
        st.targets.push({ kind: 'unknown', reason: err.reason });
      } else throw err;
    }
  });
}

function runCommand(c, st, pipedFrom) {
  const fromPipe = Boolean(pipedFrom);
  // A command with only assignments sets shell variables, which git and gh don't see.
  if (c.words.length === 0) return;

  const env = Object.fromEntries(c.assigns.map((a) => [a.name, a.value]));
  let words = c.words;
  let argsUnknown = false;

  // Strip wrappers such as sudo, env, nohup, timeout, xargs.
  for (let guard = 0; guard < 10 && words.length; guard += 1) {
    const w = words[0];
    if (isUnknown(w)) throw new Indirect('the command name is only known when the shell runs it');
    const name = path.basename(w.text);
    if (!WRAPPERS.has(name)) break;
    if (name === 'command' && words[1] && !isUnknown(words[1]) && /^-[vV]$/.test(words[1].text)) return; // lookup only
    if (name === 'xargs') argsUnknown = true;
    let k = 1;
    while (k < words.length) {
      const t = words[k];
      if (isUnknown(t)) throw new Indirect(`"${name}" has an argument only known when the shell runs it`);
      if (name === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t.text)) {
        const eq = t.text.indexOf('=');
        env[t.text.slice(0, eq)] = { text: t.text.slice(eq + 1), unknown: false };
        k += 1;
        continue;
      }
      if (name === 'env' && (t.text === '-C' || t.text.startsWith('--chdir') || t.text === '-S' || t.text.startsWith('--split-string'))) {
        throw new Indirect('"env" with -C or -S changes how the command runs in a way this hook does not follow');
      }
      if (name === 'timeout' && k === firstNonOption(words, 1) && /^[0-9.]+[smhd]?$/.test(t.text)) { k += 1; break; }
      if (t.text.startsWith('-')) {
        // Options that take a separate value.
        if ((name === 'sudo' && /^-[ugCDhpRrT]$/.test(t.text)) || (name === 'nice' && t.text === '-n') ||
            (name === 'timeout' && /^-[sk]$/.test(t.text)) || (name === 'xargs' && /^-[IEdLnPsa]$/.test(t.text)) ||
            (name === 'env' && /^-u$/.test(t.text)) || (name === 'stdbuf' && /^-[ioe]$/.test(t.text))) k += 2;
        else k += 1;
        continue;
      }
      break;
    }
    words = words.slice(k);
  }
  if (words.length === 0) return;
  const head = words[0];
  if (isUnknown(head)) throw new Indirect('the command name is only known when the shell runs it');
  const name = path.basename(head.text);

  for (const [k] of Object.entries(env)) {
    if (GIT_REDIRECT_ENV.test(k) && (name === 'git' || name === 'gh')) {
      throw new Indirect(`${k} points git at another repository or config, which this hook does not follow`);
    }
  }

  if (argsUnknown && isSensitive(name, st)) {
    if (['git', 'gh', 'eval', 'env', 'xargs', 'sudo', ...SHELLS].includes(name)) throw new Indirect(`"xargs ${name}" takes arguments only known when it runs`);
    throw new Unknown(`"xargs ${name}" takes arguments only known when it runs`);
  }

  checkDeploy(words, st);

  switch (name) {
    case 'cd':
    case 'pushd':
    case 'popd':
      changeDir(name, words, c, st);
      return;
    case 'export':
      for (const w of words.slice(1)) {
        if (isUnknown(w)) {
          // The name is known when the text before the value is (PATH=$PATH:x).
          const named = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(w.text);
          if (named && named[1] === 'GH_REPO') st.ghRepo = { text: '', unknown: true };
          else if (!named || GIT_REDIRECT_ENV.test(named[1])) st.gitRedirect = true;
          continue;
        }
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=?(.*)$/.exec(w.text);
        if (!m) continue;
        if (GIT_REDIRECT_ENV.test(m[1])) st.gitRedirect = true;
        if (m[1] === 'GH_REPO') st.ghRepo = { text: m[2], unknown: false };
      }
      return;
    case 'eval': {
      // eval of literal words runs that text: check it like `sh -c`. Either way, always-stop asks.
      if (words.slice(1).some(isUnknown)) throw new Indirect('"eval" runs text only known when the shell runs it');
      runNested(words.slice(1).map((w) => w.text).join(' '), st, 'eval');
      throw new Unknown('"eval" runs text built from its arguments');
    }
    case 'git':
      if (st.gitRedirect) throw new Indirect('an exported GIT_* variable points git elsewhere, which this hook does not follow');
      networkGuard(st, (holder) => gitCommand(words, st, holder));
      return;
    case 'gh':
      networkGuard(st, (holder) => ghCommand(words, env, st, holder));
      return;
    default:
      break;
  }
  if (SHELLS.has(name)) {
    shellCommand(name, words, c, st, pipedFrom);
    return;
  }
  checkData(name, words, c, st, fromPipe);
  checkMessages(name, words, st);
}

// sh/bash/zsh/dash/ksh: `-c TEXT` runs TEXT; a script file runs that file; otherwise
// (or with -s, or a lone -) the shell runs what it reads on stdin, which is checked like
// eval: read when it is a literal, ask when it is not.
function shellCommand(name, words, c, st, pipedFrom) {
  const shape = shellShape(words);
  if (shape.info) return;
  if (shape.inline !== null) {
    const script = words[shape.inline];
    if (!script || isUnknown(script)) throw new Indirect(`"${name} -c" runs text only known when the shell runs it`);
    runNested(script.text, st, `${name} -c`);
    return;
  }
  if (shape.script !== null) return; // a script file: only its path is checked (deploy commands)
  if (c.stdinUnknown) throw new Indirect(`"${name}" runs commands from stdin that are only known when the shell runs it`);
  if (c.stdin) { runNested(c.stdin, st, name); return; }
  if (c.redirects.some((r) => r.op === '<' || r.op === '<>')) {
    throw new Indirect(`"${name}" runs commands from a file on stdin, which this hook can't read`);
  }
  if (pipedFrom) {
    const text = literalOutput(pipedFrom);
    if (text === null) throw new Indirect(`"${name}" runs commands it reads from stdin (a pipe), which this hook can't read`);
    runNested(text, st, name);
  }
}

// Run text that a shell or eval will execute. If it can't be parsed, apply the same rule
// as for a top-level command: it is indirect when git or gh could reach a remote in it.
function runNested(text, st, what) {
  let parsed;
  try {
    parsed = parseShell(text);
  } catch (err) {
    if (!(err instanceof ShellParseError)) throw err;
    // Text run by a shell or eval that can't be read: blocked by repo limits whenever
    // git or gh could run in it, since nothing here can resolve its targets later.
    if (/(^|[^A-Za-z0-9_.-])(git|gh)(?=$|[\s;&|(){}<>])/.test(normalizeRaw(text)) || /[$\x60]/.test(text)) {
      throw new Indirect(`"${what}" runs text this hook can't read (${err.reason})`);
    }
    throw err;
  }
  runCommands(parsed.commands, st);
}

// Run a git or gh analysis. A value only known at run time inside a command that can
// reach a remote makes its target unprovable.
function networkGuard(st, fn) {
  const holder = { network: true };
  try {
    fn(holder);
  } catch (err) {
    if (err instanceof Unknown && !(err instanceof Indirect) && holder.network) throw new Indirect(err.reason);
    throw err;
  }
}

/** Find -c, a script file, or an informational flag in a shell's words. */
export function shellShape(words) {
  const out = { inline: null, script: null, stdin: false, info: false };
  for (let k = 1; k < words.length; k += 1) {
    const w = words[k];
    if (isUnknown(w)) throw new Unknown('a shell option is only known when the shell runs it');
    const t = w.text;
    if (t === '--version' || t === '--help') { out.info = true; return out; }
    if (t === '-' || t === '--') { out.stdin = true; return out; }
    if (t === '-o' || t === '+o' || t === '-O' || t === '+O' || t === '--rcfile' || t === '--init-file') { k += 1; continue; }
    if (/^[-+][A-Za-z]+$/.test(t)) {
      if (t.startsWith('-') && t.includes('c')) { out.inline = k + 1; return out; }
      if (t.startsWith('-') && t.includes('s')) { out.stdin = true; return out; }
      continue;
    }
    if (t.startsWith('--')) continue;
    out.script = k;
    return out;
  }
  out.stdin = true;
  return out;
}

// What a piped command prints, when it is a plain `echo` of literal words; else null.
function literalOutput(cmd) {
  const w = cmd.words;
  if (!w.length || isUnknown(w[0]) || path.basename(w[0].text) !== 'echo' || cmd.stdin) return null;
  const args = w.slice(1);
  if (args.some((a) => isUnknown(a))) return null;
  let k = 0;
  while (k < args.length && args[k].text === '-n') k += 1;
  if (k < args.length && /^-[neE]+$/.test(args[k].text)) return null; // escapes we don't process
  return args.slice(k).map((a) => a.text).join(' ');
}

function firstNonOption(words, from) {
  for (let k = from; k < words.length; k += 1) if (!words[k].text.startsWith('-')) return k;
  return -1;
}

function isSensitive(name, st) {
  if (['git', 'gh', 'rm', 'curl', 'wget', 'kubectl', 'terraform', 'tofu', 'helm', 'aws', 'gcloud', 'gsutil', 'az',
    'docker', 'pulumi', 'doctl', 'dropdb', 'dropuser', 'redis-cli', 'eval', 'sh', 'bash', 'zsh'].includes(name)) return true;
  if (SQL_CLIS.has(name) || MONGO_CLIS.has(name) || MAIL_CLIS.has(name)) return true;
  return st.settings.deployCommands.some((p) => path.basename(p[0]) === name);
}

function changeDir(name, words, c, st) {
  if (c.sep === '|' || c.sep === '&') return; // runs in a subshell; the folder does not change
  if (name === 'popd') { st.cwdKnown = false; return; }
  const args = words.slice(1).filter((w) => !(w.text.startsWith('-') && w.text !== '-' && !isUnknown(w)));
  if (args.length === 0) {
    st.cwd = st.homedir || st.cwd;
    st.cwdKnown = Boolean(st.homedir);
    return;
  }
  const a = args[0];
  if (isUnknown(a) || a.text === '-') { st.cwdKnown = false; return; }
  st.cwd = expandPath(st, st.cwd, a.text);
}

function needCwd(st, what) {
  if (!st.cwdKnown) throw new Unknown(`the folder "${what}" runs in is only known when the shell runs it`);
  return st.cwd;
}

// ---- Deploy commands (from project settings) ----

// A prefix whose first word has a "/" is a script path: it matches the same file however
// it is reached (./x, x via sh or source, an absolute path, after cd), compared as a path
// relative to the checkout it is in. Otherwise the first word matches by basename.
function checkDeploy(words, st) {
  if (st.settings.deployCommands.length === 0) return;
  const candidates = [{ words, scriptArg: false }];
  const name = isUnknown(words[0]) ? '' : path.basename(words[0].text);
  if (SHELLS.has(name)) {
    const shape = shellShape(words);
    if (shape.script !== null) candidates.push({ words: words.slice(shape.script), scriptArg: true });
  } else if ((name === 'source' || name === '.') && words[1]) {
    candidates.push({ words: words.slice(1), scriptArg: true });
  }
  for (const prefix of st.settings.deployCommands) {
    for (const cand of candidates) {
      if (matchesPrefix(cand, prefix, st)) {
        st.asks.push(`runs the deploy command "${prefix.join(' ')}"`);
        break;
      }
    }
  }
}

function matchesPrefix(cand, prefix, st) {
  const ws = cand.words;
  if (ws.length < prefix.length) return false;
  const what = `could be the deploy command "${prefix.join(' ')}": part of it is only known at run time`;
  const first = ws[0];
  if (isUnknown(first)) throw new Unknown(what);
  if (prefix[0].includes('/')) {
    const isPath = first.text.includes('/') || cand.scriptArg;
    if (!isPath) return false;
    if (path.basename(first.text) !== path.basename(prefix[0])) return false;
    if (!st.cwdKnown && !path.isAbsolute(first.text)) throw new Unknown(what);
    const abs = expandPath(st, st.cwd, first.text);
    if (path.isAbsolute(prefix[0])) { if (abs !== path.normalize(prefix[0])) return false; }
    else if (repoRelative(st, abs) !== path.normalize(prefix[0])) return false;
  } else if (cand.scriptArg || path.basename(first.text) !== prefix[0]) {
    return false;
  }
  for (let k = 1; k < prefix.length; k += 1) {
    if (isUnknown(ws[k])) throw new Unknown(what);
    if (ws[k].text !== prefix[k]) return false;
  }
  return true;
}

// The path of a file relative to the checkout it is in: the session's checkout or the
// project's main checkout (the longest that contains it). Null when it is in neither.
function repoRelative(st, abs) {
  if (!st.roots) {
    const roots = [];
    const top = st.deps.git(st.sessionCwd, ['rev-parse', '--show-toplevel']);
    if (top.code === 0 && top.stdout.trim()) roots.push(top.stdout.trim());
    if (st.settings.root) roots.push(st.settings.root);
    st.roots = roots.sort((a, b) => b.length - a.length);
  }
  for (const r of st.roots) {
    if (abs.startsWith(r + path.sep)) return path.relative(r, abs);
  }
  return null;
}

// ---- Option parsing for git and gh ----

/**
 * Split words into options and positionals.
 * spec: { valued: [...], bool: [...], lenient }  Options in `valued` take a value
 * (`--opt=v`, `--opt v`, `-ov`, `-o v`). An option word only known at run time could be
 * any option, so it throws Unknown unless spec.lenient.
 */
function parseOpts(words, what, spec) {
  const valued = new Set(spec.valued || []);
  const bool = new Set(spec.bool || []);
  const opts = [];
  const pos = [];
  const rest = [];
  for (let k = 0; k < words.length; k += 1) {
    const w = words[k];
    if (!isUnknown(w) && w.text === '--') { rest.push(...words.slice(k + 1)); break; }
    if (isUnknown(w)) {
      const m = /^(--[A-Za-z0-9-]+)=/.exec(w.text);
      if (m && valued.has(m[1])) { opts.push({ name: m[1], value: { text: '', unknown: true } }); continue; }
      if (spec.lenient || (w.text !== '' && !w.text.startsWith('-') && !w.unknown)) { pos.push(w); continue; }
      throw new Unknown(`"${what}" has an argument only known when the shell runs it, so it could be any option`);
    }
    const t = w.text;
    if (t.startsWith('--') && t.length > 2) {
      const eq = t.indexOf('=');
      const nm = eq === -1 ? t : t.slice(0, eq);
      if (valued.has(nm)) {
        if (eq !== -1) opts.push({ name: nm, value: { text: t.slice(eq + 1), unknown: false } });
        else { opts.push({ name: nm, value: words[k + 1] || { text: '', unknown: true } }); k += 1; }
        continue;
      }
      const negated = nm.startsWith('--no-') ? `--${nm.slice(5)}` : null;
      if (bool.has(nm) || (negated && (bool.has(negated) || valued.has(negated))) || spec.lenient) {
        opts.push({ name: nm, value: eq === -1 ? null : { text: t.slice(eq + 1), unknown: false } });
        continue;
      }
      throw new Unknown(`"${what}" has the option "${nm}", which this hook does not know`);
    }
    if (t.startsWith('-') && t.length > 1 && !/^-[0-9]+$/.test(t)) {
      for (let j = 1; j < t.length; j += 1) {
        const o = `-${t[j]}`;
        if (valued.has(o)) {
          const v = t.slice(j + 1);
          if (v) opts.push({ name: o, value: { text: v, unknown: false } });
          else { opts.push({ name: o, value: words[k + 1] || { text: '', unknown: true } }); k += 1; }
          break;
        }
        if (bool.has(o) || spec.lenient) { opts.push({ name: o, value: null }); continue; }
        throw new Unknown(`"${what}" has the option "${o}", which this hook does not know`);
      }
      continue;
    }
    pos.push(w);
  }
  return { opts, pos, rest, has: (...names) => opts.some((o) => names.includes(o.name)), get: (...names) => opts.filter((o) => names.includes(o.name)) };
}

/**
 * Options applied in order: the last of `on` or `off` wins, as git does.
 * Returns true, false, or null when none appears.
 */
function lastFlag(p, on, off) {
  let state = null;
  for (const o of p.opts) {
    if (on.includes(o.name)) state = true;
    else if (off.includes(o.name)) state = false;
  }
  return state;
}

/** Like val, for a word that names a repository or remote (repo limits must see it). */
function repoVal(st, w, what) {
  if (!w || isUnknown(w)) {
    const reason = `${what} is only known when the shell runs it, so its repository can't be checked; use a literal repository`;
    st.targets.push({ kind: 'unchecked', reason });
    throw new Unknown(reason);
  }
  return w.text;
}

function val(w, what) {
  if (!w || isUnknown(w)) throw new Unknown(`${what} is only known when the shell runs it`);
  return w.text;
}

// ---- git ----

// git subcommands that talk to a remote; their target must be proven.
const GIT_NETWORK = new Set(['push', 'fetch', 'pull', 'clone', 'ls-remote', 'submodule', 'request-pull']);

function gitCommand(words, st, holder = { network: true }) {
  let dir = needCwd(st, 'git');
  let k = 1;
  for (; k < words.length; k += 1) {
    const w = words[k];
    const t = val(w, 'a git option');
    if (t === '-C') { dir = expandPath(st, dir, val(words[k + 1], 'the folder after "git -C"')); k += 1; continue; }
    if (t === '-c' || t.startsWith('--config-env')) {
      let kv = t.startsWith('--config-env=') ? t.slice('--config-env='.length) : null;
      if (kv === null) { kv = val(words[k + 1], `the value after "git ${t}"`); k += 1; }
      // Settings that change where a push goes, which branch it updates, or what a
      // command name means are read from the repo by this hook, so an override asks.
      if (/^(push|remote|branch|url|pull|alias|include|includeif|core\.sshcommand)\b/i.test(kv)) {
        throw new Unknown(`"git ${t} ${kv}" overrides a setting this hook reads from the repository`);
      }
      continue;
    }
    if (/^--(git-dir|work-tree|namespace|bare|exec-path|super-prefix|list-cmds)/.test(t)) {
      throw new Unknown(`"git ${t}" points git somewhere this hook does not follow`);
    }
    if (GIT_GLOBAL_FLAGS.has(t)) continue;
    if (['--version', '--help', '-v', '-h', '--html-path', '--man-path', '--info-path'].includes(t)) return;
    if (t.startsWith('-')) throw new Unknown(`"git ${t}" is a git option this hook does not know`);
    break;
  }
  if (k >= words.length) return;
  const sub = val(words[k], 'the git subcommand');
  const args = words.slice(k + 1);
  holder.network = GIT_NETWORK.has(sub) || !(GIT_ALLOWED.has(sub) || GIT_HANDLED.has(sub)) ||
    (sub === 'remote' && args.length > 0) || (sub === 'archive' && args.some((w) => isUnknown(w) || w.text.startsWith('--remote')));
  const g = { dir, st, sub };

  // Any argument that is a hosted repo URL is a repo-limits target.
  for (const w of args) {
    if (!isUnknown(w) && looksLikeUrl(w.text)) st.targets.push({ kind: 'url', text: w.text, dir, source: `git ${sub}` });
  }

  switch (sub) {
    case 'push': return gitPush(args, g);
    case 'branch': return gitBranch(args, g);
    case 'tag': return gitTag(args, g);
    case 'reset': return gitReset(args, g);
    case 'rebase': return gitRebase(args, g);
    case 'commit': return gitCommit(args, g);
    case 'merge': return gitMerge(args, g);
    case 'pull': return gitPull(args, g);
    case 'checkout':
    case 'switch': return gitCheckout(args, g);
    case 'fetch': return gitFetch(args, g);
    case 'ls-remote': return gitLsRemote(args, g);
    case 'clone': return gitClone(args, g);
    case 'remote': return gitRemote(args, g);
    case 'reflog': return gitReflog(args, g);
    case 'symbolic-ref': return gitSymbolicRef(args, g);
    case 'update-ref':
    case 'filter-branch':
    case 'filter-repo':
    case 'replace':
      st.asks.push(`"git ${sub}" rewrites refs or history directly`);
      return;
    default:
      if (GIT_ALLOWED.has(sub)) return;
      throw new Indirect(`"git ${sub}" is not a git command this hook knows (it may be an alias that reaches a remote)`);
  }
}

function stripHeads(ref) {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

const PUSH_SPEC = {
  valued: ['-o', '--push-option', '--repo', '--receive-pack', '--exec'],
  bool: ['-f', '--force', '-d', '--delete', '-n', '--dry-run', '--no-force', '--no-delete', '-u', '--set-upstream', '-q', '--quiet', '-v',
    '--verbose', '--progress', '--force-with-lease', '--force-if-includes', '--verify', '--atomic', '--porcelain',
    '--thin', '-4', '-6', '--ipv4', '--ipv6', '--signed', '--recurse-submodules', '--all', '--branches',
    '--mirror', '--tags', '--follow-tags', '--prune'],
};

function gitPush(args, g) {
  const { st, dir } = g;
  // The first positional names the remote. Find it before the strict parse, so a remote
  // that is only known at run time is reported to repo limits (which blocks).
  const loose = parseOpts(args, 'git push', { ...PUSH_SPEC, lenient: true });
  const looseRepo = loose.get('--repo')[0];
  const looseRemote = looseRepo ? looseRepo.value : [...loose.pos, ...loose.rest][0];
  if (looseRemote) repoVal(st, looseRemote, 'the remote of "git push"');
  const p = parseOpts(args, 'git push', PUSH_SPEC);
  // Options apply in order (a later --no-X cancels X). --dry-run is not trusted to make a
  // push harmless: the push is checked as if it ran.
  const forced = Boolean(lastFlag(p, ['-f', '--force'], ['--no-force']) ||
    lastFlag(p, ['--force-with-lease'], ['--no-force-with-lease']) ||
    lastFlag(p, ['--force-if-includes'], ['--no-force-if-includes']));
  const del = Boolean(lastFlag(p, ['-d', '--delete'], ['--no-delete']));
  const repoOpt = p.get('--repo')[0];
  const positional = [...p.pos, ...p.rest];
  let remoteWord = repoOpt ? repoOpt.value : positional[0];
  const refspecs = repoOpt ? positional : positional.slice(1);

  // Repo limits: the remote this push goes to.
  if (remoteWord) st.targets.push({ kind: 'remote', text: repoVal(st, remoteWord, 'the remote of "git push"'), dir, push: true, source: 'git push' });
  else st.targets.push({ kind: 'default-remote', dir, push: true, source: 'git push' });

  const many = ['--all', '--branches', '--mirror', '--tags', '--follow-tags', '--prune']
    .find((o) => lastFlag(p, [o], [`--no-${o.slice(2)}`]));
  if (many) {
    st.asks.push(`"git push ${many}" pushes or deletes many branches or tags at once`);
    return;
  }

  if (refspecs.length === 0) {
    if (del) return; // git refuses a delete with no ref
    const cur = branchAt(st, dir);
    if (!cur) { st.asks.push('"git push" with no branch checked out (detached HEAD)'); return; }
    const mode = gitConfig(st, dir, 'push.default');
    if (mode === 'matching') { st.asks.push('"git push" with push.default=matching pushes every matching branch'); return; }
    let dst = cur;
    if (mode === 'upstream' || mode === 'tracking') {
      const merge = gitConfig(st, dir, `branch.${cur}.merge`);
      if (merge) dst = stripHeads(merge);
    }
    pushTo(st, dst, forced, false);
    return;
  }

  for (const w of refspecs) {
    let spec = val(w, 'a refspec of "git push"');
    if (del) { deleteRemote(st, spec); continue; }
    let plus = false;
    if (spec.startsWith('+')) { plus = true; spec = spec.slice(1); }
    if (spec.includes('*')) { st.asks.push(`"git push ${spec}" pushes a pattern of refs`); continue; }
    const colon = spec.indexOf(':');
    let src = colon === -1 ? spec : spec.slice(0, colon);
    let dst = colon === -1 ? null : spec.slice(colon + 1);
    if (dst !== null && src === '') { deleteRemote(st, dst); continue; }
    if (src === 'HEAD' || src === '@') {
      if (dst === null) {
        const cur = branchAt(st, dir);
        if (!cur) { st.asks.push('"git push HEAD" with no branch checked out (detached HEAD)'); continue; }
        dst = cur;
      }
    }
    if (dst === null) {
      if (src.startsWith('refs/') && !src.startsWith('refs/heads/')) {
        st.asks.push(`"git push ${spec}" pushes a tag or other ref, not a branch`);
        continue;
      }
      dst = stripHeads(src);
    }
    if (dst.startsWith('refs/') && !dst.startsWith('refs/heads/')) {
      st.asks.push(`"git push ${spec}" pushes to a tag or other ref, not a branch`);
      continue;
    }
    pushTo(st, stripHeads(dst), forced || plus, plus);
  }
}

function pushTo(st, dst, forced, plus) {
  const k = kindOf(st, dst);
  if (k === 'own') return;
  if (k === 'integration' && !forced) return;
  if (k === 'production') { st.asks.push(`pushes to ${describe(st, dst)}`); return; }
  if (k === 'integration') { st.asks.push(`force-pushes${plus ? ' (+refspec)' : ''} ${describe(st, dst)}`); return; }
  st.asks.push(`${forced ? 'force-pushes' : 'pushes'} to ${describe(st, dst)}`);
}

function deleteRemote(st, ref) {
  if (ref.startsWith('refs/') && !ref.startsWith('refs/heads/')) {
    st.asks.push(`deletes the remote tag or ref "${ref}"`);
    return;
  }
  const b = stripHeads(ref);
  if (kindOf(st, b) === 'own') return;
  st.asks.push(`deletes the remote branch ${describe(st, b)}`);
}

function gitBranch(args, g) {
  const { st } = g;
  const p = parseOpts(args, 'git branch', {
    valued: ['-u', '--set-upstream-to', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format', '--color', '--abbrev', '-t', '--track'],
    bool: ['-d', '-D', '--delete', '-f', '--force', '-m', '-M', '--move', '-c', '-C', '--copy', '-r', '--remotes', '-a', '--all',
      '-l', '--list', '-v', '-vv', '--verbose', '-q', '--quiet', '--show-current', '--unset-upstream', '--edit-description',
      '-i', '--ignore-case', '--omit-empty', '--column', '--create-reflog', '--recurse-submodules'],
  });
  const del = p.has('-d', '-D', '--delete');
  const force = p.has('-D') || Boolean(lastFlag(p, ['-f', '--force'], ['--no-force']));
  const names = [...p.pos, ...p.rest];
  if (del) {
    for (const w of names) {
      let b = val(w, 'a branch name of "git branch -d"');
      if (p.has('-r', '--remotes')) b = b.includes('/') ? b.slice(b.indexOf('/') + 1) : b;
      if (force) { st.asks.push(`force-deletes the branch "${b}" (it may not be merged)`); continue; }
      if (kindOf(st, b) !== 'own') st.asks.push(`deletes the branch ${describe(st, b)}`);
    }
    return;
  }
  if (p.has('-m', '-M', '--move', '-c', '-C', '--copy')) {
    st.asks.push('"git branch -m/-c" renames or copies a branch');
    return;
  }
  if (force && names.length) {
    const b = val(names[0], 'the branch of "git branch -f"');
    if (kindOf(st, b) !== 'own') st.asks.push(`"git branch -f" moves ${describe(st, b)}`);
  }
}

function gitTag(args, g) {
  const { st } = g;
  const p = parseOpts(args, 'git tag', {
    valued: ['-m', '--message', '-F', '--file', '-u', '--local-user', '--contains', '--no-contains', '--merged',
      '--no-merged', '--points-at', '--sort', '--format', '--color', '--cleanup', '-n'],
    bool: ['-l', '--list', '-v', '--verify', '-d', '--delete', '-a', '--annotate', '-s', '--sign', '-f', '--force',
      '-i', '--ignore-case', '--column', '--create-reflog', '-e', '--edit', '--omit-empty'],
    lenient: false,
  });
  if (p.has('-l', '--list', '-v', '--verify')) return;
  const creates = p.has('-d', '--delete', '-a', '--annotate', '-s', '--sign', '-f', '--force', '-m', '--message', '-F', '--file', '-u', '--local-user', '-e', '--edit');
  if (!creates && p.pos.length === 0 && p.rest.length === 0) return; // lists tags
  st.asks.push('"git tag" creates, moves or deletes a tag');
}

function rewrites(st, branch, how) {
  if (!branch) return; // detached HEAD: no branch moves
  if (kindOf(st, branch) === 'own') return;
  st.asks.push(`${how} ${describe(st, branch)}`);
}

function gitReset(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git reset', {
    valued: ['--pathspec-from-file'],
    bool: ['--hard', '--soft', '--mixed', '--merge', '--keep', '-p', '--patch', '-q', '--quiet', '-N', '--intent-to-add',
      '--recurse-submodules', '--pathspec-file-nul', '--refresh'],
  });
  if (p.has('-p', '--patch')) return;
  const first = p.pos[0];
  if (!first) return; // resets the index or work tree only; the branch does not move
  const t = val(first, 'the commit of "git reset"');
  if (t === 'HEAD' || t === '@') return;
  rewrites(st, branchAt(st, dir), '"git reset" moves');
}

function gitRebase(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git rebase', {
    valued: ['--onto', '-s', '--strategy', '-X', '--strategy-option', '-x', '--exec', '--empty', '--whitespace', '-C', '--rebase-merges', '-S', '--gpg-sign'],
    bool: ['--continue', '--abort', '--skip', '--quit', '--edit-todo', '--show-current-patch', '-i', '--interactive',
      '--root', '--autosquash', '--autostash', '-q', '--quiet', '-v', '--verbose', '-f', '--force-rebase', '--keep-base',
      '-r', '--committer-date-is-author-date', '--ignore-date', '--reset-author-date', '--signoff', '--update-refs',
      '-m', '--merge', '--apply', '--stat', '-n', '--fork-point', '--reschedule-failed-exec', '--keep-empty', '--ignore-whitespace',
      '--allow-empty-message', '--trailer', '--no-verify', '--verify', '--no-ff'],
  });
  if (p.has('--continue', '--abort', '--skip', '--quit', '--edit-todo', '--show-current-patch')) return;
  if (p.has('-x', '--exec')) { st.asks.push('"git rebase --exec" runs commands this hook does not check'); return; }
  if (lastFlag(p, ['--update-refs'], ['--no-update-refs'])) { st.asks.push('"git rebase --update-refs" also moves other branches'); return; }
  const branchWord = p.has('--root') ? p.pos[0] : p.pos[1];
  const branch = branchWord ? val(branchWord, 'the branch of "git rebase"') : branchAt(st, dir);
  rewrites(st, branch, '"git rebase" rewrites');
}

function gitCommit(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git commit', {
    valued: ['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '--fixup', '--squash',
      '--author', '--date', '-t', '--template', '--cleanup', '-S', '--gpg-sign', '--trailer', '--pathspec-from-file', '-u', '--untracked-files'],
    bool: ['-a', '--all', '-p', '--patch', '--amend', '-s', '--signoff', '-n', '--no-verify', '--verify', '-q', '--quiet',
      '-v', '--verbose', '--allow-empty', '--allow-empty-message', '-e', '--edit', '--no-edit', '-o', '--only', '-i',
      '--include', '--dry-run', '--short', '--branch', '--porcelain', '--long', '-z', '--null', '--reset-author',
      '--status', '--pathspec-file-nul', '--interactive'],
  });
  if (lastFlag(p, ['--amend'], ['--no-amend'])) rewrites(st, branchAt(st, dir), '"git commit --amend" rewrites');
}

function gitMerge(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git merge', {
    valued: ['-m', '-F', '--file', '-s', '--strategy', '-X', '--strategy-option', '--into-name', '-S', '--gpg-sign', '--cleanup'],
    bool: ['--abort', '--continue', '--quit', '--ff', '--ff-only', '--squash', '--commit', '-e', '--edit', '--no-edit',
      '-q', '--quiet', '-v', '--verbose', '--stat', '-n', '--log', '--signoff', '--allow-unrelated-histories',
      '--autostash', '--verify', '--progress', '--rerere-autoupdate', '--overwrite-ignore', '--summary'],
    lenient: false,
  });
  if (p.has('--abort', '--continue', '--quit')) return;
  const cur = branchAt(st, dir);
  if (cur && kindOf(st, cur) === 'production') st.asks.push(`"git merge" merges into ${describe(st, cur)}`);
}

function gitPull(args, g) {
  const { st, dir } = g;
  const loose = args.find((w) => isUnknown(w) || !w.text.startsWith('-'));
  if (loose && isUnknown(loose)) repoVal(st, loose, 'the remote of "git pull"');
  const p = parseOpts(args, 'git pull', {
    valued: ['-s', '--strategy', '-X', '--strategy-option', '--depth', '--deepen', '--shallow-since', '--shallow-exclude',
      '-j', '--jobs', '--upload-pack', '-o', '--server-option', '--negotiation-tip', '--cleanup', '-S', '--gpg-sign'],
    // --rebase and --recurse-submodules take a value only as --opt=value.
    bool: ['--rebase', '--recurse-submodules', '-r', '--ff', '--ff-only', '--squash', '--commit', '-e', '--edit', '--no-edit', '-q', '--quiet', '-v', '--verbose',
      '--stat', '-n', '--log', '--signoff', '--autostash', '--verify', '--progress', '--all', '-a', '--append', '-f', '--force',
      '-k', '--keep', '-p', '--prune', '-t', '--tags', '--unshallow', '--update-shallow', '-4', '-6', '--ipv4', '--ipv6',
      '--allow-unrelated-histories', '--set-upstream', '--dry-run'],
    lenient: false,
  });
  const remote = p.pos[0];
  if (p.has('--all', '-a')) st.targets.push({ kind: 'all-remotes', dir, source: 'git pull --all' });
  else if (remote) st.targets.push({ kind: 'remote', text: repoVal(st, remote, 'the remote of "git pull"'), dir, push: false, source: 'git pull' });
  else st.targets.push({ kind: 'default-remote', dir, push: false, source: 'git pull' });

  const cur = branchAt(st, dir);
  if (!cur) return;
  let rebase = null;
  for (const o of p.opts) {
    if (o.name === '-r') rebase = true;
    if (o.name === '--rebase') rebase = o.value && !o.value.unknown ? o.value.text !== 'false' : true;
    if (o.name === '--no-rebase') rebase = false;
  }
  if (rebase === null) {
    const c = gitConfig(st, dir, `branch.${cur}.rebase`) ?? gitConfig(st, dir, 'pull.rebase');
    rebase = c !== null && c !== 'false';
  }
  if (rebase) { rewrites(st, cur, '"git pull --rebase" rewrites'); return; }
  // --ff, --no-ff and --ff-only are one setting in git: the last one wins; --no-ff-only
  // drops back to the configured default.
  let ffOnly = null;
  for (const o of p.opts) {
    if (o.name === '--ff-only') ffOnly = true;
    else if (o.name === '--ff' || o.name === '--no-ff') ffOnly = false;
    else if (o.name === '--no-ff-only') ffOnly = null;
  }
  if (ffOnly === null) ffOnly = gitConfig(st, dir, 'pull.ff') === 'only';
  if (kindOf(st, cur) === 'production' && !ffOnly) st.asks.push(`"git pull" can merge into ${describe(st, cur)}; use --ff-only`);
}

function gitCheckout(args, g) {
  const { st } = g;
  for (let k = 0; k < args.length; k += 1) {
    const w = args[k];
    if (isUnknown(w)) continue;
    const t = w.text;
    if (t === '--') break;
    let name = null;
    if (t === '-B' || t === '-C' || t === '--force-create') name = args[k + 1];
    else if (t.startsWith('--force-create=')) name = { text: t.slice('--force-create='.length), unknown: false };
    else if (/^-[BC]./.test(t)) name = { text: t.slice(2), unknown: false };
    else continue;
    const b = val(name, 'the branch of "-B"');
    if (kindOf(st, b) !== 'own') st.asks.push(`"git ${g.sub} ${t.slice(0, 2)}" resets ${describe(st, b)}`);
    return;
  }
}

function gitFetch(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git fetch', {
    valued: ['--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '--upload-pack', '-o',
      '--server-option', '--refmap', '--negotiation-tip', '--filter', '--recurse-submodules-default', '--submodule-prefix'],
    lenient: true,
  });
  if (p.has('--all')) { st.targets.push({ kind: 'all-remotes', dir, source: 'git fetch --all' }); return; }
  const pos = [...p.pos, ...p.rest];
  const remotes = p.has('--multiple') ? pos : pos.slice(0, 1);
  if (remotes.length === 0) { st.targets.push({ kind: 'default-remote', dir, push: false, source: 'git fetch' }); return; }
  for (const w of remotes) st.targets.push({ kind: 'remote', text: repoVal(st, w, 'the remote of "git fetch"'), dir, push: false, source: 'git fetch' });
}

function gitLsRemote(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git ls-remote', { valued: ['--upload-pack', '--sort', '-o', '--server-option'], lenient: true });
  if (p.has('--get-url')) return;
  if (p.pos[0]) st.targets.push({ kind: 'remote', text: repoVal(st, p.pos[0], 'the remote of "git ls-remote"'), dir, push: false, source: 'git ls-remote' });
  else st.targets.push({ kind: 'default-remote', dir, push: false, source: 'git ls-remote' });
}

function gitClone(args, g) {
  const { st, dir } = g;
  const p = parseOpts(args, 'git clone', {
    valued: ['-b', '--branch', '-o', '--origin', '--depth', '--reference', '--reference-if-able', '-c', '--config', '-u',
      '--upload-pack', '--template', '--separate-git-dir', '--filter', '-j', '--jobs', '--shallow-since', '--shallow-exclude',
      '--server-option', '--bundle-uri', '--ref-format', '--revision'],
    lenient: true,
  });
  const src = [...p.pos, ...p.rest][0];
  if (src) st.targets.push({ kind: 'remote', text: repoVal(st, src, 'the repository of "git clone"'), dir, push: false, source: 'git clone', urlOnly: true });
}

function gitRemote(args, g) {
  const { st, dir } = g;
  const sub = args[0] && !isUnknown(args[0]) ? args[0].text : null;
  if (sub === 'add' || sub === 'set-url') {
    const p = parseOpts(args.slice(1), `git remote ${sub}`, { valued: ['-t', '-m', '--mirror'], lenient: true });
    const url = sub === 'add' ? p.pos[1] : p.pos[1];
    if (url) st.targets.push({ kind: 'remote', text: repoVal(st, url, `the URL of "git remote ${sub}"`), dir, push: false, source: `git remote ${sub}`, urlOnly: true });
  } else if (sub === 'update') {
    st.targets.push({ kind: 'all-remotes', dir, source: 'git remote update' });
  }
}

function gitReflog(args, g) {
  const sub = args[0] && !isUnknown(args[0]) ? args[0].text : 'show';
  if (sub === 'expire' || sub === 'delete' || sub === 'drop') g.st.asks.push(`"git reflog ${sub}" removes the history needed to undo mistakes`);
}

function gitSymbolicRef(args, g) {
  const pos = args.filter((w) => isUnknown(w) || !w.text.startsWith('-'));
  if (pos.length >= 2 || args.some((w) => !isUnknown(w) && (w.text === '-d' || w.text === '--delete'))) {
    g.st.asks.push('"git symbolic-ref" changes where a ref points');
  }
}

// ---- gh ----

// gh command groups that touch no repository.
const GH_NO_REPO = new Set(['auth', 'config', 'alias', 'status', 'search', 'help', 'version', 'completion',
  'gist', 'ssh-key', 'gpg-key', 'org']);
// gh api endpoints that touch no repository.
const GH_API_NO_REPO = /^(user|user\/.*|rate_limit|meta|zen|octocat|emojis|gitignore\/templates.*|licenses.*)$/;

function ghCommand(words, env, st, holder = { network: true }) {
  const args = words.slice(1);
  let repo = null;
  const rest = [];
  for (let k = 0; k < args.length; k += 1) {
    const w = args[k];
    if (!isUnknown(w) && (w.text === '-R' || w.text === '--repo')) { repo = args[k + 1] || { text: '', unknown: true }; k += 1; continue; }
    if (!isUnknown(w) && w.text.startsWith('--repo=')) { repo = { text: w.text.slice(7), unknown: false }; continue; }
    if (!isUnknown(w) && /^-R./.test(w.text)) { repo = { text: w.text.slice(2), unknown: false }; continue; }
    rest.push(w);
  }
  if (!repo && env.GH_REPO) repo = env.GH_REPO;
  if (!repo && st.ghRepo) repo = st.ghRepo;
  if (rest.length === 0) return;
  const group = val(rest[0], 'the gh command');
  if (['--version', '--help', '-h', 'version', 'help'].includes(group)) { holder.network = false; return; }
  holder.network = !GH_NO_REPO.has(group);
  let sub = null;
  let after = [];
  if (group === 'api') {
    // gh api [flags] <endpoint> [flags]: the endpoint is the first positional.
    after = rest.slice(1);
    const ep = parseOpts(after, 'gh api', { valued: GH_API_VALUED, lenient: true }).pos[0];
    sub = ep ? val(ep, 'the endpoint of "gh api"') : null;
  } else {
    const subWord = rest.slice(1).find((w) => isUnknown(w) || !w.text.startsWith('-'));
    sub = subWord ? val(subWord, `the "gh ${group}" subcommand`) : null;
    after = subWord ? rest.slice(rest.indexOf(subWord) + 1) : [];
  }

  // Repo limits.
  for (const w of rest) {
    if (!isUnknown(w) && looksLikeUrl(w.text)) st.targets.push({ kind: 'url', text: w.text, dir: st.cwd, source: `gh ${group}` });
  }
  const repoText = repo ? repoVal(st, repo, 'the repository of "gh -R" or GH_REPO') : null;
  if (repoText) st.targets.push({ kind: 'gh-slug', text: repoText, source: `gh ${group} -R` });
  if (group === 'extension' || group === 'extensions' || group === 'ext') {
    // Extensions are cloned from, upgraded from and run out of repositories this hook
    // doesn't check.
    st.targets.push({ kind: 'unproven', reason: '"gh extension" installs, upgrades and runs code from repositories this hook doesn\'t check' });
  } else if (group === 'repo') ghRepoTargets(sub, after, repoText, st);
  else if (group === 'api') ghApiTargets(sub, after, repoText, st);
  else if (GH_REPO_SCOPED.has(group)) {
    if (!repoText) st.targets.push({ kind: 'gh-default', dir: needCwd(st, `gh ${group}`), source: `gh ${group}` });
  } else if (!GH_NO_REPO.has(group) && !repoText) {
    throw new Indirect(`"gh ${group}" is not a gh command whose repository this hook can work out (it may be an extension or alias)`);
  }

  // Always-stop.
  if (group === 'api') { ghApiAsk(sub, after, st); return; }
  if (group === 'pr' && (sub === 'create' || sub === 'ready')) {
    const subAt = rest.slice(1).findIndex((w) => isUnknown(w) || !w.text.startsWith('-'));
    const why = subAt !== 0 ? 'options before the subcommand are not read by this hook'
      : sub === 'create' ? ghPrCreateAsk(after, st) : ghPrReadyAsk(after, st);
    if (why) st.asks.push(`"gh pr ${sub}": ${why}`);
    return;
  }
  if (GH_READ_GROUPS.has(group)) return;
  if (Object.hasOwn(GH_READ, group)) {
    if (sub === null || GH_READ[group].includes(sub) || sub === 'help') return;
    const why = group === 'release' ? 'releases are always-stop actions'
      : group === 'pr' && sub === 'merge' ? 'it merges a pull request, maybe into the production branch'
      : ['pr', 'issue', 'gist'].includes(group) ? 'it sends or changes something other people see'
        : 'it changes the repository, its CI or its settings';
    st.asks.push(`"gh ${group} ${sub}": ${why}`);
    return;
  }
  st.asks.push(`"gh ${group}" is not a gh command this hook knows (it may be an extension or alias)`);
}

// gh pr create: the options a ticket PR needs. Any other option asks (reviewers and
// assignees notify people; --web needs a browser; the rest this hook does not model).
const GH_PR_CREATE_VALUED = ['-t', '--title', '-b', '--body', '-F', '--body-file', '-B', '--base', '-H', '--head', '-l', '--label', '-T', '--template'];
const GH_PR_CREATE_BOOL = ['-d', '--draft', '-f', '--fill', '--fill-first', '--fill-verbose', '--no-maintainer-edit', '--dry-run'];

/** A pull request number as gh pr ready takes it. */
const PR_NUMBER_RE = /^[1-9][0-9]{0,9}$/;

/** Parse gh pr options; an option this hook does not model becomes an ask reason. */
function prOpts(after, what, spec) {
  try {
    return { p: parseOpts(after, what, spec) };
  } catch (err) {
    if (err instanceof Unknown) return { why: err.reason };
    throw err;
  }
}

/**
 * Ask reason for "gh pr create", or null when it opens a PR from the session's own
 * ticket branch into the integration branch, named with --base (decision 2026-11-24,
 * "Field run 1 debrief": headless workers open their own PRs, drafts included).
 */
function ghPrCreateAsk(after, st) {
  const { p, why } = prOpts(after, 'gh pr create', { valued: GH_PR_CREATE_VALUED, bool: GH_PR_CREATE_BOOL });
  if (why) return why;
  if (p.pos.length || p.rest.length) return 'it has arguments "gh pr create" does not take';
  const own = ownBranch(st);
  if (!own) return 'the session is not on its own ticket branch, so this is not a worker\'s ticket PR';
  const base = p.get('-B', '--base').pop();
  if (!base) return `it names no "--base", so gh would pick the repository's default branch; name the integration branch "${st.settings.integration}"`;
  const baseText = stripHeads(val(base.value, 'the base of "gh pr create"'));
  if (baseText === st.settings.production) return `it opens a PR into the production branch "${baseText}"`;
  if (baseText !== st.settings.integration) return `its base "${baseText}" is not the integration branch "${st.settings.integration}"`;
  const head = p.get('-H', '--head').pop();
  if (head) {
    const headText = val(head.value, 'the head of "gh pr create"');
    return headText === own ? null : `its head "${headText}" is not your own ticket branch "${own}"`;
  }
  const here = branchAt(st, needCwd(st, 'gh pr create'));
  return here === own ? null : `it runs in a folder whose branch is not your own ticket branch "${own}"`;
}

/**
 * Ask reason for "gh pr ready", or null when it marks the session's own ticket PR ready:
 * no argument (the PR of the folder's branch), the own branch by name, or the PR number
 * the job record names for the own branch. A batch PR is a draft until then.
 */
function ghPrReadyAsk(after, st) {
  const { p, why } = prOpts(after, 'gh pr ready', { valued: [], bool: [] });
  if (why) return why;
  const args = [...p.pos, ...p.rest];
  if (args.length > 1) return 'it names more than one pull request';
  const own = ownBranch(st);
  if (!own) return 'the session is not on its own ticket branch, so this is not a worker\'s ticket PR';
  if (args.length === 0) {
    const here = branchAt(st, needCwd(st, 'gh pr ready'));
    return here === own ? null : `it runs in a folder whose branch is not your own ticket branch "${own}"`;
  }
  const arg = val(args[0], 'the pull request of "gh pr ready"');
  if (arg === own) return null;
  if (PR_NUMBER_RE.test(arg)) {
    const job = jobOf(st);
    const pr = job.state === 'ok' ? job.job.pr : null;
    if (job.state === 'ok' && job.job.branch === own && pr !== null && pr !== undefined && String(pr) === arg) return null;
    return `PR #${arg} is not the PR your job record names; on your own branch use "gh pr ready" with no number`;
  }
  return `"${arg}" is not your own ticket branch "${own}"`;
}

function ghRepoTargets(sub, after, repoText, st) {
  if (repoText) return;
  const pos = after.filter((w) => isUnknown(w) || !w.text.startsWith('-'));
  if (sub === 'list') {
    if (pos[0]) st.targets.push({ kind: 'owner', owner: repoVal(st, pos[0], 'the owner of "gh repo list"'), source: 'gh repo list' });
    return;
  }
  if (pos[0]) {
    const t = repoVal(st, pos[0], `the repository of "gh repo ${sub}"`);
    if (looksLikeUrl(t)) return; // already a url target
    st.targets.push({ kind: 'gh-slug', text: t, source: `gh repo ${sub}` });
  } else if (sub !== 'create') {
    st.targets.push({ kind: 'gh-default', dir: needCwd(st, 'gh repo'), source: `gh repo ${sub}` });
  }
}

const GH_API_VALUED = ['-X', '--method', '-f', '-F', '--field', '--raw-field', '-H', '--header', '--input', '-q', '--jq',
  '-t', '--template', '--hostname', '--cache', '-p', '--preview'];

function ghApiTargets(endpointText, after, repoText, st) {
  if (endpointText === null) return;
  const segs = normalizeSegments(endpointText.replace(/[?#].*$/, ''));
  if (segs === null) {
    st.targets.push({ kind: 'unproven', reason: `"gh api ${endpointText}" has a path that climbs above its root` });
    return;
  }
  // Keep {owner}/{repo} placeholders as typed (normalizing lowercases them harmlessly).
  const e = segs.join('/');
  let m = /^repos\/([^/]+)\/([^/?#]+)/.exec(e);
  if (m) {
    if (/^(\{owner\}|:owner)$/.test(m[1])) {
      if (!repoText) st.targets.push({ kind: 'gh-default', dir: needCwd(st, 'gh api'), source: 'gh api' });
    } else st.targets.push({ kind: 'slug', owner: m[1], repo: m[2], source: 'gh api' });
    return;
  }
  m = /^(?:orgs|users)\/([^/?#]+)/.exec(e);
  if (m && !/^\{/.test(m[1])) { st.targets.push({ kind: 'owner', owner: m[1], source: 'gh api' }); return; }
  // Any other endpoint (graphql included) can reach any repository: its target can't be
  // proven. Only repo limits acts on this (it blocks); always-stop judges the method.
  if (!GH_API_NO_REPO.test(e.replace(/[?#].*$/, ''))) {
    st.targets.push({
      kind: 'unproven',
      reason: `"gh api ${endpointText}" can reach any repository, so its target can't be proven; use a repos/OWNER/REPO, orgs/OWNER or users/OWNER endpoint`,
    });
  }
}

function ghApiAsk(endpointText, after, st) {
  if (endpointText === null) return;
  const p = parseOpts(after, 'gh api', { valued: GH_API_VALUED, lenient: true });
  const methodOpt = p.get('-X', '--method').pop();
  const fields = p.get('-f', '-F', '--field', '--raw-field', '--input');
  let method = methodOpt ? val(methodOpt.value, 'the method of "gh api"').toUpperCase() : fields.length ? 'POST' : 'GET';
  if (endpointText.replace(/^\/+/, '') === 'graphql') {
    const query = fields.find((o) => o.value && !isUnknown(o.value) && /^query=/.test(o.value.text));
    const unknownField = fields.some((o) => !o.value || isUnknown(o.value) || o.name === '--input' || /^query=@/.test(o.value.text));
    if (!query || unknownField || /\bmutation\b/.test(query.value.text)) st.asks.push('"gh api graphql" may run a mutation');
    return;
  }
  if (method === 'GET' || method === 'HEAD') return;
  st.asks.push(`"gh api" ${method} ${endpointText} changes something on the code host`);
}

// ---- Destructive data ----

function checkData(name, words, c, st, fromPipe) {
  const texts = words.slice(1);
  const known = texts.filter((w) => !isUnknown(w)).map((w) => w.text);
  const has = (...xs) => known.some((t) => xs.includes(t));
  const ask = (why) => st.asks.push(why);

  if (SQL_CLIS.has(name) || MONGO_CLIS.has(name) || name === 'redis-cli') {
    if (texts.some((w) => w.unknown)) throw new Unknown(`"${name}" has an argument only known when the shell runs it`);
    if (c.stdinUnknown) throw new Unknown(`"${name}" reads input only known when the shell runs it`);
    const all = `${known.join(' ')}\n${c.stdin}`;
    const re = MONGO_CLIS.has(name) ? MONGO_DESTRUCTIVE_RE : name === 'redis-cli' ? REDIS_DESTRUCTIVE_RE : DESTRUCTIVE_SQL_RE;
    if (re.test(all)) { ask(`"${name}" runs a destructive data command`); return; }
    const fromFile = has('-f', '--file', '-i', '--source') || c.redirects.some((r) => r.op === '<') || fromPipe;
    if (fromFile) ask(`"${name}" runs commands from a file or pipe this hook can't read`);
    return;
  }
  if (name === 'dropdb' || name === 'dropuser' || name === 'shred' || name.startsWith('mkfs')) { ask(`"${name}" deletes data`); return; }
  if (name === 'dd' && known.some((t) => /^of=\/dev\//.test(t))) { ask('"dd" writes to a device'); return; }
  if ((name === 'terraform' || name === 'tofu') && (has('destroy') || (has('apply') && has('-destroy')))) { ask(`"${name} destroy" deletes infrastructure`); return; }
  if (name === 'pulumi' && has('destroy')) { ask('"pulumi destroy" deletes infrastructure'); return; }
  if (name === 'kubectl' && has('delete', 'drain')) { ask('"kubectl delete" deletes cluster resources'); return; }
  if (name === 'helm' && has('uninstall', 'delete', 'del', 'un')) { ask('"helm uninstall" deletes a release'); return; }
  if (name === 'aws' && (has('rm', 'rb') || known.some((t) => /^(delete|terminate|remove)-/.test(t)))) { ask('"aws" deletes cloud resources or data'); return; }
  if ((name === 'gcloud' || name === 'az' || name === 'doctl') && has('delete', 'rm')) { ask(`"${name}" deletes cloud resources`); return; }
  if (name === 'gsutil' && has('rm', 'rb')) { ask('"gsutil rm" deletes cloud data'); return; }
  if (name === 'docker' && (has('prune') || (has('volume') && has('rm')))) { ask('"docker" deletes volumes or prunes data'); return; }
  if (['rails', 'rake', 'bin/rails'].includes(name) || (name === 'bundle' && has('rails', 'rake'))) {
    if (known.some((t) => /^db:(drop|reset|purge|truncate_all|schema:load)/.test(t))) { ask('a database drop or reset'); return; }
  }
  if (name === 'prisma' || (name === 'npx' && has('prisma'))) {
    if ((has('migrate') && has('reset')) || has('--force-reset')) { ask('"prisma" resets the database'); return; }
  }
  if (name === 'supabase' && has('db') && has('reset')) { ask('"supabase db reset" resets the database'); return; }
  if (name === 'rm') checkRm(words, st);
}

function checkRm(words, st) {
  let recursive = false;
  const targets = [];
  let endOpts = false;
  for (const w of words.slice(1)) {
    if (!endOpts && !w.unknown && w.text === '--') { endOpts = true; continue; }
    if (!endOpts && !w.unknown && w.text.startsWith('-') && w.text.length > 1) {
      if (w.text === '--recursive' || (/^-[A-Za-z]+$/.test(w.text) && /[rR]/.test(w.text))) recursive = true;
      continue;
    }
    targets.push(w);
  }
  if (!recursive) return;
  for (const w of targets) {
    if (w.unknown) throw new Unknown('"rm -r" has a target only known when the shell runs it');
    const t = w.text;
    const parts = t.split('/');
    if (t === '' || t.startsWith('/') || t.startsWith('~') || parts.includes('..') || t === '.' || t === '*' || t === './' || /^\.\/?\*?$/.test(t)) {
      st.asks.push(`"rm -r ${t}" deletes files outside the working folder or the whole folder`);
      return;
    }
  }
}

// ---- Messages to people ----

function checkMessages(name, words, st) {
  const known = words.slice(1).filter((w) => !isUnknown(w)).map((w) => w.text);
  if (MAIL_CLIS.has(name)) { st.asks.push(`"${name}" sends email`); return; }
  if (name === 'curl') {
    for (let k = 0; k < known.length; k += 1) {
      const t = known[k];
      if (/^(-d|--data.*|-F|--form.*|-T|--upload-file|--json)(=|$)/.test(t) || /^-[dFT]./.test(t)) {
        st.asks.push('"curl" sends data to a service (it may be a message to people)');
        return;
      }
      let method = null;
      if (t === '-X' || t === '--request') method = known[k + 1];
      else if (/^-X./.test(t)) method = t.slice(2);
      else if (t.startsWith('--request=')) method = t.slice(10);
      if (method && !/^(GET|HEAD|OPTIONS)$/i.test(method)) {
        st.asks.push(`"curl -X ${method}" sends a request that changes something (it may be a message to people)`);
        return;
      }
    }
  }
  if (name === 'wget' && known.some((t) => /^--(post-data|post-file|method|body-data|body-file)/.test(t))) {
    st.asks.push('"wget" sends data to a service (it may be a message to people)');
  }
}

// ---- Remote URLs (repo limits) ----

export function looksLikeUrl(t) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^/]/.test(t);
}

/**
 * Parse a remote: a URL, an scp-like address, or a local path.
 * Returns { local: true }, { owner, repo, host }, or null when it is none of these
 * (for example a remote name).
 */
export function parseRemote(text) {
  const t = text.trim();
  if (t === '') return null;
  if (t.startsWith('/') || t.startsWith('./') || t.startsWith('../') || t.startsWith('~') || t === '.' || t === '..' || /^file:\/\//i.test(t)) return { local: true };
  let host;
  let p;
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::[0-9]*)?(\/.*)?$/i.exec(t);
  if (url) { host = url[1]; p = url[2] || ''; } else {
    const scp = /^(?:[^@/:]+@)?([^:/]+):(.+)$/.exec(t);
    if (!scp) return null;
    host = scp[1];
    p = scp[2];
  }
  const parts = normalizeSegments(p);
  if (!parts || parts.length === 0) return { host, owner: null, repo: null };
  if (parts.length < 2) return { host, owner: parts[0], repo: null };
  return { host, owner: parts[0], repo: parts[1] };
}

/**
 * A repository path as git and the code host read it: percent-decoded, `.` and `..`
 * resolved, empty segments dropped, lowercased, and a trailing `.git` removed from the
 * second segment. Returns the segments, or null when it can't be decoded or `..` climbs
 * above the root.
 */
export function normalizeSegments(p) {
  let d;
  try {
    d = decodeURIComponent(p);
  } catch {
    return null;
  }
  const out = [];
  for (const seg of d.split(/[/\\]/)) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  const lower = out.map((x) => x.toLowerCase());
  if (lower.length >= 2) lower[1] = lower[1].replace(/\.git$/, '');
  return lower;
}

// ---- Unparsable commands (repo limits) ----

// git subcommands that never talk to a remote.
const GIT_LOCAL = new Set([...GIT_ALLOWED, 'branch', 'tag', 'reset', 'rebase', 'commit', 'merge', 'checkout', 'switch',
  'reflog', 'symbolic-ref'].filter((x) => !GIT_NETWORK.has(x) && !['remote', 'archive', 'bundle', 'ls-remote', 'clone', 'fetch'].includes(x)));
const INDIRECT_WORDS_RE = /(^|[^A-Za-z0-9_.-])(eval|xargs|parallel|sh|bash|zsh|dash|ksh|env|source|exec)(?=$|[^A-Za-z0-9_-])/;

/** Quotes, backslashes and line continuations removed: what the shell would join. */
export function normalizeRaw(text) {
  return text.replace(/\\\r?\n/g, '').replace(/['"\\]/g, '');
}

/**
 * Targets of a command the shell reader can't parse. Every git or gh in it that can
 * reach a remote must have a provable target, or the result is `unproven`:
 * - unproven when the text has a `$` or backtick, a word that runs other text (eval,
 *   xargs, a shell, env, source, exec), or something that moves git elsewhere (cd,
 *   pushd, popd, -C, --git-dir, --work-tree, GIT_*) next to a network git or gh;
 * - a git push/fetch/pull/ls-remote with a literal URL is covered by the raw-text scan;
 *   with a remote name, or none, it targets that remote (or the default one) of the
 *   repository in the session folder, read from its config;
 * - git clone needs a literal URL; any other network git (remote, submodule, an alias)
 *   is unproven;
 * - gh with -R, `gh repo <sub> OWNER/REPO` or a repos/OWNER/REPO endpoint is covered by
 *   the scan; a repo-scoped group or repos/{owner}/{repo} targets the session folder's
 *   repository; a group with no repository is fine; anything else is unproven.
 * Quotes, backslashes and line continuations are removed first, so `g"h"` and `\gh` are
 * seen. Returns { targets, unproven: reason | null }.
 */
export function unparsableTargets(text, cwd) {
  const targets = [];
  const norm = normalizeRaw(text);
  const re = /(^|[^A-Za-z0-9_.-])(git|gh)(?=$|[\s;&|(){}<>])/g;
  const network = [];
  for (const m of norm.matchAll(re)) {
    const tokens = norm.slice(m.index + m[0].length).split(/[;&|(){}<>\n]/)[0].trim().split(/\s+/).filter(Boolean);
    if (m[2] === 'gh') {
      network.push({ tool: 'gh', tokens });
      continue;
    }
    let k = 0;
    while (k < tokens.length && tokens[k].startsWith('-')) k += tokens[k] === '-C' || tokens[k] === '-c' ? 2 : 1;
    if (tokens[k] && GIT_LOCAL.has(tokens[k]) && k === 0) continue;
    network.push({ tool: 'git', tokens });
  }
  const reason = (why) => ({ targets, unproven: `this command can't be fully read and ${why}, so git or gh could run in it with a target that can't be proven` });
  // A value or command only known at run time, or a word that runs other text, could
  // be git or gh itself, so these count even when no git or gh is visible.
  if (/[$\x60]/.test(text)) return reason('it has a value or command only known at run time');
  if (INDIRECT_WORDS_RE.test(norm)) return reason('it runs other text (eval, xargs, a shell, env, source or exec)');
  if (network.length === 0) return { targets, unproven: null };
  if (/(^|[^A-Za-z0-9_.-])(cd|pushd|popd)(?=$|[\s;&|(){}<>])|\s(-C|--git-dir|--work-tree)\b|\bGIT_[A-Z_]+=/.test(norm)) {
    return reason('it changes the folder or repository git works in');
  }
  for (const { tool, tokens } of network) {
    if (tool === 'git') {
      if (tokens[0] && tokens[0].startsWith('-')) return reason(`"git ${tokens[0]}" options come before the subcommand`);
      const sub = tokens[0];
      const rest = tokens.slice(1);
      if (rest.some((t) => looksLikeUrl(t))) continue; // the raw-text scan checks it
      if (['push', 'fetch', 'pull', 'ls-remote'].includes(sub)) {
        const push = sub === 'push';
        if (rest.includes('--all') && sub !== 'push') { targets.push({ kind: 'all-remotes', dir: cwd, source: `git ${sub}` }); continue; }
        const name = rest.find((t) => !t.startsWith('-') && !t.startsWith('+') && !t.includes(':'));
        if (name && !rest.some((t) => /^--(repo|receive-pack|exec|upload-pack|push-option)$|^-o$/.test(t))) {
          targets.push({ kind: 'remote', text: name, dir: cwd, push, source: `git ${sub}` });
        } else if (!name) targets.push({ kind: 'default-remote', dir: cwd, push, source: `git ${sub}` });
        else return reason(`"git ${sub}" has options this check does not follow`);
        continue;
      }
      return reason(`"git ${sub || ''}" can reach a remote that this check can't work out`);
    }
    const group = tokens[0];
    if (!group || ['help', 'version', '--version', '--help'].includes(group)) continue;
    if (tokens.some((t) => t === '-R' || t === '--repo' || t.startsWith('--repo=') || /^-R./.test(t))) continue; // scanned
    const sub = tokens.slice(1).find((t) => !t.startsWith('-'));
    if (group === 'repo') {
      if (sub === 'list') continue; // scanned when an owner is given; else the user's own repos
      if (tokens.slice(2).some((t) => !t.startsWith('-') && t.includes('/'))) continue; // scanned
      return reason(`"gh repo ${sub || ''}" does not name OWNER/REPO`);
    }
    if (group === 'api') {
      const ep = (sub || '').replace(/^\/+/, '');
      if (/^repos\/(\{owner\}|:owner)\//.test(ep)) { targets.push({ kind: 'gh-default', dir: cwd, source: 'gh api' }); continue; }
      if (/^(repos|orgs|users)\//.test(ep) || GH_API_NO_REPO.test(ep)) continue; // scanned, or no repository
      return reason(`"gh api ${ep}" can reach any repository`);
    }
    if (GH_REPO_SCOPED.has(group)) { targets.push({ kind: 'gh-default', dir: cwd, source: `gh ${group}` }); continue; }
    if (GH_NO_REPO.has(group)) continue;
    return reason(`"gh ${group}" is not a gh command whose repository this check can work out`);
  }
  return { targets, unproven: null };
}

// ---- Raw-text scan (repo limits) ----

const CODE_HOST_RE = /(^|\.)(github|gitlab|bitbucket)\.|^git\./i;
const RAW_STOP = String.raw`\s'"\x60;|&()<>`;
const DYNAMIC_RE = /[$\x60]/;

function stripQuotes(t) {
  return t.replace(/^['"]+|['"]+$/g, '');
}

function rawTokens(segment) {
  return (segment.match(/'[^']*'|"[^"]*"|\S+/g) || []).map(stripQuotes);
}

/**
 * Repo references found anywhere in the raw command text, whether or not the shell
 * reader can parse it, so repo limits never depend on parsing. Finds:
 * - remote URLs: ssh://, git://, git+ssh:// and user@host:owner/repo addresses, and
 *   http(s) URLs on a code host (github, gitlab, bitbucket, git.*) or ending in .git;
 * - in a part of the command that runs gh: -R/--repo values, `gh repo <sub> OWNER/REPO`,
 *   repos/OWNER/REPO and orgs|users/OWNER;
 * - GH_REPO=... anywhere;
 * - when the command can't be parsed, a $ or backtick in a git command that talks to a
 *   remote.
 * A reference that contains $ or a backtick can't be checked and is reported as
 * `unchecked`.
 */
export function scanRawTargets(command, unparsable) {
  const norm = normalizeRaw(command);
  return norm === command ? scanText(command, unparsable) : [...scanText(command, unparsable), ...scanText(norm, unparsable)];
}

function scanText(command, unparsable) {
  const out = [];
  const unchecked = (what) => out.push({
    kind: 'unchecked',
    reason: `${what} is only known when the shell runs it, so its repository can't be checked; use a literal repository`,
  });
  const slug = (text, source) => {
    if (DYNAMIC_RE.test(text)) { unchecked(`the repository "${text}"`); return; }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) { out.push({ kind: 'url', text, source }); return; }
    const parts = text.split('/').filter(Boolean);
    if (parts.length === 2 || parts.length === 3) out.push({ kind: 'gh-slug', text, source });
  };

  for (const m of command.matchAll(new RegExp(String.raw`\b([a-z][a-z0-9+.-]*):\/\/([^${RAW_STOP}]+)`, 'gi'))) {
    const scheme = m[1].toLowerCase();
    const url = m[0];
    const hostPath = m[2];
    const host = hostPath.replace(/^[^@/]*@/, '').split(/[/:]/)[0];
    const slash = hostPath.indexOf('/');
    const pathPart = slash === -1 ? '' : hostPath.slice(slash);
    if (scheme === 'file') continue;
    const isGitScheme = /^(ssh|git|git\+ssh|ssh\+git)$/.test(scheme);
    const isHttp = scheme === 'http' || scheme === 'https';
    if (!isGitScheme && !(isHttp && (CODE_HOST_RE.test(host) || /\.git(?:[?#]|$)/.test(pathPart)))) continue;
    const parts = normalizeSegments(pathPart);
    if (parts === null) { out.push({ kind: 'url', text: url, source: 'a URL in the command' }); continue; }
    if (/^api\./i.test(host)) {
      // REST API hosts: repos/OWNER/REPO, orgs|users/OWNER.
      if (parts[0] === 'repos' && parts.length >= 3) slug(`${parts[1]}/${parts[2]}`, 'a URL in the command');
      else if ((parts[0] === 'orgs' || parts[0] === 'users') && parts[1]) {
        if (DYNAMIC_RE.test(parts[1])) unchecked(`the owner in "${url}"`);
        else out.push({ kind: 'owner', owner: parts[1], source: 'a URL in the command' });
      }
      continue;
    }
    if (!parts[0]) continue;
    if (DYNAMIC_RE.test(parts[0])) { unchecked(`the owner in "${url}"`); continue; }
    if (!parts[1] || DYNAMIC_RE.test(parts[1])) out.push({ kind: 'owner', owner: parts[0], source: 'a URL in the command' });
    else out.push({ kind: 'url', text: url, source: 'a URL in the command' });
  }
  for (const m of command.matchAll(new RegExp(String.raw`(?:^|[\s'"=(])([A-Za-z0-9._-]+@[A-Za-z0-9.-]+):([^${RAW_STOP}]+)`, 'g'))) {
    const parts = m[2].split('/').filter(Boolean);
    if (parts.length < 2) continue;
    if (DYNAMIC_RE.test(parts[0])) { unchecked(`the owner in "${m[1]}:${m[2]}"`); continue; }
    if (DYNAMIC_RE.test(parts[1])) out.push({ kind: 'owner', owner: parts[0], source: 'a remote address in the command' });
    else out.push({ kind: 'url', text: `${m[1]}:${m[2]}`, source: 'a remote address in the command' });
  }
  for (const m of command.matchAll(/(?:^|[\s;&|(])GH_REPO=('[^']*'|"[^"]*"|\S+)/g)) slug(stripQuotes(m[1]), 'GH_REPO');

  // Parts of the command, split at operators and brackets. Quotes are not respected
  // here, which can only make the scan see more.
  for (const seg of command.split(/[;&|(){}\n]+/)) {
    const tokens = rawTokens(seg);
    const gh = tokens.findIndex((t) => t === 'gh' || t.endsWith('/gh'));
    if (gh !== -1) {
      const rest = tokens.slice(gh + 1);
      for (let k = 0; k < rest.length; k += 1) {
        const t = rest[k];
        if (t === '-R' || t === '--repo') { slug(rest[k + 1] || '$', 'gh -R'); k += 1; continue; }
        if (t.startsWith('--repo=')) { slug(t.slice(7), 'gh --repo'); continue; }
        if (/^-R./.test(t)) { slug(t.slice(2), 'gh -R'); continue; }
        const api = /^\/?repos\/([^/]+)\/([^/?#]+)/.exec(t);
        if (api && !/^(\{owner\}|:owner)$/.test(api[1])) { slug(`${api[1]}/${api[2]}`, 'gh api'); continue; }
        const org = /^\/?(?:orgs|users)\/([^/?#]+)/.exec(t);
        if (org && !org[1].startsWith('{')) {
          if (DYNAMIC_RE.test(org[1])) unchecked(`the owner "${org[1]}"`);
          else out.push({ kind: 'owner', owner: org[1], source: 'gh api' });
        }
      }
      if (rest[0] === 'repo' && rest[1] && !rest[1].startsWith('-')) {
        const pos = rest.slice(2).find((t) => !t.startsWith('-'));
        if (pos && rest[1] === 'list') {
          if (DYNAMIC_RE.test(pos)) unchecked('the owner of "gh repo list"');
          else out.push({ kind: 'owner', owner: pos, source: 'gh repo list' });
        } else if (pos && (pos.includes('/') || DYNAMIC_RE.test(pos))) slug(pos, `gh repo ${rest[1]}`);
      }
    }
    if (unparsable) {
      const g = tokens.findIndex((t) => t === 'git' || t.endsWith('/git'));
      if (g !== -1) {
        const sub = tokens.slice(g + 1).find((t) => !t.startsWith('-'));
        if (['push', 'fetch', 'pull', 'clone', 'ls-remote', 'remote', 'submodule'].includes(sub)
          && tokens.slice(g + 1).some((t) => DYNAMIC_RE.test(t))) {
          unchecked(`an argument of "git ${sub}"`);
        }
      }
    }
  }
  return out;
}
