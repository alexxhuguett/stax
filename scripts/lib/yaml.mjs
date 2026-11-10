// Parser for the stax YAML subset: a block-only grammar defined by allow-lists
// (see docs/conventions.md, "The stax YAML subset"). If an input is not in the
// grammar it is rejected with a YamlError naming the line; the parser never guesses.
//
// Accepted: block mappings, block sequences, single- and double-quoted strings,
// plain scalars matching PLAIN_RE, and the exact token [] for an empty list. The
// only typed plain scalars are plain integers, true, false and null; any other plain
// value that a YAML 1.1 or 1.2 reader would type is an error asking for quotes.

export class YamlError extends Error {
  constructor(line, message) {
    super(`line ${line}: ${message}`);
    this.name = 'YamlError';
    this.line = line;
    this.reason = message;
  }
}

// ---- The grammar (the same patterns are written out in docs/conventions.md) ----

// key   = [A-Za-z_] [A-Za-z0-9_-]*, and not a word YAML types (TYPED_WORD_RE).
export const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

// Words a YAML 1.1 or 1.2 reader types as a boolean or null, in any letter case.
export const TYPED_WORD_RE = /^(?:y|n|yes|no|on|off|true|false|null)$/i;

// char  = an ASCII letter or digit, one of _ . / * + @ = % -, or any Unicode
//         letter, combining mark or number.
// word  = char+ ( ":" char+ )*            (a colon only between two chars)
// plain = start word ( " "+ word )*
// start = the first char is [A-Za-z0-9_./] or a Unicode letter or number,
//         or it is "-" followed by a char.
const CHAR = String.raw`[A-Za-z0-9_./*+@=%\p{L}\p{M}\p{N}-]`;
const WORD = String.raw`${CHAR}+(?::${CHAR}+)*`;
export const PLAIN_RE = new RegExp(String.raw`^(?=[A-Za-z0-9_./\p{L}\p{N}]|-${CHAR})${WORD}(?: +${WORD})*$`, 'u');

// The typed plain scalars: plain integers (0, or an optional "-" and digits with no
// leading zero), and exact lowercase true, false and null.
const PLAIN_INT_RE = /^(?:0|-?[1-9][0-9]*)$/;

// Resolution patterns of the YAML 1.2 core schema (spec 1.2.2, section 10.3.2).
const YAML12 = {
  null: /^(?:null|Null|NULL|~)$/,
  bool: /^(?:true|True|TRUE|false|False|FALSE)$/,
  int: /^(?:[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+)$/,
  float: /^(?:[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/,
};

// Resolution patterns of the YAML 1.1 type repository (yaml.org/type: null, bool,
// int, float), including base 2, 8, 16 and 60 and "_" separators.
const YAML11 = {
  null: /^(?:~|null|Null|NULL)$/,
  bool: /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/,
  int: /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/,
  float: /^(?:[-+]?(?:[0-9][0-9_]*)?\.[0-9.]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/,
};

// Comma-grouped numbers, typed by some older readers.
const COMMA_NUMBER_RE = /^[-+]?[0-9][0-9_]*(?:,[0-9_]+)+(?:\.[0-9_]*)?$/;

// What a YAML 1.1 or 1.2 reader would type this plain value as, or null.
export function otherReaderType(s) {
  if (YAML12.null.test(s) || YAML11.null.test(s)) return 'null';
  if (YAML12.bool.test(s) || YAML11.bool.test(s) || TYPED_WORD_RE.test(s)) {
    return /^null$/i.test(s) ? 'null' : 'boolean';
  }
  if (YAML12.int.test(s) || YAML11.int.test(s) || YAML12.float.test(s) || YAML11.float.test(s)) return 'number';
  if (COMMA_NUMBER_RE.test(s)) return 'number';
  return null;
}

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

// Split into significant lines: { line, indent, content }. Drops blank lines and
// whole-line comments, checks indentation, document markers and directives.
function tokenize(text, startLine) {
  const raw = text.replace(/^﻿/, '').split(/\r?\n/);
  const out = [];
  let seenContent = false;
  let seenMarker = false;
  raw.forEach((rawLine, idx) => {
    const line = startLine + idx;
    const lead = /^[ \t]*/.exec(rawLine)[0];
    const content = rawLine.slice(lead.length).replace(/\s+$/, '');
    if (content === '' || content.startsWith('#')) return;
    if (lead.includes('\t')) {
      throw new YamlError(line, 'tab in indentation; indent with spaces only');
    }
    const indent = lead.length;
    if (indent === 0 && /^(?:---|\.\.\.)(?:\s|$)/.test(content)) {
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
    const afterDash = cur.content.slice(1);
    const rest = afterDash.trimStart();
    const restIndent = indent + 1 + (afterDash.length - rest.length);
    const cut = cutComment(rest);
    if (cut === '') {
      state.i++;
      const next = lines[state.i];
      result.push(next && next.indent > indent ? parseBlock(state, next.indent) : null);
      continue;
    }
    if (isSeqItem(cut) || startsMappingEntry(rest)) {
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
  return /^[^\s].*?:(?:\s|$)/.test(cutComment(text));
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
  const m = /^(.*?):(?:\s+|$)(.*)$/.exec(content);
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
  return { key, rest: m[2] };
}

// Remove a trailing comment from plain text: "#" at the start or after whitespace.
function cutComment(text) {
  const m = /(?:^|\s)#/.exec(text);
  return (m ? text.slice(0, m.index) : text).trimEnd();
}

// Parse the value part of a line. Returns { empty: true } when nothing (or only a
// comment) follows, else { value }.
function parseInline(text, line) {
  if (text === '' || text.startsWith('#')) return { empty: true };
  const c = text[0];
  if (c === '"' || c === "'") {
    const { value, end } = readQuoted(text, line);
    const after = text.slice(end);
    if (!(after === '' || /^\s+#/.test(after) || /^\s*$/.test(after))) {
      throw new YamlError(line, `unexpected text after the quoted string: "${after.trim()}"`);
    }
    return { value };
  }
  const plain = cutComment(text);
  if (plain === '') return { empty: true };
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
  if (/:(?:\s|$)/.test(s)) {
    throw new YamlError(line, 'a plain value cannot contain ": " (or end with ":"); quote the value');
  }
  if (!PLAIN_RE.test(s)) {
    throw new YamlError(line, `plain value "${s}" is outside the plain-scalar grammar (see docs/conventions.md); quote it`);
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (PLAIN_INT_RE.test(s)) {
    const n = Number(s);
    if (!Number.isSafeInteger(n)) throw new YamlError(line, `integer "${s}" is out of range; quote it to keep it as text`);
    return n;
  }
  const type = otherReaderType(s);
  if (type === 'null' || type === 'boolean') {
    throw new YamlError(line, `ambiguous value "${s}": YAML readers type it as ${type === 'null' ? 'null' : 'a boolean'}; use exactly true, false or null, or quote it to keep it as text`);
  }
  if (type === 'number') {
    if (/^[-+]?0[0-9_]/.test(s)) {
      throw new YamlError(line, `integer "${s}" has a leading zero (YAML 1.1 reads it as octal); quote it to keep it as text`);
    }
    throw new YamlError(line, `number format "${s}" is not supported: YAML readers type it as a number, and only plain integers like 42 or -7 are allowed; quote it to keep it as text`);
  }
  return s;
}

const ESCAPES = { '"': '"', '\\': '\\', n: '\n', t: '\t' };

function readQuoted(text, line) {
  const q = text[0];
  let out = '';
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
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
