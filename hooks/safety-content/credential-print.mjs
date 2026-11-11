// credential-print: the accepted grammar of shell commands that print a stored credential
// (a token, a password, a credential helper's answer, a remote URL that holds one) into
// the transcript. never-read calls findCredentialPrint on every Bash command and blocks a
// match. The grammar, and what is not covered, is in hooks/safety-content/README.md
// ("Credential-printing commands").
//
// Threat model (decision 2026-11-11): this catches the ordinary forms our own agents type
// by mistake, read the way a shell reads them (quotes, redirections, prefixes, sh -c and
// eval), not a command built to evade it.

// ---- Secret environment variable names ----

// A name is secret when one of its `_`-separated parts (in any letter case) is one of
// these words, so GH_TOKEN, AWS_SECRET_ACCESS_KEY and DB_PASSWORD are secret while
// TOKENIZER_PATH and KEYBOARD_LAYOUT are not.
export const SECRET_NAME_PARTS = [
  'TOKEN', 'TOKENS', 'SECRET', 'SECRETS',
  'PASSWORD', 'PASSWORDS', 'PASSWD', 'PASS', 'PASSPHRASE',
  'CREDENTIAL', 'CREDENTIALS', 'CREDS',
  'KEY', 'KEYS', 'APIKEY', 'PAT', 'DSN',
];
const SECRET_PART_SET = new Set(SECRET_NAME_PARTS);

export function isSecretEnvName(name) {
  return name.toUpperCase().split('_').some((part) => SECRET_PART_SET.has(part));
}

// ---- URLs and git config keys that hold credentials ----

