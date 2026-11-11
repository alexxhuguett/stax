// Tests for hooks/safety-content/never-read.mjs, fed fake PreToolUse payloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertRuntime, measure, spawnTimed } from '../lib/timing.mjs';
import { fileURLToPath } from 'node:url';
import {
  handle,
  globToRegExp,
  domainFile,
  FALLBACK_NEVER_READ,
} from '../../hooks/safety-content/never-read.mjs';
import { EXIT_ALLOW, EXIT_BLOCK } from '../../hooks/safety-content/constants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(here, '../../hooks/safety-content/never-read.mjs');
const FIXTURES = path.join(here, 'fixtures');
const HOME = '/home/jane';
const CWD = '/work/example-app';

function deps(configDir = path.join(FIXTURES, 'domain-ok'), extra = {}) {
  return {
    env: { CLAUDE_CONFIG_DIR: configDir },
    homedir: () => HOME,
    cwd: () => CWD,
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    ...extra,
  };
}

function payload(tool_name, tool_input, cwd = CWD) {
  return { session_id: 's1', hook_event_name: 'PreToolUse', cwd, tool_name, tool_input };
}

const blocked = (r) => r.decision === 'block';

// ---- A match in each tool ----

test('Read of a listed secret is blocked', () => {
  for (const file_path of [`${CWD}/.env`, `${CWD}/config/.env.production`, `${CWD}/certs/server.pem`, `${HOME}/.ssh/config`, `${HOME}/backup/recovery-codes.txt`, '.env', 'deploy/id_rsa.pub']) {
    const r = handle(payload('Read', { file_path }), deps());
    assert.ok(blocked(r), file_path);
    assert.match(r.reason, /never-read pattern/);
  }
});

test('Read of a normal file is allowed', () => {
  for (const file_path of [`${CWD}/src/index.js`, `${CWD}/.env-example.md`, `${CWD}/environment.ts`, `${CWD}/docs/pem-format.md`, `${HOME}/.sshrc`]) {
    assert.deepEqual(handle(payload('Read', { file_path }), deps()), { decision: 'allow' }, file_path);
  }
});

test('Grep on a listed secret path is blocked', () => {
  assert.ok(blocked(handle(payload('Grep', { pattern: 'API_KEY', path: `${CWD}/.env` }), deps())));
  assert.ok(blocked(handle(payload('Grep', { pattern: 'x', path: '~/.ssh' }), deps())));
});

test('Grep with a glob that targets secrets is blocked', () => {
  assert.ok(blocked(handle(payload('Grep', { pattern: 'KEY', glob: '**/.env' }), deps())));
  assert.ok(blocked(handle(payload('Grep', { pattern: 'KEY', glob: '*.pem', path: `${CWD}/certs` }), deps())));
  assert.ok(blocked(handle(payload('Grep', { pattern: 'KEY', glob: '.env*' }), deps())));
});

test('Grep over ordinary paths and globs is allowed', () => {
  assert.equal(handle(payload('Grep', { pattern: 'TODO' }), deps()).decision, 'allow');
  assert.equal(handle(payload('Grep', { pattern: '\\.env', path: `${CWD}/src`, glob: '*.ts' }), deps()).decision, 'allow');
});

test('Glob for secret files is blocked', () => {
  assert.ok(blocked(handle(payload('Glob', { pattern: '**/.env' }), deps())));
  assert.ok(blocked(handle(payload('Glob', { pattern: '**/*.pem', path: '/srv' }), deps())));
  assert.ok(blocked(handle(payload('Glob', { pattern: '*', path: `${HOME}/.ssh` }), deps())));
  assert.ok(blocked(handle(payload('Glob', { pattern: `${HOME}/.ssh/*` }), deps())));
});

test('Glob for ordinary files is allowed', () => {
  for (const pattern of ['**/*.ts', '**/*', 'src/**/*.test.mjs', '*.md']) {
    assert.equal(handle(payload('Glob', { pattern }), deps()).decision, 'allow', pattern);
  }
});

