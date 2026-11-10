// A small reader for POSIX shell command text: which files a command would write.
//
// It is a guardrail, not a sandbox (see README.md, "Limits"). It reads quotes, escapes,
// command and process substitution, `bash -c` / `eval` strings, heredocs and
// redirections, and knows the common commands that change files. Anything it can't read
// with confidence (a target built at run time, a command name in a variable, an
// unterminated quote) is reported as a problem, so the caller can block it.

import path from 'node:path';

export class ShellSyntaxError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ShellSyntaxError';
  }
}

const MAX_DEPTH = 16;
const DOLLAR_START = /[A-Za-z_0-9{@*#?$!-]/;

function newWord() {
  return { text: '', dynamic: false, glob: false, tilde: false, quoted: false };
}

function scanBacktick(src, i) {
  while (i < src.length) {
    if (src[i] === '\\') i += 2;
    else if (src[i] === '`') return i;
    else i++;
  }
  throw new ShellSyntaxError('unterminated backtick');
}

function scanDouble(src, i) {
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') i += 2;
    else if (c === '"') return i;
    else if (c === '$' && src[i + 1] === '(') i = scanParen(src, i + 2) + 1;
    else if (c === '`') i = scanBacktick(src, i + 1) + 1;
    else i++;
  }
  throw new ShellSyntaxError('unterminated double quote');
}

// i is just after "("; returns the index of the matching ")".
function scanParen(src, i) {
  let depth = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) throw new ShellSyntaxError('unterminated single quote');
      i = j + 1;
      continue;
    }
    if (c === '"') {
      i = scanDouble(src, i + 1) + 1;
      continue;
    }
    if (c === '`') {
      i = scanBacktick(src, i + 1) + 1;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
    i++;
  }
  throw new ShellSyntaxError('unterminated "(" or "$("');
}

// Skips the heredoc bodies that start after a newline. A body whose delimiter is not
// quoted still runs command substitutions, so those are handed to `sub`.
function skipHeredocs(src, i, heredocs, sub) {
  for (const h of heredocs) {
    const bodyStart = i;
    let bodyEnd = i;
    for (;;) {
      if (i >= src.length) {
        bodyEnd = src.length;
        break;
      }
      const nl = src.indexOf('\n', i);
      const end = nl < 0 ? src.length : nl;
      let line = src.slice(i, end).replace(/\r$/, '');
      if (h.strip) line = line.replace(/^\t+/, '');
      bodyEnd = i;
      i = nl < 0 ? src.length : nl + 1;
      if (line === h.delim) break;
    }
    if (!h.quoted) substitutionsIn(src.slice(bodyStart, bodyEnd), sub);
  }
  return i;
}

function substitutionsIn(text, sub) {
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '$' && text[i + 1] === '(') {
      const j = scanParen(text, i + 2);
      sub(text.slice(i + 2, j));
      i = j + 1;
    } else if (text[i] === '`') {
      const j = scanBacktick(text, i + 1);
      sub(text.slice(i + 1, j));
      i = j + 1;
    } else i++;
  }
}

