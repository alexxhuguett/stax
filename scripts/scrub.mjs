#!/usr/bin/env node
// Secret scrub: redacts the written list of secret shapes from text (W12, P4).
//
// The list is an allow-list, not a heuristic: the scrub redacts exactly the patterns in
// BUILT_IN_PATTERNS below, plus any extra patterns from `secret_patterns` in the domain's
// domain.yml. The same list, in words, is in hooks/scrub/README.md ("The secret patterns");
// a test keeps the two in step.
//
// Module:
//   scrub(text, { extra }) -> { text, report }   report: [{ id, line }], never the secret
//   loadDomainPatterns(deps)                     extra patterns from domain.yml ([] if none)
//   compileExtraPatterns(list, source)           validates and compiles secret_patterns
//
// Command line: node scripts/scrub.mjs [--no-domain]
//   Reads text on stdin, writes the scrubbed text to stdout and the report to stderr,
//   one line per redaction ("scrub: <pattern id> at line <n>") and a count. The report
//   names only the pattern and the line, never the secret.
//   Exit 0: scrubbed (with or without redactions). Exit 1: domain.yml can't be used.
//   Exit 2: bad usage.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './lib/yaml.mjs';

/** The marker that replaces a secret: [REDACTED:<pattern id>]. */
export const marker = (id) => `[REDACTED:${id}]`;

// Not after a letter, digit, underscore or hyphen, so a prefix inside a longer word
// ("desk-lamp", "task-sk-1") is not taken for a token prefix.
const START = '(?<![A-Za-z0-9_-])';
const NOT_REDACTED = '(?!\\[REDACTED:)';

