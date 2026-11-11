// credential-print: the written list of shell commands that print a stored credential
// (a token, a password, a credential helper's answer) into the transcript. never-read
// calls findCredentialPrint on every Bash command and blocks a match. The list, and what
// is not covered, is in hooks/safety-content/README.md ("Credential-printing commands").
//
// Like the rest of these hooks, this is a text match on the raw command, not a shell
// parse: it catches the ordinary forms an agent types by mistake (threat model, decision
// 2026-11-11), not a command built to evade it.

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

// ---- git config keys that hold credentials ----

// Sample keys a --get-regexp pattern is tried against: if the pattern matches any of
// them, the command could print a credential.
const SECRET_CONFIG_SAMPLES = [
  'credential.helper',
  'credential.username',
  'credential.https://example.org.helper',
  'credential.https://example.org.username',
  'http.extraheader',
  'http.https://example.org/.extraheader',
];

/** A git config key whose value is (or leads to) a credential. */
export function isSecretConfigKey(key) {
  const k = key.toLowerCase();
  return k === 'credential' || k.startsWith('credential.') || /\.extraheader$/.test(k);
}

// ---- Splitting a command into simple commands ----

// Separators between simple commands: && || ; | & newline ( ) { } backtick $(
const SEGMENT_SPLIT_RE = /&&|\|\||\$\(|[;|&\n(){}`]/;

// Words that may come before the command name and are skipped.
const PREFIX_WORDS = new Set([
  'sudo', 'command', 'exec', 'nohup', 'time', 'builtin',
  'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!',
]);
const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/** The simple commands of a raw shell command, each as a list of words. */
export function simpleCommands(command) {
  const text = command.replace(/\\\r?\n/g, ' ');
  return text
    .split(SEGMENT_SPLIT_RE)
    .map((seg) => seg.split(/\s+/).map((w) => w.replace(/['"\\]/g, '')).filter((w) => w !== ''))
    .filter((words) => words.length > 0);
}

function basename(word) {
  const parts = word.split('/');
  return parts[parts.length - 1];
}

// ---- The forms ----

function hit(form, words) {
  return { form, text: words.join(' ') };
}

// gh auth status: -t or --show-token, alone or in a cluster of short flags (-at). In a
// cluster, -h takes a value, so letters after it are the host name.
function showsToken(words) {
  for (const w of words) {
    if (w === '--show-token') return true;
    if (w.startsWith('--show-token=') && w.slice('--show-token='.length).toLowerCase() !== 'false') return true;
    if (/^-[A-Za-z]+$/.test(w)) {
      for (const ch of w.slice(1)) {
        if (ch === 'h') break;
        if (ch === 't') return true;
      }
    }
  }
  return false;
}

function checkGh(words) {
  const args = words.slice(1);
  if (args.includes('--help')) return null;
  const pos = args.filter((w) => !w.startsWith('-'));
  if (pos[0] !== 'auth') return null;
  if (pos[1] === 'token') return hit('gh auth token', words);
  if (pos[1] === 'status' && showsToken(args)) return hit('gh auth status --show-token', words);
  return null;
}

const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);

function checkGit(words) {
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    i += GIT_VALUE_OPTIONS.has(words[i]) ? 2 : 1;
  }
  const sub = words[i];
  if (sub === undefined) return null;
  const args = words.slice(i + 1);
  if (args.includes('--help')) return null;
  const pos = args.filter((w) => !w.startsWith('-'));
  if (sub === 'credential' && pos[0] === 'fill') return hit('git credential fill', words);
  if (sub.startsWith('credential-') && pos.includes('get')) return hit('git credential helper get', words);
  if (sub === 'config') return checkGitConfig(args, words);
  return null;
}

const CONFIG_VALUE_OPTIONS = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url']);
const CONFIG_LIST_FLAGS = new Set(['-l', '--list']);
const CONFIG_REGEXP_FLAGS = new Set(['--get-regexp', '--regexp']);
const CONFIG_GET_FLAGS = new Set(['--get', '--get-all', '--all', '--get-urlmatch']);
const CONFIG_OTHER_FLAGS = new Set([
  '--unset', '--unset-all', '--add', '--replace-all', '--rename-section', '--remove-section',
  '-e', '--edit', '--get-color', '--get-colorbool',
]);
const CONFIG_SUBCOMMANDS = new Set(['get', 'list', 'set', 'unset', 'rename-section', 'remove-section', 'edit']);

function regexpMatchesSecret(pattern) {
  if (pattern === undefined) return true;
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    return true; // can't tell what it matches, so treat it as matching
  }
  return SECRET_CONFIG_SAMPLES.some((k) => re.test(k));
}

function checkGitConfig(args, words) {
  const flags = new Set();
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (CONFIG_VALUE_OPTIONS.has(w)) {
      i += 1;
    } else if (w.startsWith('-')) {
      flags.add(w.split('=')[0]);
    } else {
      pos.push(w);
    }
  }
  let sub = null;
  if (pos.length > 0 && CONFIG_SUBCOMMANDS.has(pos[0])) sub = pos.shift();
  const has = (set) => [...flags].some((f) => set.has(f));

  if (sub === 'list' || (sub === null && has(CONFIG_LIST_FLAGS))) return hit('git config --list', words);
  if (sub !== null && sub !== 'get') return null;
  if (has(CONFIG_REGEXP_FLAGS)) {
    return regexpMatchesSecret(pos[0]) ? hit('git config read of a credential key', words) : null;
  }
  const isGet = sub === 'get' || has(CONFIG_GET_FLAGS) || (!has(CONFIG_OTHER_FLAGS) && pos.length === 1);
  if (!isGet || has(CONFIG_OTHER_FLAGS)) return null;
  const key = pos[0];
  if (key === undefined) return null;
  const urlmatch = flags.has('--get-urlmatch') || flags.has('--url');
  if (isSecretConfigKey(key) || (urlmatch && key.toLowerCase() === 'http')) {
    return hit('git config read of a credential key', words);
  }
  return null;
}

function checkPrintenv(words) {
  const args = words.slice(1);
  if (args.includes('--help') || args.includes('--version')) return null;
  const names = args.filter((w) => !w.startsWith('-'));
  if (names.length === 0) return hit('environment dump', words);
  if (names.some(isSecretEnvName)) return hit('printenv of a secret name', words);
  return null;
}

const ENV_VALUE_OPTIONS = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P']);

// env with no command prints every variable; env with a command runs it, so the command
// itself is checked.
function checkEnv(words) {
  let i = 1;
  while (i < words.length) {
    const w = words[i];
    if (w === '--help' || w === '--version') return null;
    if (ENV_VALUE_OPTIONS.has(w)) i += 2;
    else if (w.startsWith('-') || ASSIGNMENT_RE.test(w)) i += 1;
    else break;
  }
  if (i >= words.length) return hit('environment dump', words);
  return checkSimple(words.slice(i));
}

function checkSimple(words) {
  let i = 0;
  while (i < words.length && (PREFIX_WORDS.has(words[i]) || ASSIGNMENT_RE.test(words[i]))) i += 1;
  const rest = words.slice(i);
  if (rest.length === 0) return null;
  const name = basename(rest[0]);
  if (name === 'gh') return checkGh(rest);
  if (name === 'git') return checkGit(rest);
  if (name === 'printenv') return checkPrintenv(rest);
  if (name === 'env') return checkEnv(rest);
  return null;
}

/**
 * The first credential-printing form in a raw shell command, or null.
 * @param {string} command
 * @returns {{ form: string, text: string } | null}
 */
export function findCredentialPrint(command) {
  for (const words of simpleCommands(command)) {
    const found = checkSimple(words);
    if (found) return found;
  }
  return null;
}