function lexInto(src, out, depth) {
  if (depth > MAX_DEPTH) throw new ShellSyntaxError('command nested too deeply');
  const sub = (inner) => lexInto(inner, out, depth + 1);
  let cmd = { words: [], redirects: [] };
  let word = null;
  let pending = null;
  let heredocs = [];
  const start = () => {
    if (!word) word = newWord();
    return word;
  };
  const endWord = () => {
    if (!word) return;
    if (pending) {
      if (pending.op === '<<' || pending.op === '<<-') heredocs.push({ delim: word.text, strip: pending.op === '<<-', quoted: word.quoted });
      cmd.redirects.push({ ...pending, target: word });
      pending = null;
    } else {
      cmd.words.push(word);
    }
    word = null;
  };
  const endCmd = () => {
    endWord();
    if (pending) throw new ShellSyntaxError(`redirection "${pending.op}" has no target`);
    if (cmd.words.length || cmd.redirects.length) out.push(cmd);
    cmd = { words: [], redirects: [] };
  };

  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] === '\n') {
        i += 2;
        continue;
      }
      if (i + 1 < n) {
        const w = start();
        w.text += src[i + 1];
        w.quoted = true;
      }
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) throw new ShellSyntaxError('unterminated single quote');
      const w = start();
      w.text += src.slice(i + 1, j);
      w.quoted = true;
      i = j + 1;
      continue;
    }
    if (c === '"') {
      const w = start();
      w.quoted = true;
      i++;
      for (;;) {
        if (i >= n) throw new ShellSyntaxError('unterminated double quote');
        const d = src[i];
        if (d === '"') {
          i++;
          break;
        }
        if (d === '\\') {
          const e = src[i + 1];
          if (e === '\n') i += 2;
          else if (e !== undefined && '$`"\\'.includes(e)) {
            w.text += e;
            i += 2;
          } else {
            w.text += d;
            i++;
          }
          continue;
        }
        if (d === '$' && src[i + 1] === '(') {
          const j = scanParen(src, i + 2);
          sub(src.slice(i + 2, j));
          w.dynamic = true;
          i = j + 1;
          continue;
        }
        if (d === '`') {
          const j = scanBacktick(src, i + 1);
          sub(src.slice(i + 1, j));
          w.dynamic = true;
          i = j + 1;
          continue;
        }
        if (d === '$' && src[i + 1] !== undefined && DOLLAR_START.test(src[i + 1])) w.dynamic = true;
        w.text += d;
        i++;
      }
      continue;
    }
    if (c === '$') {
      const w = start();
      const d = src[i + 1];
      if (d === '(') {
        const j = scanParen(src, i + 2);
        sub(src.slice(i + 2, j));
        w.dynamic = true;
        i = j + 1;
        continue;
      }
      if (d === "'") {
        let j = i + 2;
        while (j < n && src[j] !== "'") j += src[j] === '\\' ? 2 : 1;
        if (j >= n) throw new ShellSyntaxError('unterminated $\'...\' string');
        w.text += src.slice(i + 2, j);
        w.dynamic = true;
        i = j + 1;
        continue;
      }
      if (d !== undefined && DOLLAR_START.test(d)) w.dynamic = true;
      w.text += c;
      i++;
      continue;
    }
    if (c === '`') {
      const j = scanBacktick(src, i + 1);
      sub(src.slice(i + 1, j));
      start().dynamic = true;
      i = j + 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
      continue;
    }
    if (c === '\n') {
      endCmd();
      i = skipHeredocs(src, i + 1, heredocs, sub);
      heredocs = [];
      continue;
    }
    if (c === '#' && !word) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if ((c === '>' || c === '<') && src[i + 1] === '(') {
      // Process substitution: the inner command runs; the word is a /dev/fd path.
      const j = scanParen(src, i + 2);
      sub(src.slice(i + 2, j));
      start().dynamic = true;
      i = j + 1;
      continue;
    }
    if (c === '>' || c === '<' || (c === '&' && src[i + 1] === '>')) {
      let fd = null;
      if (word && !pending && /^[0-9]+$/.test(word.text) && !word.quoted && !word.dynamic) {
        fd = word.text;
        word = null;
      } else {
        endWord();
      }
      if (pending) throw new ShellSyntaxError(`redirection "${pending.op}" has no target`);
      let op;
      if (c === '&') op = src.startsWith('&>>', i) ? '&>>' : '&>';
      else if (c === '>') {
        op = src.startsWith('>>', i) ? '>>' : src.startsWith('>|', i) ? '>|' : src.startsWith('>&', i) ? '>&' : '>';
      } else {
        op = src.startsWith('<<<', i)
          ? '<<<'
          : src.startsWith('<<-', i)
            ? '<<-'
            : src.startsWith('<<', i)
              ? '<<'
              : src.startsWith('<&', i)
                ? '<&'
                : src.startsWith('<>', i)
                  ? '<>'
                  : '<';
      }
      pending = { op, fd };
      i += op.length;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      endCmd();
      i++;
      if ((c === '&' || c === '|' || c === ';') && (src[i] === c || (c === '|' && src[i] === '&'))) i++;
      continue;
    }
    const w = start();
    if (c === '~' && w.text === '' && !w.quoted) w.tilde = true;
    if ('*?[{}'.includes(c)) w.glob = true;
    w.text += c;
    i++;
  }
  endCmd();
}