// url-credentials: "://", then user ":" password (group 1), then "@". See the grammar on
// the url-credentials entry below.
const URL_CREDENTIALS_RE = /:\/\/([^\s\/:@"'<>]*:[^\s\/@"'<>]+)@/dg;
// email: one address (local run, "@", whole domain run). See the grammar on the email
// entry below; the "@" that ends a clean URL credential is left out in findEmails.
const EMAIL_RE = /(?<![A-Za-z0-9._%+\/-])[A-Za-z0-9._%+-]+@[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*)*\.[A-Za-z]{2,}(?![A-Za-z0-9\/-]|\.[A-Za-z0-9-])/g;

// ---- The written list (hooks/scrub/README.md, "The secret patterns") ----
// Each entry: id, what it matches, a regular expression, and which capture group is the
// secret (0 = the whole match). Text outside that group (a variable name, a header name,
// a URL scheme) is kept so the redacted text still reads. Order is priority when two
// matches start at the same place.
export const BUILT_IN_PATTERNS = [
  {
    id: 'pem-private-key',
    text: 'a PEM private key block, from "-----BEGIN ... PRIVATE KEY-----" to its END line (or to the end of the text if the END line is missing)',
    re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|[\s\S]*$)/g,
    group: 0,
  },
  {
    id: 'github-token',
    text: 'GitHub tokens starting ghp_, gho_ or ghs_ followed by 20 or more letters and digits',
    re: new RegExp(`${START}gh[pos]_[A-Za-z0-9]{20,}`, 'g'),
    group: 0,
  },
  {
    id: 'github-pat',
    text: 'GitHub fine-grained tokens starting github_pat_ followed by 20 or more letters, digits and underscores',
    re: new RegExp(`${START}github_pat_[A-Za-z0-9_]{20,}`, 'g'),
    group: 0,
  },
  {
    id: 'slack-token',
    text: 'Slack tokens: xox, one letter or digit, a hyphen, then 10 or more letters, digits and hyphens (xoxb-, xoxp-, ...)',
    re: new RegExp(`${START}xox[A-Za-z0-9]-[A-Za-z0-9-]{10,}`, 'g'),
    group: 0,
  },
  {
    id: 'live-key',
    text: 'live payment keys starting sk_live_ or rk_live_ followed by 10 or more letters and digits',
    re: new RegExp(`${START}[sr]k_live_[A-Za-z0-9]{10,}`, 'g'),
    group: 0,
  },
  {
    id: 'sk-key',
    text: 'API keys starting sk- followed by 20 or more letters, digits, hyphens and underscores',
    re: new RegExp(`${START}sk-[A-Za-z0-9_-]{20,}`, 'g'),
    group: 0,
  },
  {
    id: 'aws-access-key',
    text: 'AWS access key ids: AKIA followed by exactly 16 capital letters and digits',
    re: new RegExp(`${START}AKIA[0-9A-Z]{16}(?![A-Za-z0-9])`, 'g'),
    group: 0,
  },
  {
    id: 'google-api-key',
    text: 'Google API keys: AIza followed by exactly 35 letters, digits, hyphens and underscores',
    re: new RegExp(`${START}AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])`, 'g'),
    group: 0,
  },
  {
    id: 'jwt',
    text: 'JSON Web Tokens: three dot-separated base64url parts, the first two starting eyJ',
    re: new RegExp(`${START}eyJ[A-Za-z0-9_-]+\\.eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*`, 'g'),
    group: 0,
  },
  {
    id: 'authorization-header',
    text: 'the value of an Authorization or Proxy-Authorization header (any letter case, also as a quoted JSON key), to the end of the line or the closing quote',
    re: new RegExp(`${START}((?:[Pp][Rr][Oo][Xx][Yy]-)?[Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]["']?[ \\t]*:[ \\t]*["']?)${NOT_REDACTED}([^\\s"'\\\\][^\\r\\n"'\\\\]*)`, 'gd'),
    group: 2,
  },
  {
    id: 'url-credentials',
    // The accepted grammar, in the same terms as hooks/scrub/README.md:
    //   after "://", the userinfo runs to the first whitespace, "/", "@", quote, "<" or ">";
    //   it is a credential when that character is "@" and the userinfo is user ":" password,
    //   split at its first ":", the user possibly empty and the password not empty;
    //   the whole userinfo (user, ":" and password) is redacted; the scheme and host are kept.
    text: 'the user and password in a URL, scheme://user:password@host, also with an empty user (scheme://:password@host)',
    re: URL_CREDENTIALS_RE,
    group: 1,
  },
  {
    id: 'secret-assignment',
    text: 'the value in NAME=value where NAME contains KEY, SECRET, TOKEN or PASSWORD in any letter case (environment lines, URL query strings, command options)',
    // A scan in code, not one regular expression: a regex with a repeated name around the
    // keyword backtracks super-linearly on long runs of name characters.
    find: findSecretAssignments,
  },
  {
    id: 'email',
    // The accepted grammar, in the same terms as hooks/scrub/README.md. For each "@":
    //   local: the whole run of letters, digits and . _ % + - right before the "@" (one or
    //   more characters), not preceded by "/";
    //   domain: the whole run of labels joined by single dots right after the "@", a label
    //   being letters, digits and hyphens; two or more labels, each starting with a letter,
    //   the last (TLD) two or more letters only; a domain that fails is never redacted in
    //   part, and a "." not followed by a label character (sentence punctuation) ends it;
    //   the domain is not followed by "/" (with the "/" before: not part of a path);
    //   the "@" is not the one that ends a url-credentials match whose userinfo has no "?"
    //   or "#": there the text after "@" is the URL's host, and url-credentials redacts
    //   the user and password. (With "?" or "#" both patterns apply, so more is redacted.)
    // No other context matters: an address after a URL query, fragment or comma is still
    // an address, and a URL user part (scheme://user@host) is excluded by the "/" rule.
    text: 'email addresses: local@domain, the domain two or more dot-separated labels each starting with a letter, ending in a TLD of two or more letters; not part of a path (no "/" before or after) and not the host after a URL user and password',
    find: findEmails,
  },
];

// ---- Code scans used by the list (each runs in linear time) ----

const NAME_CHAR_RE = /[A-Za-z0-9_.-]/;
const SECRET_WORDS = ['KEY', 'SECRET', 'TOKEN', 'PASSWORD'];
const BARE_VALUE_RE = /[^\s&"'#;,)]+/y;

/**
 * secret-assignment: for each "=", the run of name characters ([A-Za-z0-9_.-]) right
 * before it is the name; if it contains KEY, SECRET, TOKEN or PASSWORD (any case), the
 * value after it is the secret: a "double-quoted" or 'single-quoted' string on one line,
 * or a bare run up to whitespace or one of & " ' # ; , ). Already-redacted values are
 * skipped. Every character is looked at a bounded number of times: name runs end at "="
 * and never overlap, and after a match the scan goes on from the end of the value.
 */
function findSecretAssignments(text) {
  const spans = [];
  let from = 0;
  for (;;) {
    const eq = text.indexOf('=', from);
    if (eq === -1) break;
    from = eq + 1;
    let s = eq;
    while (s > 0 && NAME_CHAR_RE.test(text[s - 1])) s--;
    if (s === eq) continue;
    const name = text.slice(s, eq).toUpperCase();
    if (!SECRET_WORDS.some((w) => name.includes(w))) continue;
    const v = eq + 1;
    if (text.startsWith('[REDACTED:', v)) continue;
    let end = -1;
    const q = text[v];
    if (q === '"' || q === "'") {
      const close = text.indexOf(q, v + 1);
      if (close > v + 1 && !/[\r\n]/.test(text.slice(v + 1, close))) end = close + 1;
    } else {
      BARE_VALUE_RE.lastIndex = v;
      const m = BARE_VALUE_RE.exec(text);
      if (m) end = v + m[0].length;
    }
    if (end === -1) continue;
    spans.push([v, end]);
    from = end;
  }
  return spans;
}

/**
 * email: every address in the grammar above. The regular expression matches one address
 * (local run, then the whole domain run); after a match the scan resumes right after its
 * "@", so an address whose local part is the previous domain (a@ex.org@d.org) is found
 * too. Each character is looked at a bounded number of times.
 */
function findEmails(text) {
  const spans = [];
  if (!text.includes('@')) return spans;
  const credentialAts = cleanCredentialAts(text);
  const re = new RegExp(EMAIL_RE.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    const at = m.index + m[0].indexOf('@');
    if (!credentialAts.has(at)) spans.push([m.index, m.index + m[0].length]);
    re.lastIndex = at + 1;
  }
  return spans;
}

/** The "@" positions that end a url-credentials match whose userinfo has no "?" or "#". */
function cleanCredentialAts(text) {
  const ats = new Set();
  const re = new RegExp(URL_CREDENTIALS_RE.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!/[?#]/.test(m[1])) ats.add(m.index + m[0].length - 1);
  }
  return ats;
}

// ---- Extra patterns from domain.yml ----

export const DOMAIN_KEY = 'secret_patterns';
const EXTRA_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Validates and compiles a `secret_patterns` list: each entry a mapping with `name`
 * (lowercase letters, digits, hyphens) and `pattern` (a JavaScript regular expression,
 * matched case-sensitively). Throws with a clear message on anything else.
 */
export function compileExtraPatterns(list, source = 'domain.yml') {
  if (list === null) return [];
  if (!Array.isArray(list)) throw new Error(`${DOMAIN_KEY} in ${source} must be a list of { name, pattern } entries`);
  const builtIn = new Set(BUILT_IN_PATTERNS.map((p) => p.id));
  const seen = new Set();
  return list.map((entry, i) => {
    const where = `${DOMAIN_KEY}[${i}] in ${source}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${where} must be a mapping with name and pattern`);
    for (const k of Object.keys(entry)) {
      if (k !== 'name' && k !== 'pattern') throw new Error(`${where} has an unknown key "${k}" (allowed: name, pattern)`);
    }
    const { name, pattern } = entry;
    if (typeof name !== 'string' || !EXTRA_NAME_RE.test(name)) throw new Error(`${where}: name must be lowercase letters, digits and hyphens`);
    if (builtIn.has(name) || seen.has(name)) throw new Error(`${where}: name "${name}" is already used`);
    seen.add(name);
    if (typeof pattern !== 'string' || pattern === '') throw new Error(`${where}: pattern must be a non-empty quoted string`);
    let re;
    try {
      re = new RegExp(pattern, 'g');
    } catch (err) {
      throw new Error(`${where}: pattern is not a valid regular expression (${err.message})`);
    }
    if (new RegExp(pattern).test('')) throw new Error(`${where}: pattern matches empty text; make it match only the secret`);
    return { id: name, text: `domain pattern ${name}`, re, group: 0 };
  });
}

/** <config dir>/stax/domain.yml, where config dir is $CLAUDE_CONFIG_DIR or ~/.claude. */
export function domainFile(env, home) {
  const configDir = env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude');
  return path.join(configDir, 'stax', 'domain.yml');
}

/**
 * The extra patterns from the domain's domain.yml: [] when the file or the key is missing.
 * Throws when the file exists but can't be read or the key is malformed.
 * @param {{ env: object, homedir: () => string, readFile: (p: string) => string }} deps
 */
export function loadDomainPatterns(deps) {
  const file = domainFile(deps.env, deps.homedir());
  let text;
  try {
    text = deps.readFile(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw new Error(`cannot read ${file}: ${err && err.message ? err.message : err}`);
  }
  let data;
  try {
    data = parseYaml(text);
  } catch (err) {
    throw new Error(`${file}: ${err.message}`);
  }
  if (data === null) return [];
  if (typeof data !== 'object' || Array.isArray(data)) throw new Error(`${file} is not a mapping`);
  if (!Object.hasOwn(data, DOMAIN_KEY)) return [];
  return compileExtraPatterns(data[DOMAIN_KEY], file);
}

// ---- Scrubbing ----

function lineAt(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/**
 * Redacts every listed secret in the text. All patterns are matched against the original
 * text; overlapping matches are merged into one redaction (named after the earliest), so
 * no part of an overlapping secret survives. Line numbers refer to the original text.
 * @param {string} text
 * @param {{ extra?: Array }} [opts] extra compiled patterns (compileExtraPatterns)
 * @returns {{ text: string, report: Array<{ id: string, line: number }> }}
 */
export function scrub(text, { extra = [] } = {}) {
  if (typeof text !== 'string') throw new TypeError('scrub: text must be a string');
  const patterns = [...BUILT_IN_PATTERNS, ...extra];
  const spans = [];
  patterns.forEach((p, priority) => {
    if (p.find) {
      for (const [start, end] of p.find(text)) if (end > start) spans.push({ start, end, id: p.id, priority });
      return;
    }
    const re = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : `${p.re.flags}g`);
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] === '') {
        re.lastIndex += 1;
        continue;
      }
      const [start, end] = p.group === 0 ? [m.index, m.index + m[0].length] : m.indices[p.group];
      if (end > start) spans.push({ start, end, id: p.id, priority });
    }
  });
  if (spans.length === 0) return { text, report: [] };

  spans.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) {
      if (s.end > last.end) last.end = s.end;
    } else {
      merged.push({ ...s });
    }
  }

  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  let out = '';
  let pos = 0;
  const report = [];
  for (const s of merged) {
    out += text.slice(pos, s.start) + marker(s.id);
    pos = s.end;
    report.push({ id: s.id, line: lineAt(starts, s.start) });
  }
  out += text.slice(pos);
  return { text: out, report };
}

