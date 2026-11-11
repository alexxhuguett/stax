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

/**
 * A git config key read that can print a credential in any repo: the key names
 * `credential` or `extraheader` anywhere (any letter case), or holds a URL with a
 * credential. Always blocked.
 */
export function isSecretConfigKey(key) {
  return /credential|extraheader/i.test(key) || hasCredentialUrl(key);
}

/**
 * A git config key read that can print a remote URL: the key names `url` or `http`
 * (remote.<n>.url, pushurl, url.<base>.insteadOf, http.*), or holds a regular-expression
 * character other than `.`. Blocked unless the target repo is known to hold no
 * credential URL.
 */
export function isUrlConfigKey(key) {
  return /url|http/i.test(key) || /[*+?()[\]{}|^$\\]/.test(key);
}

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

  // ANSI-C quoting, $'...', from just after the opening quote: backslash escapes are
  // decoded (\n, \t, \xHH, \uHHHH, \NNN octal, \', \\, ...).
  function readAnsiC(j) {
    const SIMPLE = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
    let value = '';
    while (j < n) {
      const c = text[j];
      if (c === "'") return { value, end: j + 1 };
      if (c !== '\\' || j + 1 >= n) { value += c; j += 1; continue; }
      const e = text[j + 1];
      let m;
      if (Object.hasOwn(SIMPLE, e)) { value += SIMPLE[e]; j += 2; }
      else if ((m = /^x([0-9A-Fa-f]{1,2})/.exec(text.slice(j + 1, j + 4)))) { value += String.fromCharCode(parseInt(m[1], 16)); j += 1 + m[0].length; }
      else if ((m = /^u([0-9A-Fa-f]{1,4})/.exec(text.slice(j + 1, j + 6)))) { value += String.fromCodePoint(parseInt(m[1], 16)); j += 1 + m[0].length; }
      else if ((m = /^U([0-9A-Fa-f]{1,8})/.exec(text.slice(j + 1, j + 10)))) {
        const cp = parseInt(m[1], 16);
        value += cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        j += 1 + m[0].length;
      } else if ((m = /^[0-7]{1,3}/.exec(text.slice(j + 1, j + 4)))) { value += String.fromCharCode(parseInt(m[0], 8) & 0xff); j += 1 + m[0].length; }
      else if (e === 'c' && j + 2 < n) { value += String.fromCharCode(text.charCodeAt(j + 2) & 0x1f); j += 3; }
      else { value += '\\' + e; j += 2; }
    }
    ok = false;
    return { value, end: n };
  }

  // One word from i; stops at a blank, a separator or a redirection outside quotes.
  function readWord(i) {
    let word = '';
    let started = false;
    let quoted = false;
    while (i < n) {
      const c = text[i];
      if (BLANK.has(c) || SEPARATORS.has(c) || c === '<' || c === '>') break;
      // A line continuation joins lines and is no word of its own, so
      // `gh auth \<newline>  token` is `gh auth token`.
      if (c === '\\' && text[i + 1] === '\n') { i += 2; continue; }
      if (c === '\\' && text[i + 1] === '\r' && text[i + 2] === '\n') { i += 3; continue; }
      started = true;
      if (c === '\\') {
        quoted = true;
        if (i + 1 < n) word += text[i + 1];
        i += 2;
        continue;
      }
      if (text.startsWith("$'", i)) {
        quoted = true;
        const r = readAnsiC(i + 2);
        word += r.value;
        i = r.end;
        continue;
      }
      if (text.startsWith('$"', i)) { i += 1; continue; } // $"..." reads like "..."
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
//
// Every simple command is checked twice:
// - at its start, after skipping assignments, keywords and the known prefixes below
//   (this is where `env` and `printenv` with no names count as an environment dump);
// - at every later word, whatever comes before it, for the position-independent
//   sequences: gh auth token|status <token flag>|git-credential, git credential fill|get,
//   git-credential-<helper> get, git var -l, the git config and remote URL forms,
//   printenv <secret name>, and shell -c strings, eval and env -S read again.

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

/**
 * Index of the first word after the options. A word in valueOptions takes the next word,
 * also when it ends a cluster of short flags (`-iu user`).
 */
function skipOptions(args, valueOptions, i = 0) {
  while (i < args.length) {
    const w = args[i];
    if (w === '--') return i + 1;
    if (!w.startsWith('-') || w === '-') return i;
    const clusterEnd = /^-[A-Za-z]{2,}$/.test(w) ? `-${w[w.length - 1]}` : null;
    i += valueOptions.has(w) || (clusterEnd && valueOptions.has(clusterEnd)) ? 2 : 1;
  }
  return i;
}

// Prefixes that run the command after their options. Used only to find where a command
// starts (for the environment dump); the other forms are matched at any word.
const PREFIX_VALUE = {
  sudo: ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T', '-R', '--user', '--group',
    '--host', '--prompt', '--close-from', '--chdir', '--role', '--type', '--other-user',
    '--command-timeout', '--chroot'],
  doas: ['-u', '-C'],
  command: [],
  nice: ['-n', '--adjustment'],
  ionice: ['-c', '-n', '-p', '--class', '--classdata'],
  nohup: [],
  exec: ['-a'],
  time: ['-f', '-o', '--format', '--output'],
  xargs: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--max-args', '--max-procs',
    '--delimiter', '--arg-file', '--replace', '--max-lines', '--eof', '--max-chars'],
  stdbuf: ['-i', '-o', '-e', '--input', '--output', '--error'],
  setsid: [],
  chronic: [],
  unbuffer: [],
  caffeinate: ['-t', '-w'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
};
const PREFIXES = new Map(Object.entries(PREFIX_VALUE).map(([k, v]) => [k, new Set(v)]));
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
// Commands whose -c / --command option takes a command string.
const DASH_C_RUNNERS = new Set(['su', 'runuser', 'script']);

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
  const start = checkStart(words, ctx, depth);
  if (start) return start;
  for (let i = 1; i < words.length; i++) {
    const found = checkAt(words.slice(i), ctx, depth);
    if (found) return found;
  }
  return null;
}

