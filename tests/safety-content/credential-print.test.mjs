// Tests for the credential-printing forms (hooks/safety-content/credential-print.mjs),
// checked through never-read's handle and its command-line entry. One test per listed
// form (blocked) and per near-miss (allowed): the accepted grammar in the README.
// No real credentials: commands only, and fake values where a value is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle } from '../../hooks/safety-content/never-read.mjs';
import { findCredentialPrint, isSecretEnvName, isSecretConfigKey } from '../../hooks/safety-content/credential-print.mjs';
import { EXIT_ALLOW, EXIT_BLOCK } from '../../hooks/safety-content/constants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(here, '../../hooks/safety-content/never-read.mjs');
const CONFIG = path.join(here, 'fixtures', 'domain-ok');
const CWD = '/work/example-app';

function deps(extra = {}) {
  return {
    env: { CLAUDE_CONFIG_DIR: CONFIG },
    homedir: () => '/home/jane',
    cwd: () => CWD,
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    ...extra,
  };
}

const bash = (command) => ({ session_id: 's1', hook_event_name: 'PreToolUse', cwd: CWD, tool_name: 'Bash', tool_input: { command } });

function assertBlocked(commands, form) {
  for (const command of commands) {
    const r = handle(bash(command), deps());
    assert.equal(r.decision, 'block', command);
    assert.match(r.reason, /print a stored credential/, command);
    assert.ok(r.reason.includes(`(${form}:`), `${command}: ${r.reason}`);
  }
}

function assertAllowed(commands) {
  for (const command of commands) {
    assert.deepEqual(handle(bash(command), deps()), { decision: 'allow' }, command);
  }
}

// ---- Form 1: gh auth status with --show-token or -t ----

test('form 1: gh auth status --show-token / -t is blocked', () => {
  assertBlocked([
    'gh auth status --show-token',
    'gh auth status -t',
    'gh auth status --hostname github.com --show-token',
    'gh auth status -h github.com -t',
    'gh auth status -a -t',
    'gh auth status -at',
    'gh auth status --show-token=true',
    '/opt/homebrew/bin/gh auth status -t',
    'npm test && gh auth status --show-token',
    'gh auth status -t 2>&1 | grep Token',
    'GH_HOST=github.example.org gh auth status -t',
  ], 'gh auth status --show-token');
});

test('form 1 near-misses: gh auth status without the flag, and other gh commands with -t, are allowed', () => {
  assertAllowed([
    'gh auth status',
    'gh auth status -h github.com',
    'gh auth status --hostname github.com --active',
    'gh auth status --show-token=false',
    'gh auth status --show-token --help',
    'gh auth login --help',
    'gh auth login',
    'gh auth refresh',
    'gh auth setup-git',
    'gh issue create -t "Fix login" -b "details"',
    'gh pr create --title status --body token',
  ]);
});

// ---- Form 2: gh auth token ----

test('form 2: gh auth token is blocked, also inside a substitution', () => {
  assertBlocked([
    'gh auth token',
    'gh auth token -h github.com',
    'gh auth token --user example-user',
    'TOKEN=$(gh auth token) && echo done',
    'echo "`gh auth token`"',
    'env gh auth token',
    'sudo gh auth token',
    'if gh auth token; then echo ok; fi',
  ], 'gh auth token');
});

test('form 2 near-misses: gh auth token --help and text that only mentions it are allowed', () => {
  assertAllowed([
    'gh auth token --help',
    'echo "run gh auth token yourself"',
    'grep -rn "gh auth token" docs',
    'cat docs/gh-auth-token.md',
  ]);
});

// ---- Form 3: git credential fill, and credential helpers' get ----

test('form 3: git credential fill is blocked', () => {
  assertBlocked([
    'git credential fill',
    "printf 'protocol=https\\nhost=example.org\\n\\n' | git credential fill",
    'git -C /work/example-app credential fill',
    'git -c credential.helper=store credential fill',
  ], 'git credential fill');
});

test('form 3: a credential helper asked to get is blocked', () => {
  assertBlocked([
    'git credential-osxkeychain get',
    'git credential-store get',
    'git credential-manager get',
    "echo host=example.org | git credential-cache get",
  ], 'git credential helper get');
});

test('form 3 near-misses: approve, reject, helper exit and help are allowed', () => {
  assertAllowed([
    "printf 'protocol=https\\nhost=example.org\\n\\n' | git credential reject",
    'git credential approve < /dev/null',
    'git credential-cache exit',
    'git credential fill --help',
    'git help credential',
    'git log --grep credential',
  ]);
});

// ---- Form 4: git config reads of credential keys, and git config --list ----

test('form 4: git config reading a credential.* or extraheader key is blocked', () => {
  assertBlocked([
    'git config --get credential.helper',
    'git config credential.helper',
    'git config --global credential.helper',
    'git config --get-all credential.helper',
    'git config --global --get credential.https://example.org.username',
    'git config get credential.helper',
    'git config get --all credential.helper',
    'git config --get-urlmatch credential https://example.org',
    'git config --get-urlmatch http https://example.org',
    'git config get --url=https://example.org credential.helper',
    'git config --get http.https://github.com/.extraheader',
    'git config --local http.extraHeader',
    'git config --get-regexp credential',
    "git config --get-regexp '.*'",
    "git config --get-regexp '^http\\..*'",
    'git config --get-regexp',
    'git config --get-regexp "("',
    'git config get --regexp extraheader',
    'git -C repo config --file .git/config --get credential.username',
  ], 'git config read of a credential key');
});

