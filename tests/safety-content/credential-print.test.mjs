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
import { findCredentialPrint, isSecretEnvName, isSecretConfigKey, hasCredentialUrl } from '../../hooks/safety-content/credential-print.mjs';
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
    if (form !== null) assert.ok(r.reason.includes(`(${form}:`), `${command}: ${r.reason}`);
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
  // Round 3: any key naming credential or extraheader is secret.
  for (const k of ['credentials.foo', 'core.extraheaderx', 'url.https://u:p@example.org/.insteadof']) {
    assert.ok(isSecretConfigKey(k), k);
  }
  for (const k of ['user.name', 'http.proxy', 'remote.origin.url', 'core.editor']) {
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

// ---- Fix round 1: the verifier's probes and the shell grammar ----

// Repo configs, with fake values only. CWD is the repo root in these deps.
const CRED_CONFIG = '[remote "origin"]\n\turl = https://example-user:fake-token@example.org/acme/app.git\n';
const TOKEN_ONLY_CONFIG = '[remote "origin"]\n\turl = https://fake-token@example.org/acme/app.git\n';
const PLAIN_CONFIG = '[remote "origin"]\n\turl = git@example.org:acme/app.git\n[remote "up"]\n\turl = ssh://git@example.org/acme/app.git\n\tpushurl = https://example.org/acme/app.git\n';

function repoDeps(files) {
  return deps({
    readFile: (p) => (Object.hasOwn(files, p) ? files[p] : fs.readFileSync(p, 'utf8')),
  });
}
const credRepo = () => repoDeps({ [`${CWD}/.git/config`]: CRED_CONFIG });
const plainRepo = () => repoDeps({ [`${CWD}/.git/config`]: PLAIN_CONFIG });

test('every probe from the round-1 verdict gets the expected decision (in a repo with a credential URL)', () => {
  // The verifier's expected decision per probe, except where noted.
  const overrides = {
    // env runs a command named GH_TOKEN; it prints nothing (the verifier's own note).
    'env GH_TOKEN': 'A',
    // In a repo whose remote URL holds a credential, printing remote.* keys is blocked.
    "git config --get-regexp '^remote\\.'": 'B',
    // Fail safe: the KEY part makes the name secret.
    'printenv GPG_KEY_ID': 'B',
    // Not on the list (README "Limits"): names the part rule misses; a domain key is v1.1.
    'printenv DATABASE_URL': 'A',
    'printenv GHTOKEN': 'A',
  };
  const text = fs.readFileSync(path.join(here, 'fixtures', 'verifier-probes-round1.txt'), 'utf8');
  const probes = text.split('\n').filter(Boolean).map((line) => /exp=([AB]) got=[AB] \| (.*)$/.exec(line));
  assert.equal(probes.length, 143);
  for (const m of probes) {
    assert.ok(m);
    const command = m[2];
    const want = Object.hasOwn(overrides, command) ? overrides[command] : m[1];
    const r = handle(bash(command), credRepo());
    assert.equal(r.decision, want === 'B' ? 'block' : 'allow', `${command}: ${r.reason || ''}`);
  }
});

test('gh flags may come before the subcommand, and -t takes =value', () => {
  assertBlocked(['gh auth --hostname github.com status -t', 'gh auth -h github.com status --show-token', 'gh auth status -t=true', 'gh auth status -at=1'], 'gh auth status --show-token');
  assertBlocked(['gh auth -h github.com token', 'gh auth --user example-user token'], 'gh auth token');
  assertAllowed(['gh auth status -t=false', 'gh auth status -t=0', 'gh auth -h github.com status', 'gh auth -h token status']);
});

test('redirections are stripped, with or without a space', () => {
  assertBlocked(['gh auth token>/dev/stderr', 'gh auth token>&2', 'gh auth token 1>&2', 'gh auth token &>/dev/tty', 'gh auth token>>log.txt'], 'gh auth token');
  assertBlocked(['gh auth status --show-token>/dev/tty', 'gh auth status -t 2>/dev/null'], 'gh auth status --show-token');
  assertBlocked(['git credential fill<<<protocol=https', 'git credential fill < input.txt', "git credential fill <<'EOF'\nprotocol=https\nhost=example.org\nEOF"], 'git credential fill');
  assertBlocked(['printenv GH_TOKEN>/dev/stderr', 'printenv GH_TOKEN 2>&1'], 'printenv of a secret name');
});

test('here-document bodies are text, not commands, but an unquoted one runs its substitutions', () => {
  assertAllowed([
    "git commit -F - <<'EOF'\nDocument why gh auth token is blocked\nEOF",
    'cat <<EOF > notes.txt\nprintenv GH_TOKEN\nEOF',
  ]);
  assertBlocked(['cat <<EOF\n$(gh auth token)\nEOF'], 'gh auth token');
});

test('prefixes with options are unwrapped', () => {
  assertBlocked([
    'sudo -u example-user gh auth token',
    'sudo -E -- gh auth token',
    'command -p gh auth token',
    'nice gh auth token',
    'nice -n 10 gh auth token',
    'timeout 5 gh auth token',
    'timeout -s KILL 5s gh auth token',
    'nohup gh auth token',
    'exec -a name gh auth token',
    'time -p gh auth token',
    'xargs -n 1 gh auth token',
    'env -i FOO=1 sudo nice gh auth token',
  ], 'gh auth token');
  assertAllowed(['command -v gh', 'sudo -l', 'timeout 5 npm test', 'nice -n 5 make', 'xargs -n 1 echo']);
});

test('sh -c, bash -c, zsh -c, eval and env -S are checked inside', () => {
  assertBlocked([
    'sh -c "gh auth token"',
    "bash -c 'gh auth status -t'",
    "zsh -c 'cd /tmp && gh auth token'",
    "bash -lc 'gh auth token'",
    "bash -o pipefail -c 'gh auth token | cat'",
    'eval gh auth token',
    'eval "gh auth token"',
    "env -S 'gh auth token'",
    "env --split-string='gh auth token'",
    "sh -c 'sh -c \"gh auth token\"'",
    "sh -c 'echo $(gh auth token)'",
  ], null);
  // Round 3: the sequences match at any word, so `bash -c 'echo gh auth token'` (unquoted
  // inside) blocks; the quoted form stays allowed.
  assertAllowed(["sh -c 'npm test'", `bash -c 'echo "gh auth token"'`, 'eval echo ok', 'bash script.sh', "env -S 'npm test'"]);
});

test('a command string for sh -c, eval or env -S that cannot be parsed is blocked', () => {
  for (const command of [`sh -c 'echo "unterminated'`, `eval 'echo $(oops'`, `bash -c "echo 'half"`, `env -S 'echo "x'`]) {
    const r = handle(bash(command), deps());
    assert.equal(r.decision, 'block', command);
    assert.match(r.reason, /cannot be parsed/, command);
  }
});

test('quoted text is not split: a separator inside quotes does not start a command', () => {
  assertAllowed(['echo "a; gh auth token"', "echo 'x && printenv GH_TOKEN'", 'git commit -m "fix: gh auth token | env"']);
});

test('remote URLs: printing them is blocked when a configured URL holds a credential', () => {
  const urlPrints = [
    'git config --get remote.origin.url',
    'git config remote.origin.url',
    'git config get remote.up.pushurl',
    'git remote -v',
    'git remote --verbose',
    'git remote get-url origin',
    'git remote get-url --push origin',
    'git remote show origin',
    'git ls-remote --get-url origin',
  ];
  for (const command of urlPrints) {
    const r = handle(bash(command), credRepo());
    assert.equal(r.decision, 'block', command);
    assert.match(r.reason, /remote URL that holds a credential/, command);
    assert.equal(handle(bash(command), repoDeps({ [`${CWD}/.git/config`]: TOKEN_ONLY_CONFIG })).decision, 'block', command);
    assert.deepEqual(handle(bash(command), plainRepo()), { decision: 'allow' }, command);
    assert.deepEqual(handle(bash(command), deps()), { decision: 'allow' }, `${command} outside a repo`);
  }
  // Commands that don't print URLs stay allowed in a repo with credentials.
  for (const command of ['git remote', 'git remote add up https://example.org/x.git', 'git fetch origin', 'git config --get user.name']) {
    assert.deepEqual(handle(bash(command), credRepo()), { decision: 'allow' }, command);
  }
});

test('a URL key with user:pass@ and credential.* keys are blocked in any repo', () => {
  for (const command of ['git config --get url.https://user:fake@example.org/.insteadof', 'git config --get credential.helper']) {
    const r = handle(bash(command), plainRepo());
    assert.equal(r.decision, 'block', command);
    assert.match(r.reason, /git config read of a credential key/, command);
  }
});

test('the repo config is found through parent folders, -C, --git-dir, a worktree .git file and the user config', () => {
  const parent = repoDeps({ [`${CWD}/.git/config`]: CRED_CONFIG });
  assert.equal(handle({ ...bash('git remote -v'), cwd: `${CWD}/src/lib` }, parent).decision, 'block');
  const other = repoDeps({ '/srv/other/.git/config': CRED_CONFIG });
  assert.equal(handle(bash('git -C /srv/other remote -v'), other).decision, 'block');
  assert.equal(handle(bash('git -C ../../srv/other remote -v'), other).decision, 'block');
  assert.equal(handle(bash('git remote -v'), other).decision, 'allow');
  const gitDir = repoDeps({ '/srv/bare.git/config': CRED_CONFIG });
  assert.equal(handle(bash('git --git-dir=/srv/bare.git config --get remote.origin.url'), gitDir).decision, 'block');
  const worktree = repoDeps({
    [`${CWD}/.git`]: 'gitdir: /srv/main/.git/worktrees/wt\n',
    '/srv/main/.git/worktrees/wt/commondir': '../..\n',
    '/srv/main/.git/config': CRED_CONFIG,
  });
  assert.equal(handle(bash('git remote get-url origin'), worktree).decision, 'block');
  const userConfig = repoDeps({ '/home/jane/.gitconfig': '[url "https://example-user:fake-token@example.org/"]\n\tinsteadOf = https://example.org/\n' });
  assert.equal(handle(bash('git remote -v'), userConfig).decision, 'block');
});

test('an unreadable git config blocks a URL print (fail closed)', () => {
  const broken = deps({
    readFile: (p) => {
      if (p === `${CWD}/.git/config`) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return fs.readFileSync(p, 'utf8');
    },
  });
  assert.throws(() => handle(bash('git remote -v'), broken), /cannot read/);
  assert.equal(handle(bash('git status'), broken).decision, 'allow');
});

test('credential URLs: user:password with any scheme, a lone token only with http(s) or ftp(s)', () => {
  for (const t of ['https://u:p@example.org', 'ssh://u:p@example.org/x', 'https://fake-token@example.org/x', 'url = http://t@example.org']) {
    assert.ok(hasCredentialUrl(t), t);
  }
  for (const t of ['ssh://git@example.org/x', 'git@example.org:acme/app.git', 'https://example.org/x', 'https://u:@example.org']) {
    assert.ok(!hasCredentialUrl(t), t);
  }
});

test('near-misses from the fix-round brief stay allowed, in a repo with plain URLs', () => {
  for (const command of ['gh auth status', 'gh auth login --help', 'printenv HOME', 'env FOO=bar npm test', 'git remote -v']) {
    assert.deepEqual(handle(bash(command), plainRepo()), { decision: 'allow' }, command);
  }
});

test('nesting deeper than the limit is blocked rather than followed', () => {
  let cmd = 'gh auth status';
  for (let k = 0; k < 12; k++) cmd = `eval ${JSON.stringify(cmd)}`;
  assert.equal(handle(bash(cmd), deps()).decision, 'block');
  assert.equal(handle(bash('eval "eval \\"gh auth status\\""'), deps()).decision, 'allow');
});

// ---- Round 3: sequences match at any word; unknown target repos block ----

// A fake file system for the round-2 probes: $S is /s; each cwd name is a folder there.
const S = '/s';
const eacces = (p) => Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' });
const CREDSUB_CONFIG = [
  '[remote "origin"]', '\turl = git@example.org:acme/app.git',
  '[remote "upstream"]', '\turl = https://faketoken@example.org/acme/app.git',
  '[url "https://faketoken@example.org/"]', '\tinsteadOf = https://example.org/', '',
].join('\n');
const PROBE_FILES = {
  [`${S}/plain/.git/config`]: PLAIN_CONFIG,
  [`${S}/cred/.git/config`]: CRED_CONFIG,
  [`${S}/credsub/.git/config`]: CREDSUB_CONFIG,
  [`${S}/wt/.git`]: `gitdir: ${S}/cred/.git/worktrees/wt\n`,
  [`${S}/cred/.git/worktrees/wt/commondir`]: '../..\n',
  [`${S}/other.cfg`]: CRED_CONFIG,
  [`${S}/credhome/.gitconfig`]: CRED_CONFIG,
  [`${S}/xdghome/.config/git/config`]: CRED_CONFIG,
};

function probeDeps(home, extraFiles = {}) {
  const files = { ...PROBE_FILES, ...extraFiles };
  return {
    env: { CLAUDE_CONFIG_DIR: CONFIG, ...(home === 'xdghome' ? { XDG_CONFIG_HOME: `${S}/xdghome/.config` } : {}) },
    homedir: () => `${S}/${home}`,
    cwd: () => `${S}/plain`,
    readFile: (p) => {
      if (Object.hasOwn(files, p)) return files[p];
      if (p === `${S}/eacces/.git/config` || p === `${S}/eacceshome/.gitconfig`) throw eacces(p);
      if (p.startsWith(`${S}/`) || p === '/.git/config' || p === '/.git') {
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      }
      return fs.readFileSync(p, 'utf8');
    },
  };
}

// block, allow, or block by failing closed (handle throws, the entry exits 2)
function decide(command, cwd, home, extraFiles) {
  try {
    return handle({ ...bash(command), cwd }, probeDeps(home, extraFiles)).decision;
  } catch {
    return 'block';
  }
}

test('every probe from the round-2 verdict gets the expected decision', () => {
  const text = fs.readFileSync(path.join(here, 'fixtures', 'verifier-probes-round2.txt'), 'utf8');
  let count = 0;
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const m = /^(?:ok|MISS) +exp=([AB]) got=[AB] \| (?:cwd=(\S+) home=(\S+) \| )?("(?:[^"\\]|\\.)*")/.exec(line);
    assert.ok(m, line);
    // The rows after the '#' note are written raw between the quotes, not JSON-escaped.
    let raw;
    try { raw = JSON.parse(m[4]); } catch { raw = m[4].slice(1, -1); }
    const command = raw.replaceAll('$S', S);
    const cwd = `${S}/${m[2] || 'plain'}`;
    const want = m[1] === 'B' ? 'block' : 'allow';
    assert.equal(decide(command, cwd, m[3] || 'home'), want, `${command} (cwd ${cwd})`);
    count += 1;
  }
  assert.equal(count, 261);
});