/** Splits command text into simple commands: { words, redirects }. Throws ShellSyntaxError. */
export function parseShell(src) {
  const out = [];
  lexInto(String(src), out, 0);
  return out;
}

// ---- What each command writes ----

const KEYWORDS = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', 'case', 'esac', 'function', 'select', 'time', 'coproc']);
const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>']);
const TARGET_DIR_OPTS = ['-t', '--target-directory'];

const WRITERS = {
  rm: { mode: 'all' },
  rmdir: { mode: 'all' },
  unlink: { mode: 'all' },
  shred: { mode: 'all', argOpts: ['-n', '-s', '--iterations', '--size'] },
  touch: { mode: 'all', argOpts: ['-r', '-d', '-t'] },
  mkdir: { mode: 'all', argOpts: ['-m'] },
  mkfifo: { mode: 'all', argOpts: ['-m'] },
  truncate: { mode: 'all', argOpts: ['-s', '-r'] },
  tee: { mode: 'all' },
  chmod: { mode: 'skipFirst', isOption: (t) => t.startsWith('--') || /^-[RvcfhHLP]+$/.test(t) },
  chown: { mode: 'skipFirst' },
  chgrp: { mode: 'skipFirst' },
  mv: { mode: 'all', targetOpts: TARGET_DIR_OPTS, argOpts: ['-S', '--suffix'] },
  cp: { mode: 'dest', targetOpts: TARGET_DIR_OPTS, argOpts: ['-S', '--suffix'] },
  ln: { mode: 'dest', targetOpts: TARGET_DIR_OPTS, argOpts: ['-S', '--suffix'] },
  install: { mode: 'dest', targetOpts: TARGET_DIR_OPTS, argOpts: ['-m', '-o', '-g', '-S', '--mode', '--owner', '--group', '--suffix'] },
  rsync: { mode: 'dest', argOpts: ['-e', '--rsh', '--exclude', '--include', '--filter', '-f'] },
  scp: { mode: 'dest', argOpts: ['-P', '-i', '-o', '-F', '-c', '-l', '-S', '-J'] },
};

const WRAPPERS = {
  sudo: { argOpts: ['-u', '-g', '-h', '-p', '-C', '-U', '-r', '-t', '-T', '-D'] },
  doas: { argOpts: ['-u', '-C'] },
  env: { argOpts: ['-u', '--unset'], assignments: true },
  command: {},
  builtin: {},
  exec: { argOpts: ['-a'] },
  nohup: {},
  nice: { argOpts: ['-n', '--adjustment'] },
  ionice: { argOpts: ['-c', '-n', '-p'] },
  stdbuf: { argOpts: ['-i', '-o', '-e'] },
  timeout: { argOpts: ['-s', '-k', '--signal', '--kill-after'], positional: 1 },
  caffeinate: { argOpts: ['-t', '-w'] },
};

const XARGS_ARG_OPTS = ['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--max-lines', '--delimiter', '--arg-file', '--replace'];
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

const GIT_READ = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'ls-remote', 'blame',
  'annotate', 'grep', 'cat-file', 'describe', 'shortlog', 'rev-list', 'merge-base', 'name-rev',
  'for-each-ref', 'show-ref', 'fetch', 'version', 'help', 'var', 'count-objects', 'check-ignore',
  'check-attr', 'check-ref-format', 'verify-commit', 'verify-tag', 'diff-tree', 'diff-files',
  'diff-index', 'whatchanged', 'show-branch', 'cherry', 'range-diff',
]);
const GIT_GLOBAL_ARG_OPTS = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'];
const GIT_SUB_READ_FORMS = {
  stash: ['list', 'show'],
  worktree: ['list'],
  remote: ['-v', '--verbose', 'get-url', 'show'],
  reflog: ['show'],
  submodule: ['status'],
  notes: ['list', 'show'],
};
const GIT_BRANCH_WRITE_OPTS = new Set(['-d', '-D', '-m', '-M', '-c', '-C', '-f', '-u', '--delete', '--move', '--copy', '--force', '--set-upstream-to', '--unset-upstream', '--edit-description', '--track', '--no-track']);
const GIT_CONFIG_READ_OPTS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l']);

