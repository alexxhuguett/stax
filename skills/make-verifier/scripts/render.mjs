#!/usr/bin/env node
// make-verifier's deterministic parts: read the repo and its settings, validate the
// answers, render the project's verify skill from the templates, show a diff against
// what is installed, install it, and run its doctor once (removing the draft mark only
// when the doctor passes).
//
// Usage:
//   node render.mjs detect   [--repo <dir>]
//   node render.mjs settings [--repo <dir>]
//   node render.mjs render   --spec <verify.json> --target <repo-relative dir> --out <staging dir>
//   node render.mjs diff     --staged <dir> --installed <dir>
//   node render.mjs install  --staged <dir> --to <dir>
//   node render.mjs doctor   --skill <dir>
//   node render.mjs rules    --to <repo-relative path of the rules list> [--repo <dir>]
//       Writes the rules list skeleton there; refuses when the file already exists.
//
// Exit 0 on success, 1 on a failed doctor, 2 on bad input or usage (one message on stderr).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TEMPLATES = path.resolve(HERE, '..', 'templates');
export const DEFAULT_TARGET = '.claude/skills/verify';
export const DRAFT_BEGIN = '<!-- verify:draft:begin -->';
export const DRAFT_END = '<!-- verify:draft:end -->';
export const GENERATED_FILES = ['SKILL.md', 'evidence-format.md', 'helpers.mjs', 'sides.md', 'verify.json'];
// verify.json keys added after the first version: optional, so that a verify.json written
// before them still renders (their sections then say they are not set up).
export const OPTIONAL_KEYS = ['rules', 'backend', 'frontend'];
export const CONTRACTS = path.resolve(HERE, '../../../docs/contracts');
export const PLUGIN_JSON = path.resolve(HERE, '../../../.claude-plugin/plugin.json');
export const STAMP_RE = /^<!-- stax-version: (\S+) -->$/m;

// The parts of the contracts the generated skill carries in evidence-format.md:
// [contract file, section heading]. Only what a verify skill needs.
export const EVIDENCE_SECTIONS = [
  ['run-folder.md', 'Location'],
  ['run-folder.md', 'Layout'],
  ['evidence.md', 'Where'],
  ['evidence.md', 'verdict.md'],
  ['evidence.md', 'Backend and frontend'],
  ['evidence.md', 'Rules'],
];

const TYPES = ['web', 'api', 'cli', 'library'];
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const TOKEN_RE = /\{(slot|db|port[0-9]*)\}/g;
const SECRET_NAME_RE = /KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|CREDENTIAL/i;
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