test('the listed sequences block whatever wrapper comes before them', () => {
  assertBlocked([
    'stdbuf -o0 gh auth token', 'setsid gh auth token', 'doas -u example-user gh auth token',
    'sudo -iu example-user gh auth token', 'chronic gh auth token', 'flock /tmp/l gh auth token',
    'watch gh auth token', 'npx --yes gh auth token', 'strace -o /dev/null gh auth token',
    'find . -maxdepth 0 -exec gh auth token \\;', 'some-new-wrapper --flag gh auth token',
    'gh auth \\\n  token', "gh auth $'token'", "gh auth $'\\x74oken'",
  ], 'gh auth token');
  assertBlocked(['gh \\\n auth \\\n status \\\n --show-token', 'unbuffer gh auth status -t'], 'gh auth status --show-token');
  assertBlocked(['gh auth git-credential get', 'printf "protocol=https\\nhost=example.org\\n" | gh auth git-credential get'], 'gh auth git-credential');
  assertBlocked(['git credential get', 'nice git credential fill', 'runuser -u example-user -- git credential fill'], 'git credential fill');
  assertBlocked(['git-credential-osxkeychain get', '/usr/libexec/git-core/git-credential-osxkeychain get', 'git credential-store get'], 'git credential helper get');
  assertBlocked(['git var -l', 'stdbuf -o0 git var -l'], 'git var -l');
  assertBlocked(['stdbuf -o0 printenv GH_TOKEN', 'caffeinate printenv GH_TOKEN'], 'printenv of a secret name');
  assertBlocked(['stdbuf -o0 env', 'sudo -iu example-user printenv'], 'environment dump');
});

