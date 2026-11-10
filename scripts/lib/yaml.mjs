// Parser for the stax YAML subset: a block-only grammar defined by allow-lists
// (see docs/conventions.md, "The stax YAML subset"). If an input is not in the
// grammar it is rejected with a YamlError naming the line; the parser never guesses.
//
// Plain (unquoted) values are classified by their first character against written
// allow-lists. The parser never matches YAML's own number, bool or null patterns:
// whatever is not explicitly allowed must be quoted.

export class YamlError extends Error {
  constructor(line, message) {
    super(`line ${line}: ${message}`);
    this.name = 'YamlError';
    this.line = line;
    this.reason = message;
  }
}

// ---- The grammar (the same patterns are written out in docs/conventions.md) ----

// key = [A-Za-z_][A-Za-z0-9_-]*, and not a word in TYPED_WORD_RE.
export const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

// The closed word list: these words, in any letter case, are never plain strings
// and never keys. Only exact lowercase true, false and null are typed values.
export const TYPED_WORD_RE = /^(?:true|false|null|yes|no|on|off|y|n)$/i;

// Plain values whose first character is a digit, "+" or "-": only these three.
// INT_RE is typed as a number only within Number.isSafeInteger (-(2^53 - 1) to
// 2^53 - 1); a larger one is rejected, quote it.
export const INT_RE = /^(?:0|-?[1-9][0-9]*)$/; // typed as a number
export const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/; // kept as a string
export const VERSION_RE = /^(?=[0-9.]*\.)[0-9][0-9.]*-[A-Za-z0-9.-]+$/; // kept as a string

// Plain values whose first character is ".": an ASCII letter second, then TEXT,
// and not one of DOT_WORDS (.inf and .nan in any letter case).
export const DOT_START_RE = /^\.[A-Za-z]/;
export const DOT_WORDS_RE = /^\.(?:inf|nan)$/i;

// Plain values whose first character is an ASCII letter, "_", "/" or a Unicode letter.
export const WORD_START_RE = /^(?:[A-Za-z_/]|\p{L})/u;

// TEXT: the characters every plain value outside the digit branch is made of.
// CHAR = an ASCII letter or digit, one of _ . / * + @ = % -, or a Unicode letter,
//        combining mark or number
// WORD = CHAR+ ( ":" CHAR+ )*        a colon only between two CHARs
// TEXT = WORD ( " "+ WORD )*         words separated by one or more U+0020 spaces
const CHAR = String.raw`[A-Za-z0-9_./*+@=%\p{L}\p{M}\p{N}-]`;
const WORD = String.raw`${CHAR}+(?::${CHAR}+)*`;
export const TEXT_RE = new RegExp(String.raw`^${WORD}(?: +${WORD})*$`, 'u');

// Inside single- and double-quoted strings: one character of the accepted set, every
// character except the control characters U+0000-U+0008, U+000A-U+001F, U+007F-U+009F
// (tab is allowed) and the line terminators U+2028 and U+2029 (CR and LF are controls).
// Anything else is rejected with an error naming the character, in every context.
export const QUOTED_CHAR_RE = /^[^\x00-\x08\x0A-\x1F\x7F-\x9F\u2028\u2029]$/u;

// Outside quotes, U+0020 is the only whitespace allowed; every other whitespace,
// separator, control or format character is rejected.
const BAD_CHAR_RE = /[\p{Cc}\p{Cf}\p{Z}]/u;
const CHAR_NAMES = {
  0x09: 'tab', 0x0a: 'line feed', 0x0b: 'vertical tab', 0x0c: 'form feed', 0x0d: 'carriage return',
  0x85: 'next line', 0xa0: 'no-break space', 0x1680: 'ogham space mark', 0x200b: 'zero width space',
  0x2028: 'line separator', 0x2029: 'paragraph separator', 0x202f: 'narrow no-break space',
  0x205f: 'medium mathematical space', 0x3000: 'ideographic space', 0xfeff: 'zero width no-break space',
};

const charLabel = (cp) => {
  const code = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  return CHAR_NAMES[cp] ? `${code} (${CHAR_NAMES[cp]})` : code;
};

const notInQuotes = (cp) => `character ${charLabel(cp)} is not allowed inside a quoted string`;

/**
 * Classify a plain value (comment already removed).
 * @returns {{ value: unknown } | { error: string }}
 */