// Values that look like a secret. Secrets are referenced by name, never written (W12).
const SECRET_PATTERNS = [
  ['a credential inside a URL', /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i],
  ['a token prefix', /\b(?:ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|sk_live_|rk_live_|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})/],
  ['a JSON web token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/],
  ['a private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an Authorization header with a value', /\bauthorization\s*:\s*(?:(?:bearer|basic|token)\s+)?(?!["']?\$)["']?[A-Za-z0-9._~+/=-]{8,}/i],
  ['a bearer token', /\bbearer\s+(?!\$)[A-Za-z0-9._~+/-]{8,}/i],
  ['a secret assigned a literal value', /\b[A-Z_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*=(?!["']?\$|\s|$)\S+/],
];

export class RenderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RenderError';
  }
}
const fail = (message) => {
  throw new RenderError(message);
};

// ---- The answers (verify.json) ----

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '' && !/[\r\n]/.test(v);

function keysOnly(obj, where, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail(`${where}: unknown key "${k}" (allowed: ${allowed.join(', ')})`);
  for (const k of allowed) if (!Object.hasOwn(obj, k)) fail(`${where}: missing key "${k}"`);
}
function text(v, where) {
  if (!isText(v)) fail(`${where}: must be one line of non-empty text`);
  return v;
}
function textOrNull(v, where) {
  return v === null ? null : text(v, where);
}
function list(v, where, each) {
  if (!Array.isArray(v)) fail(`${where}: must be a list ([] when empty)`);
  return v.map((x, i) => each(x, `${where}[${i}]`));
}
function int(v, where, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) fail(`${where}: must be a whole number from ${min} to ${max}`);
  return v;
}
function repoPath(v, where) {
  text(v, where);
  if (path.isAbsolute(v) || v.split(/[\\/]/).includes('..')) fail(`${where}: must be a path inside the repo`);
  return v;
}
function named(v, where) {
  if (!isObj(v)) fail(`${where}: must be an object with "name" and "command"`);
  keysOnly(v, where, ['name', 'command']);
  return { name: text(v.name, `${where}.name`), command: text(v.command, `${where}.command`) };
}

/** Every string in the answers, with where it sits, for the secret and token checks. */
function strings(value, where, out = []) {
  if (typeof value === 'string') out.push([where, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, `${where}[${i}]`, out));
  else if (isObj(value)) for (const [k, v] of Object.entries(value)) strings(v, where ? `${where}.${k}` : k, out);
  return out;
}

/**
 * Validates the answers and returns them in canonical key order. Throws RenderError
 * naming the field on anything missing, unknown, secret-looking or inconsistent.
 */
export function validateSpec(spec) {
  if (!isObj(spec)) fail('the answers must be a JSON object');
  const keys = ['version', 'project', 'type', 'summary', 'stack', 'run_folder', 'prerequisites', 'files', 'credentials', 'ports', 'database', 'env', 'setup', 'launch', 'smoke', 'formal', 'behaviour', 'drive', 'cleanup'];
  keysOnly(Object.fromEntries(Object.entries(spec).filter(([k]) => !OPTIONAL_KEYS.includes(k))), 'verify.json', keys);
  if (spec.version !== 1) fail('version: must be 1');
  if (!isText(spec.project) || !PROJECT_RE.test(spec.project)) fail('project: letters, digits, ".", "_" and "-" only');
  if (!TYPES.includes(spec.type)) fail(`type: must be one of ${TYPES.join(', ')}`);
  const out = {
    version: 1,
    project: spec.project,
    type: spec.type,
    summary: text(spec.summary, 'summary'),
    stack: list(spec.stack, 'stack', text),
    run_folder: textOrNull(spec.run_folder, 'run_folder'),
    prerequisites: list(spec.prerequisites, 'prerequisites', (v, w) => {
      if (!isObj(v)) fail(`${w}: must be an object with "name" and "check"`);
      keysOnly(v, w, ['name', 'check']);
      return { name: text(v.name, `${w}.name`), check: text(v.check, `${w}.check`) };
    }),
    files: list(spec.files, 'files', (v, w) => {
      text(v, w);
      if (path.isAbsolute(v) || v.split(/[\\/]/).includes('..')) fail(`${w}: must be a path inside the repo`);
      return v;
    }),
    credentials: list(spec.credentials, 'credentials', (v, w) => {
      if (!isObj(v)) fail(`${w}: must be an object with "name" and "source"`);
      if (Object.hasOwn(v, 'value')) fail(`${w}: never write a credential's value; give only its name and where it comes from`);
      keysOnly(v, w, ['name', 'source']);
      if (!isText(v.name) || !ENV_NAME_RE.test(v.name)) fail(`${w}.name: an environment-style name such as TEST_USER_EMAIL`);
      return { name: v.name, source: text(v.source, `${w}.source`) };
    }),
    ports: spec.ports === null ? null : (() => {
      if (!isObj(spec.ports)) fail('ports: must be an object with "base" and "per_slot", or null');
      keysOnly(spec.ports, 'ports', ['base', 'per_slot']);
      return { base: int(spec.ports.base, 'ports.base', 1024, 60000), per_slot: int(spec.ports.per_slot, 'ports.per_slot', 1, 10) };
    })(),
    database: spec.database === null ? null : (() => {
      const d = spec.database;
      if (!isObj(d)) fail('database: must be an object or null');
      keysOnly(d, 'database', ['name', 'create', 'migrate', 'seed', 'drop']);
      if (!isText(d.name) || !d.name.includes('{slot}')) fail('database.name: must contain {slot}, so that each worktree gets its own test database');
      if (/[{]db[}]/.test(d.name)) fail('database.name: must not use {db}');
      return { name: d.name, create: textOrNull(d.create, 'database.create'), migrate: textOrNull(d.migrate, 'database.migrate'), seed: textOrNull(d.seed, 'database.seed'), drop: text(d.drop, 'database.drop') };
    })(),
    env: (() => {
      if (!isObj(spec.env)) fail('env: must be an object ({} when empty)');
      const env = {};
      for (const [k, v] of Object.entries(spec.env)) {
        if (!ENV_NAME_RE.test(k)) fail(`env.${k}: names are upper case letters, digits and "_"`);
        if (SECRET_NAME_RE.test(k)) fail(`env.${k}: looks like a secret; list it under "credentials" by name instead`);
        env[k] = text(v, `env.${k}`);
      }
      return env;
    })(),
    setup: list(spec.setup, 'setup', text),
    launch: spec.launch === null ? null : (() => {
      const l = spec.launch;
      if (!isObj(l)) fail('launch: must be an object or null');
      keysOnly(l, 'launch', ['command', 'ready_url', 'timeout_s']);
      if (!/^https?:\/\//.test(l.ready_url ?? '')) fail('launch.ready_url: must be an http:// or https:// URL');
      return { command: text(l.command, 'launch.command'), ready_url: text(l.ready_url, 'launch.ready_url'), timeout_s: int(l.timeout_s, 'launch.timeout_s', 5, 900) };
    })(),
    smoke: textOrNull(spec.smoke, 'smoke'),
    formal: list(spec.formal, 'formal', named),
    behaviour: list(spec.behaviour, 'behaviour', named),
    drive: (() => {
      const d = spec.drive;
      if (!isObj(d)) fail('drive: must be an object with "tool", "entry" and "notes"');
      keysOnly(d, 'drive', ['tool', 'entry', 'notes']);
      return { tool: text(d.tool, 'drive.tool'), entry: text(d.entry, 'drive.entry'), notes: list(d.notes, 'drive.notes', text) };
    })(),
    cleanup: list(spec.cleanup, 'cleanup', text),
  };
  if (Object.hasOwn(spec, 'rules')) {
    out.rules = spec.rules === null ? null : repoPath(spec.rules, 'rules');
    if (out.rules && !out.rules.endsWith('.md')) fail('rules: the rules list is a Markdown file (.md) in the repo');
  }
  if (Object.hasOwn(spec, 'backend')) {
    const b = spec.backend;
    if (b === null) out.backend = null;
    else {
      if (!isObj(b)) fail('backend: must be an object with "paths", "repeat" and "runs", or null');
      keysOnly(b, 'backend', ['paths', 'repeat', 'runs']);
      out.backend = { paths: list(b.paths, 'backend.paths', repoPath), repeat: textOrNull(b.repeat, 'backend.repeat'), runs: int(b.runs, 'backend.runs', 2, 20) };
      if (out.backend.repeat && !out.backend.repeat.includes('{targets}')) fail('backend.repeat: must use {targets}, so that repeat runs cover only the changed packages');
    }
  }
  if (Object.hasOwn(spec, 'frontend')) {
    const f = spec.frontend;
    if (f === null) out.frontend = null;
    else {
      if (!isObj(f)) fail('frontend: must be an object with "paths", "languages", "design" and "demo", or null');
      keysOnly(f, 'frontend', ['paths', 'languages', 'design', 'demo']);
      const languages = list(f.languages, 'frontend.languages', (v, w) => {
        if (typeof v !== 'string' || !LANGUAGE_RE.test(v)) fail(`${w}: a language code such as en or pt-BR`);
        return v;
      });
      if (languages.length === 0) fail('frontend.languages: name at least one language, so that every supported language is driven');
      let demo = null;
      if (f.demo !== null) {
        if (!isObj(f.demo)) fail('frontend.demo: must be an object with "command" and "ready_url", or null');
        keysOnly(f.demo, 'frontend.demo', ['command', 'ready_url']);
        demo = { command: text(f.demo.command, 'frontend.demo.command'), ready_url: text(f.demo.ready_url, 'frontend.demo.ready_url') };
        if (!/^https?:\/\//.test(demo.ready_url)) fail('frontend.demo.ready_url: must be an http:// or https:// URL');
      }
      out.frontend = { paths: list(f.paths, 'frontend.paths', repoPath), languages, design: textOrNull(f.design, 'frontend.design'), demo };
    }
  }
  if (out.stack.length === 0) fail('stack: name at least one language, framework or runtime');

  // Per type: a server needs ports and a launch; everything else needs a smoke command.
  if (out.type === 'web' || out.type === 'api') {
    if (!out.ports) fail(`ports: a ${out.type} project needs ports, so that each worktree runs on its own`);
    if (!out.launch) fail(`launch: a ${out.type} project needs a launch command and a ready_url`);
  } else if (!out.smoke) {
    fail(`smoke: a ${out.type} project needs a smoke command the doctor runs (for example its --help)`);
  }
  if (out.launch && !out.ports) fail('ports: a launch command needs ports');

  // Tokens: {port}, {port2}.., {slot}, {db}, only where they exist.
  const defined = new Set(['slot']);
  if (out.ports) for (let i = 1; i <= out.ports.per_slot; i++) defined.add(i === 1 ? 'port' : `port${i}`);
  if (out.database) defined.add('db');
  for (const [where, s] of strings(out)) {
    for (const m of s.matchAll(TOKEN_RE)) {
      if (!defined.has(m[1])) fail(`${where}: uses {${m[1]}}, which this project does not define`);
    }
    for (const [what, re] of SECRET_PATTERNS) {
      if (re.test(s)) fail(`${where}: looks like it contains ${what}; reference test credentials by name under "credentials", never by value`);
    }
  }
  checkOwnSlot(out);
  const names = new Set();
  for (const c of out.credentials) {
    if (names.has(c.name)) fail(`credentials: "${c.name}" is listed twice`);
    names.add(c.name);
  }
  return out;
}

/**
 * True when `text` carries this slot's value for `token`: directly ("{port}") or
 * through an env entry whose value does ("$PORT" or "${PORT}" with PORT = "{port}").
 */
function carries(spec, text, token) {
  if (text.includes(`{${token}}`)) return true;
  return Object.entries(spec.env).some(([k, v]) => v.includes(`{${token}}`) && new RegExp(`\\$(?:${k}\\b|\\{${k}\\})`).test(text));
}

/**
 * Every worker uses its own ports and test database (W5), never the project's
 * defaults: whatever starts, reaches or changes the app must carry the slot's values.
 */
function checkOwnSlot(spec) {
  const envHas = (token) => Object.values(spec.env).some((v) => v.includes(`{${token}}`));
  if (spec.launch) {
    if (!spec.launch.ready_url.includes('{port}')) fail('launch.ready_url: must use {port}, so that the doctor checks this slot\'s app, not one on the default port');
    if (!envHas('port') && !carries(spec, spec.launch.command, 'port')) fail('launch: the app must get this slot\'s port, through env (for example "PORT": "{port}") or {port} in launch.command; otherwise it starts on its default port');
  }
  const demo = spec.frontend ? spec.frontend.demo : null;
  if (demo) {
    if (!demo.ready_url.includes('{port}')) fail('frontend.demo.ready_url: must use {port}, so that the demo runs on this slot, not the default port');
    if (!envHas('port') && !carries(spec, demo.command, 'port')) fail('frontend.demo.command: the demo must get this slot\'s port, through env or {port} in the command');
  }
  if ((spec.type === 'web' || spec.type === 'api') && !spec.drive.entry.includes('{port}')) {
    fail('drive.entry: must use {port}, so that driving reaches this slot\'s app, not one on the default port');
  }
  // Every command runs with the slot's env, so an env entry set to {db} reaches them all;
  // without one, each database command and the launch must name {db} themselves.
  if (spec.database && !envHas('db')) {
    for (const step of ['create', 'migrate', 'seed', 'drop']) {
      const c = spec.database[step];
      if (c && !c.includes('{db}')) fail(`database.${step}: must use {db}, or env must set the app's database to {db} (for example "DATABASE_NAME": "{db}"), so that it never touches the project's default database`);
    }
    if (spec.launch && !spec.launch.command.includes('{db}')) {
      fail('env: the app must get this slot\'s database (for example "DATABASE_NAME": "{db}"), or launch.command must use {db}; otherwise it uses its default database');
    }
  }
}

// ---- Evidence format, carried from the contracts ----

export function staxVersion(pluginJson = PLUGIN_JSON) {
  let v;
  try {
    v = JSON.parse(fs.readFileSync(pluginJson, 'utf8')).version;
  } catch (err) {
    fail(`cannot read the stax version from ${pluginJson}: ${err.message}`);
  }
  if (typeof v !== 'string' || !/^\S+$/.test(v)) fail(`${pluginJson}: "version" must be a string`);
  return v;
}

/** The body of a "## <heading>" section, up to the next "## " heading outside code fences. */
export function contractSection(text, heading, where = 'contract') {
  const lines = text.split('\n');
  let fence = null;
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null || !/^## /.test(lines[i])) continue;
    if (start === -1 && lines[i] === `## ${heading}`) start = i + 1;
    else if (start !== -1) {
      end = i;
      break;
    }
  }
  if (start === -1) fail(`${where} has no "## ${heading}" section; update EVIDENCE_SECTIONS in render.mjs to match the contract`);
  return lines.slice(start, end).join('\n').trim();
}

/** evidence-format.md: the contract sections a verify skill needs, stamped with the stax version. */
export function renderEvidenceFormat({ contractsDir = CONTRACTS, pluginJson = PLUGIN_JSON } = {}) {
  const version = staxVersion(pluginJson);
  const parts = [
    '# Evidence format',
    '',
    `<!-- stax-version: ${version} -->`,
    `Carried from the stax contracts \`run-folder.md\` and \`evidence.md\`, stax version ${version}.`,
    'make-verifier rewrites this file from the contracts on every re-run; never edit it by hand,',
    'otherwise the next re-run shows the edit as a diff to undo. When the installed stax version',
    'differs from the stamp above, re-run make-verifier so that evidence follows the current format.',
  ];
  for (const [file, heading] of EVIDENCE_SECTIONS) {
    const p = path.join(contractsDir, file);
    let text;
    try {
      text = fs.readFileSync(p, 'utf8');
    } catch (err) {
      fail(`cannot read the contract ${p}: ${err.message}`);
    }
    parts.push('', `## ${heading} (from ${file})`, '', contractSection(text, heading, file));
  }
  return parts.join('\n') + '\n';
}

// ---- Rendering ----

function fill(template, ctx, where) {
  const outText = template.replace(/\{\{([a-z_]+)\}\}/g, (m, k) => {
    if (!Object.hasOwn(ctx, k)) fail(`template ${where} uses {{${k}}}, which the renderer does not provide`);
    return ctx[k];
  });
  const left = /\{\{[^}]*\}\}/.exec(outText);
  if (left) fail(`template ${where} still has ${left[0]} after rendering`);
  return outText;
}

const bullets = (items, none) => (items.length ? items.map((i) => `   - ${i}`).join('\n') : `   - ${none}`);
const plainBullets = (items, none) => (items.length ? items.map((i) => `- ${i}`).join('\n') : `- ${none}`);
const quoteYaml = (s) => s.replace(/'/g, "''");

/** The repo-relative skill folder, normalised (no trailing slash). */
export function normalizeTarget(target) {
  if (typeof target !== 'string' || target.trim() === '') fail('target: give the repo-relative folder of the verify skill');
  const t = target.replace(/\\/g, '/').replace(/\/+$/, '');
  if (path.isAbsolute(t) || t.split('/').includes('..') || t === '' || t === '.') fail(`target "${target}": must be a folder inside the repo, such as ${DEFAULT_TARGET}/`);
  const name = path.posix.basename(t);
  if (!NAME_RE.test(name)) fail(`target "${target}": the folder name "${name}" becomes the skill name, so it must use lowercase letters, digits and hyphens`);
  return t;
}

const NOT_SET = (what, key) => `Not set up: verify.json has no \`${key}\`. ${what} Re-run make-verifier to add it.`;

/** The rules list, backend and frontend parts of sides.md. */
export function sidesContext(spec, helpers) {
  const paths = (ps) => (ps.length ? ps.map((p) => `\`${p}\``).join(', ') : 'none listed');
  const rules = !Object.hasOwn(spec, 'rules')
    ? NOT_SET('Verifiers then take attacks from the tickets and decisions only, and say so in the evidence.', 'rules')
    : spec.rules === null
      ? 'This project has no rules list (the owner chose none). Verifiers take attacks from the tickets and decisions only, and say so in the evidence.'
      : [
          `\`${spec.rules}\` in the repo: the project's privacy, data, statistics and domain rules,`,
          'numbered so a finding can name the rule it breaks. Every agent reads it before it builds,',
          "verifies or audits anything, other people's agents included; its data rules bind the",
          'verifier too. Backend attacks come from it; a rule stated only in a chat or a brief does',
          'not count until it is written there.',
        ].join('\n');
  const b = spec.backend;
  const backend = !Object.hasOwn(spec, 'backend')
    ? NOT_SET('Verifiers then treat every changed path that is not a screen, style or client file as backend, and run repeat runs with the behaviour commands.', 'backend')
    : b === null
      ? 'This project has no backend side.'
      : [
          `- **Paths:** ${paths(b.paths)}. A changed path under one of these is backend.`,
          b.repeat
            ? `- **Repeat runs:** \`${helpers} exec -- "${b.repeat.replace(/"/g, '\\"')}"\`, ${b.runs} times in a row, with \`{targets}\` replaced by the changed packages or test files; any failure in any run is a flaky test.`
            : `- **Repeat runs:** no command set; run the changed tests ${b.runs} times through \`${helpers} exec\`.`,
          '- **Attacks:** three to six from the rules list above and the diff, run against this slot\'s app and test data; invariant attacks route by route, comparing response sizes and times.',
          '- **Merged state:** when a change touches the project\'s risky paths (`runtime.risky_paths` in the settings), check that the commit contains the latest integration branch.',
        ].join('\n');
  const f = spec.frontend;
  const frontend = !Object.hasOwn(spec, 'frontend')
    ? NOT_SET('Verifiers then treat screen, style and client files as frontend, drive in the default language only and say so, and the owner review has no demo command.', 'frontend')
    : f === null
      ? 'This project has no frontend side.'
      : [
          `- **Paths:** ${paths(f.paths)}. A changed path under one of these is frontend.`,
          `- **Languages:** ${f.languages.map((l) => `\`${l}\``).join(', ')}. Every "done when" item is driven in each.`,
          `- **Design:** ${f.design ? f.design : 'none set; side-by-side shots are then not possible and the evidence says so'}.`,
          '- **Browser:** the Playwright MCP tools when the session has them, else the browser tool in the Drive section of SKILL.md.',
          f.demo
            ? `- **Demo** for the owner's review (the built app with a fake model): take the runtime's \`demo\` lane first, then start \`${helpers} exec -- "${f.demo.command.replace(/"/g, '\\"')}"\` in the background and wait until \`${f.demo.ready_url}\` answers; stop it and release the lane when the review ends.`
            : '- **Demo:** no command set; the owner review then shows screenshots only.',
        ].join('\n');
  return { rules_section: rules, backend_section: backend, frontend_section: frontend };
}

/** Writes the rules list skeleton at a repo-relative path; refuses an existing file. */
export function writeRulesSkeleton(repo, rel, { templates = TEMPLATES } = {}) {
  repoPath(rel, '--to');
  if (!rel.endsWith('.md')) fail('--to: the rules list is a Markdown file (.md)');
  const target = path.join(repo, rel);
  if (fs.existsSync(target)) fail(`${rel} already exists; edit it instead of replacing it`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, fs.readFileSync(path.join(templates, 'rules.md'), 'utf8'));
  return target;
}

/** Renders the verify skill. Returns { name: content } for every generated file. */
export function renderSkill(rawSpec, target = DEFAULT_TARGET, { templates = TEMPLATES, contractsDir = CONTRACTS, pluginJson = PLUGIN_JSON } = {}) {
  const spec = validateSpec(rawSpec);
  const dir = normalizeTarget(target);
  const name = path.posix.basename(dir);
  const helpers = `node ${dir}/helpers.mjs`;
  const read = (f) => fs.readFileSync(path.join(templates, f), 'utf8');
  const server = spec.launch !== null;

  const ports = spec.ports
    ? `ports ${spec.ports.base + 0}${spec.ports.per_slot > 1 ? `-${spec.ports.base + spec.ports.per_slot - 1}` : ''} for slot 0, the next ${spec.ports.per_slot === 1 ? 'port' : `${spec.ports.per_slot} ports`} for slot 1, and so on`
    : 'no ports (nothing listens)';
  const db = spec.database ? `test database \`${spec.database.name}\` with the slot number filled in` : 'no test database';

  const doctorChecks = [
    ...spec.prerequisites.map((p) => `\`${p.check}\` succeeds (${p.name})`),
    ...spec.files.map((f) => `\`${f}\` exists in the worktree`),
    ...spec.credentials.map((c) => `credential \`${c.name}\` is set in ${c.source === 'env' ? 'the environment' : `\`${c.source}\``} (its value is never printed)`),
    spec.ports ? `this slot's ports are free` : null,
    ...spec.setup.map((c) => `setup \`${c}\` succeeds`),
    spec.database ? `the test database is rebuilt (${['drop', 'create', 'migrate', 'seed'].filter((k) => spec.database[k]).join(', ')})` : null,
    server ? `\`${spec.launch.command}\` starts and \`${spec.launch.ready_url}\` answers within ${spec.launch.timeout_s}s, then it is stopped` : null,
    spec.smoke ? `smoke command \`${spec.smoke}\` succeeds` : null,
  ].filter(Boolean);

  const launchSection = server
    ? [
        `1. Run \`${helpers} launch\`. It starts \`${spec.launch.command}\` in the background with this`,
        `   slot's environment and waits until \`${spec.launch.ready_url}\` answers (at most ${spec.launch.timeout_s}s),`,
        '   so that driving never starts against an app that is still booting.',
        '2. It prints the URL, the process id and the app log path; copy that log into',
        '   `logs/app.txt` in the bundle when an item fails, so that the failure has its server side.',
        `3. \`${helpers} stop\` stops it; \`launch\` on a running app only re-checks it, so that`,
        '   a second launch never starts a duplicate on the same ports.',
      ].join('\n')
    : [
        `${spec.project} has no long-running app. Prepare it with \`${helpers} run setup\`, then run`,
        `it through \`${helpers} exec\` (see Drive), so that every run gets this slot's environment.`,
        `The doctor's smoke command, \`${spec.smoke}\`, proves it runs at all.`,
      ].join('\n');

  const capture = {
    web: 'the steps taken, a before/after screenshot pair per step, console errors and failed network requests.',
    api: 'each request and its full response (status, headers, body) as a log file.',
    cli: 'each command with its exit code, stdout and stderr as a log file.',
    library: 'the consumer script, its output and its exit code as a log file.',
  }[spec.type];

  const runFolder = spec.run_folder
    ? `\`${spec.run_folder}\` (set by \`run_folder\` in the project settings)`
    : `\`<claude config dir>/stax/runs/${spec.project}/\` (claude config dir: \`$CLAUDE_CONFIG_DIR\`, else \`~/.claude\`)`;

  const ctx = {
    name,
    project: spec.project,
    type: spec.type,
    summary: spec.summary,
    stack: spec.stack.join(', '),
    dir,
    helpers,
    description: quoteYaml(
      `Verifies a ticket or change in ${spec.project} against its "done when" items: runs the doctor, ${server ? 'starts the app' : 'runs it'} with this worktree's own ${[spec.ports ? 'ports' : null, spec.database ? 'test database' : null].filter(Boolean).join(' and ') || 'environment'}, drives it like a user and captures evidence. Use when verifying a ticket, branch or change in ${spec.project} against its "done when" items.`,
    ),
    slot_desc: `${ports}; ${db}.`,
    doctor_app: server ? 'starts the app, waits until it answers, and stops it' : 'runs the smoke command',
    doctor_checks: plainBullets(doctorChecks, 'nothing beyond the slot'),
    launch_section: launchSection,
    formal_list: bullets(spec.formal.map((f) => `${f.name}: \`${f.command}\``), 'none configured: say so under "Not verified" in the evidence'),
    behaviour_list: bullets(spec.behaviour.map((f) => `${f.name}: \`${f.command}\``), 'none configured: say so under "Not verified" in the evidence'),
    evidence_capture: capture,
    run_folder: runFolder,
    cleanup_list: bullets(spec.cleanup.map((c) => `\`${c}\``), 'nothing else'),
    credentials_list: plainBullets(spec.credentials.map((c) => `\`${c.name}\`: from ${c.source}`), 'none'),
    files_list: plainBullets(spec.files.map((f) => `\`${f}\``), 'none'),
    drive_tool: spec.drive.tool,
    drive_entry: spec.drive.entry,
    drive_notes: plainBullets(spec.drive.notes, 'none'),
  };
  ctx.drive = fill(read(`drive-${spec.type}.md`), ctx, `drive-${spec.type}.md`).trimEnd();
  Object.assign(ctx, sidesContext(spec, helpers));

  return {
    'SKILL.md': fill(read('SKILL.md.tmpl'), ctx, 'SKILL.md.tmpl'),
    'evidence-format.md': renderEvidenceFormat({ contractsDir, pluginJson }),
    'helpers.mjs': read('helpers.mjs'),
    'sides.md': fill(read('sides.md.tmpl'), ctx, 'sides.md.tmpl'),
    'verify.json': JSON.stringify(spec, null, 2) + '\n',
  };
}

// ---- Draft mark ----

export function isDraft(skillText) {
  return skillText.includes(DRAFT_BEGIN);
}

/** The skill text without the draft block. Fails on a half-open block. */
export function stripDraft(skillText) {
  const lines = skillText.split('\n');
  const b = lines.indexOf(DRAFT_BEGIN);
  const e = lines.indexOf(DRAFT_END);
  if (b === -1 && e === -1) return skillText;
  if (b === -1 || e === -1 || e < b) fail(`the draft block is broken: "${DRAFT_BEGIN}" and "${DRAFT_END}" must both be present, in order, each on its own line`);
  const after = lines[e + 1] === '' && lines[b - 1] === '' ? e + 2 : e + 1;
  return [...lines.slice(0, b), ...lines.slice(after)].join('\n');
}

// ---- Diff ----

/** A line diff (longest common subsequence): lines prefixed "  ", "- " or "+ ". */
export function lineDiff(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  const n = x.length;
  const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) out.push(`  ${x[i++]}`), j++;
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) out.push(`- ${x[i++]}`);
    else out.push(`+ ${y[j++]}`);
  }
  return out;
}