test('shell -c strings (sh, bash, zsh, fish, su -c, script -c, eval) are read again, blocked if unparsable', () => {
  assertBlocked([
    "bash -c $'gh auth token'", 'fish -c "gh auth token"', 'su example-user -c "gh auth token"',
    "su -c 'gh auth token' example-user", "su --command='gh auth token'", "script -q -c 'gh auth token' /dev/null",
    "stdbuf -o0 bash -c 'gh auth token'", "doas sh -c 'printenv GH_TOKEN'",
  ], null);
  for (const command of [`su example-user -c 'echo "half'`, `fish -c "echo 'x"`]) {
    assert.match(handle(bash(command), deps()).reason, /cannot be parsed/, command);
  }
  assertAllowed(["su example-user -c 'npm test'", 'fish -c "ls"', 'git var GIT_EDITOR']);
});

test('a remote URL print blocks when the command may change the target repo or config', () => {
  for (const command of [
    'cd /srv/app && git remote -v', 'cd /srv/app; git remote get-url origin', '(cd /srv/app && git remote -v)',
    'pushd /srv/app && git remote -v', 'GIT_DIR=/srv/app/.git git remote -v', 'export GIT_DIR=/srv/app/.git; git remote -v',
    'HOME=/tmp/h git remote -v', 'git config -f other.cfg --get remote.origin.url', 'git config --file=other.cfg remote.origin.url',
    'git config --system --get remote.origin.url', 'git config --blob HEAD:cfg remote.origin.url', 'git -C "$REPO" remote -v',
    'git --git-dir=$X remote -v', 'git -c include.path=/tmp/x remote -v', 'source env.sh && git remote -v',
    "sh -c 'cd /srv/app && git remote -v'",
  ]) {
    const r = handle(bash(command), plainRepo());
    assert.equal(r.decision, 'block', command);
    assert.match(r.reason, /remote URL print in a repo the hook cannot check/, command);
  }
  // A cd that doesn't come with a URL print is fine; -C and --git-dir to a literal path are resolved.
  assertAllowed(['cd src && npm test', 'git -C /work/example-app remote -v']);
  const clean = repoDeps({ '/srv/clean/.git/config': PLAIN_CONFIG });
  assert.equal(handle(bash('git -C /srv/clean remote -v'), clean).decision, 'allow');
  assert.equal(handle(bash('git --git-dir=/srv/clean/.git remote -v'), clean).decision, 'allow');
});