test('Bash reading a secret is blocked (cat, less, source, cp, redirect, home forms)', () => {
  for (const command of [
    'cat .env',
    'less config/.env.local',
    'source .env',
    '. ./.env',
    'cp .env /tmp/x',
    'node app.js < .env',
    'cat ~/.ssh/id_rsa',
    'cat $HOME/.ssh/known_hosts',
    'head -n 3 "${HOME}/.ssh/config"',
    'openssl x509 -in certs/server.pem -text',
    'docker run --env-file=.env image',
  ]) {
    const r = handle(payload('Bash', { command }), deps());
    assert.ok(blocked(r), command);
  }
});

test('Bash with a match inside a compound command is blocked', () => {
  for (const command of [
    'npm test && cat .env',
    'ls; grep KEY .env.production | head',
    'echo start || (cd /srv && cat id_rsa)',
    'for f in a b; do echo $f; done; cat "$(dirname x)/.env"',
  ]) {
    assert.ok(blocked(handle(payload('Bash', { command }), deps())), command);
  }
});

test('Bash commands that touch no secret are allowed', () => {
  for (const command of ['npm test', 'git status && git diff', 'cat README.md | wc -l', 'ls -la src', 'echo environment']) {
    assert.equal(handle(payload('Bash', { command }), deps()).decision, 'allow', command);
  }
});

test('an unparsable Bash command that matches no pattern is allowed', () => {
  for (const command of ['echo "unterminated', "cat 'half", 'echo $(( 1 +', 'if then fi ;; }', 'x=<<<<>>>> ((((']) {
    assert.equal(handle(payload('Bash', { command }), deps()).decision, 'allow', command);
  }
});

test('an unparsable Bash command that does match is blocked', () => {
  assert.ok(blocked(handle(payload('Bash', { command: 'cat .env "unterminated' }), deps())));
});

test('tools other than Read, Grep, Glob and Bash are allowed', () => {
  assert.equal(handle(payload('Edit', { file_path: `${CWD}/.env` }), deps()).decision, 'allow');
  assert.equal(handle(payload('mcp__fs__read', { path: '.env' }), deps()).decision, 'allow');
});

// ---- Patterns ----

test('glob patterns are honoured: **, *, ?, [..], ~ and relative patterns', () => {
  const cases = [
    ['**/.env', '/a/.env', true],
    ['**/.env', '/a/b/c/.env', true],
    ['**/.env', '/a/.env.bak', false],
    ['**/.env.*', '/a/.env.local', true],
    ['**/*.pem', '/a/b/x.pem', true],
    ['**/*.pem', '/a/b/x.pem.txt', false],
    ['~/.ssh/**', `${HOME}/.ssh`, true],
    ['~/.ssh/**', `${HOME}/.ssh/keys/id`, true],
    ['~/.ssh/**', '/other/.ssh/id', false],
    ['/etc/secret?.txt', '/etc/secret1.txt', true],
    ['/etc/secret?.txt', '/etc/secret12.txt', false],
    ['**/key[0-9].json', '/a/key3.json', true],
    ['**/key[!0-9].json', '/a/key3.json', false],
    ['credentials.json', '/a/b/credentials.json', true],
    ['config/secrets.yml', '/repo/config/secrets.yml', true],
    ['config/secrets.yml', '/repo/other/secrets.yml', false],
    ['/srv/*/token', '/srv/app/token', true],
    ['/srv/*/token', '/srv/app/sub/token', false],
  ];
  for (const [glob, p, want] of cases) {
    assert.equal(globToRegExp(glob, HOME).test(p), want, `${glob} vs ${p}`);
  }
});

test('patterns come from the domain file: an unlisted file is allowed, a listed one blocked', () => {
  const custom = { CLAUDE_CONFIG_DIR: '/cfg' };
  const d = deps(undefined, {
    env: custom,
    readFile: (p) => {
      assert.equal(p, '/cfg/stax/domain.yml');
      return 'version: 1\nnever_read:\n  - "**/vault.json"\n';
    },
  });
  assert.ok(blocked(handle(payload('Read', { file_path: '/x/vault.json' }), d)));
  assert.equal(handle(payload('Read', { file_path: '/x/.env' }), d).decision, 'allow');
});

