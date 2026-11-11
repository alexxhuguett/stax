// Tests for hooks/scrub/scrub-writes.mjs, fed fake PreToolUse payloads. Secrets are
// obviously fake values built from parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle, protectedRoots, findRepo, projectSettings } from '../../hooks/scrub/handler.mjs';
import { runHook } from '../../hooks/scrub/run.mjs';
import { EXIT_ALLOW, EXIT_BLOCK } from '../../hooks/scrub/constants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(here, '../../hooks/scrub/scrub-writes.mjs');
const FIXTURES = path.join(here, 'fixtures');
const HOME = '/home/jane';
const CONFIG = path.join(FIXTURES, 'domain-extra');
const CWD = '/work/example-app';
const RUNS = path.join(CONFIG, 'stax', 'runs');
const BUNDLE = path.join(RUNS, 'example-app', 'evidence', 'ACME-12', '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a');
const TOKEN = 'gh' + 'p_' + 'FAKE0'.repeat(8);
const EXTRA = 'ex' + 'm_' + 'FAKE0'.repeat(5).slice(0, 24);

function deps(extra = {}) {
  return {
    env: { CLAUDE_CONFIG_DIR: CONFIG },
    homedir: () => HOME,
    cwd: () => CWD,
    readFile: (p) => {
      if (p === path.join(CWD, '.stax', 'config.yml')) {
        const e = new Error('no such file');
        e.code = 'ENOENT';
        throw e;
      }
      return fs.readFileSync(p, 'utf8');
    },
    ...extra,
  };
}

function payload(tool_name, tool_input, cwd = CWD) {
  return { session_id: 's1', hook_event_name: 'PreToolUse', cwd, tool_name, tool_input };
}

// ---- Secret in content -> scrubbed ----

test('Write into the run folder with a secret is rewritten with the secret redacted', () => {
  const input = { file_path: path.join(BUNDLE, 'logs', 'console.txt'), content: `ok\ntoken ${TOKEN}\nmail jane@example.org\n` };
  const r = handle(payload('Write', input), deps());
  assert.equal(r.decision, 'rewrite');
  assert.deepEqual(r.updatedInput, { file_path: input.file_path, content: 'ok\ntoken [REDACTED:github-token]\nmail [REDACTED:email]\n' });
  assert.match(r.context, /2 secrets \(github-token, email\) redacted/);
  assert.ok(!r.context.includes(TOKEN));
});

test('Edit into the run folder scrubs new_string and keeps every other field', () => {
  const input = { file_path: path.join(BUNDLE, 'verdict.md'), old_string: 'None.', new_string: `API_KEY=fake000 and ${EXTRA}`, replace_all: false };
  const r = handle(payload('Edit', input), deps());
  assert.equal(r.decision, 'rewrite');
  assert.deepEqual(r.updatedInput, { ...input, new_string: 'API_KEY=[REDACTED:secret-assignment] and [REDACTED:example-internal-token]' });
});

test('a run_folder override in .stax/config.yml is protected too', () => {
  const custom = '/data/stax-runs/example-app';
  const d = deps({ readFile: (p) => (p === path.join(CWD, '.stax', 'config.yml') ? `version: 1\nrun_folder: ${custom}\n` : fs.readFileSync(p, 'utf8')) });
  assert.ok(protectedRoots(CWD, d).includes(custom));
  const r = handle(payload('Write', { file_path: `${custom}/run-log.md`, content: TOKEN }), d);
  assert.equal(r.decision, 'rewrite');
});

test('any path under a stax/runs folder is protected, whatever the config dir', () => {
  const r = handle(payload('Write', { file_path: '/home/jane/.claude-work/stax/runs/x/run-log.md', content: TOKEN }), deps());
  assert.equal(r.decision, 'rewrite');
});

test('Bash naming the run folder with a secret is blocked', () => {
  for (const command of [
    `echo "${TOKEN}" > ${BUNDLE}/logs/a.txt`,
    `printf 'Authorization: Bearer fake000' >> ~/.claude/stax/runs/example-app/run-log.md`,
  ]) {
    const r = handle(payload('Bash', { command }), deps());
    assert.equal(r.decision, 'block', command);
    assert.ok(!r.reason.includes(TOKEN) && !r.reason.includes('fake000'));
  }
  // Working inside the run folder counts as naming it.
  assert.equal(handle(payload('Bash', { command: `echo ${TOKEN} > logs/a.txt` }, BUNDLE), deps()).decision, 'block');
});