export function classifyPlain(s) {
  const c = s[0];
  if (/[0-9+-]/.test(c)) {
    if (INT_RE.test(s)) {
      const n = Number(s);
      return Number.isSafeInteger(n) ? { value: n } : { error: `integer "${s}" is out of range; quote it to keep it as text` };
    }
    if (DATE_RE.test(s) || VERSION_RE.test(s)) return { value: s };
    if (/^-?0[0-9]/.test(s)) return { error: `integer "${s}" has a leading zero; quote it to keep it as text` };
    return {
      error: `plain value "${s}" starts with a digit, "+" or "-" but is not a plain integer, a date (YYYY-MM-DD) or a suffixed version (0.1.0-dev); other number formats are not supported, quote it`,
    };
  }
  if (c === '.') {
    if (!DOT_START_RE.test(s) || DOT_WORDS_RE.test(s)) {
      return { error: `plain value "${s}" starts with "." but not with "." and an ASCII letter, or is .inf/.nan; quote it` };
    }
    return TEXT_RE.test(s) ? { value: s } : { error: outside(s) };
  }
  if (WORD_START_RE.test(s)) {
    if (s === 'true') return { value: true };
    if (s === 'false') return { value: false };
    if (s === 'null') return { value: null };
    if (TYPED_WORD_RE.test(s)) {
      return { error: `ambiguous value "${s}": only exact lowercase true, false and null are typed; quote it to keep it as text` };
    }
    return TEXT_RE.test(s) ? { value: s } : { error: outside(s) };
  }
  return { error: outside(s) };
}

const outside = (s) => `plain value "${s}" is outside the plain-scalar grammar (see docs/conventions.md); quote it`;

// ---- Parser ----

/**
 * Parse text in the stax YAML subset.
 * @param {string} text
 * @param {{ startLine?: number }} [options] startLine: line number of the first line
 *   of `text` in its file (for frontmatter), used in error messages.
 * @returns {unknown} the parsed value; null for an empty document.
 */
export function parseYaml(text, options = {}) {
  const startLine = options.startLine ?? 1;
  const lines = tokenize(String(text), startLine);
  if (lines.length === 0) return null;
  const state = { lines, i: 0 };
  const value = parseBlock(state, lines[0].indent);
  if (state.i < lines.length) {
    throw new YamlError(lines[state.i].line, 'unexpected indentation (each level must line up with its siblings)');
  }
  return value;
}

// Check every character of a line: inside quoted strings against QUOTED_CHAR_RE;
// outside them (comments included), reject any whitespace other than U+0020 and any
// control or format character. A quote opens a quoted string only at the start of the
// content or right after ": " or "- ". Returns true when the line ends inside a quote.
function checkChars(raw, line) {
  let quote = null;
  let escaped = false;
  let comment = false;
  const first = raw.search(/[^ ]/);
  for (let i = 0; i < raw.length; ) {
    const cp = raw.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const step = ch.length;
    if (quote) {
      if (!QUOTED_CHAR_RE.test(ch)) throw new YamlError(line, notInQuotes(cp));
      if (quote === '"') {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') quote = null;
      } else if (ch === "'") {
        if (raw[i + 1] === "'") {
          i += 2;
          continue;
        }
        quote = null;
      }
      i += step;
      continue;
    }
    if (ch !== ' ' && BAD_CHAR_RE.test(ch)) {
      throw new YamlError(line, `character ${charLabel(cp)} is not allowed outside quotes; the only whitespace allowed is the space U+0020`);
    }
    if (!comment) {
      if (ch === '#' && (i === first || raw[i - 1] === ' ')) comment = true;
      else if ((ch === '"' || ch === "'") && (i === first || /^(?:: |- )$/.test(raw.slice(i - 2, i)))) quote = ch;
    }
    i += step;
  }
  return quote !== null;
}

