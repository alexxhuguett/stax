#!/usr/bin/env node
// Checks a domain or project settings file against docs/contracts/config.md before
// onboarding writes it: the stax YAML subset (read with scripts/lib/yaml.mjs), every key
// known, every value of the right type, no domain-only key in a project file. The `runtime:`
// section is checked by the runtime's own code (scripts/lib/runtime/config.mjs), so a file
// onboarding accepts is one the runtime accepts.
//
// Usage:
//   node check-settings.mjs domain  <file>
//   node check-settings.mjs project <file>
//   node check-settings.mjs machine <file>   (<config dir>/stax/machine.yml: only
//       version and runtime.capacity, .accounts, .reserved, .slots; runtime.md, "Settings")
//   node check-settings.mjs read    <file>   (prints the file as JSON, read with the stax
//       YAML reader, so onboarding never reads settings by eye)
//
// Exit 0 and "ok <file>" when the file is valid (read: exit 0 and the JSON). Exit 1 with
// one line per problem on stderr ("<file>: <key>: <problem>") when it is not, or
// "<file>: <error>" when it can't be read or parsed. Exit 2 on bad usage.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';
import { validateRuntime, runtimeSettings, machineProblems } from '../../../scripts/lib/runtime/config.mjs';

const DOMAIN_ONLY = ['identity', 'allowed', 'never_read', 'password_manager'];
const ROLES = ['coordinator', 'worker', 'verifier', 'prototyper', 'researcher'];
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const OWNER_RE = /^[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const REL_RE = /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/;
const HHMM_RE = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v !== '';
const isRel = (v) => isStr(v) && REL_RE.test(v) && !v.split('/').includes('..');

// A schema node is either a check function (value, key) -> problem string or null, or a
// mapping of key -> node. `required` lists keys that must be present at that level.
const str = (v) => (isStr(v) ? null : 'expected a non-empty string');
const strOrNull = (v) => (v === null || isStr(v) ? null : 'expected a string or null');
const rel = (v) => (isRel(v) ? null : 'expected a repo-relative path without ".."');
const relOrNull = (v) => (v === null ? null : rel(v));
const capOrNull = (v) => (v === null || (Number.isInteger(v) && v > 0) ? null : 'expected a whole number above 0, or null');
// USD caps may also be a quoted decimal ("12.5"), as the runtime and the budget script read them.
const usdOrNull = (v) => (v === null || (Number.isInteger(v) && v > 0) || (typeof v === 'string' && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(v) && Number(v) > 0) ? null : 'expected a number above 0 (a decimal is quoted, "12.5"), or null');
const listOf = (check, what) => (v) => {
  if (!Array.isArray(v)) return `expected a list of ${what} (write [] for none)`;
  for (const [i, item] of v.entries()) {
    const p = check(item);
    if (p) return `item ${i + 1}: ${p}`;
  }
  return null;
};
const nonNegIntOrNull = (v) => (v === null || (Number.isInteger(v) && v >= 0) ? null : 'expected a whole number of at least 0, or null');
// The runtime's checks name their own keys ("runtime.guard.mode: ..."), so their problems are
// passed on as they are. runtimeSettings adds what validateRuntime leaves out (an account
// entry missing name or config_dir).
const runtimeSection = (v) => {
  const problems = validateRuntime(v);
  if (problems.length) return problems;
  try {
    runtimeSettings(v);
  } catch (err) {
    return err.problems ?? [err.message];
  }
  return null;
};
const oneOf = (...vals) => (v) => (vals.includes(v) ? null : `expected one of ${vals.join(', ')}`);

const DOMAIN = {
  required: ['version', 'domain', 'identity', 'allowed', 'never_read'],
  keys: {
    version: oneOf(1),
    domain: (v) => (isStr(v) && NAME_RE.test(v) ? null : 'expected a short name: lowercase letters, digits, hyphens'),
    identity: {
      required: ['name', 'email', 'github'],
      keys: {
        name: str,
        email: (v) => (isStr(v) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : 'expected an email address'),
        github: (v) => (isStr(v) && OWNER_RE.test(v) ? null : 'expected a GitHub login'),
      },
    },
    allowed: {
      required: ['orgs'],
      keys: {
        orgs: listOf((v) => (isStr(v) && OWNER_RE.test(v) ? null : 'expected an org name'), 'org names'),
        repos: listOf((v) => (isStr(v) && SLUG_RE.test(v) ? null : 'expected owner/repo'), 'owner/repo entries'),
      },
    },
    never_read: listOf(str, 'glob patterns'),
    password_manager: (v) => (v === null ? null : 'must be null for now (backlog B9)'),
    secret_patterns: listOf((v) => {
      if (!isMap(v)) return 'expected name and pattern';
      const extra = Object.keys(v).filter((k) => k !== 'name' && k !== 'pattern');
      if (extra.length) return `unknown key ${extra[0]}`;
      return isStr(v.name) && NAME_RE.test(v.name) && isStr(v.pattern) ? null : 'expected name (lowercase, hyphens) and pattern';
    }, 'extra scrub patterns'),
    defaults: {
      required: [],
      keys: {
        tracker: (v) => (v === null || (isStr(v) && NAME_RE.test(v)) ? null : 'expected an adapter name'),
        docs: { required: [], keys: { location: (v) => (v === null || (isStr(v) && NAME_RE.test(v)) ? null : 'expected repo or a docs adapter name'), path: relOrNull } },
      },
    },
  },
};

const PROJECT = {
  required: ['version'],
  keys: {
    version: oneOf(1),
    project: (v) => (v === null || (isStr(v) && /^[A-Za-z0-9._-]+$/.test(v)) ? null : 'expected a folder-safe name'),
    tracker: {
      required: [],
      keys: {
        adapter: (v) => (v === null || (isStr(v) && NAME_RE.test(v)) ? null : 'expected plain-files, github-issues or a domain adapter name'),
        space: strOrNull,
        tickets_folder: relOrNull,
      },
    },
    docs: {
      required: [],
      keys: {
        location: (v) => (v === null || (isStr(v) && NAME_RE.test(v)) ? null : 'expected repo or a docs adapter name'),
        path: relOrNull,
        start_here: relOrNull,
        decisions: relOrNull,
        handoffs: relOrNull,
        digests: relOrNull,
        rules: relOrNull,
      },
    },
    tickets: { required: [], keys: { cap_extra_pct: nonNegIntOrNull } },
    branches: {
      required: [],
      keys: {
        integration: (v) => (v === null || (isStr(v) && BRANCH_RE.test(v)) ? null : 'expected a branch name'),
        production: (v) => (v === null || (isStr(v) && BRANCH_RE.test(v)) ? null : 'expected a branch name'),
      },
    },
    worktree: { required: [], keys: { copy: listOf(rel, 'repo-relative paths') } },
    parallel_limit: (v) => (v === null || (Number.isInteger(v) && v >= 1) ? null : 'expected a whole number of at least 1'),
    budgets: {
      required: [],
      keys: { per_ticket_usd: usdOrNull, per_day_usd: usdOrNull, per_ticket_tokens: capOrNull, per_day_tokens: capOrNull },
    },
    workday_end: (v) => (v === null || (typeof v === 'string' && HHMM_RE.test(v)) ? null : 'expected "HH:MM" (quoted) or null'),
    timezone: (v) => (v === null || (isStr(v) && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(v)) ? null : 'expected an IANA name such as Europe/London'),
    deploy: { required: [], keys: { commands: listOf(str, 'command prefixes') } },
    verify_skill: relOrNull,
    roles: {
      required: [],
      keys: Object.fromEntries(ROLES.map((r) => [r, { required: [], keys: { model: strOrNull, effort: strOrNull } }])),
    },
    runtime: runtimeSection,
    run_folder: (v) => (v === null || (isStr(v) && (v.startsWith('/') || v.startsWith('~/'))) ? null : 'expected an absolute path, one starting with ~/, or null'),
  },
};

function walk(value, schema, where, problems) {
  if (typeof schema === 'function') {
    const p = schema(value);
    if (Array.isArray(p)) problems.push(...p);
    else if (p) problems.push(`${where}: ${p}`);
    return;
  }
  if (!isMap(value)) {
    problems.push(`${where || 'file'}: expected a mapping`);
    return;
  }
  for (const k of Object.keys(value)) {
    const key = where ? `${where}.${k}` : k;
    if (!Object.hasOwn(schema.keys, k)) {
      problems.push(`${key}: unknown key`);
      continue;
    }
    walk(value[k], schema.keys[k], key, problems);
  }
  for (const k of schema.required) {
    if (!Object.hasOwn(value, k)) problems.push(`${where ? `${where}.` : ''}${k}: required`);
  }
}

/** Returns the list of problems with a settings value of the given kind. */
export function checkSettings(kind, data) {
  const problems = [];
  if (kind === 'machine') {
    // The runtime's own checks: only machine keys, then the same runtime validation.
    problems.push(...machineProblems(data));
    if (!problems.length && isMap(data) && Object.hasOwn(data, 'runtime')) problems.push(...(runtimeSection(data.runtime) ?? []));
    return problems;
  }
  if (kind === 'project' && isMap(data)) {
    for (const k of DOMAIN_ONLY) {
      if (Object.hasOwn(data, k)) problems.push(`${k}: domain-only key; it belongs in domain.yml, never in project settings`);
    }
    const rest = Object.fromEntries(Object.entries(data).filter(([k]) => !DOMAIN_ONLY.includes(k)));
    walk(rest, PROJECT, '', problems);
  } else {
    walk(data, kind === 'domain' ? DOMAIN : PROJECT, '', problems);
  }
  return problems;
}

function main(argv) {
  const [kind, file, ...extra] = argv;
  if (!['domain', 'project', 'machine', 'read'].includes(kind) || !file || extra.length) {
    process.stderr.write('usage: node check-settings.mjs domain|project|machine|read <file>\n');
    return 2;
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    process.stderr.write(`${file}: cannot read: ${err.code ?? err.message}\n`);
    return 1;
  }
  let data;
  try {
    data = parseYaml(text);
  } catch (err) {
    process.stderr.write(`${file}: ${err.message}\n`);
    return 1;
  }
  if (kind === 'read') {
    process.stdout.write(`${JSON.stringify(data)}\n`);
    return 0;
  }
  const problems = checkSettings(kind, data);
  if (problems.length) {
    for (const p of problems) process.stderr.write(`${file}: ${p}\n`);
    return 1;
  }
  process.stdout.write(`ok ${file}\n`);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