const URL_USERINFO_RE = /\b([A-Za-z][A-Za-z0-9+.-]*):\/\/([^\s/@"'<>]+)@/g;
const TOKEN_SCHEMES = new Set(['http', 'https', 'ftp', 'ftps']);

/**
 * True when the text holds a URL whose userinfo carries a credential: `user:password@`
 * with any scheme, or a lone `token@` with http(s) or ftp(s). `ssh://git@host` is a user
 * name, not a credential.
 */
export function hasCredentialUrl(text) {
  for (const m of text.matchAll(URL_USERINFO_RE)) {
    const scheme = m[1].toLowerCase();
    const userinfo = m[2];
    const colon = userinfo.indexOf(':');
    if (colon !== -1 && colon < userinfo.length - 1) return true;
    if (colon === -1 && TOKEN_SCHEMES.has(scheme)) return true;
  }
  return false;
}

/** A git config key whose value is a credential, or whose name holds one. Always blocked. */
export function isSecretConfigKey(key) {
  const k = key.toLowerCase();
  return k === 'credential' || k.startsWith('credential.') || /\.extraheader$/.test(k) || hasCredentialUrl(key);
}

/** A git config key whose value is a remote URL: blocked when the repo's URLs hold credentials. */
export function isUrlConfigKey(key) {
  const k = key.toLowerCase();
  return /^remote\..+\.(?:url|pushurl)$/.test(k) || /^url\..+\.(?:insteadof|pushinsteadof)$/.test(k);
}

// Sample keys a --get-regexp pattern is tried against.
const SECRET_CONFIG_SAMPLES = [
  'credential.helper',
  'credential.username',
  'credential.https://example.org.helper',
  'credential.https://example.org.username',
  'http.extraheader',
  'http.https://example.org/.extraheader',
];
const URL_CONFIG_SAMPLES = [
  'remote.origin.url',
  'remote.origin.pushurl',
  'url.https://example.org/.insteadof',
  'url.https://example.org/.pushinsteadof',
];

// ---- Reading a command the way a shell does ----

const BLANK = new Set([' ', '\t', '\r']);
const SEPARATORS = new Set([';', '&', '|', '\n', '(', ')']);
const REDIRECT_OPS = ['<<<', '<<-', '<<', '<>', '<&', '>>', '>&', '>|', '<', '>'];

/**
 * Splits shell text into simple commands (lists of words with quotes removed), dropping
 * redirections and their targets and here-document bodies, and collects the bodies of
 * command substitutions (`$(...)` and backticks, also inside double quotes and unquoted
 * here-documents) to be checked as commands of their own.
 * `ok` is false when a quote, substitution or here-document is not closed.
 * @returns {{ commands: string[][], subs: string[], ok: boolean }}
 */
export function parseShell(text) {
  const n = text.length;
  const commands = [];
  const subs = [];
  let ok = true;
  let words = [];
  let heredocs = [];

  const endCommand = () => {
    if (words.length > 0) commands.push(words);
    words = [];
  };

  function skipDouble(j) {
    while (j < n) {
      if (text[j] === '\\') j += 2;
      else if (text[j] === '"') return j + 1;
      else j += 1;
    }
    ok = false;
    return n;
  }

  // From just after `$(`; returns the index after the matching `)`.
  function readSub(start) {
    let depth = 1;
    let j = start;
    while (j < n) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'") {
        const k = text.indexOf("'", j + 1);
        if (k === -1) break;
        j = k + 1;
        continue;
      }
      if (c === '"') { j = skipDouble(j + 1); continue; }
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          subs.push(text.slice(start, j));
          return j + 1;
        }
      }
      j += 1;
    }
    ok = false;
    subs.push(text.slice(start));
    return n;
  }

  // From just after the opening backtick; returns the index after the closing one.
  function readBacktick(start) {
    let j = start;
    while (j < n) {
      if (text[j] === '\\') j += 2;
      else if (text[j] === '`') {
        subs.push(text.slice(start, j));
        return j + 1;
      } else j += 1;
    }
    ok = false;
    subs.push(text.slice(start));
    return n;
  }

  function scanSubs(from, to) {
    let j = from;
    while (j < to) {
      if (text[j] === '\\') j += 2;
      else if (text.startsWith('$(', j)) j = readSub(j + 2);
      else if (text[j] === '`') j = readBacktick(j + 1);
      else j += 1;
    }
  }

  // One word from i; stops at a blank, a separator or a redirection outside quotes.
  function readWord(i) {
    let word = '';
    let started = false;
    let quoted = false;
    while (i < n) {
      const c = text[i];
      if (BLANK.has(c) || SEPARATORS.has(c) || c === '<' || c === '>') break;
      started = true;
      if (c === '\\') {
        quoted = true;
        if (text[i + 1] === '\n') { i += 2; continue; }
        if (i + 1 < n) word += text[i + 1];
        i += 2;
        continue;
      }
      if (c === "'") {
        quoted = true;
        const k = text.indexOf("'", i + 1);
        if (k === -1) { ok = false; word += text.slice(i + 1); i = n; break; }
        word += text.slice(i + 1, k);
        i = k + 1;
        continue;
      }
      if (c === '"') {
        quoted = true;
        let j = i + 1;
        while (j < n && text[j] !== '"') {
          if (text[j] === '\\' && j + 1 < n && '"\\$`\n'.includes(text[j + 1])) {
            if (text[j + 1] !== '\n') word += text[j + 1];
            j += 2;
          } else if (text.startsWith('$(', j)) {
            const e = readSub(j + 2);
            word += text.slice(j, e);
            j = e;
          } else if (text[j] === '`') {
            const e = readBacktick(j + 1);
            word += text.slice(j, e);
            j = e;
          } else {
            word += text[j];
            j += 1;
          }
        }
        if (j >= n) { ok = false; i = n; break; }
        i = j + 1;
        continue;
      }
      if (text.startsWith('$(', i)) {
        const e = readSub(i + 2);
        word += text.slice(i, e);
        i = e;
        continue;
      }
      if (c === '`') {
        const e = readBacktick(i + 1);
        word += text.slice(i, e);
        i = e;
        continue;
      }
      word += c;
      i += 1;
    }
    return { word, end: i, started, quoted };
  }

  function skipBlanks(i) {
    while (i < n && BLANK.has(text[i])) i += 1;
    return i;
  }

  function readRedirect(i) {
    const op = REDIRECT_OPS.find((o) => text.startsWith(o, i));
    i = skipBlanks(i + op.length);
    const target = readWord(i);
    if (op === '<<' || op === '<<-') {
      if (target.started) heredocs.push({ delim: target.word, strip: op === '<<-', expand: !target.quoted });
    }
    return target.end;
  }

  function readHeredocs(i) {
    for (const h of heredocs) {
      for (;;) {
        if (i >= n) { ok = false; break; }
        let lineEnd = text.indexOf('\n', i);
        if (lineEnd === -1) lineEnd = n;
        const line = text.slice(i, lineEnd);
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) { i = lineEnd + 1; break; }
        if (h.expand) scanSubs(i, lineEnd);
        i = lineEnd + 1;
      }
    }
    heredocs = [];
    return i;
  }

  let i = 0;
  while (i < n) {
    const c = text[i];
    if (BLANK.has(c)) { i += 1; continue; }
    if (c === '#') {
      while (i < n && text[i] !== '\n') i += 1;
      continue;
    }
    if (c === '\n') {
      endCommand();
      i = readHeredocs(i + 1);
      continue;
    }
    if (c === '&' && text[i + 1] === '>') {
      i += text[i + 2] === '>' ? 3 : 2;
      i = readWord(skipBlanks(i)).end;
      continue;
    }
    if (SEPARATORS.has(c)) { endCommand(); i += 1; continue; }
    if (c === '<' || c === '>') { i = readRedirect(i); continue; }
    const w = readWord(i);
    const isFd = w.end < n && (text[w.end] === '<' || text[w.end] === '>') && /^[0-9]+$/.test(text.slice(i, w.end));
    if (!isFd && w.started) words.push(w.word);
    i = w.end;
  }
  endCommand();
  if (heredocs.length > 0) ok = false;
  return { commands, subs, ok };
}