function derived(w, text) {
  return { ...w, text, tilde: text.startsWith('~'), glob: w.glob && /[*?[{}]/.test(text) };
}

function isAssignment(w) {
  return /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.text);
}

function nameOf(w) {
  return w.text.includes('/') ? path.posix.basename(w.text) : w.text;
}

/** Splits arguments into operands and option-given target directories. */
function operands(args, spec = {}) {
  const argOpts = spec.argOpts || [];
  const targetOpts = spec.targetOpts || [];
  const ops = [];
  const targetDirs = [];
  let endOpts = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    const t = w.text;
    if (!endOpts && t === '--') {
      endOpts = true;
      continue;
    }
    const isOpt = !endOpts && t.length > 1 && t[0] === '-' && (!spec.isOption || spec.isOption(t));
    if (!isOpt) {
      ops.push(w);
      continue;
    }
    const eq = t.indexOf('=');
    if (t.startsWith('--') && eq > 0) {
      if (targetOpts.includes(t.slice(0, eq))) targetDirs.push(derived(w, t.slice(eq + 1)));
      continue;
    }
    if (targetOpts.includes(t)) {
      if (args[i + 1]) targetDirs.push(args[i + 1]);
      i++;
      continue;
    }
    if (argOpts.includes(t)) {
      i++;
      continue;
    }
    const attached = targetOpts.find((o) => o.length === 2 && !t.startsWith('--') && t.startsWith(o) && t.length > 2);
    if (attached) targetDirs.push(derived(w, t.slice(2)));
  }
  return { ops, targetDirs };
}

function unwrap(args, spec) {
  let i = 0;
  let positional = spec.positional || 0;
  while (i < args.length) {
    const t = args[i].text;
    if (t === '--') {
      i++;
      break;
    }
    if (t.length > 1 && t[0] === '-') {
      i += (spec.argOpts || []).includes(t) ? 2 : 1;
      continue;
    }
    if (spec.assignments && isAssignment(args[i])) {
      i++;
      continue;
    }
    if (positional > 0) {
      positional--;
      i++;
      continue;
    }
    break;
  }
  return args.slice(i);
}

function gitProblem(args) {
  let i = 0;
  while (i < args.length) {
    const t = args[i].text;
    if (GIT_GLOBAL_ARG_OPTS.includes(t)) {
      i += 2;
      continue;
    }
    if (t.startsWith('-')) {
      i++;
      continue;
    }
    break;
  }
  if (i >= args.length) return null;
  if (args[i].dynamic) return 'a git subcommand built at run time';
  const sub = args[i].text;
  const rest = args.slice(i + 1).map((w) => w.text);
  if (GIT_READ.has(sub)) {
    if (rest.some((t) => t === '--output' || t.startsWith('--output=') || t === '-o')) return `git ${sub} --output writes a file`;
    return null;
  }
  if (sub === 'config') {
    if (rest.some((t) => GIT_CONFIG_READ_OPTS.has(t)) || rest[0] === 'get' || rest[0] === 'list') return null;
  } else if (sub === 'branch') {
    if (rest.every((t) => t.startsWith('-') && !GIT_BRANCH_WRITE_OPTS.has(t.split('=')[0]))) return null;
  } else if (sub === 'tag') {
    if (rest.length === 0 || rest[0] === '-l' || rest[0] === '--list') return null;
  } else if (Object.hasOwn(GIT_SUB_READ_FORMS, sub)) {
    if ((rest.length === 0 && sub !== 'stash' && sub !== 'notes') || GIT_SUB_READ_FORMS[sub].includes(rest[0])) return null;
  }
  return `git ${sub} changes the repository or its files`;
}

/**
 * Looks at one simple command (its words). Adds file targets and problems to `res`.
 * Returns true when the command is one that writes files.
 */
