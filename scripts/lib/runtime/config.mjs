// Runtime settings (docs/contracts/runtime.md, "Settings"): defaults and validation of the
// `runtime:` section of project settings. Unknown keys are an error, like the rest of the
// project settings (config.md), so a typo never silently falls back to a default.

export const DEFAULTS = Object.freeze({
  max_jobs: 4,
  max_reviews: 2,
  max_attempts: 3,
  profiles: { cpu: 3, memory: 2, light: 99 },
  launch_gap_s: 60,
  lane_lease_s: 2400,
  slots: { cpu: 2, memory: 2 },
  capacity: {
    min_free_pages: 32000,
    max_swapout_per_min: 5000,
    max_compressor_growth_mb_per_min: 300,
    max_load5: 40,
    min_disk_gb: 30,
    margin_pct: 15,
    swap_warn_mb: 6000,
  },
  accounts: [],
  reserved: [],
  guard: { mode: 'notify', quiet_hours: null },
  idle_interval_min: 60,
  risky_paths: [],
  frontend_paths: [],
  ticket_id_pattern: '[A-Z][A-Z0-9]+-\\d+|T\\d+',
  full_local_check: 'idle',
  cleanup: { commands: [], keep_days: 30 },
});

const NAME_RE = /^[A-Za-z0-9_.-]+$/;
const HOURS_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$/;

const posInt = (v) => (Number.isInteger(v) && v >= 1 ? null : 'expected an integer >= 1');
const nonNegInt = (v) => (Number.isInteger(v) && v >= 0 ? null : 'expected an integer >= 0');
const pct = (v) => (Number.isInteger(v) && v >= 0 && v < 100 ? null : 'expected an integer from 0 to 99');
const str = (v) => (typeof v === 'string' && v.length > 0 ? null : 'expected a non-empty string');

function obj(keys) {
  return (v, where, problems) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return 'expected a mapping';
    for (const k of Object.keys(v)) {
      if (!Object.hasOwn(keys, k)) { problems.push(`${where}.${k}: unknown key`); continue; }
      check(v[k], keys[k], `${where}.${k}`, problems);
    }
    return null;
  };
}

function list(item) {
  return (v, where, problems) => {
    if (!Array.isArray(v)) return 'expected a list';
    v.forEach((x, i) => check(x, item, `${where}[${i}]`, problems));
    return null;
  };
}

function check(v, rule, where, problems) {
  if (v === null) return; // null = not set, the default applies
  const p = rule(v, where, problems);
  if (p) problems.push(`${where}: ${p}`);
}

const SCHEMA = obj({
  max_jobs: posInt,
  max_reviews: posInt,
  max_attempts: posInt,
  profiles: obj({ cpu: nonNegInt, memory: nonNegInt, light: nonNegInt }),
  launch_gap_s: nonNegInt,
  lane_lease_s: posInt,
  slots: obj({ cpu: posInt, memory: posInt }),
  capacity: obj({
    min_free_pages: nonNegInt,
    max_swapout_per_min: nonNegInt,
    max_compressor_growth_mb_per_min: nonNegInt,
    max_load5: posInt,
    min_disk_gb: nonNegInt,
    margin_pct: pct,
    swap_warn_mb: nonNegInt,
  }),
  accounts: list(obj({ name: (v) => (typeof v !== 'string' || !NAME_RE.test(v) ? 'expected a name of letters, digits, . _ -' : v === 'session' ? '"session" is reserved for the session\'s own config' : null), config_dir: str })),
  reserved: list(str),
  guard: obj({
    mode: (v) => (v === 'notify' || v === 'quiet' ? null : 'expected notify or quiet'),
    quiet_hours: (v) => (typeof v === 'string' && HOURS_RE.test(v) ? null : 'expected "HH:MM-HH:MM"'),
  }),
  idle_interval_min: posInt,
  risky_paths: list(str),
  frontend_paths: list(str),
  ticket_id_pattern: (v) => {
    if (typeof v !== 'string' || v === '') return 'expected a regular expression';
    try {
      new RegExp(v, 'g');
      return null;
    } catch (e) {
      return `expected a regular expression (${e.message})`;
    }
  },
  full_local_check: (v) => (['idle', 'never', 'always'].includes(v) ? null : 'expected idle, never or always'),
  cleanup: obj({
    commands: list(obj({ command: str, path: str, max_gb: nonNegInt })),
    keep_days: posInt,
  }),
});

/** Problems in a `runtime:` section, as "runtime.key: reason" strings. */
export function validateRuntime(section) {
  const problems = [];
  if (section === undefined || section === null) return problems;
  check(section, SCHEMA, 'runtime', problems);
  return problems;
}

function merge(base, over) {
  if (over === null || over === undefined) return structuredClone(base);
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over;
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over)) out[k] = Object.hasOwn(base, k) ? merge(base[k], v) : v;
  return out;
}

/** The effective runtime settings: defaults overridden key by key. Throws on problems. */
export function runtimeSettings(section) {
  const problems = validateRuntime(section);
  if (problems.length) {
    const e = new Error(problems.join('\n'));
    e.problems = problems;
    throw e;
  }
  for (const a of section?.accounts ?? []) {
    if (a === null || !a.name || !a.config_dir) throw new Error('runtime.accounts: every entry needs name and config_dir');
  }
  return merge(DEFAULTS, section ?? {});
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Layer `over` on `base` (config.md, "Lookup order"): mappings merge key by key; lists and
 * values replace. Keys are set as own properties, so a `__proto__` key never changes a prototype.
 */
export function mergeSettings(base, over) {
  if (!isMap(base) || !isMap(over)) return over === undefined ? base : over;
  const out = {};
  const put = (k, v) => Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  for (const k of Object.keys(base)) put(k, base[k]);
  for (const k of Object.keys(over)) put(k, Object.hasOwn(base, k) ? mergeSettings(base[k], over[k]) : over[k]);
  return out;
}

/** The only keys the machine layer may set (runtime.md, "Settings"). */
export const MACHINE_KEYS = ['capacity', 'accounts', 'reserved', 'slots'];

/** Problems in `<config dir>/stax/machine.yml`: `version: 1` and `runtime:` with machine keys only. */
export function machineProblems(data) {
  if (data === null) return [];
  if (!isMap(data)) return ['expected a mapping'];
  const p = [];
  for (const k of Object.keys(data)) {
    if (k !== 'version' && k !== 'runtime') p.push(`${k}: not a machine setting (only runtime.${MACHINE_KEYS.join(', runtime.')})`);
  }
  if (Object.hasOwn(data, 'version') && data.version !== 1) p.push('version: expected 1');
  const r = data.runtime;
  if (r === undefined || r === null) return p;
  if (!isMap(r)) return [...p, 'runtime: expected a mapping'];
  for (const k of Object.keys(r)) {
    if (!MACHINE_KEYS.includes(k)) p.push(`runtime.${k}: not a machine setting (only runtime.${MACHINE_KEYS.join(', runtime.')})`);
  }
  return [...p, ...validateRuntime(r)];
}