// ---- Matching ----

const MAX_DEPTH = 8;

function hit(form, words) {
  return { form, text: Array.isArray(words) ? words.join(' ') : words };
}

function basename(word) {
  const parts = word.split('/');
  return parts[parts.length - 1];
}

const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'builtin']);

/** Index of the first word after the options; valueOptions take the next word. */
function skipOptions(args, valueOptions, i = 0) {
  while (i < args.length) {
    const w = args[i];
    if (w === '--') return i + 1;
    if (!w.startsWith('-') || w === '-') return i;
    i += valueOptions.has(w) ? 2 : 1;
  }
  return i;
}

const SUDO_VALUE = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T', '-R',
  '--user', '--group', '--host', '--prompt', '--close-from', '--chdir', '--role', '--type',
  '--other-user', '--command-timeout', '--chroot']);
const NICE_VALUE = new Set(['-n', '--adjustment']);
const TIMEOUT_VALUE = new Set(['-s', '--signal', '-k', '--kill-after']);
const EXEC_VALUE = new Set(['-a']);
const TIME_VALUE = new Set(['-f', '-o', '--format', '--output']);
const XARGS_VALUE = new Set(['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--max-args',
  '--max-procs', '--delimiter', '--arg-file', '--replace', '--max-lines', '--eof', '--max-chars']);
const ENV_VALUE = new Set(['-u', '--unset', '-C', '--chdir', '-P']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** The command a prefix runs, as words, or null when it runs none. */
function unwrapPrefix(name, args) {
  if (name === 'sudo') return args.slice(skipOptions(args, SUDO_VALUE));
  if (name === 'command') {
    if (args.some((w) => w === '-v' || w === '-V')) return null;
    return args.slice(skipOptions(args, new Set()));
  }
  if (name === 'nice') return args.slice(skipOptions(args, NICE_VALUE));
  if (name === 'timeout') return args.slice(skipOptions(args, TIMEOUT_VALUE) + 1);
  if (name === 'nohup') return args.slice(skipOptions(args, new Set()));
  if (name === 'exec') return args.slice(skipOptions(args, EXEC_VALUE));
  if (name === 'time') return args.slice(skipOptions(args, TIME_VALUE));
  if (name === 'xargs') return args.slice(skipOptions(args, XARGS_VALUE));
  return undefined;
}

function checkText(text, ctx, depth, strictVia) {
  if (depth > MAX_DEPTH) return hit('commands nested too deep to check', text);
  const parsed = parseShell(text);
  if (strictVia && !parsed.ok) return hit(`${strictVia} with a command that cannot be parsed`, text);
  for (const words of parsed.commands) {
    const found = checkSimple(words, ctx, depth);
    if (found) return found;
  }
  for (const sub of parsed.subs) {
    const found = checkText(sub, ctx, depth + 1, null);
    if (found) return found;
  }
  return null;
}

function checkSimple(words, ctx, depth) {
  let i = 0;
  while (i < words.length && (KEYWORDS.has(words[i]) || ASSIGNMENT_RE.test(words[i]))) i += 1;
  if (i >= words.length) return null;
  const rest = words.slice(i);
  const name = basename(rest[0]);
  const args = rest.slice(1);

  const inner = unwrapPrefix(name, args);
  if (inner !== undefined) return inner === null || inner.length === 0 ? null : checkSimple(inner, ctx, depth);
  if (name === 'env') return checkEnv(rest, ctx, depth);
  if (SHELLS.has(name)) return checkShell(name, args, ctx, depth);
  if (name === 'eval') return args.length === 0 ? null : checkText(args.join(' '), ctx, depth + 1, 'eval');
  if (name === 'gh') return checkGh(rest);
  if (name === 'git') return checkGit(rest, ctx);
  if (name === 'printenv') return checkPrintenv(rest);
  return null;
}

// sh|bash|zsh|dash|ksh -c '<command>': the command string is checked, strictly.
function checkShell(name, args, ctx, depth) {
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '--' || !(w.startsWith('-') || w.startsWith('+'))) return null;
    if (w === '-o' || w === '+o' || w === '-O' || w === '+O') { i += 1; continue; }
    if (/^-[A-Za-z]+$/.test(w) && w.includes('c')) {
      const cmd = args[i + 1];
      return cmd === undefined ? null : checkText(cmd, ctx, depth + 1, `${name} -c`);
    }
  }
  return null;
}