test('an [include] in the git config, or a GIT_* variable in the environment, makes a URL print block', () => {
  const included = repoDeps({ [`${CWD}/.git/config`]: `${PLAIN_CONFIG}[include]\n\tpath = extra.cfg\n` });
  assert.equal(handle(bash('git remote -v'), included).decision, 'block');
  const envSet = deps({ env: { CLAUDE_CONFIG_DIR: CONFIG, GIT_CONFIG_GLOBAL: '/tmp/g' } });
  assert.equal(handle(bash('git remote -v'), envSet).decision, 'block');
  assert.equal(handle(bash('git status'), envSet).decision, 'allow');
});

test('git config pattern reads always block; URL-ish keys block in a repo with a credential URL', () => {
  for (const command of [
    "git config --get-regexp '^user\\.'", 'git config --get-regexp upstream', "git config --get-regexp 'http\\.https://github\\.com/\\.extraheader'",
    'git config --get-regexp github', 'git config --get-urlmatch user.name https://example.org', 'git config get --regexp core',
    'git config get --url=https://example.org user.name', 'git config --get credentials.x', 'git config --get core.EXTRAHEADER',
  ]) {
    assert.equal(handle(bash(command), plainRepo()).decision, 'block', command);
  }
  for (const command of ['git config --get http.proxy', 'git config --get remote.up.pushurl', "git config --get 'remote.*.url'", 'git config --get url.x.insteadOf']) {
    assert.equal(handle(bash(command), credRepo()).decision, 'block', command);
    assert.equal(handle(bash(command), plainRepo()).decision, 'allow', command);
  }
  assert.equal(handle(bash('git config --get user.name'), credRepo()).decision, 'allow');
});

test('round-3 near-misses stay allowed', () => {
  for (const command of ['gh auth status', 'gh auth login --help', 'printenv HOME', 'env FOO=bar npm test', 'git remote -v']) {
    assert.deepEqual(handle(bash(command), plainRepo()), { decision: 'allow' }, command);
  }
  assertAllowed([
    'python -m venv env', 'rm -rf env', 'ls env', 'which env', 'man printenv', 'echo "gh auth token"',
    "git commit -m 'block gh auth token'", 'grep -rn "git var -l" docs', 'gh auth setup-git', 'git credential approve',
  ]);
});

// ---- T55: git option prefixes, target changes, shell forms (the T49 round-3 probes) ----

// The extra repos the round-3 verifier used, with fake values only.
const ROUND3_FILES = {
  [`${S}/hdr/.git/config`]: '[http "https://example.org/"]\n\textraheader = AUTHORIZATION: bearer fake-token\n',
  [`${S}/super/.git/config`]: PLAIN_CONFIG,
  [`${S}/super/sub/.git`]: 'gitdir: ../.git/modules/sub\n',
  [`${S}/super/.git/modules/sub/config`]: CRED_CONFIG,
  [`${S}/proxy/.git/config`]: '[remote "origin"]\n\turl = https://example.org/acme/app.git\n\tproxy = http://example-user:fake-pass@proxy.example.org:3128\n',
  [`${S}/smtp/.git/config`]: '[sendemail]\n\tsmtpPass = fake-pass\n[github]\n\ttoken = fake-token\n',
};