// At the start of a command: the environment dump, after skipping prefixes.
function checkStart(words, ctx, depth) {
  let i = 0;
  while (i < words.length && (KEYWORDS.has(words[i]) || ASSIGNMENT_RE.test(words[i]))) i += 1;
  if (i >= words.length) return null;
  const rest = words.slice(i);
  const name = basename(rest[0]);
  const args = rest.slice(1);
  if (name === 'command' && args.some((w) => w === '-v' || w === '-V')) return null;
  if (PREFIXES.has(name)) {
    let j = skipOptions(args, PREFIXES.get(name));
    if (name === 'timeout') j += 1; // the duration
    return j < args.length ? checkStart(args.slice(j), ctx, depth) : null;
  }
  if (name === 'env') return checkEnv(rest, ctx, depth, true);
  if (name === 'printenv') return checkPrintenv(rest, true);
  return checkAt(rest, ctx, depth);
}

// At any word: the position-independent sequences.
function checkAt(rest, ctx, depth) {
  const name = basename(rest[0]);
  const args = rest.slice(1);
  if (name === 'gh') return checkGh(rest);
  if (name === 'git') return checkGit(rest, ctx);
  if (name.startsWith('git-credential-')) {
    return args.filter((w) => !w.startsWith('-')).includes('get') ? hit('git credential helper get', rest) : null;
  }
  if (name === 'printenv') return checkPrintenv(rest, false);
  if (name === 'env') return checkEnv(rest, ctx, depth, false);
  if (SHELLS.has(name)) return checkShell(name, args, ctx, depth);
  if (DASH_C_RUNNERS.has(name)) return checkDashC(name, args, ctx, depth);
  if (name === 'eval') return args.length === 0 ? null : checkText(args.join(' '), ctx, depth + 1, 'eval');
  return null;
}