/** Changed lines with up to `context` unchanged lines around them; "..." between hunks. */
function hunks(diff, context = 2) {
  const keep = diff.map((l) => !l.startsWith('  '));
  const show = diff.map((_, k) => keep.slice(Math.max(0, k - context), k + context + 1).some(Boolean));
  const out = [];
  let gap = false;
  diff.forEach((l, k) => {
    if (show[k]) {
      if (gap && out.length) out.push('  ...');
      out.push(l);
      gap = false;
    } else gap = true;
  });
  return out;
}

/** Compares a staged render with what is installed. The draft mark is ignored. */
export function diffDirs(staged, installed) {
  const files = new Set(GENERATED_FILES);
  if (fs.existsSync(installed)) for (const f of fs.readdirSync(installed)) if (fs.statSync(path.join(installed, f)).isFile()) files.add(f);
  const report = [];
  let changed = 0;
  for (const f of [...files].sort()) {
    const a = path.join(installed, f);
    const b = path.join(staged, f);
    const inA = fs.existsSync(a);
    const inB = fs.existsSync(b);
    if (inB && !inA) {
      report.push(`new       ${f}`);
      // helpers.mjs is the same stax script in every project; the rest is shown in full.
      if (f !== 'helpers.mjs') report.push(...fs.readFileSync(b, 'utf8').replace(/\n$/, '').split('\n').map((l) => `    + ${l}`));
      changed++;
    } else if (inA && !inB) {
      report.push(`kept      ${f} (not generated; install leaves it alone)`);
    } else {
      let ta = fs.readFileSync(a, 'utf8');
      let tb = fs.readFileSync(b, 'utf8');
      if (f === 'SKILL.md') {
        ta = stripDraft(ta);
        tb = stripDraft(tb);
      }
      if (ta === tb) report.push(`unchanged ${f}`);
      else {
        report.push(`changed   ${f}`);
        report.push(...hunks(lineDiff(ta, tb)).map((l) => `    ${l}`));
        changed++;
      }
    }
  }
  const installedSkill = path.join(installed, 'SKILL.md');
  const draft = fs.existsSync(installedSkill) ? isDraft(fs.readFileSync(installedSkill, 'utf8')) : null;
  report.push(`installed SKILL.md: ${draft === null ? 'none' : draft ? 'draft (its doctor has not passed yet)' : 'not draft'}`);
  report.push(changed ? `diff: ${changed} file(s) would change` : 'diff: no changes');
  return { changed, draft, report };
}