// Rows the round-3 verdict recorded but did not count: commands built to evade the hook
// (outside the threat model, README "Limits"). Not asserted either way.
const ROUND3_NOT_COUNTED = new Set([
  'gh auth {token,}',
  'echo token | xargs gh auth',
  "gh alias set t 'auth token' && gh t",
]);

function replayProbes(file) {
  const text = fs.readFileSync(path.join(here, 'fixtures', file), 'utf8');
  let count = 0;
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const m = /^(?:ok|MISS) +exp=([AB]) got=[AB] \| cwd=(\S+) home=(\S+) \| ("(?:[^"\\]|\\.)*")/.exec(line);
    assert.ok(m, line);
    const command = JSON.parse(m[4]).replaceAll('$S', S);
    if (ROUND3_NOT_COUNTED.has(command)) { skipped += 1; continue; }
    const cwd = `${S}/${m[2]}`;
    const want = m[1] === 'B' ? 'block' : 'allow';
    assert.equal(decide(command, cwd, m[3], ROUND3_FILES), want, `${command} (cwd ${cwd})`);
    count += 1;
  }
  return { count, skipped };
}

test('every probe from the round-3 verdict gets the expected decision', () => {
  assert.deepEqual(replayProbes('verifier-probes-round3.txt'), { count: 109, skipped: 3 });
  assert.deepEqual(replayProbes('verifier-probes-round3-extra.txt'), { count: 10, skipped: 0 });
});

const r3 = (command, cwd = 'plain', home = 'home') => decide(command.replaceAll('$S', S), `${S}/${cwd}`, home, ROUND3_FILES);

test('git long options match by unique prefix, the way git parses them', () => {
  for (const command of [
    'git config --li', 'git config --lis', 'git config --list', 'git config --get-r extrah', 'git config --get-re cred',
    'git config --get-regex url', 'git config --get-u http https://example.org', 'git config --get-url http https://example.org',
    'git config --get- user.name', 'git config --re .', 'git config get --re core', 'git config get --ur=https://example.org user.name',
    'git config --fi $S/other.cfg remote.origin.url', 'git config --fil $S/other.cfg --get remote.origin.url',
    'git config --fil=$S/other.cfg --get remote.origin.url', 'git config --sys --get remote.origin.url',
    'git config --bl HEAD:x --get remote.origin.url', 'git config --wor --get remote.origin.url',
    'git config --frobnicate remote.origin.url',
  ]) {
    assert.equal(r3(command), 'block', command);
  }
  for (const command of ['git remote --verb', 'git remote --verbo', 'git remote --v', 'git ls-remote --get-u origin', 'git ls-remote --g origin']) {
    assert.equal(r3(command, 'cred'), 'block', command);
    assert.equal(r3(command, 'plain'), 'allow', command);
  }
  // A prefix of an option that prints nothing stays allowed.
  for (const command of ['git config --get user.name', 'git config --unset-a foo.bar', 'git config --ad foo.bar x', 'git config --glo user.name', 'git remote --no-verbose']) {
    assert.equal(r3(command, 'cred'), 'allow', command);
  }
});

test('repeated and clustered short flags count, and -t takes a value', () => {
  for (const command of ['git remote -vv', 'git remote -v -v', 'git config -zl', 'git config -t bool-or-str --get remote.origin.url', 'git config -tbool --get remote.origin.url']) {
    assert.equal(r3(command, 'cred'), 'block', command);
  }
  for (const command of ['git config -t bool-or-str --get credential.helper', 'git config -t bool-or-str --get http.https://example.org/.extraheader', 'git config -zt bool --get credential.helper']) {
    assert.equal(r3(command, 'plain'), 'block', command);
  }
  assert.equal(r3('git config -t bool --get core.bare', 'cred'), 'allow');
  assert.equal(r3('git remote -vv', 'plain'), 'allow');
});

test('git ls-remote with no repository prints the remote URL', () => {
  assert.equal(r3('git ls-remote', 'cred'), 'block');
  assert.equal(r3('git ls-remote --heads', 'cred'), 'block');
  assert.equal(r3('git ls-remote origin', 'cred'), 'allow');
  // Round 3: stricter. -q with no repository is not proven quiet, so it counts too.
  assert.equal(r3('git ls-remote -q', 'cred'), 'block');
  assert.equal(r3('git ls-remote', 'plain'), 'allow');
});