// Split into significant lines: { line, indent, content }. Drops blank lines and
// whole-line comments; checks characters, trailing spaces, document markers and
// directives.
function tokenize(text, startLine) {
  const raw = text.replace(/^﻿/, '').split(/\r?\n/);
  const out = [];
  let seenContent = false;
  let seenMarker = false;
  raw.forEach((rawLine, idx) => {
    const line = startLine + idx;
    // A line that ends inside a quote, with another line after it: the quoted string
    // holds a line feed. (On the last line it is simply unterminated.)
    if (checkChars(rawLine, line) && idx < raw.length - 1) {
      throw new YamlError(line, `${notInQuotes(0x0a)}: unterminated quoted string (multi-line strings are not supported)`);
    }
    if (rawLine.endsWith(' ')) {
      throw new YamlError(line, 'trailing space at the end of the line');
    }
    const indent = /^ */.exec(rawLine)[0].length;
    const content = rawLine.slice(indent);
    if (content === '' || content.startsWith('#')) return;
    if (indent === 0 && /^(?:---|\.\.\.)(?: |$)/.test(content)) {
      if (content === '---' && !seenContent && !seenMarker) {
        seenMarker = true;
        return;
      }
      throw new YamlError(line, `document marker "${content.slice(0, 3)}" is not supported (multiple documents are not allowed)`);
    }
    if (indent === 0 && content.startsWith('%')) {
      throw new YamlError(line, 'directives ("%...") are not supported');
    }
    seenContent = true;
    out.push({ line, indent, content });
  });
  return out;
}

const isSeqItem = (content) => content === '-' || content.startsWith('- ');

function parseBlock(state, indent) {
  return isSeqItem(state.lines[state.i].content)
    ? parseSequence(state, indent, false)
    : parseMapping(state, indent);
}

function parseMapping(state, indent) {
  const result = {};
  // Every key becomes an ordinary own property, even "__proto__": plain
  // assignment would set the prototype instead (or drop the value).
  const set = (key, value) =>
    Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
  const { lines } = state;
  while (state.i < lines.length) {
    const cur = lines[state.i];
    if (cur.indent < indent) break;
    if (cur.indent > indent) {
      throw new YamlError(cur.line, 'unexpected indentation (each level must line up with its siblings)');
    }
    if (isSeqItem(cur.content)) {
      throw new YamlError(cur.line, 'unexpected sequence item: expected "key: value" at this indentation');
    }
    const { key, rest } = splitKey(cur);
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new YamlError(cur.line, `duplicate key "${key}"`);
    }
    state.i++;
    const inline = parseInline(rest, cur.line);
    if (!inline.empty) {
      set(key, inline.value);
      continue;
    }
    const next = lines[state.i];
    if (next && next.indent > indent) {
      set(key, parseBlock(state, next.indent));
    } else if (next && next.indent === indent && isSeqItem(next.content)) {
      // "key:" followed by "- item" at the same indentation.
      set(key, parseSequence(state, indent, true));
    } else {
      set(key, null);
    }
  }
  return result;
}

// After "key:" or "-": nothing, or exactly one space and then the value, or one or
// more spaces and then a comment.
function afterIndicator(text, what, line) {
  if (text === '') return '';
  if (text.startsWith('  ') && !/^ +#/.test(text)) {
    throw new YamlError(line, `exactly one space is allowed after "${what}" before a value`);
  }
  return /^ +#/.test(text) ? '' : text.slice(1);
}

function parseSequence(state, indent, underKey) {
  const result = [];
  const { lines } = state;
  while (state.i < lines.length) {
    const cur = lines[state.i];
    if (cur.indent < indent) break;
    if (cur.indent > indent) {
      throw new YamlError(cur.line, 'unexpected indentation (each level must line up with its siblings)');
    }
    if (!isSeqItem(cur.content)) {
      if (underKey) break;
      throw new YamlError(cur.line, 'expected a sequence item ("- value") at this indentation');
    }
    const rest = afterIndicator(cur.content.slice(1), '-', cur.line);
    if (rest === '') {
      state.i++;
      const next = lines[state.i];
      result.push(next && next.indent > indent ? parseBlock(state, next.indent) : null);
      continue;
    }
    const restIndent = indent + 2;
    if (isSeqItem(rest) || startsMappingEntry(rest)) {
      // "- key: value" or "- - x": the rest of the line opens a block at restIndent.
      lines[state.i] = { line: cur.line, indent: restIndent, content: rest };
      result.push(parseBlock(state, restIndent));
      continue;
    }
    state.i++;
    result.push(parseInline(rest, cur.line).value);
  }
  return result;
}