// ---- Clean content or other paths -> allowed ----

test('clean content into the run folder is allowed unchanged', () => {
  const content = 'ACME-12 pass on 3f2a9c1\nsee src/auth/api_key_store.ts and 5f0c2b1e-8d3a-4c6f-9e7b-1a2b3c4d5e6f\n';
  assert.deepEqual(handle(payload('Write', { file_path: path.join(BUNDLE, 'verdict.md'), content }), deps()), { decision: 'allow' });
  assert.deepEqual(handle(payload('Bash', { command: `ls ${BUNDLE}` }), deps()), { decision: 'allow' });
});

test('writes outside the run folder are not this hook\'s business', () => {
  assert.deepEqual(handle(payload('Write', { file_path: `${CWD}/tests/fixtures/token.txt`, content: TOKEN }), deps()), { decision: 'allow' });
  assert.deepEqual(handle(payload('Bash', { command: `echo ${TOKEN}` }), deps()), { decision: 'allow' });
  assert.deepEqual(handle(payload('Read', { file_path: path.join(BUNDLE, 'verdict.md') }), deps()), { decision: 'allow' });
});

// ---- Malformed payloads and crashes -> fail closed ----

test('malformed payloads throw (the entry turns that into a block)', () => {
  const bad = [
    null,
    [],
    'x',
    { tool_input: {} },
    { tool_name: 'Write' },
    payload('Write', { file_path: path.join(BUNDLE, 'a.txt') }),
    payload('Write', { content: 'x' }),
    payload('Edit', { file_path: path.join(BUNDLE, 'a.txt'), new_string: 5 }),
    payload('Bash', {}),
  ];
  for (const p of bad) assert.throws(() => handle(p, deps()), undefined, JSON.stringify(p));
});

test('crash path 1: invalid JSON on stdin blocks with exit 2', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{not json', encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: CONFIG } });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /scrub-writes: blocked because the hook failed \(safety hooks fail closed\): the hook payload on stdin is not valid JSON/);
  assert.equal(r.stdout, '');
});

test('crash path 2: a throwing dependency blocks with exit 2', () => {
  const boom = deps({ readFile: () => { throw new Error('disk on fire'); } });
  assert.throws(() => handle(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: TOKEN }), boom), /disk on fire/);
  let err = '';
  let out = '';
  const code = runHook('scrub-writes', handle, boom, {
    stdin: () => JSON.stringify(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: TOKEN })),
    stdout: (s) => { out += s; },
    stderr: (s) => { err += s; },
  });
  assert.equal(code, EXIT_BLOCK);
  assert.match(err, /fail closed\): .*disk on fire/);
  assert.equal(out, '');
  process.exitCode = 0;
});

test('a broken domain.yml or project config blocks protected writes', () => {
  const badDomain = { ...deps(), env: { CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-bad') } };
  assert.throws(() => handle(payload('Write', { file_path: '/x/stax/runs/a/run-log.md', content: TOKEN }), badDomain), /not a valid regular expression/);
  const badConfig = deps({ readFile: (p) => (p.endsWith('config.yml') ? 'run_folder: [x]\n' : fs.readFileSync(p, 'utf8')) });
  assert.throws(() => handle(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: 'x' }), badConfig));
});

test('a handle that returns no decision blocks', () => {
  let err = '';
  const code = runHook('scrub-writes', () => ({}), deps(), { stdin: () => '{}', stdout: () => {}, stderr: (s) => { err += s; } });
  assert.equal(code, EXIT_BLOCK);
  assert.match(err, /handle returned no decision/);
  process.exitCode = 0;
});

// ---- The real entry ----

test('end to end: rewrite prints updatedInput JSON with exit 0; clean prints nothing', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: CONFIG };
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-scrub-hook-'));
  const input = { file_path: path.join(BUNDLE, 'logs', 'a.txt'), content: `x ${TOKEN}` };
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Write', input, cwd)), encoding: 'utf8', env });
  assert.equal(r.status, EXIT_ALLOW, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(Object.hasOwn(out.hookSpecificOutput, 'permissionDecision'), false);
  assert.deepEqual(out.hookSpecificOutput.updatedInput, { file_path: input.file_path, content: 'x [REDACTED:github-token]' });
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));

  const clean = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Write', { ...input, content: 'clean' }, cwd)), encoding: 'utf8', env });
  assert.equal(clean.status, EXIT_ALLOW);
  assert.equal(clean.stdout, '');

  const blocked = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Bash', { command: `echo ${TOKEN} > ${BUNDLE}/a.txt` }, cwd)), encoding: 'utf8', env });
  assert.equal(blocked.status, EXIT_BLOCK);
  assert.match(blocked.stderr, /scrub-writes: blocked: .*github-token/);
});