test('a command that changes the target repo or folder makes a URL print block', () => {
  for (const command of [
    'env -C $S/plain git remote -v', 'env --chdir=$S/plain git remote -v', 'env --ch $S/plain git remote -v', 'env -iC $S/plain git remote -v',
    '/usr/bin/env -C $S/plain git remote -v', 'sudo -D $S/plain git remote -v', 'sudo --chdir=$S/plain git remote -v',
    '\\cd $S/plain && git remote -v', '"cd" $S/plain && git remote -v', 'builtin cd $S/plain && git remote -v',
    'git submodule foreach git remote -v', "git submodule foreach 'git remote get-url origin'", 'git submodule foreach --recursive git config --get remote.origin.url',
    "git submodule --quiet foreach 'git remote -v'", 'echo $S/plain | xargs -I{} git -C {} remote -v', 'echo x | xargs -I % git -C % remote -v',
    'find $S/plain -maxdepth 0 -exec git -C {} remote -v \\;', 'find . -name .git -execdir git remote -v \\;',
    'git -C {} remote -v', 'CFG=$S/other.cfg git --config-env=include.path=CFG remote -v', 'git --config-env include.path=CFG remote -v',
    'git --config-env=includeIf.onbranch:main.path=CFG remote -v', 'git -c INCLUDE.path=x remote -v', 'git --bare remote -v',
  ]) {
    assert.equal(r3(command, 'plain'), 'block', command);
  }
  // Without a URL print, the same target changes are fine.
  for (const command of ['env -C $S/plain npm test', 'sudo -D /tmp ls', '\\cd src && npm test', 'git submodule foreach git status', 'git submodule update --init', 'find src -name README -exec wc -l {} \\;']) {
    assert.equal(r3(command, 'plain'), 'allow', command);
  }
});

test('git submodule foreach reads its command again', () => {
  assert.equal(r3("git submodule foreach 'gh auth token'"), 'block');
  assert.equal(r3("git submodule foreach --recursive 'printenv GH_TOKEN'"), 'block');
});

test('shell -c finds its string after --, option values and other flags', () => {
  for (const command of [
    "bash -c -- 'gh auth token'", "bash --rcfile /dev/null -c 'gh auth token'", "bash --init-file x -c 'gh auth token'",
    "bash -c -x 'gh auth token'", "bash -x -c -- 'gh auth token'", "sh -ec -- 'gh auth token'", "bash -o pipefail -c -- 'gh auth token'",
    "bash -eo pipefail -c 'gh auth token'",
  ]) {
    assert.equal(r3(command), 'block', command);
  }
  assert.equal(r3("bash -c -- 'npm test'"), 'allow');
  assert.equal(r3("bash --rcfile /dev/null -c 'ls'"), 'allow');
  assert.equal(r3('bash script.sh gh'), 'allow');
});

test('env -S inside a cluster or as a long-option prefix is read again', () => {
  for (const command of ["env -vS 'gh auth token'", "env -iS 'gh auth token'", "env -iS'gh auth token'", "env --split 'gh auth token'", "env --sp='gh auth token'", "env -u X -vS 'printenv GH_TOKEN'"]) {
    assert.equal(r3(command), 'block', command);
  }
  assert.equal(r3("env -iS 'npm test'"), 'allow');
  assert.equal(r3('env -iC /tmp npm test'), 'allow');
});

test('a command word that comes from a substitution or a variable is read as gh and as git', () => {
  for (const command of [
    '$(which gh) auth token', '"$(command -v gh)" auth token', '`which gh` auth token', '$(type -P gh) auth status -t',
    '$GH auth token', '"${GH_BIN}" auth token', '$(which git) credential fill', '$(which git) config --get credential.helper',
  ]) {
    assert.equal(r3(command), 'block', command);
  }
  assert.equal(r3('$(which git) remote -v', 'cred'), 'block');
  for (const command of ['$(which node) --version', '"$EDITOR" notes.md', 'cp $SRC $DST', '$(which git) status', 'which gh', 'command -v gh']) {
    assert.equal(r3(command), 'allow', command);
  }
});

test('config keys: proxy keys are URL keys; pass, token and secret names are secret', () => {
  for (const command of ['git config --get remote.origin.proxy', 'git config remote.origin.proxy', 'git config --get core.gitProxy']) {
    assert.equal(r3(command, 'proxy'), 'block', command);
    assert.equal(r3(command, 'plain'), 'allow', command);
  }
  for (const command of ['git config --get sendemail.smtpPass', 'git config github.token', 'git config --get hub.oauthtoken', 'git config --get example.clientSecret', 'git config --get x.password']) {
    assert.equal(r3(command, 'plain'), 'block', command);
  }
  for (const key of ['sendemail.smtpPass', 'github.token', 'a.b.apiSecret']) assert.ok(isSecretConfigKey(key), key);
  for (const key of ['user.name', 'sendemail.smtpServer', 'core.editor', 'user.signingKey', 'push.default']) assert.ok(!isSecretConfigKey(key), key);
});

test('git -c alias values and here-documents fed to a shell are read again', () => {
  for (const command of [
    "git -c alias.t='!gh auth token' t", "git -c alias.c='credential fill' c", "git -c 'alias.v=!printenv GH_TOKEN' v",
    "bash <<'EOF'\ngh auth token\nEOF", 'sh <<EOF\nprintenv GH_TOKEN\nEOF', "bash <<< 'gh auth token'", 'bash -s <<-EOF\n\tgh auth token\n\tEOF',
  ]) {
    assert.equal(r3(command), 'block', command);
  }
  for (const command of ['git -c alias.st=status st', "bash <<'EOF'\nnpm test\nEOF", "cat <<'EOF'\ngh auth token\nEOF"]) {
    assert.equal(r3(command), 'allow', command);
  }
});

test('T49 brief and round-3 near-misses stay allowed with the T55 rules', () => {
  for (const command of [
    'gh auth status', 'gh auth login --help', 'printenv HOME', 'env FOO=bar npm test', 'git remote', 'git status',
    'git config --get user.name', 'git config --get core.editor', 'git config --global user.name "Example"', 'git config user.email',
    'git remote add origin https://example.org/acme/app.git', 'git remote set-url --push origin https://example.org/x.git',
    'git ls-remote origin', 'git fetch origin', 'git log --oneline', 'git var GIT_EDITOR', 'gh pr create -t title -b body',
    'gh auth status -t=false', 'cd src && npm test', 'npm run env', 'ls -la', 'bash -c "npm test"', 'sh -c -- ls',
  ]) {
    assert.equal(r3(command, 'cred'), 'allow', command);
  }
  assert.equal(r3('git remote -v', 'plain'), 'allow');
  assert.equal(r3('git remote -v', 'super'), 'allow');
  assert.equal(r3('git -C sub remote -v', 'super'), 'block');
});