// env with no command prints every variable; env with a command runs it, so the command
// is checked; env -S '<command>' splits its string into a command, checked strictly.
function checkEnv(words, ctx, depth) {
  let i = 1;
  while (i < words.length) {
    const w = words[i];
    if (w === '--help' || w === '--version') return null;
    let split = null;
    if (w === '-S' || w === '--split-string') split = { value: words[i + 1], next: i + 2 };
    else if (w.startsWith('--split-string=')) split = { value: w.slice('--split-string='.length), next: i + 1 };
    else if (/^-S./.test(w)) split = { value: w.slice(2), next: i + 1 };
    if (split) {
      if (split.value === undefined) return null;
      return checkText([split.value, ...words.slice(split.next)].join(' '), ctx, depth + 1, 'env -S');
    }
    if (w === '--') { i += 1; break; }
    if (ENV_VALUE.has(w)) i += 2;
    else if (w.startsWith('-') || ASSIGNMENT_RE.test(w)) i += 1;
    else break;
  }
  while (i < words.length && ASSIGNMENT_RE.test(words[i])) i += 1;
  if (i >= words.length) return hit('environment dump', words);
  return checkSimple(words.slice(i), ctx, depth);
}

// ---- gh ----

const GH_VALUE = new Set(['--hostname', '-h', '--user', '-u', '--repo', '-R', '--scopes', '-s', '--git-protocol', '-p']);
const FALSY = new Set(['false', 'f', '0']);

// gh auth status shows the token with --show-token or -t, with or without `=value`, alone
// or in a cluster of short flags (-at). In a cluster, -h takes the rest as its value.
function showsToken(args) {
  for (const w of args) {
    if (w === '--show-token') return true;
    if (w.startsWith('--show-token=')) {
      if (!FALSY.has(w.slice('--show-token='.length).toLowerCase())) return true;
      continue;
    }
    const m = /^-([A-Za-z]+)(?:=(.*))?$/.exec(w);
    if (!m) continue;
    const letters = m[1];
    for (let k = 0; k < letters.length; k++) {
      if (letters[k] === 'h') break;
      if (letters[k] === 't') {
        const last = k === letters.length - 1;
        if (last && m[2] !== undefined && FALSY.has(m[2].toLowerCase())) break;
        return true;
      }
    }
  }
  return false;
}

function checkGh(words) {
  const args = words.slice(1);
  if (args.includes('--help')) return null;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (GH_VALUE.has(w)) i += 1;
    else if (!w.startsWith('-')) pos.push(w);
  }
  if (pos[0] !== 'auth') return null;
  if (pos[1] === 'token') return hit('gh auth token', words);
  if (pos[1] === 'status' && showsToken(args)) return hit('gh auth status --show-token', words);
  return null;
}

// ---- git ----

const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

function checkGit(words, ctx) {
  const repo = { dirs: [], gitDir: null };
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    if (w === '-C' && words[i + 1] !== undefined) repo.dirs.push(words[i + 1]);
    if (w === '--git-dir' && words[i + 1] !== undefined) repo.gitDir = words[i + 1];
    if (w.startsWith('--git-dir=')) repo.gitDir = w.slice('--git-dir='.length);
    i += GIT_VALUE.has(w) ? 2 : 1;
  }
  const sub = words[i];
  if (sub === undefined) return null;
  const args = words.slice(i + 1);
  if (args.includes('--help')) return null;
  const pos = args.filter((w) => !w.startsWith('-'));
  if (sub === 'credential' && pos[0] === 'fill') return hit('git credential fill', words);
  if (sub.startsWith('credential-') && pos.includes('get')) return hit('git credential helper get', words);
  if (sub === 'config') return checkGitConfig(args, words, ctx, repo);
  if (sub === 'remote') {
    const verbose = args.some((w) => w === '-v' || w === '--verbose');
    if ((pos.length === 0 && verbose) || pos[0] === 'get-url' || pos[0] === 'show') {
      return remoteUrlPrint(words, ctx, repo);
    }
    return null;
  }
  if (sub === 'ls-remote' && args.includes('--get-url')) return remoteUrlPrint(words, ctx, repo);
  return null;
}