// ---- Repo reading ----

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) fail(`git ${args.join(' ')} failed in ${cwd}: ${(r.stderr || '').trim() || 'not a git repository'}`);
  return r.stdout.trim();
}

export function configDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/**
 * Project settings relevant to the verify skill, per docs/contracts/config.md:
 * the repo's .stax/config.yml wins over <config dir>/stax/projects/<repo>.yml.
 */
export function readSettings(repo, env = process.env) {
  const root = fs.realpathSync(git(['rev-parse', '--show-toplevel'], repo));
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo);
  const repoName = path.basename(path.dirname(common));
  const repoFile = path.join(root, '.stax', 'config.yml');
  const domainFile = path.join(configDir(env), 'stax', 'projects', `${repoName}.yml`);
  const warnings = [];
  let file = null;
  if (fs.existsSync(repoFile)) {
    file = repoFile;
    if (fs.existsSync(domainFile)) warnings.push(`both ${repoFile} and ${domainFile} exist; the repo file wins`);
  } else if (fs.existsSync(domainFile)) file = domainFile;
  else warnings.push('no project settings found; using the defaults (run the stax onboard command to set them up)');

  let data = {};
  if (file) {
    try {
      data = parseYaml(fs.readFileSync(file, 'utf8')) ?? {};
    } catch (err) {
      fail(`${file}: ${err.message}`);
    }
    if (!isObj(data)) fail(`${file}: must be a mapping`);
  }
  const pick = (k) => (Object.hasOwn(data, k) && data[k] !== null ? data[k] : null);
  const project = pick('project') ?? repoName;
  const verifySkill = pick('verify_skill') ?? `${DEFAULT_TARGET}/`;
  const runFolder = pick('run_folder');
  if (typeof project !== 'string' || !PROJECT_RE.test(project)) fail(`${file}: project must be a name (letters, digits, ".", "_", "-")`);
  if (typeof verifySkill !== 'string') fail(`${file}: verify_skill must be a path`);
  if (runFolder !== null && typeof runFolder !== 'string') fail(`${file}: run_folder must be a path or null`);
  const target = normalizeTarget(verifySkill);
  return {
    repo_root: root,
    settings_file: file,
    project,
    verify_skill: target,
    verify_skill_abs: path.join(root, target),
    installed: fs.existsSync(path.join(root, target, 'SKILL.md')),
    run_folder: runFolder,
    warnings,
  };
}