function analyze(words, res, depth) {
  let k = 0;
  while (k < words.length && ((KEYWORDS.has(words[k].text) && !words[k].quoted) || isAssignment(words[k]))) k++;
  if (k >= words.length) return false;
  const head = words[k];
  const args = words.slice(k + 1);

  for (const w of args) {
    const t = w.text;
    if (t === '--fix' || t === '--write' || t.startsWith('--fix=') || t.startsWith('--write=')) {
      res.problems.push(`"${t}" rewrites files in place`);
    }
  }
  if (head.dynamic) {
    res.problems.push('the command name is built at run time');
    return true;
  }
  const name = nameOf(head);

  if (Object.hasOwn(WRAPPERS, name)) {
    if (name === 'env' && args.some((w) => /^(?:-S|--split-string|-C|--chdir)/.test(w.text))) {
      res.problems.push('env -S or -C hides what runs where');
      return true;
    }
    return analyze(unwrap(args, WRAPPERS[name]), res, depth);
  }
  if (name === 'cd' || name === 'pushd' || name === 'popd') {
    res.changesDir = true;
    return false;
  }
  if (name === 'xargs') {
    const inner = unwrap(args, { argOpts: XARGS_ARG_OPTS });
    const scratch = { targets: [], problems: [], changesDir: false };
    if (inner.length && analyze(inner, scratch, depth)) {
      res.problems.push(`xargs passes file names to ${nameOf(inner[0])}`);
      return true;
    }
    res.problems.push(...scratch.problems);
    return false;
  }
  if (name === 'find') {
    let writes = false;
    for (let i = 0; i < args.length; i++) {
      const t = args[i].text;
      if (t === '-delete') {
        res.problems.push('find -delete removes files');
        writes = true;
      } else if (['-fprint', '-fprint0', '-fprintf', '-fls'].includes(t) && args[i + 1]) {
        res.targets.push({ word: args[i + 1], what: `find ${t}` });
        writes = true;
      } else if (['-exec', '-execdir', '-ok', '-okdir'].includes(t)) {
        let j = i + 1;
        while (j < args.length && args[j].text !== ';' && args[j].text !== '+') j++;
        const inner = args.slice(i + 1, j);
        const scratch = { targets: [], problems: [], changesDir: false };
        if (inner.length && analyze(inner, scratch, depth)) {
          res.problems.push(`find ${t} runs ${nameOf(inner[0])} on the files it finds`);
          writes = true;
        } else {
          res.problems.push(...scratch.problems);
        }
        i = j;
      }
    }
    return writes;
  }
  if (SHELLS.has(name)) {
    const ci = args.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w.text));
    if (ci < 0) return false;
    const script = args.slice(ci + 1).find((w) => !w.text.startsWith('-'));
    if (!script) return false;
    if (script.dynamic) {
      res.problems.push(`${name} -c runs a script built at run time`);
      return true;
    }
    return collect(script.text, res, depth + 1);
  }
  if (name === 'eval') {
    if (args.some((w) => w.dynamic)) {
      res.problems.push('eval runs a script built at run time');
      return true;
    }
    return collect(args.map((w) => w.text).join(' '), res, depth + 1);
  }
  if (name === 'patch') {
    res.problems.push('patch rewrites files');
    return true;
  }
  if (name === 'git') {
    const p = gitProblem(args);
    if (p) res.problems.push(p);
    return p !== null;
  }
  if (name === 'sed') return analyzeSed(args, res);
  if (name === 'perl' || name === 'ruby') {
    if (args.some((w) => /^-[pnlaswWtTuUcv0-9]*i/.test(w.text))) {
      res.problems.push(`${name} -i edits files in place`);
      return true;
    }
    return false;
  }
  if (name === 'dd') {
    let writes = false;
    for (const w of args) {
      if (w.text.startsWith('of=')) {
        res.targets.push({ word: derived(w, w.text.slice(3)), what: 'dd of=' });
        writes = true;
      }
    }
    return writes;
  }
  if (name === 'curl') {
    let writes = false;
    for (let i = 0; i < args.length; i++) {
      const t = args[i].text;
      if (t === '-O' || t === '--remote-name' || t === '--remote-name-all' || /^-[A-Za-z]*O[A-Za-z]*$/.test(t)) {
        res.problems.push('curl -O saves into the current folder');
        writes = true;
      } else if (t === '--output' || /^-[A-Za-z]*o$/.test(t)) {
        if (args[i + 1]) res.targets.push({ word: args[i + 1], what: 'curl --output' });
        writes = true;
        i++;
      } else if (t.startsWith('--output=')) {
        res.targets.push({ word: derived(args[i], t.slice(9)), what: 'curl --output' });
        writes = true;
      }
    }
    return writes;
  }
  if (Object.hasOwn(WRITERS, name)) {
    const spec = WRITERS[name];
    const { ops, targetDirs } = operands(args, spec);
    let targets;
    let mode = spec.mode;
    if (mode === 'skipFirst' && args.some((w) => w.text.startsWith('--reference'))) mode = 'all';
    if (mode === 'all') targets = [...ops, ...targetDirs];
    else if (mode === 'skipFirst') targets = ops.slice(1);
    else if (targetDirs.length) targets = targetDirs;
    else if (ops.length === 1 && name === 'ln') targets = [{ ...newWord(), text: '.' }];
    else targets = ops.slice(-1);
    for (const word of targets) res.targets.push({ word, what: name });
    return true;
  }
  return false;
}