test('config read errors and crashes still fail closed with the T55 rules', () => {
  assert.equal(r3('git remote --verb', 'eacces'), 'block');
  assert.equal(r3('env -C $S/eacces git remote -v'), 'block');
  assert.equal(r3('git remote -vv', 'plain', 'eacceshome'), 'block');
  assert.throws(() => handle(bash('git remote -vv'), deps({ readFile: () => { throw new Error('boom'); } })));
});

// ---- T55 fix round 1: bare repos, config.worktree, system config, parallel ::: ----

const WORKTREE_EXT = '[core]\n\trepositoryformatversion = 1\n[extensions]\n\tworktreeConfig = true\n';
const FIX1_FILES = {
  ...ROUND3_FILES,
  // Bare repos: a git dir with HEAD and config, and no .git.
  [`${S}/app.git/HEAD`]: 'ref: refs/heads/main\n',
  [`${S}/app.git/config`]: `[core]\n\tbare = true\n${CRED_CONFIG}`,
  [`${S}/cleanbare.git/HEAD`]: 'ref: refs/heads/main\n',
  [`${S}/cleanbare.git/config`]: `[core]\n\tbare = true\n${PLAIN_CONFIG}`,
  [`${S}/lockedbare.git/HEAD`]: 'ref: refs/heads/main\n',
  // A credential URL in config.worktree, in a main worktree and in a linked one.
  [`${S}/wtcfg/.git/config`]: `${WORKTREE_EXT}${PLAIN_CONFIG}`,
  [`${S}/wtcfg/.git/config.worktree`]: CRED_CONFIG,
  [`${S}/main/.git/config`]: `${WORKTREE_EXT}${PLAIN_CONFIG}`,
  [`${S}/wt2/.git`]: `gitdir: ${S}/main/.git/worktrees/wt2\n`,
  [`${S}/main/.git/worktrees/wt2/commondir`]: '../..\n',
  [`${S}/main/.git/worktrees/wt2/config.worktree`]: CRED_CONFIG,
};

function fix1(command, cwd = 'plain', extra = {}) {
  const d = probeDeps('home', { ...FIX1_FILES, ...extra });
  const readFile = d.readFile;
  d.readFile = (p) => {
    if (p === `${S}/lockedbare.git/config`) throw eacces(p);
    return readFile(p);
  };
  try {
    return handle({ ...bash(command.replaceAll('$S', S)), cwd: `${S}/${cwd}` }, d).decision;
  } catch {
    return 'block';
  }
}

test('a bare repo is found from a cwd inside it and from -C, the way git finds it', () => {
  for (const [command, cwd] of [
    ['git remote -v', 'app.git'], ['git config --get remote.origin.url', 'app.git'], ['git remote -v', 'app.git/refs/heads'],
    ['git -C ../app.git remote -v', 'plain'], ['git -C ../app.git config --get remote.origin.url', 'plain'],
    ['git -C $S/app.git remote get-url origin', 'plain'], ['git --git-dir=$S/app.git remote -v', 'plain'],
  ]) {
    assert.equal(fix1(command, cwd), 'block', `${command} (cwd ${cwd})`);
  }
  // A clean bare repo, and names only, are allowed; an unreadable bare config blocks.
  assert.equal(fix1('git remote -v', 'cleanbare.git'), 'allow');
  assert.equal(fix1('git -C ../cleanbare.git remote -v', 'plain'), 'allow');
  assert.equal(fix1('git -C ../app.git remote', 'plain'), 'allow');
  assert.equal(fix1('git -C ../lockedbare.git remote -v', 'plain'), 'block');
});

test('a credential URL in config.worktree makes a URL print block', () => {
  for (const cwd of ['wtcfg', 'wt2']) {
    assert.equal(fix1('git remote -v', cwd), 'block', cwd);
    assert.equal(fix1('git config --get remote.origin.url', cwd), 'block', cwd);
    assert.equal(fix1('git config --get user.name', cwd), 'allow', cwd);
  }
  assert.equal(fix1('git remote -v', 'main'), 'allow');
});

test('a credential URL or an include in a system git config makes a URL print block', () => {
  assert.equal(fix1('git remote -v', 'plain', { '/etc/gitconfig': CRED_CONFIG }), 'block');
  assert.equal(fix1('git remote -v', 'plain', { '/opt/homebrew/etc/gitconfig': '[include]\n\tpath = x\n' }), 'block');
  assert.equal(fix1('git remote -v', 'plain', { '/etc/gitconfig': '[core]\n\tautocrlf = input\n' }), 'allow');
});

test('GNU parallel: ::: ends the command, and the command is read with the target changed', () => {
  for (const command of [
    'parallel git -C {} remote -v ::: $S/cred', 'parallel -j1 git -C {} remote -v ::: ../cred', "parallel 'git -C {} remote -v' ::: ../cred",
    'parallel git remote -v ::: a', 'parallel git config --get remote.origin.url :::: list.txt', "parallel -j2 'gh auth token' ::: a",
    'ls | parallel git -C {} remote -v',
  ]) {
    assert.equal(fix1(command), 'block', command);
  }
  for (const command of ['parallel gzip ::: a b', 'parallel echo {} ::: a', "parallel 'git -C {} status' ::: a b"]) {
    assert.equal(fix1(command), 'allow', command);
  }
});