test('the domain file is <config dir>/stax/domain.yml, ~/.claude by default', () => {
  assert.equal(domainFile({}, HOME), `${HOME}/.claude/stax/domain.yml`);
  assert.equal(domainFile({ CLAUDE_CONFIG_DIR: '/c' }, HOME), '/c/stax/domain.yml');
});

test('with no domain.yml yet, the built-in list applies', () => {
  const d = deps(path.join(FIXTURES, 'does-not-exist'));
  assert.ok(FALLBACK_NEVER_READ.includes('**/.env'));
  assert.ok(blocked(handle(payload('Read', { file_path: '.env' }), d)));
  assert.equal(handle(payload('Read', { file_path: 'src/a.js' }), d).decision, 'allow');
});

// ---- Fail closed ----

test('a domain.yml without never_read, or outside the YAML subset, makes handle throw', () => {
  for (const dir of ['domain-no-list', 'domain-invalid']) {
    assert.throws(() => handle(payload('Read', { file_path: 'src/a.js' }), deps(path.join(FIXTURES, dir))), dir);
  }
  const notList = deps(undefined, { readFile: () => 'version: 1\nnever_read: x\n' });
  assert.throws(() => handle(payload('Read', { file_path: 'a' }), notList), /list/);
});

test('malformed payloads make handle throw', () => {
  for (const p of [null, 'x', [], {}, { tool_name: 'Read' }, { tool_name: 'Read', tool_input: 'x' }, payload('Read', {}), payload('Read', { file_path: 3 }), payload('Bash', {}), payload('Glob', { path: '/x' }), payload('Grep', { pattern: 'x', path: 7 })]) {
    assert.throws(() => handle(p, deps()), JSON.stringify(p));
  }
});

test('crash path 1: invalid JSON on stdin blocks with exit 2 and a stderr message', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{not json', encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-ok') } });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /never-read: blocked because the hook failed .*not valid JSON/);
});

test('crash path 2: a deps function that throws blocks with exit 2', () => {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload('Read', { file_path: 'src/a.js' })),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-invalid') },
  });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /never-read: blocked because the hook failed/);
  const throwing = deps(undefined, { readFile: () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); } });
  assert.throws(() => handle(payload('Read', { file_path: 'src/a.js' }), throwing), /cannot read/);
  const throwingHome = deps(undefined, { homedir: () => { throw new Error('no home'); } });
  assert.throws(() => handle(payload('Read', { file_path: 'src/a.js' }), throwingHome), /no home/);
});

test('the command-line entry allows with exit 0 and blocks with exit 2', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-ok') };
  const ok = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Read', { file_path: 'src/a.js' })), encoding: 'utf8', env });
  assert.equal(ok.status, EXIT_ALLOW);
  assert.equal(ok.stderr, '');
  const no = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('Bash', { command: 'npm test && cat .env' })), encoding: 'utf8', env });
  assert.equal(no.status, EXIT_BLOCK);
  assert.match(no.stderr, /never-read: blocked: Bash would touch "\.env"/);
});

// ---- Runtime ----

test('runtime: well under a second per call', () => {
  const d = deps();
  const p = payload('Bash', { command: `${'echo hello world && '.repeat(200)}cat src/a.js` });
  // CPU time, not wall time, so machine load cannot fail it (tests/lib/timing.mjs).
  const m = measure(() => { for (let i = 0; i < 100; i++) handle(p, d); });
  assertRuntime(m, 50, { calls: 100, what: 'per call' });
  const r = spawnTimed(process.execPath, [HOOK], { input: JSON.stringify(payload('Read', { file_path: 'a.js' })), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-ok') } });
  assert.equal(r.status, EXIT_ALLOW, r.stderr);
  assertRuntime(r, 1000, { what: 'a whole process run' });
});