// Timing that holds up on a busy machine: the hook's own work is limited on CPU time
// (process.cpuUsage), which waiting for a core barely inflates; a whole process run is
// limited on wall time with a generous margin. STAX_STRICT_TIMING=1 makes the wall-time
// limit the strict one (1 s per process run, the "well under a second" target).
const STRICT_TIMING = process.env.STAX_STRICT_TIMING === '1';
const PROCESS_WALL_MS = STRICT_TIMING ? 1000 : 5000;
function timed(fn) {
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  const value = fn();
  const c = process.cpuUsage(c0);
  return { value, cpu: (c.user + c.system) / 1000, wall: performance.now() - t0 };
}

test('runtime: well under a second per call', () => {
  const big = `${'line of ordinary log text with a path src/a/b.ts and sha 8be41d0\n'.repeat(5000)}${TOKEN}\n`;
  const t = timed(() => handle(payload('Write', { file_path: path.join(BUNDLE, 'logs', 'big.txt'), content: big }), deps()));
  assert.equal(t.value.decision, 'rewrite');
  assert.ok(t.cpu < 500, `handle on a 330 KB write: ${t.cpu.toFixed(0)} ms CPU`);
  if (STRICT_TIMING) assert.ok(t.wall < 500, `handle on a 330 KB write: ${t.wall.toFixed(0)} ms wall`);
  const s = timed(() => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: TOKEN })), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: CONFIG } }));
  assert.equal(s.value.status, EXIT_ALLOW);
  assert.ok(s.wall < PROCESS_WALL_MS, `a whole process run: ${s.wall.toFixed(0)} ms`);
});

// ---- The wrapper fails closed even when the hook can't load ----

const WRAPPER_SRC = fs.readFileSync(HOOK, 'utf8');

function wrapperWith(handlerSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-scrub-wrapper-'));
  fs.writeFileSync(path.join(dir, 'scrub-writes.mjs'), WRAPPER_SRC);
  if (handlerSource !== null) fs.writeFileSync(path.join(dir, 'handler.mjs'), handlerSource);
  return path.join(dir, 'scrub-writes.mjs');
}

const WRITE_INPUT = JSON.stringify(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: TOKEN }));

test('the wrapper has no static imports', () => {
  assert.doesNotMatch(WRAPPER_SRC, /^\s*import\s/m);
});

test('crash path 3: a missing module exits 2', () => {
  for (const src of [null, "import './does-not-exist.mjs';\nexport function main() { return 0; }\n"]) {
    const r = spawnSync(process.execPath, [wrapperWith(src)], { input: WRITE_INPUT, encoding: 'utf8' });
    assert.equal(r.status, EXIT_BLOCK, String(src));
    assert.match(r.stderr, /scrub-writes: blocked because the hook failed \(safety hooks fail closed\)/);
    assert.equal(r.stdout, '');
  }
});

test('crash path 4: a throw at load, in main, later, or an odd exit code exits 2', () => {
  const sources = [
    "throw new Error('broken at load');\n",
    "export function main() { throw new Error('broken in main'); }\n",
    "export function main() { setTimeout(() => { throw new Error('broken later'); }, 1); return 0; }\n",
    "export function main() { Promise.reject(new Error('rejected later')); return 0; }\n",
    'export function main() { return 1; }\n',
    'export const notMain = 1;\n',
  ];
  for (const src of sources) {
    const r = spawnSync(process.execPath, [wrapperWith(src)], { input: WRITE_INPUT, encoding: 'utf8' });
    assert.equal(r.status, EXIT_BLOCK, src);
    assert.match(r.stderr, /fail closed/, src);
  }
});

// ---- Project settings lookup (config.md order) ----