// True when a sequence item's text is "key: ..." rather than a scalar.
function startsMappingEntry(text) {
  if (/^["'[\]{}&*!|>@`%?,]/.test(text)) return false;
  return /^[^ ].*?:(?: |$)/s.test(cutComment(text));
}

function splitKey(cur) {
  const { content, line } = cur;
  const c = content[0];
  if (c === '?') throw new YamlError(line, 'complex keys ("? key") are not supported');
  if (c === '&') throw new YamlError(line, 'anchors ("&name") are not supported');
  if (c === '*') throw new YamlError(line, 'aliases ("*name") are not supported');
  if (c === '!') throw new YamlError(line, 'tags ("!tag") are not supported');
  if (c === '"' || c === "'") throw new YamlError(line, 'quoted keys are not supported; keys must match [A-Za-z_][A-Za-z0-9_-]*');
  if ('[]{}'.includes(c)) throw new YamlError(line, 'flow collections ("[...]", "{...}") are not supported');
  const m = /^(.*?):( .*|)$/s.exec(content);
  if (!m) {
    throw new YamlError(line, 'expected "key: value" (a key, a colon and a space)');
  }
  const key = m[1];
  if (!KEY_RE.test(key)) {
    throw new YamlError(line, `key "${key}" is not allowed; keys must match [A-Za-z_][A-Za-z0-9_-]*`);
  }
  if (TYPED_WORD_RE.test(key)) {
    throw new YamlError(line, `key "${key}" is not allowed: YAML readers type it as a boolean or null; rename it`);
  }
  return { key, rest: afterIndicator(m[2], ':', line) };
}

// Remove a trailing comment: "#" at the start or after one or more spaces.
function cutComment(text) {
  const m = /(?:^| +)#/.exec(text);
  return m ? text.slice(0, m.index) : text;
}

// Parse the value part of a line (after exactly one space). Returns
// { empty: true } when there is no value, else { value }.
function parseInline(text, line) {
  if (text === '' || text.startsWith('#')) return { empty: true };
  const c = text[0];
  if (c === '"' || c === "'") {
    const { value, end } = readQuoted(text, line);
    const after = text.slice(end);
    if (!(after === '' || /^ +#/.test(after))) {
      throw new YamlError(line, `unexpected text after the quoted string: "${after.trim()}"`);
    }
    return { value };
  }
  const plain = cutComment(text);
  if (plain === '[]') return { value: [] };
  return { value: plainScalar(plain, line) };
}

function plainScalar(s, line) {
  const c = s[0];
  if (c === '&') throw new YamlError(line, 'anchors ("&name") are not supported');
  if (c === '*') throw new YamlError(line, 'aliases ("*name") are not supported');
  if (c === '!') throw new YamlError(line, 'tags ("!tag") are not supported');
  if (c === '|' || c === '>') {
    throw new YamlError(line, `block scalars ("${c}") are not supported; use a quoted string with \\n`);
  }
  if (c === '@' || c === '`') {
    throw new YamlError(line, `"${c}" is a reserved indicator; quote the value`);
  }
  if (c === '%') throw new YamlError(line, '"%" cannot start a plain value; quote the value');
  if (c === '?' && (s.length === 1 || s[1] === ' ')) {
    throw new YamlError(line, 'complex keys ("? key") are not supported');
  }
  if (c === '-' && s[1] === ' ') {
    throw new YamlError(line, 'a sequence item cannot follow "key:" on the same line; put it on the next line');
  }
  if (c === '[' || c === '{') {
    throw new YamlError(line, 'flow collections ("[...]", "{...}") are not supported; use a block sequence or mapping ("[]" alone is an empty list)');
  }
  if (/:(?: |$)/.test(s)) {
    throw new YamlError(line, 'a plain value cannot contain ": " (or end with ":"); quote the value');
  }
  const r = classifyPlain(s);
  if ('error' in r) throw new YamlError(line, r.error);
  return r.value;
}

const ESCAPES = { '"': '"', '\\': '\\', n: '\n', t: '\t' };

function readQuoted(text, line) {
  const q = text[0];
  let out = '';
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (!QUOTED_CHAR_RE.test(ch)) throw new YamlError(line, notInQuotes(ch.codePointAt(0)));
    if (q === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return { value: out, end: i + 1 };
      }
    } else {
      if (ch === '"') return { value: out, end: i + 1 };
      if (ch === '\\') {
        const e = text[i + 1];
        if (e !== undefined && !QUOTED_CHAR_RE.test(e)) throw new YamlError(line, notInQuotes(e.codePointAt(0)));
        if (e === undefined || !(e in ESCAPES)) {
          throw new YamlError(line, `unsupported escape "\\${e ?? ''}" in a double-quoted string (only \\" \\\\ \\n \\t)`);
        }
        out += ESCAPES[e];
        i += 2;
        continue;
      }
    }
    out += ch;
    i++;
  }
  throw new YamlError(line, 'unterminated quoted string (multi-line strings are not supported)');
}