test('form 4: git config --list is blocked (it prints every key, credentials included)', () => {
  assertBlocked([
    'git config --list',
    'git config -l',
    'git config --global --list --show-origin',
    'git config list',
    'git config list --show-scope',
  ], 'git config --list');
});

test('form 4 near-misses: writes, unsets and reads of other keys are allowed', () => {
  assertAllowed([
    'git config credential.helper osxkeychain',
    'git config --global credential.helper store',
    'git config --unset credential.helper',
    'git config set credential.helper store',
    'git config unset credential.helper',
    'git config --get user.name',
    'git config user.email',
    'git config --get remote.origin.url',
    "git config --get-regexp '^user\\.'",
    'git config get core.hooksPath',
    'git config --help',
  ]);
});

// ---- Form 5: printenv and env reading a secret name, or dumping everything ----

test('form 5: printenv of a secret name is blocked', () => {
  assertBlocked([
    'printenv GH_TOKEN',
    'printenv GITHUB_TOKEN',
    'printenv NPM_TOKEN',
    'printenv AWS_SECRET_ACCESS_KEY',
    'printenv DB_PASSWORD',
    'printenv STRIPE_API_KEY',
    'printenv HOME GH_TOKEN',
    'printenv gh_token',
    'env printenv SENTRY_DSN',
    'echo start; printenv OPENAI_APIKEY',
  ], 'printenv of a secret name');
});

test('form 5: a whole-environment dump (bare printenv or env) is blocked', () => {
  assertBlocked([
    'printenv',
    'printenv -0',
    'env',
    'env | grep -i token',
    'env -0 | sort',
    'env -u HOME',
    'FOO=1 env',
    'npm test; printenv | sort',
  ], 'environment dump');
});

test('form 5 near-misses: ordinary names, env running a command, and help are allowed', () => {
  assertAllowed([
    'printenv HOME',
    'printenv PATH NODE_ENV',
    'printenv PWD',
    'printenv TOKENIZER_PATH',
    'printenv KEYBOARD_LAYOUT',
    'printenv --help',
    'env FOO=bar npm test',
    'env -u GH_TOKEN npm test',
    'env --version',
    'npm run env',
    'grep -rn printenv src',
  ]);
});

// ---- The lists ----

test('secret environment names are matched by whole parts', () => {
  for (const n of ['GH_TOKEN', 'API_KEY', 'MY_SECRET', 'DB_PASS', 'GPG_PASSPHRASE', 'GOOGLE_CREDENTIALS', 'GITLAB_PAT', 'token']) {
    assert.ok(isSecretEnvName(n), n);
  }
  for (const n of ['HOME', 'PATH', 'TOKENIZER', 'MONKEY', 'PASSAGE_DIR', 'KEYBOARD', 'SECRETARY']) {
    assert.ok(!isSecretEnvName(n), n);
  }
});

test('secret git config keys: credential.* and *.extraheader', () => {
  for (const k of ['credential', 'credential.helper', 'Credential.https://example.org.username', 'http.extraheader', 'http.https://example.org/.extraHeader']) {
    assert.ok(isSecretConfigKey(k), k);
  }
  for (const k of ['user.name', 'credentials.foo', 'http.proxy', 'remote.origin.url', 'core.extraheaderx']) {
    assert.ok(!isSecretConfigKey(k), k);
  }
});

test('a command with several simple commands reports the first credential form', () => {
  assert.equal(findCredentialPrint('ls && git config -l; gh auth token').form, 'git config --list');
  assert.equal(findCredentialPrint('ls -la src && npm test'), null);
  assert.equal(findCredentialPrint(''), null);
});

test('an unparsable command is matched by its words and never throws', () => {
  for (const command of ['echo "unterminated', "cat 'half", 'echo $(( 1 +', 'if then fi ;; }', 'x=<<<<>>>> ((((', 'git', 'gh', 'git config', 'env -u']) {
    assert.doesNotThrow(() => findCredentialPrint(command), command);
  }
  assert.equal(handle(bash('gh auth token "unterminated'), deps()).decision, 'block');
});

// ---- Fail closed ----

test('malformed Bash payloads still make handle throw', () => {
  for (const p of [bash(undefined), bash(3), bash(['gh auth token']), { tool_name: 'Bash' }, { tool_name: 'Bash', tool_input: 'gh auth token' }]) {
    assert.throws(() => handle(p, deps()), JSON.stringify(p));
  }
});

test('crash path 1: invalid JSON on stdin blocks with exit 2', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{"tool_name": "Bash", "tool_input": {"command": "gh auth token"', encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: CONFIG } });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /never-read: blocked because the hook failed .*not valid JSON/);
});

test('crash path 2: a throwing deps function blocks even a harmless command', () => {
  const throwing = deps({ readFile: () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); } });
  assert.throws(() => handle(bash('gh auth status'), throwing), /cannot read/);
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(bash('gh auth status')),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(here, 'fixtures', 'domain-invalid') },
  });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /never-read: blocked because the hook failed/);
});

test('the command-line entry blocks a credential print with exit 2 and allows a near-miss with exit 0', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: CONFIG };
  const no = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(bash('gh auth status --show-token')), encoding: 'utf8', env });
  assert.equal(no.status, EXIT_BLOCK);
  assert.match(no.stderr, /never-read: blocked: Bash would print a stored credential/);
  const ok = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(bash('gh auth status')), encoding: 'utf8', env });
  assert.equal(ok.status, EXIT_ALLOW, ok.stderr);
  assert.equal(ok.stderr, '');
});