function repoLayout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-scrub-repo-'));
  const main = path.join(root, 'example-app');
  const wt = path.join(root, 'wt', 'acme-12');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'acme-12'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'acme-12', 'commondir'), '../..\n');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'acme-12')}\n`);
  const config = path.join(root, 'config');
  fs.mkdirSync(path.join(config, 'stax', 'projects'), { recursive: true });
  return { root, main, wt, config };
}

function realDeps(config) {
  return { env: { CLAUDE_CONFIG_DIR: config }, homedir: () => HOME, cwd: () => '/', readFile: (p) => fs.readFileSync(p, 'utf8') };
}

test('findRepo finds the main checkout from a worktree, and from the main checkout', () => {
  const { main, wt, config } = repoLayout();
  assert.deepEqual(findRepo(path.join(wt, 'src'), realDeps(config)), { top: wt, main });
  assert.deepEqual(findRepo(main, realDeps(config)), { top: main, main });
});

test('run_folder from <config dir>/stax/projects/<repo>.yml is protected', () => {
  const { root, wt, config } = repoLayout();
  const custom = path.join(root, 'custom-runs');
  fs.writeFileSync(path.join(config, 'stax', 'projects', 'example-app.yml'), `version: 1\nrun_folder: ${custom}\n`);
  const d = realDeps(config);
  assert.equal(projectSettings(path.join(wt, 'src'), d).file, path.join(config, 'stax', 'projects', 'example-app.yml'));
  assert.ok(protectedRoots(wt, d).includes(custom));
  const r = handle(payload('Write', { file_path: path.join(custom, 'run-log.md'), content: TOKEN }, wt), d);
  assert.equal(r.decision, 'rewrite');
});

test('the repo file wins over the projects file', () => {
  const { root, wt, config } = repoLayout();
  fs.writeFileSync(path.join(config, 'stax', 'projects', 'example-app.yml'), `version: 1\nrun_folder: ${path.join(root, 'from-projects')}\n`);
  fs.mkdirSync(path.join(wt, '.stax'));
  fs.writeFileSync(path.join(wt, '.stax', 'config.yml'), `version: 1\nrun_folder: ${path.join(root, 'from-repo')}\n`);
  const roots = protectedRoots(wt, realDeps(config));
  assert.ok(roots.includes(path.join(root, 'from-repo')));
  assert.ok(!roots.includes(path.join(root, 'from-projects')));
});

test('a broken projects file blocks protected writes', () => {
  const { wt, config } = repoLayout();
  fs.writeFileSync(path.join(config, 'stax', 'projects', 'example-app.yml'), 'run_folder: [x]\n');
  assert.throws(() => handle(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: 'x' }, wt), realDeps(config)));
});

// ---- Runtime on pathological input: every pattern is linear ----

const SIZE = 300 * 1024;
const fill = (s) => s.repeat(Math.ceil(SIZE / s.length)).slice(0, SIZE);
function b64url(n) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let x = 7;
  let out = '';
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += abc[x % 64];
  }
  return out;
}

test('runtime: a 300 KB line of each pathological shape runs well under a second through the hook', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: CONFIG };
  const shapes = {
    'my-token-value-': fill('my-token-value-'),
    'key.': fill('key.'),
    base64url: b64url(SIZE),
    'TOKEN-': fill('TOKEN-'),
    'a:': fill('a:'),
    'eyJa.': fill('eyJa.'),
    'x://a + :b': `x://a${fill(':b')}`,
    'a.b@': fill('a.b@'),
    '@a.': fill('@a.'),
    'a@ + b.': `a@${fill('b.')}`,
    '-----BEGIN + A': `-----BEGIN ${fill('A')}`,
    'KEY="': fill('KEY="'),
    'a=': fill('a='),
    'a@b.': fill('a@b.'),
    'a@2x.': fill('a@2x.'),
    'x@a.b/': fill('x@a.b/'),
  };
  for (const [name, content] of Object.entries(shapes)) {
    const file_path = path.join(BUNDLE, 'logs', 'big.txt');
    // The hook's own work, on CPU time.
    const h = timed(() => handle(payload('Write', { file_path, content }), deps()));
    assert.ok(h.cpu < 250, `${name}: handle took ${h.cpu.toFixed(0)} ms CPU`);
    // The whole process, on wall time.
    const input = JSON.stringify(payload('Write', { file_path, content }));
    const s = timed(() => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env, timeout: 10000 }));
    assert.equal(s.value.status, EXIT_ALLOW, `${name}: ${s.value.stderr}`);
    assert.ok(s.wall < PROCESS_WALL_MS, `${name}: ${s.wall.toFixed(0)} ms`);
  }
});

test('pathological shapes are redacted as before', () => {
  assert.equal(handle(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: fill('my-token-value-') }), deps()).decision, 'allow');
  const q = handle(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: 'KEY="KEY="KEY="' }), deps());
  assert.equal(q.updatedInput.content, 'KEY=[REDACTED:secret-assignment]KEY="');
});