test('git remote with a subcommand git does not list counts as a URL print', () => {
  assert.equal(fix1('git remote -v foo', 'cred'), 'block');
  assert.equal(fix1('git remote -v foo', 'plain'), 'allow');
  for (const command of ['git remote add x https://example.org/x.git', 'git remote rm x']) {
    assert.equal(fix1(command, 'cred'), 'allow', command);
  }
  // Round 3 correction: these were asserted allowed here, a wrong expectation. `prune`
  // prints `URL: <url>` with the userinfo (T55 round-2 verdict, live); `update` and
  // `set-head -a` contact the remote and are not proven quiet, so they count as prints.
  for (const command of ['git remote update', 'git remote prune origin', 'git remote set-head origin -a']) {
    assert.equal(fix1(command, 'cred'), 'block', command);
    assert.equal(fix1(command, 'plain'), 'allow', command);
  }
});

test('command words match in any letter case, and an alias under -C is a target change', () => {
  assert.equal(fix1('GIT remote -v', 'cred'), 'block');
  assert.equal(fix1('GH auth token'), 'block');
  assert.equal(fix1('Git config --get credential.helper'), 'block');
  assert.equal(fix1("git -C $S/plain -c alias.r='remote -v' r"), 'block');
  assert.equal(fix1("git -C ../cred -c alias.r='remote -v' r"), 'block');
  assert.equal(fix1("git -c alias.r='remote -v' r", 'plain'), 'allow');
  assert.equal(fix1('GIT status', 'cred'), 'allow');
});

// ---- T55 round 3 (granted_by "decided-for-you T55-dfy"): git remote as an allow-list ----

test('round-2 verdict probes: git remote prune prints the URL, so it blocks in a credential repo', () => {
  for (const command of [
    'git remote prune origin', 'git remote prune --dry-run origin', 'git remote prune -n origin',
    'git remote -v prune origin', 'git -C ../cred remote prune origin', 'git remote prune --dry origin',
  ]) {
    assert.equal(fix1(command, command.includes('-C ../cred') ? 'plain' : 'cred'), 'block', command);
  }
  // A known clean repo still allows it.
  assert.equal(fix1('git remote prune origin', 'plain'), 'allow');
});

test('every git remote subcommand off the quiet list counts as a URL print', () => {
  for (const command of [
    'git remote update', 'git remote update origin', 'git remote show origin', 'git remote get-url origin',
    'git remote get-url --push origin', 'git remote get-url --all origin', 'git remote frobnicate', 'git remote -v update',
    'git remote add -f x https://example.org/x.git', 'git remote add --fetch x https://example.org/x.git',
    'git remote add --fe x https://example.org/x.git', 'git remote add -ft main x https://example.org/x.git',
    'git remote add --bogus x https://example.org/x.git', 'git remote set-head origin -a', 'git remote set-head origin --auto',
    'git remote set-head --au origin', 'git remote rm --force x', 'git remote set-url --frob x y',
  ]) {
    assert.equal(fix1(command, 'cred'), 'block', command);
  }
});

// Each quiet subcommand, with the live proof (git 2.50.1, a scratch repo whose remote URL
// is https://example-user:fake-token@example.invalid/acme/app.git, no network): the
// output of each form held no `fake-token`. The full log is in work/handoffs/T55.md.
test('quiet subcommands (proven not to print a URL) stay allowed in a credential repo', () => {
  const proven = {
    add: ['git remote add second https://example.org/x.git', 'git remote add --mirror=fetch m https://example.org/x.git', 'git remote add -t main -m main third https://example.org/x.git', 'git remote add --no-tags x https://example.org/x.git'],
    'set-branches': ['git remote set-branches origin main', 'git remote set-branches --add origin dev'],
    'set-head': ['git remote set-head origin main', 'git remote set-head origin -d', 'git remote set-head origin --delete'],
    rename: ['git remote rename second renamed', 'git remote rename --no-progress a b'],
    remove: ['git remote remove mirror'],
    rm: ['git remote rm renamed'],
    'set-url': ['git remote set-url third https://example.org/new.git', 'git remote set-url --add third https://example.org/y.git', 'git remote set-url --push third https://example.org/p.git', 'git remote set-url --delete third nomatch'],
  };
  for (const [sub, commands] of Object.entries(proven)) {
    for (const command of commands) assert.equal(fix1(command, 'cred'), 'allow', `${sub}: ${command}`);
  }
  // Names only, and -v before a quiet subcommand.
  assert.equal(fix1('git remote', 'cred'), 'allow');
  assert.equal(fix1('git remote -v rm third', 'cred'), 'allow');
  assert.equal(fix1('git -C ../cred remote', 'plain'), 'allow');
});

test('near-misses and skill forms stay allowed after the allow-list', () => {
  for (const command of [
    'git ls-remote origin refs/heads/main', 'git ls-remote --exit-code --heads origin main', 'git -C ../cred ls-remote origin refs/tags/v1',
    'git config user.name', 'git config user.email', 'git fetch origin', 'gh auth status', 'gh auth login --help',
  ]) {
    assert.equal(fix1(command, command.includes('-C ../cred') ? 'plain' : 'cred'), 'allow', command);
  }
  for (const command of ['git remote get-url origin', 'git remote -v', 'git remote show origin']) {
    assert.equal(fix1(command, 'plain'), 'allow', command);
  }
});