// sh|bash|zsh|dash|ksh|fish -c '<command>': the command string is checked, strictly.
function checkShell(name, args, ctx, depth) {
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w.startsWith('--command=')) return checkText(w.slice('--command='.length), ctx, depth + 1, `${name} -c`);
    if (w === '--' || !(w.startsWith('-') || w.startsWith('+'))) return null;
    if (w === '-o' || w === '+o' || w === '-O' || w === '+O') { i += 1; continue; }
    if (w === '--command' || (/^-[A-Za-z]+$/.test(w) && w.includes('c'))) {
      const cmd = args[i + 1];
      return cmd === undefined ? null : checkText(cmd, ctx, depth + 1, `${name} -c`);
    }
  }
  return null;
}

// su|runuser|script with -c / --command '<command>' anywhere among the arguments.
function checkDashC(name, args, ctx, depth) {
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    let cmd;
    if (w === '-c' || w === '--command') cmd = args[i + 1];
    else if (w.startsWith('--command=')) cmd = w.slice('--command='.length);
    else continue;
    if (cmd === undefined) return null;
    const found = checkText(cmd, ctx, depth + 1, `${name} -c`);
    if (found) return found;
  }
  return null;
}

const ENV_VALUE = new Set(['-u', '--unset', '-C', '--chdir', '-P']);

// env with no command prints every variable (checked only at the start of a command);
// env -S '<command>' splits its string into a command, checked strictly. The command
// env runs is checked from its own start.
function checkEnv(words, ctx, depth, atStart) {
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
  if (i >= words.length) return atStart ? hit('environment dump', words) : null;
  return atStart ? checkStart(words.slice(i), ctx, depth) : null;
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
  if (pos[1] === 'git-credential') return hit('gh auth git-credential', words);
  if (pos[1] === 'status' && showsToken(args)) return hit('gh auth status --show-token', words);
  return null;
}

// ---- git ----

const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

// A path the hook can resolve: literal, with no expansion left in it (`~/` is fine).
const LITERAL_PATH_RE = /^(?:~\/|~$|[^~$`])[^$`]*$/;

function checkGit(words, ctx) {
  const repo = { dirs: [], gitDir: null, unknown: false };
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    const value = words[i + 1];
    if (w === '-C') {
      if (value === undefined || !LITERAL_PATH_RE.test(value)) repo.unknown = true;
      else repo.dirs.push(value);
    }
    let gitDir = null;
    if (w === '--git-dir') gitDir = value === undefined ? '' : value;
    if (w.startsWith('--git-dir=')) gitDir = w.slice('--git-dir='.length);
    if (gitDir !== null) {
      if (!LITERAL_PATH_RE.test(gitDir)) repo.unknown = true;
      else repo.gitDir = gitDir;
    }
    if ((w === '-c' || w === '--config-env') && value !== undefined && /^include/i.test(value)) repo.unknown = true;
    i += GIT_VALUE.has(w) ? 2 : 1;
  }
  const sub = words[i];
  if (sub === undefined) return null;
  const args = words.slice(i + 1);
  if (args.includes('--help')) return null;
  const pos = args.filter((w) => !w.startsWith('-'));
  if (sub === 'credential' && (pos[0] === 'fill' || pos[0] === 'get')) return hit('git credential fill', words);
  if (sub.startsWith('credential-') && pos.includes('get')) return hit('git credential helper get', words);
  if (sub === 'var' && args.some((w) => w === '-l' || w === '--list')) return hit('git var -l', words);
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

// Allowed only when the hook knows the target repo and its config holds no credential URL.
function remoteUrlPrint(words, ctx, repo) {
  if (repo.unknown || ctx.targetChanged || typeof ctx.repoHasCredentialUrl !== 'function') {
    return hit('remote URL print in a repo the hook cannot check', words);
  }
  return ctx.repoHasCredentialUrl(repo) ? hit('remote URL that holds a credential', words) : null;
}

const CONFIG_VALUE = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url']);
const CONFIG_LIST_FLAGS = new Set(['-l', '--list']);
// Pattern reads: always blocked, since a pattern can reach any key.
const CONFIG_PATTERN_FLAGS = new Set(['--get-regexp', '--regexp', '--get-urlmatch', '--url']);
const CONFIG_GET_FLAGS = new Set(['--get', '--get-all', '--all']);
const CONFIG_OTHER_FLAGS = new Set([
  '--unset', '--unset-all', '--add', '--replace-all', '--rename-section', '--remove-section',
  '-e', '--edit', '--get-color', '--get-colorbool',
]);
// Options that point git config at a file the hook does not read.
const CONFIG_OTHER_FILE = new Set(['-f', '--file', '--blob', '--system', '--worktree']);
const CONFIG_SUBCOMMANDS = new Set(['get', 'list', 'set', 'unset', 'rename-section', 'remove-section', 'edit']);

function checkGitConfig(args, words, ctx, repo) {
  const flags = new Set();
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (CONFIG_VALUE.has(w)) { flags.add(w); i += 1; }
    else if (w.startsWith('-')) flags.add(w.split('=')[0]);
    else pos.push(w);
  }
  let sub = null;
  if (pos.length > 0 && CONFIG_SUBCOMMANDS.has(pos[0])) sub = pos.shift();
  const has = (set) => [...flags].some((f) => set.has(f));

  if (sub === 'list' || (sub === null && has(CONFIG_LIST_FLAGS))) return hit('git config --list', words);
  if (sub !== null && sub !== 'get') return null;
  if (has(CONFIG_PATTERN_FLAGS)) return hit('git config read of a credential key', words);
  if (has(CONFIG_OTHER_FLAGS)) return null;
  const isGet = sub === 'get' || has(CONFIG_GET_FLAGS) || pos.length === 1;
  const key = pos[0];
  if (!isGet || key === undefined) return null;
  if (isSecretConfigKey(key)) return hit('git config read of a credential key', words);
  if (isUrlConfigKey(key)) {
    return remoteUrlPrint(words, ctx, { ...repo, unknown: repo.unknown || has(CONFIG_OTHER_FILE) });
  }
  return null;
}

