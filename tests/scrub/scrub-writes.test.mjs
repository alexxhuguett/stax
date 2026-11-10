// Tests for hooks/scrub/scrub-writes.mjs, fed fake PreToolUse payloads. Secrets are
// obviously fake values built from parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle, protectedRoots } from '../../hooks/scrub/scrub-writes.mjs';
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

test('runtime: well under a second per call', () => {
  const big = `${'line of ordinary log text with a path src/a/b.ts and sha 8be41d0\n'.repeat(5000)}${TOKEN}\n`;
  const t0 = performance.now();
  const r = handle(payload('Write', { file_path: path.join(BUNDLE, 'logs', 'big.txt'), content: big }), deps());
  assert.equal(r.decision, 'rewrite');
  assert.ok(performance.now() - t0 < 500, 'handle on a 330 KB write');
  const s0 = Date.now();
  spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Write', { file_path: path.join(BUNDLE, 'a.txt'), content: TOKEN })), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: CONFIG } });
  assert.ok(Date.now() - s0 < 1000, 'a whole process run takes under a second');
});