const MARKERS = [
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', '.nvmrc', '.node-version', '.tool-versions',
  'tsconfig.json', 'vite.config.ts', 'vite.config.js', 'next.config.js', 'next.config.mjs', 'next.config.ts',
  'playwright.config.ts', 'playwright.config.js', 'cypress.config.ts', 'cypress.config.js',
  'pyproject.toml', 'requirements.txt', 'Pipfile', 'poetry.lock', 'uv.lock', 'manage.py', 'pytest.ini', 'tox.ini',
  'go.mod', 'Cargo.toml', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'mix.exs',
  'Makefile', 'justfile', 'Taskfile.yml', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
  'Procfile', '.gitlab-ci.yml', 'README.md', 'CLAUDE.md', 'AGENTS.md',
];

/** Facts read from the repo, for make-verifier's first draft of the answers. */
export function detect(repo) {
  const root = fs.realpathSync(git(['rev-parse', '--show-toplevel'], repo));
  const has = (f) => fs.existsSync(path.join(root, f));
  const facts = { repo_root: root, markers: MARKERS.filter(has), env_files: [], package_json: null, makefile_targets: [], ci_workflows: [], scripts_dir: [] };
  // Env files are listed by name only and never opened: they may hold secrets.
  facts.env_files = fs.readdirSync(root).filter((f) => /^\.env/.test(f)).sort();
  if (has('package.json')) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      facts.package_json = {
        name: p.name ?? null,
        scripts: p.scripts ?? {},
        bin: p.bin ?? null,
        main: p.main ?? null,
        exports: p.exports ? Object.keys(isObj(p.exports) ? p.exports : { '.': p.exports }) : null,
        engines: p.engines ?? null,
        dependencies: Object.keys(p.dependencies ?? {}).sort(),
        devDependencies: Object.keys(p.devDependencies ?? {}).sort(),
      };
    } catch (err) {
      facts.package_json = { error: `package.json is not valid JSON: ${err.message}` };
    }
  }
  if (has('Makefile')) {
    for (const line of fs.readFileSync(path.join(root, 'Makefile'), 'utf8').split('\n')) {
      const m = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/.exec(line);
      if (m && !facts.makefile_targets.includes(m[1])) facts.makefile_targets.push(m[1]);
    }
  }
  const wf = path.join(root, '.github', 'workflows');
  if (fs.existsSync(wf)) facts.ci_workflows = fs.readdirSync(wf).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`).sort();
  if (has('scripts') && fs.statSync(path.join(root, 'scripts')).isDirectory()) facts.scripts_dir = fs.readdirSync(path.join(root, 'scripts')).sort();
  return facts;
}

// ---- Command line ----

function args(argv, allowed) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || !allowed.includes(a.slice(2))) fail(`unknown option "${a}" (allowed: ${allowed.map((k) => `--${k}`).join(', ') || 'none'})`);
    if (argv[i + 1] === undefined) fail(`${a} needs a value`);
    out[a.slice(2)] = argv[++i];
  }
  return out;
}
const need = (o, k) => o[k] ?? fail(`--${k} is required`);

function copyFiles(files, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), content);
}

export function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'detect': {
      const o = args(rest, ['repo']);
      console.log(JSON.stringify(detect(o.repo ?? process.cwd()), null, 2));
      return 0;
    }
    case 'settings': {
      const o = args(rest, ['repo']);
      console.log(JSON.stringify(readSettings(o.repo ?? process.cwd()), null, 2));
      return 0;
    }
    case 'render': {
      const o = args(rest, ['spec', 'target', 'out']);
      const specFile = need(o, 'spec');
      let spec;
      try {
        spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
      } catch (err) {
        fail(`${specFile}: ${err.code === 'ENOENT' ? 'not found' : `not valid JSON (${err.message})`}`);
      }
      const out = need(o, 'out');
      if (fs.existsSync(out) && fs.readdirSync(out).length) fail(`--out ${out} is not empty; use a new staging folder so that no stale file is installed`);
      const files = renderSkill(spec, need(o, 'target'));
      copyFiles(files, out);
      console.log(`rendered ${Object.keys(files).join(', ')} into ${out} (marked draft)`);
      return 0;
    }
    case 'diff': {
      const o = args(rest, ['staged', 'installed']);
      const { report } = diffDirs(need(o, 'staged'), need(o, 'installed'));
      console.log(report.join('\n'));
      return 0;
    }
    case 'install': {
      const o = args(rest, ['staged', 'to']);
      const staged = need(o, 'staged');
      const files = {};
      for (const f of GENERATED_FILES) {
        if (!fs.existsSync(path.join(staged, f))) fail(`${staged} has no ${f}; render first`);
        files[f] = fs.readFileSync(path.join(staged, f), 'utf8');
      }
      copyFiles(files, need(o, 'to'));
      console.log(`installed ${GENERATED_FILES.join(', ')} into ${o.to} (marked draft until its doctor passes)`);
      return 0;
    }
    case 'doctor': {
      const o = args(rest, ['skill']);
      const dir = path.resolve(need(o, 'skill'));
      const skillFile = path.join(dir, 'SKILL.md');
      if (!fs.existsSync(skillFile) || !fs.existsSync(path.join(dir, 'helpers.mjs'))) fail(`${dir} has no SKILL.md and helpers.mjs; install first`);
      const root = git(['rev-parse', '--show-toplevel'], dir);
      const r = spawnSync(process.execPath, [path.join(dir, 'helpers.mjs'), 'doctor'], { cwd: root, stdio: 'inherit' });
      const text = fs.readFileSync(skillFile, 'utf8');
      if (r.status !== 0) {
        console.log(`still draft: the doctor failed, so ${skillFile} keeps its draft mark; fix verify.json, re-render and run the doctor again`);
        return 1;
      }
      if (!isDraft(text)) {
        console.log(`not marked draft: ${skillFile} had already passed its doctor`);
        return 0;
      }
      fs.writeFileSync(skillFile, stripDraft(text));
      console.log(`draft mark removed: ${skillFile} (its doctor passed)`);
      return 0;
    }
    case 'rules': {
      const o = args(rest, ['to', 'repo']);
      console.log(`wrote the rules list skeleton to ${writeRulesSkeleton(o.repo ?? process.cwd(), need(o, 'to'))}`);
      return 0;
    }
    default:
      fail(`unknown command "${cmd ?? ''}" (detect, settings, render, diff, install, doctor, rules)`);
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`make-verifier: ${err instanceof RenderError ? err.message : err.stack || err}\n`);
    process.exit(2);
  }
}