function remoteUrlPrint(words, ctx, repo) {
  const risky = !ctx || typeof ctx.repoHasCredentialUrl !== 'function' || ctx.repoHasCredentialUrl(repo);
  return risky ? hit('remote URL that holds a credential', words) : null;
}

const CONFIG_VALUE = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url']);
const CONFIG_LIST_FLAGS = new Set(['-l', '--list']);
const CONFIG_REGEXP_FLAGS = new Set(['--get-regexp', '--regexp']);
const CONFIG_GET_FLAGS = new Set(['--get', '--get-all', '--all', '--get-urlmatch']);
const CONFIG_OTHER_FLAGS = new Set([
  '--unset', '--unset-all', '--add', '--replace-all', '--rename-section', '--remove-section',
  '-e', '--edit', '--get-color', '--get-colorbool',
]);
const CONFIG_SUBCOMMANDS = new Set(['get', 'list', 'set', 'unset', 'rename-section', 'remove-section', 'edit']);

/** 'secret', 'url' or null: what a --get-regexp pattern may print. */
function regexpReach(pattern) {
  if (pattern === undefined) return 'secret';
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    return 'secret'; // can't tell what it matches, so treat it as matching everything
  }
  if (SECRET_CONFIG_SAMPLES.some((k) => re.test(k))) return 'secret';
  if (URL_CONFIG_SAMPLES.some((k) => re.test(k))) return 'url';
  return null;
}

function checkGitConfig(args, words, ctx, repo) {
  const flags = new Set();
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (CONFIG_VALUE.has(w)) i += 1;
    else if (w.startsWith('-')) flags.add(w.split('=')[0]);
    else pos.push(w);
  }
  let sub = null;
  if (pos.length > 0 && CONFIG_SUBCOMMANDS.has(pos[0])) sub = pos.shift();
  const has = (set) => [...flags].some((f) => set.has(f));

  if (sub === 'list' || (sub === null && has(CONFIG_LIST_FLAGS))) return hit('git config --list', words);
  if (sub !== null && sub !== 'get') return null;
  if (has(CONFIG_REGEXP_FLAGS)) {
    const reach = regexpReach(pos[0]);
    if (reach === 'secret') return hit('git config read of a credential key', words);
    if (reach === 'url') return remoteUrlPrint(words, ctx, repo);
    return null;
  }
  if (has(CONFIG_OTHER_FLAGS)) return null;
  const isGet = sub === 'get' || has(CONFIG_GET_FLAGS) || pos.length === 1;
  const key = pos[0];
  if (!isGet || key === undefined) return null;
  const urlmatch = flags.has('--get-urlmatch') || flags.has('--url');
  if (isSecretConfigKey(key) || (urlmatch && key.toLowerCase() === 'http')) {
    return hit('git config read of a credential key', words);
  }
  if (isUrlConfigKey(key)) return remoteUrlPrint(words, ctx, repo);
  return null;
}

// ---- printenv ----

function checkPrintenv(words) {
  const args = words.slice(1);
  if (args.includes('--help') || args.includes('--version')) return null;
  const names = args.filter((w) => !w.startsWith('-'));
  if (names.length === 0) return hit('environment dump', words);
  if (names.some(isSecretEnvName)) return hit('printenv of a secret name', words);
  return null;
}

/**
 * The first credential-printing form in a raw shell command, or null.
 * `ctx.repoHasCredentialUrl({ dirs, gitDir })` says whether the repo the git command runs
 * in has a remote or url.* setting whose URL holds a credential; without it, every remote
 * URL print is treated as if it did.
 * @param {string} command
 * @param {{ repoHasCredentialUrl?: (repo: { dirs: string[], gitDir: string | null }) => boolean }} [ctx]
 * @returns {{ form: string, text: string } | null}
 */
export function findCredentialPrint(command, ctx) {
  return checkText(command, ctx, 0, null);
}