/** One line per redaction plus a count; names the pattern and line, never the secret. */
export function formatReport(report, label = 'stdin') {
  const lines = report.map((r) => `scrub: ${r.id} at ${label} line ${r.line}`);
  lines.push(`scrub: ${report.length} redaction${report.length === 1 ? '' : 's'} in ${label}`);
  return lines.join('\n');
}

export const defaultDeps = {
  env: process.env,
  homedir: () => os.homedir(),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
};

function main(argv) {
  let useDomain = true;
  for (const a of argv) {
    if (a === '--no-domain') useDomain = false;
    else if (a === '--help' || a === '-h') {
      process.stdout.write('usage: node scripts/scrub.mjs [--no-domain] < input > output\nRedacts the secret patterns listed in hooks/scrub/README.md; the report goes to stderr.\n');
      process.exit(0);
    } else {
      process.stderr.write(`scrub: unknown option "${a}"\nusage: node scripts/scrub.mjs [--no-domain] < input > output\n`);
      process.exit(2);
    }
  }
  let extra = [];
  if (useDomain) {
    try {
      extra = loadDomainPatterns(defaultDeps);
    } catch (err) {
      process.stderr.write(`scrub: ${err.message}\nFix domain.yml, or run with --no-domain to use only the built-in patterns.\n`);
      process.exit(1);
    }
  }
  const input = fs.readFileSync(0, 'utf8');
  const { text, report } = scrub(input, { extra });
  process.stdout.write(text);
  process.stderr.write(`${formatReport(report)}\n`);
}

/**
 * True when this file is the script node was asked to run. Both sides are resolved to
 * real paths: node loads the main module by its real path while process.argv[1] keeps
 * the path as typed, so through a symlinked plugin root a plain comparison is false and
 * the script would exit 0 without doing anything.
 */
function isEntry() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return path.resolve(process.argv[1]) === self;
  }
}

if (isEntry()) {
  main(process.argv.slice(2));
}
