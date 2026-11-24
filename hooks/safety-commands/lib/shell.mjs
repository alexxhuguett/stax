// A small, strict reader for the shell commands an agent sends to the Bash tool.
// It splits a command line into simple commands and words the way a POSIX shell would,
// for the subset written in ../README.md ("Shell grammar"). Anything outside that subset
// throws ShellParseError, so the caller can treat the whole command as unparsable (ask)
// instead of guessing what it does.

export class ShellParseError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'ShellParseError';
    this.reason = reason;
  }
}

// Words that start a compound command we do not follow.
const UNSUPPORTED_KEYWORDS = new Set(['case', 'esac', 'select', 'function', 'coproc', '[[', ']]']);
// Keywords that can prefix a simple command and are dropped.
const PREFIX_KEYWORDS = new Set(['!', 'if', 'then', 'else', 'elif', 'while', 'until', 'do', 'time']);
// Keywords that close a compound command and carry no command of their own.
const CLOSING_KEYWORDS = new Set(['fi', 'done']);

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;

// A command substitution whose whole content is `cat <<'DELIM' ... DELIM` (quoted
// delimiter, so nothing inside is expanded) is a literal string. Agents write commit
// messages this way.
const CAT_HEREDOC_RE = /^\s*cat\s+<<-?\s*(['"])([A-Za-z0-9_-]+)\1[ \t]*\n([\s\S]*?)\n[ \t]*\2[ \t]*\n?\s*$/;

/**
 * Parse a command line.
 * Returns { commands, compound }, where `compound` is true when a shell keyword (if, for,
 * while, !, time, ...) was dropped, and each command is
 *   { words: [{ text, unknown, glob, src }], assigns: [{ name, value: {text, unknown, src} }],
 *     stdin: string, sep: string, nested: boolean }
 * `src` is the word as written in the command (quotes and variables kept).
 * `unknown` is true when the shell would change the word at run time (a variable, a
 * command substitution, brace expansion); `glob` is true when it has an unquoted * or ?.
 * `sep` is the operator that ended the command
 * (`&&`, `||`, `;`, `|`, `&`, `\n` or `` at the end). Commands from command substitutions
 * come after the command that contains them, with `nested: true`.
 * Throws ShellParseError for anything outside the subset.
 */
export function parseShell(source, depth = 0) {
  if (typeof source !== 'string') throw new ShellParseError('the command is not a string');
  if (depth > 8) throw new ShellParseError('command substitutions are nested too deeply');
  const s = source;
  const commands = [];
  const nestedCommands = [];
  let i = 0;
  let sawKeyword = false;
  let cmd = newCommand();
  let word = null;
  let redirect = null; // operator waiting for its target word
  const pendingHeredocs = [];

  function newCommand() {
    return { words: [], assigns: [], stdin: '', stdinUnknown: false, sep: '', nested: false, redirects: [] };
  }
  function startWord() {
    if (!word) word = { text: '', unknown: false, glob: false, quoted: false, raw: '', start: i };
  }
  function finishWord() {
    if (!word) return;
    const w = word;
    word = null;
    const src = s.slice(w.start, i); // the word as written, quotes and variables included
    // Brace expansion such as {a,b} or {1..3} in unquoted text changes the words.
    if (/\{[^{}]*(,|\.\.)[^{}]*\}/.test(w.raw)) w.unknown = true;
    if (redirect) {
      if (redirect.op === '<<<') {
        cmd.stdin += w.text + '\n';
        if (w.unknown) cmd.stdinUnknown = true;
      }
      else if (redirect.op === '<<' || redirect.op === '<<-') {
        pendingHeredocs.push({ delim: w.text, quoted: w.quoted, strip: redirect.op === '<<-', command: cmd });
      } else cmd.redirects.push({ op: redirect.op, target: { text: w.text, unknown: w.unknown } });
      redirect = null;
      return;
    }
    // NAME=value before the command, with NAME= unquoted (the value may be quoted:
    // A="1" is an assignment; "A=1" and A"="1 are not).
    const am = cmd.words.length === 0 ? ASSIGN_RE.exec(w.raw) : null;
    if (am && w.text.startsWith(am[0])) {
      const m = am;
      cmd.assigns.push({ name: m[1], value: { text: w.text.slice(m[0].length), unknown: w.unknown, src: src.slice(m[0].length) } });
      return;
    }
    cmd.words.push({ text: w.text, unknown: w.unknown, glob: w.glob, src });
  }
  function finishCommand(sep) {
    finishWord();
    if (redirect) throw new ShellParseError(`a redirection "${redirect.op}" has no target`);
    cmd.sep = sep;
    const head = cmd.words[0];
    if (head && !head.unknown && (PREFIX_KEYWORDS.has(head.text) || CLOSING_KEYWORDS.has(head.text) || head.text === 'for')) {
      sawKeyword = true;
    }
    const cleaned = cleanKeywords(cmd);
    if (cleaned) commands.push(cleaned);
    else if (sep === '|' || sep === '&&' || sep === '||') {
      if (cmd.words.length === 0 && cmd.assigns.length === 0) throw new ShellParseError(`"${sep}" has no command before it`);
    }
    cmd = newCommand();
  }

  function readHeredocBodies() {
    // Called just after a newline: the bodies of pending here-documents follow, in order.
    while (pendingHeredocs.length) {
      const h = pendingHeredocs.shift();
      const lines = [];
      for (;;) {
        if (i >= s.length) throw new ShellParseError(`here-document "${h.delim}" is not terminated`);
        let end = s.indexOf('\n', i);
        if (end === -1) end = s.length;
        let line = s.slice(i, end);
        i = end + 1;
        if (h.strip) line = line.replace(/^\t+/, '');
        if (line === h.delim) break;
        lines.push(line);
      }
      const body = lines.join('\n');
      if (!h.quoted && /\$\(|`/.test(body)) {
        throw new ShellParseError('an unquoted here-document runs command substitutions');
      }
      h.command.stdin += body + '\n';
    }
  }

  // Find the end of $( ... ) starting just after "$(". Returns the index of ")".
  function matchParen(start) {
    let j = start;
    let d = 1;
    const heredocs = [];
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'") {
        const e = s.indexOf("'", j + 1);
        if (e === -1) throw new ShellParseError('unbalanced single quote');
        j = e + 1;
        continue;
      }
      if (c === '"') {
        j = skipDouble(j + 1);
        continue;
      }
      if (c === '`') {
        const e = findBacktick(j + 1);
        j = e + 1;
        continue;
      }
      if (c === '<' && s[j + 1] === '<' && s[j + 2] !== '<') {
        const m = /^<<-?[ \t]*(['"]?)([A-Za-z0-9_-]+)\1/.exec(s.slice(j));
        if (m) {
          heredocs.push({ delim: m[2], strip: m[0].startsWith('<<-') });
          j += m[0].length;
          continue;
        }
      }
      if (c === '\n' && heredocs.length) {
        j += 1;
        while (heredocs.length) {
          const h = heredocs.shift();
          for (;;) {
            if (j >= s.length) throw new ShellParseError(`here-document "${h.delim}" is not terminated`);
            let end = s.indexOf('\n', j);
            if (end === -1) end = s.length;
            let line = s.slice(j, end);
            j = end + 1;
            if (h.strip) line = line.replace(/^\t+/, '');
            if (line.trim() === h.delim) break;
          }
        }
        continue;
      }
      if (c === '(') d += 1;
      else if (c === ')') {
        d -= 1;
        if (d === 0) return j;
      }
      j += 1;
    }
    throw new ShellParseError('unbalanced "$("');
  }

  function skipDouble(j) {
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '"') return j + 1;
      if (c === '$' && s[j + 1] === '(') { j = matchParen(j + 2) + 1; continue; }
      if (c === '`') { j = findBacktick(j + 1) + 1; continue; }
      j += 1;
    }
    throw new ShellParseError('unbalanced double quote');
  }

  function findBacktick(j) {
    while (j < s.length) {
      if (s[j] === '\\') { j += 2; continue; }
      if (s[j] === '`') return j;
      j += 1;
    }
    throw new ShellParseError('unbalanced backtick');
  }

  function substitution(content) {
    const m = CAT_HEREDOC_RE.exec(content);
    if (m) return { text: m[3], unknown: false };
    const inner = parseShell(content, depth + 1);
    for (const c of inner.commands) nestedCommands.push({ ...c, nested: true });
    return { text: '', unknown: true };
  }

  // Handle "$" at s[i]; appends to the current word. Returns the new index.
  function dollar(j, inDouble) {
    const n = s[j + 1];
    if (n === '(') {
      if (s[j + 2] === '(') throw new ShellParseError('arithmetic expansion "$((" is not supported');
      const end = matchParen(j + 2);
      const r = substitution(s.slice(j + 2, end));
      word.text += r.text;
      if (r.unknown) word.unknown = true;
      return end + 1;
    }
    if (n === '{') {
      const end = s.indexOf('}', j + 2);
      if (end === -1) throw new ShellParseError('unbalanced "${"');
      word.unknown = true;
      return end + 1;
    }
    if (!inDouble && n === "'") {
      // ANSI-C quoting: the value depends on escape processing we do not do.
      let k = j + 2;
      while (k < s.length && s[k] !== "'") k += s[k] === '\\' ? 2 : 1;
      if (k >= s.length) throw new ShellParseError("unbalanced \"$'\"");
      word.unknown = true;
      word.quoted = true;
      return k + 1;
    }
    if (!inDouble && n === '"') return j + 1; // $"..." is a double-quoted string
    if (n !== undefined && /[A-Za-z_]/.test(n)) {
      let k = j + 1;
      while (k < s.length && /[A-Za-z0-9_]/.test(s[k])) k += 1;
      word.unknown = true;
      return k;
    }
    if (n !== undefined && /[0-9@*#?$!-]/.test(n)) {
      word.unknown = true;
      return j + 2;
    }
    word.text += '$';
    return j + 1;
  }

  while (i < s.length) {
    const c = s[i];

    if (c === '\\') {
      if (s[i + 1] === '\n') { i += 2; continue; }
      if (i + 1 >= s.length) throw new ShellParseError('the command ends with a backslash');
      startWord();
      word.text += s[i + 1];
      word.quoted = true;
      i += 2;
      continue;
    }
    if (c === "'") {
      const e = s.indexOf("'", i + 1);
      if (e === -1) throw new ShellParseError('unbalanced single quote');
      startWord();
      word.text += s.slice(i + 1, e);
      word.quoted = true;
      i = e + 1;
      continue;
    }
    if (c === '"') {
      startWord();
      word.quoted = true;
      let j = i + 1;
      for (;;) {
        if (j >= s.length) throw new ShellParseError('unbalanced double quote');
        const d = s[j];
        if (d === '"') { j += 1; break; }
        if (d === '\\') {
          const n = s[j + 1];
          if (n === '\n') { j += 2; continue; }
          if (n === '$' || n === '`' || n === '"' || n === '\\') { word.text += n; j += 2; continue; }
          word.text += '\\';
          j += 1;
          continue;
        }
        if (d === '$') { j = dollar(j, true); continue; }
        if (d === '`') {
          const e = findBacktick(j + 1);
          const r = substitution(s.slice(j + 1, e).replace(/\\([`\\$])/g, '$1'));
          if (r.unknown) word.unknown = true;
          j = e + 1;
          continue;
        }
        word.text += d;
        j += 1;
      }
      i = j;
      continue;
    }
    if (c === '$') {
      startWord();
      i = dollar(i, false);
      continue;
    }
    if (c === '`') {
      startWord();
      const e = findBacktick(i + 1);
      const r = substitution(s.slice(i + 1, e).replace(/\\([`\\$])/g, '$1'));
      if (r.unknown) word.unknown = true;
      i = e + 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      finishWord();
      i += 1;
      continue;
    }
    if (c === '\n') {
      finishCommand('\n');
      i += 1;
      readHeredocBodies();
      continue;
    }
    if (c === '#' && !word) {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (c === '(' || c === ')') {
      if ((s[i - 1] === '<' || s[i - 1] === '>') && c === '(') throw new ShellParseError('process substitution is not supported');
      throw new ShellParseError('subshells and parentheses are not supported');
    }
    if (c === '<' || c === '>') {
      // A word made only of digits right before is a file descriptor number.
      if (word && !word.quoted && /^[0-9]+$/.test(word.text) && !word.unknown) word = null;
      else finishWord();
      if (s[i + 1] === '(') throw new ShellParseError('process substitution is not supported');
      const m = /^(<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)/.exec(s.slice(i));
      const op = m[1];
      i += op.length;
      if (op === '>&' || op === '<&') {
        const fd = /^[ \t]*([0-9]+-?|-)(?=$|[\s;&|<>])/.exec(s.slice(i));
        if (fd) { i += fd[0].length; continue; }
      }
      if (redirect) throw new ShellParseError(`a redirection "${redirect.op}" has no target`);
      redirect = { op };
      continue;
    }
    if (c === '&') {
      if (s[i + 1] === '>') {
        finishWord();
        const op = s[i + 2] === '>' ? '&>>' : '&>';
        i += op.length;
        redirect = { op };
        continue;
      }
      if (s[i + 1] === '&') { finishCommand('&&'); i += 2; continue; }
      finishCommand('&');
      i += 1;
      continue;
    }
    if (c === '|') {
      if (s[i + 1] === '|') { finishCommand('||'); i += 2; continue; }
      if (s[i + 1] === '&') { finishCommand('|'); i += 2; continue; }
      finishCommand('|');
      i += 1;
      continue;
    }
    if (c === ';') {
      if (s[i + 1] === ';') throw new ShellParseError('";;" (case) is not supported');
      finishCommand(';');
      i += 1;
      continue;
    }
    // An ordinary character.
    startWord();
    if (c === '*' || c === '?') word.glob = true; // a glob the shell may expand
    if (c === '~' && word.text === '' && !word.quoted) word.tilde = true;
    word.text += c;
    word.raw += c;
    i += 1;
  }
  finishCommand('');
  if (pendingHeredocs.length) throw new ShellParseError(`here-document "${pendingHeredocs[0].delim}" has no body`);

  return { commands: [...commands, ...nestedCommands], compound: sawKeyword };
}

// Drop shell keywords that only wrap a simple command; reject the ones we don't follow.
function cleanKeywords(cmd) {
  const words = [...cmd.words];
  while (words.length && !words[0].unknown && PREFIX_KEYWORDS.has(words[0].text)) words.shift();
  // Mutate in place: pending here-documents keep a reference to this object.
  cmd.words = words;
  if (words.length === 0) {
    if (cmd.assigns.length === 0 && !cmd.stdin && cmd.redirects.length === 0) return null;
    return cmd;
  }
  const first = words[0];
  if (!first.unknown) {
    if (UNSUPPORTED_KEYWORDS.has(first.text)) throw new ShellParseError(`"${first.text}" is not supported`);
    if (first.text === '{' || first.text === '}') throw new ShellParseError('command groups "{ ... }" are not supported');
    if (CLOSING_KEYWORDS.has(first.text) && words.length === 1) return null;
    if (first.text === 'for') {
      // "for NAME in WORDS" only sets a variable; its body follows after "; do".
      if (words.length < 2 || !NAME_RE.test(words[1].text)) throw new ShellParseError('"for" without a loop variable');
      return null;
    }
  }
  return cmd;
}