// ---- printenv ----

// A secret name anywhere; no names at all (a dump) only at the start of a command.
function checkPrintenv(words, atStart) {
  const args = words.slice(1);
  if (args.includes('--help') || args.includes('--version')) return null;
  const names = args.filter((w) => !w.startsWith('-'));
  if (names.length === 0) return atStart ? hit('environment dump', words) : null;
  if (names.some(isSecretEnvName)) return hit('printenv of a secret name', words);
  return null;
}

// ---- Where git runs ----

// A command that may change which repo, or which config, a later git command reads: a
// folder change, sourcing a script, or setting a GIT_* variable, HOME or XDG_CONFIG_HOME.
// Matched on the raw text, nested strings included, so it errs on the side of "changed".
const TARGET_WORD_RE = /(?:^|[\s;&|(){}`'"])(?:cd|pushd|popd|source|\.)(?=$|[\s;&|()`'"])/;
const TARGET_VAR_RE = /(?:^|[^A-Za-z0-9_])(?:GIT_[A-Za-z0-9_]*|HOME|XDG_CONFIG_HOME)=/;

export function changesGitTarget(command) {
  return TARGET_WORD_RE.test(command) || TARGET_VAR_RE.test(command);
}

/**
 * The first credential-printing form in a raw shell command, or null.
 * `ctx.repoHasCredentialUrl({ dirs, gitDir })` says whether the git config the command
 * reads holds a URL with a credential; without it, or when the command changes where git
 * runs, every remote URL print is blocked.
 * @param {string} command
 * @param {{ repoHasCredentialUrl?: (repo: { dirs: string[], gitDir: string | null }) => boolean }} [ctx]
 * @returns {{ form: string, text: string } | null}
 */
export function findCredentialPrint(command, ctx) {
  const full = { ...(ctx || {}), targetChanged: changesGitTarget(command) };
  return checkText(command, full, 0, null);
}
