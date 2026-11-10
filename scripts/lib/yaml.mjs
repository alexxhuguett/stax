// Parser for the stax YAML subset (see docs/conventions.md, "The stax YAML subset").
//
// It accepts block mappings, block sequences, quoted and plain scalars, integers,
// booleans, null, one-line flow sequences of scalars, and empty [] / {}.
// Everything else is rejected with a YamlError naming the line and what is
// unsupported. It never guesses: values that other YAML parsers would read
// differently (floats, `yes`, `True`, `007`) are errors that ask for quotes.

export class YamlError extends Error {
  constructor(line, message) {
    super(`line ${line}: ${message}`);
    this.name = 'YamlError';
    this.line = line;
    this.reason = message;
  }
}

const KEY_RE = /^[A-Za-z0-9_-]+$/;
const INT_RE = /^[-+]?[0-9]+$/;
// Number forms YAML 1.1/1.2 parsers would convert; the subset rejects them.
const OTHER_NUMBER_RE =
  /^(?:[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*|[0-9]+(?:\.[0-9]*)?[eE][-+]?[0-9]+|\.[0-9]+[eE][-+]?[0-9]+)|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN)|0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+)$/;
const AMBIGUOUS = new Set([
  'True', 'TRUE', 'False', 'FALSE', 'Null', 'NULL',
  'yes', 'Yes', 'YES', 'no', 'No', 'NO', 'on', 'On', 'ON', 'off', 'Off', 'OFF', 'y', 'Y', 'n', 'N',
]);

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
  const root = lines[0];
  const value = parseBlock(state, root.indent);
  if (state.i < lines.length) {
    const extra = lines[state.i];
    throw new YamlError(extra.line, 'unexpected indentation (each level must line up with its siblings)');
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
  const first = state.lines[state.i];
  return isSeqItem(first.content)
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
  if (/^["'[{&*!|>@`%?]/.test(text)) return false;
  return /^[^\s].*?:(?:\s|$)/.test(cutComment(text));
}

function splitKey(cur) {
  const { content, line } = cur;
  const c = content[0];
  if (c === '?') throw new YamlError(line, 'complex keys ("? key") are not supported');
  if (c === '&') throw new YamlError(line, 'anchors ("&name") are not supported');
  if (c === '*') throw new YamlError(line, 'aliases ("*name") are not supported');
  if (c === '!') throw new YamlError(line, 'tags ("!tag") are not supported');
  if (c === '"' || c === "'") throw new YamlError(line, 'quoted keys are not supported; keys must match [A-Za-z0-9_-]+');
  if (c === '[' || c === '{') throw new YamlError(line, 'flow collections as keys are not supported');
  const m = /^(.*?):(?:\s+|$)(.*)$/.exec(content);
  if (!m) {
    throw new YamlError(line, 'expected "key: value" (a key, a colon and a space)');
  }
  const key = m[1];
  if (!KEY_RE.test(key)) {
    throw new YamlError(line, `key "${key}" has unsupported characters; keys must match [A-Za-z0-9_-]+`);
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
    const { value, end } = readQuoted(text, 0, line);
    ensureOnlyComment(text.slice(end), line, 'after the quoted string');
    return { value };
  }
  if (c === '[') {
    const { value, end } = readFlowSequence(text, line);
    ensureOnlyComment(text.slice(end), line, 'after the flow sequence');
    return { value };
  }
  if (c === '{') {
    const plain = cutComment(text);
    if (/^\{\s*\}$/.test(plain)) return { value: {} };
    throw new YamlError(line, 'flow mappings ("{ key: value }") are not supported; use a block mapping');
  }
  const plain = cutComment(text);
  if (plain === '') return { empty: true };
  return { value: plainScalar(plain, line, false) };
}

function ensureOnlyComment(rest, line, where) {
  if (rest === '' || /^\s+#/.test(rest) || /^\s*$/.test(rest)) return;
  throw new YamlError(line, `unexpected text ${where}: "${rest.trim()}"`);
}

function plainScalar(s, line, inFlow) {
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
  if (c === '-' && (s.length === 1 || s[1] === ' ') && inFlow) {
    throw new YamlError(line, 'sequence items are not allowed inside a flow sequence');
  }
  if (c === '-' && s[1] === ' ') {
    throw new YamlError(line, 'a sequence item cannot follow "key:" on the same line; put it on the next line');
  }
  if (/:(?:\s|$)/.test(s)) {
    throw new YamlError(line, 'a plain value cannot contain ": " (or end with ":"); quote the value');
  }
  if (inFlow && /[[\]{},]/.test(s)) {
    throw new YamlError(line, 'nested flow collections are not supported');
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (AMBIGUOUS.has(s)) {
    throw new YamlError(line, `ambiguous value "${s}"; use true, false or null, or quote it to keep it as text`);
  }
  if (INT_RE.test(s)) {
    if (/^[-+]?0[0-9]/.test(s)) {
      throw new YamlError(line, `integer "${s}" has a leading zero; quote it to keep it as text`);
    }
    const n = Number(s);
    if (!Number.isSafeInteger(n)) throw new YamlError(line, `integer "${s}" is out of range`);
    return n;
  }
  if (OTHER_NUMBER_RE.test(s)) {
    throw new YamlError(line, `number format "${s}" is not supported (only integers); quote it to keep it as text`);
  }
  return s;
}

const ESCAPES = { '"': '"', '\\': '\\', n: '\n', t: '\t' };

function readQuoted(text, start, line) {
  const q = text[start];
  let out = '';
  let i = start + 1;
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

function readFlowSequence(text, line) {
  const items = [];
  let i = 1;
  const skipSpace = () => {
    while (text[i] === ' ' || text[i] === '\t') i++;
  };
  skipSpace();
  if (text[i] === ']') return { value: items, end: i + 1 };
  for (;;) {
    skipSpace();
    if (i >= text.length) break;
    const c = text[i];
    if (c === ',' || c === ']') throw new YamlError(line, 'empty item in a flow sequence');
    if (c === '[' || c === '{') throw new YamlError(line, 'nested flow collections are not supported');
    if (c === '"' || c === "'") {
      const { value, end } = readQuoted(text, i, line);
      items.push(value);
      i = end;
      skipSpace();
    } else {
      let j = i;
      while (j < text.length && text[j] !== ',' && text[j] !== ']') {
        if (text[j] === '#' && /\s/.test(text[j - 1])) break;
        j++;
      }
      if (text[j] === '#') flowComment(text, j, line);
      if (j >= text.length) break;
      items.push(plainScalar(text.slice(i, j).trimEnd(), line, true));
      i = j;
    }
    if (text[i] === ',') {
      i++;
      continue;
    }
    if (text[i] === ']') return { value: items, end: i + 1 };
    if (text[i] === '#') flowComment(text, i, line);
    if (i >= text.length) break;
    throw new YamlError(line, `unexpected "${text[i]}" in a flow sequence; expected "," or "]"`);
  }
  throw new YamlError(line, 'multi-line flow sequences are not supported; close "[...]" on the same line');
}

// A "#" after whitespace inside an open flow sequence starts a comment. If the
// sequence closes later on the line, the comment would swallow the "]".
function flowComment(text, at, line) {
  if (text.indexOf(']', at) !== -1) {
    throw new YamlError(line, 'comment inside a flow sequence is not supported; put the comment after "]" or quote the "#"');
  }
  throw new YamlError(line, 'multi-line flow sequences are not supported; close "[...]" on the same line');
}