function analyzeSed(args, res) {
  let inPlace = false;
  let hasScriptOpt = false;
  const ops = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (t === '--in-place' || t.startsWith('--in-place=')) {
      inPlace = true;
      continue;
    }
    if (t === '--expression' || t === '--file' || t === '-l' || t === '--line-length') {
      if (t !== '-l' && t !== '--line-length') hasScriptOpt = true;
      i++;
      continue;
    }
    if (t.startsWith('--expression=') || t.startsWith('--file=')) {
      hasScriptOpt = true;
      continue;
    }
    if (t.startsWith('--')) continue;
    if (/^-[A-Za-z]/.test(t)) {
      if (t.startsWith('-i')) {
        inPlace = true; // -i, -i.bak, -iSUFFIX (the rest is a suffix)
        continue;
      }
      if (t.includes('i')) inPlace = true;
      const last = t[t.length - 1];
      if (last === 'e' || last === 'f') {
        hasScriptOpt = true;
        i++;
      }
      continue;
    }
    ops.push(args[i]);
  }
  if (!inPlace) return false;
  let files = ops;
  // BSD sed: `-i ''` (an empty suffix word); then the script, unless -e or -f gave it.
  if (files.length && files[0].text === '') files = files.slice(1);
  if (!hasScriptOpt) files = files.slice(1);
  for (const word of files) res.targets.push({ word, what: 'sed -i' });
  return true;
}

function collect(src, res, depth) {
  if (depth > MAX_DEPTH) throw new ShellSyntaxError('command nested too deeply');
  let writes = false;
  for (const cmd of parseShell(src)) {
    for (const r of cmd.redirects) {
      if (WRITE_REDIRECTS.has(r.op)) {
        res.targets.push({ word: r.target, what: `redirection ${r.op}` });
        writes = true;
      } else if (r.op === '>&' && !(/^(?:[0-9]+|-)$/.test(r.target.text) && !r.target.dynamic)) {
        res.targets.push({ word: r.target, what: 'redirection >&' });
        writes = true;
      }
    }
    if (analyze(cmd.words, res, depth)) writes = true;
  }
  return writes;
}

/**
 * What a shell command would write.
 * @returns {{ targets: {word: object, what: string}[], problems: string[], changesDir: boolean }}
 *   targets: paths to check (word.text as written; word.dynamic / glob / tilde flags);
 *   problems: writes that can't be checked and must be refused;
 *   changesDir: the command changes folder, so relative targets can't be placed.
 * @throws {ShellSyntaxError} on text it can't read
 */
export function fileWrites(src) {
  const res = { targets: [], problems: [], changesDir: false };
  collect(src, res, 0);
  return res;
}
