// Tests for scripts/scrub.mjs. Every secret here is an obviously fake value, built from
// parts so no complete token shape sits in the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  scrub,
  marker,
  BUILT_IN_PATTERNS,
  compileExtraPatterns,
  loadDomainPatterns,
  formatReport,
  DOMAIN_KEY,
} from '../../scripts/scrub.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../../scripts/scrub.mjs');
const README = path.resolve(here, '../../hooks/scrub/README.md');
const FIXTURES = path.join(here, 'fixtures');

const fake = (n) => 'FAKE0'.repeat(Math.ceil(n / 5)).slice(0, n);
const S = {
  ghp: 'gh' + 'p_' + fake(36),
  gho: 'gh' + 'o_' + fake(36),
  ghs: 'gh' + 's_' + fake(36),
  pat: 'github' + '_pat_' + fake(22) + '_' + fake(30),
  slack: 'xo' + 'xb-' + '0000-0000-' + fake(24),
  slackUser: 'xo' + 'xp-' + fake(30),
  sk: 's' + 'k-' + 'proj-' + fake(40),
  skLive: 'sk' + '_live_' + fake(24),
  rkLive: 'rk' + '_live_' + fake(24),
  akia: 'AK' + 'IA' + 'FAKEFAKEFAKE0000',
  aiza: 'AI' + 'za' + 'Sy' + fake(33),
  jwt: 'ey' + 'JhbGciOiJIUzI1NiJ9' + '.' + 'ey' + 'JzdWIiOiJmYWtlIn0' + '.' + fake(20),
  pem: '-----BEGIN ' + 'RSA PRIVATE KEY-----\n' + `${fake(64)}\n${fake(64)}\n` + '-----END ' + 'RSA PRIVATE KEY-----',
};

function only(id, text) {
  const r = scrub(text);
  assert.ok(r.report.length > 0, `${id}: nothing redacted in ${JSON.stringify(text)}`);
  assert.ok(r.report.every((x) => x.id === id), `${id}: got ${JSON.stringify(r.report)}`);
  return r;
}

function gone(r, secret) {
  assert.ok(!r.text.includes(secret), `secret survived: ${r.text}`);
  assert.ok(!JSON.stringify(r.report).includes(secret), 'secret in the report');
}

// ---- One test per built-in pattern ----

test('pem-private-key: a whole block is redacted, also an unterminated one', () => {
  const r = only('pem-private-key', `before\n${S.pem}\nafter\n`);
  assert.equal(r.text, `before\n${marker('pem-private-key')}\nafter\n`);
  gone(r, fake(64));
  const open = '-----BEGIN ' + 'PRIVATE KEY-----\n' + fake(64);
  const r2 = only('pem-private-key', `x\n${open}`);
  assert.equal(r2.text, `x\n${marker('pem-private-key')}`);
  // Escaped newlines, as in a JSON string.
  const json = JSON.stringify({ key: S.pem });
  gone(only('pem-private-key', json), fake(64));
});

test('pem-private-key: a public key or certificate is not a private key', () => {
  const pub = '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----';
  assert.equal(scrub(pub).text, pub);
});

test('github-token: ghp_, gho_ and ghs_ are redacted', () => {
  for (const t of [S.ghp, S.gho, S.ghs]) {
    const r = only('github-token', `token ${t} here`);
    assert.equal(r.text, `token ${marker('github-token')} here`);
    gone(r, t);
  }
  // Too short to be a token.
  assert.equal(scrub('see ghp_abc').text, 'see ghp_abc');
});

test('github-pat: github_pat_ tokens are redacted', () => {
  const r = only('github-pat', `use ${S.pat}`);
  assert.equal(r.text, `use ${marker('github-pat')}`);
});

test('slack-token: xox?- tokens are redacted', () => {
  for (const t of [S.slack, S.slackUser]) {
    const r = only('slack-token', `"${t}"`);
    assert.equal(r.text, `"${marker('slack-token')}"`);
  }
});

test('live-key: sk_live_ and rk_live_ are redacted', () => {
  for (const t of [S.skLive, S.rkLive]) {
    const r = only('live-key', `key ${t}.`);
    assert.equal(r.text, `key ${marker('live-key')}.`);
  }
});

test('sk-key: sk- keys are redacted, words ending in sk- are not', () => {
  const r = only('sk-key', `export ${S.sk}`);
  assert.equal(r.text, `export ${marker('sk-key')}`);
  const words = 'the desk-lamp-and-chair-and-table-set and task-sk-aaaaaaaaaaaaaaaaaaaaaaaaa';
  assert.equal(scrub(words).text, words);
});

test('aws-access-key: AKIA ids are redacted', () => {
  const r = only('aws-access-key', `id=${S.akia}`.replace('id=', 'id '));
  assert.equal(r.text, `id ${marker('aws-access-key')}`);
});

test('google-api-key: AIza keys are redacted', () => {
  const r = only('google-api-key', `maps ${S.aiza} end`);
  assert.equal(r.text, `maps ${marker('google-api-key')} end`);
});

test('jwt: eyJ.eyJ. tokens are redacted', () => {
  const r = only('jwt', `cookie ${S.jwt};`);
  assert.equal(r.text, `cookie ${marker('jwt')};`);
});

test('authorization-header: the header value is redacted, the name kept', () => {
  const r = only('authorization-header', 'GET /a\nAuthorization: Bearer fake-opaque-token-0000\nAccept: */*');
  assert.equal(r.text, `GET /a\nAuthorization: ${marker('authorization-header')}\nAccept: */*`);
  const curl = only('authorization-header', `curl -H "authorization: Basic ZmFrZTpmYWtl" https://example.org`);
  assert.equal(curl.text, `curl -H "authorization: ${marker('authorization-header')}" https://example.org`);
  const json = only('authorization-header', '{"Proxy-Authorization": "Bearer fake-value"}');
  assert.equal(json.text, `{"Proxy-Authorization": "${marker('authorization-header')}"}`);
});

test('authorization-header: a JWT inside it is one redaction, not two', () => {
  const r = scrub(`Authorization: Bearer ${S.jwt}`);
  assert.equal(r.text, `Authorization: ${marker('authorization-header')}`);
  assert.equal(r.report.length, 1);
});

test('url-credentials: user and password in a URL are redacted', () => {
  const r = only('url-credentials', 'DB at postgres://app_user:fake-pass-0000@db.example.org:5432/app');
  assert.equal(r.text, `DB at postgres://${marker('url-credentials')}@db.example.org:5432/app`);
  gone(r, 'fake-pass-0000');
  // A user without a password, and an SSH remote, are left alone.
  for (const keep of ['https://jane@example.org/repo', 'ssh://example.org/x']) assert.equal(scrub(keep).text, keep);
});

test('url-credentials grammar: an empty user with a password is redacted too', () => {
  const cases = [
    ['redis://:fake-pw-0000@cache', `redis://${marker('url-credentials')}@cache`],
    ['redis://:fake-pw-0000@cache.example.org:6379/0', `redis://${marker('url-credentials')}@cache.example.org:6379/0`],
    ['amqp://guest:fake-pw-0000@mq.example.org', `amqp://${marker('url-credentials')}@mq.example.org`],
    ['https://jane:fake:pw:0000@example.org/x', `https://${marker('url-credentials')}@example.org/x`],
  ];
  for (const [input, want] of cases) assert.equal(only('url-credentials', input).text, want, input);
  // No password (empty or missing), or no "@" before the first "/", is not a credential.
  for (const keep of ['https://jane:@example.org', 'https://:@example.org', 'https://example.org:8080/a@b', 'ssh://git@example.org:22']) {
    assert.ok(!scrub(keep).report.some((r) => r.id === 'url-credentials'), keep);
  }
});

test('url-credentials grammar: the host after a clean user and password is kept, otherwise redacted too', () => {
  // The password is not also taken for an email local part, so the host stays readable.
  assert.equal(scrub('postgres://u:fake-pw@db.example.org').text, `postgres://${marker('url-credentials')}@db.example.org`);
  // A "?" or "#" before the "@" means the "@" may belong to an address in a query or
  // fragment: both patterns apply and the merged redaction covers the host as well.
  for (const t of ['https://example.net:8080?u=jane@example.org', 'https://example.net:8080#jane@example.org']) {
    const r = scrub(t);
    assert.equal(r.text, `https://${marker('url-credentials')}`, t);
    gone(r, 'example.org');
  }
});

test('secret-assignment: NAME=value with KEY, SECRET, TOKEN or PASSWORD in the name', () => {
  const cases = [
    ['API_KEY=fake-value-0000', `API_KEY=${marker('secret-assignment')}`],
    ['export DB_PASSWORD="fake pass 0000"', `export DB_PASSWORD=${marker('secret-assignment')}`],
    ["CLIENT_SECRET='fake'", `CLIENT_SECRET=${marker('secret-assignment')}`],
    ['https://example.org/cb?access_token=fake000&state=1', `https://example.org/cb?access_token=${marker('secret-assignment')}&state=1`],
    ['--api-key=fake000 --verbose', `--api-key=${marker('secret-assignment')} --verbose`],
  ];
  for (const [input, want] of cases) assert.equal(only('secret-assignment', input).text, want, input);
  // Names without those words, and empty values, are left alone.
  for (const keep of ['NODE_ENV=production', 'PASSWORD=', 'LOG_LEVEL=debug']) assert.equal(scrub(keep).text, keep);
});

test('secret-assignment: a token value is redacted once, under the token pattern', () => {
  const r = scrub(`GITHUB_TOKEN=${S.ghp}`);
  assert.equal(r.text, `GITHUB_TOKEN=${marker('github-token')}`);
  assert.deepEqual(r.report, [{ id: 'github-token', line: 1 }]);
});

test('email: addresses are redacted', () => {
  const r = only('email', 'contact jane.doe+test@mail.example.org today');
  assert.equal(r.text, `contact ${marker('email')} today`);
  // Package specs and scoped names are not addresses.
  for (const keep of ['react@18.3.1', '@types/node', 'npm i @example/pkg@latest']) assert.equal(scrub(keep).text, keep);
});

// The accepted email grammar (hooks/scrub/README.md, email row), one test per boundary.
const isEmail = (t) => scrub(t).report.some((r) => r.id === 'email');

test('email grammar: the domain has two or more dot-separated labels', () => {
  assert.ok(isEmail('jane@example.org'));
  assert.ok(isEmail('jane@mail.example.co.uk'));
  assert.ok(!isEmail('jane@localhost'));
  assert.ok(!isEmail('jane@org'));
});

test('email grammar: every domain label starts with a letter', () => {
  assert.ok(isEmail('jane@mail2.example.org'));
  assert.ok(isEmail('jane@my-mail.example.org'));
  for (const t of ['logo@2x.png', 'jane@2x.example.org', 'jane@mail.2x.org', 'jane@-x.example.org', 'pkg@1.2.3.tgz']) assert.ok(!isEmail(t), t);
});

test('email grammar: the last label (TLD) is two or more letters only', () => {
  assert.ok(isEmail('jane@example.io'));
  for (const t of ['jane@example.c0m', 'jane@example.o', 'jane@example.org1', 'jane@example.org-x']) assert.ok(!isEmail(t), t);
});

test('email grammar: the domain is matched whole, never a shorter prefix of it', () => {
  // A domain that fails as a whole is not redacted in part.
  assert.equal(scrub('jane@mail.example.org1').text, 'jane@mail.example.org1');
  assert.equal(scrub('jane@mail.example.org/x').text, 'jane@mail.example.org/x');
  // Sentence punctuation after an address is not part of the domain.
  assert.equal(scrub('Write to jane@example.org.').text, `Write to ${marker('email')}.`);
  assert.equal(scrub('(jane@example.org), next').text, `(${marker('email')}), next`);
});

test('email grammar: not part of a path, so not preceded or followed by "/"', () => {
  for (const t of ['docs/jane@example.org', 'jane@example.org/inbox', 'assets/icons/logo@2x.png', 'src/components/Button@v2.tsx', '/srv/mail/jane@example.org/cur']) {
    assert.equal(scrub(t).text, t, t);
  }
});

test('email grammar: the user part of a URL is not an address', () => {
  for (const t of ['ssh://git@example.org:22', 'https://jane@example.org']) assert.equal(scrub(t).text, t, t);
});

test('email grammar: an address after a URL with no path is still an address', () => {
  // Query strings, fragments, CSV rows and other punctuation after a URL: the address is
  // not preceded by "/", so it is redacted, whatever URL comes earlier on the line.
  const cases = [
    ['https://example.net?email=jane@example.org', `https://example.net?email=${marker('email')}`],
    ['GET https://api.example.net?to=jane.doe@example.org&x=1', `GET https://api.example.net?to=${marker('email')}&x=1`],
    ['https://example.net#jane@example.org', `https://example.net#${marker('email')}`],
    ['https://acme.example,jane@example.org', `https://acme.example,${marker('email')}`],
    ['https://a.example;jane@example.org', `https://a.example;${marker('email')}`],
    ['https://a.example!jane@example.org', `https://a.example!${marker('email')}`],
    ['(https://a.example)jane@example.org', `(https://a.example)${marker('email')}`],
    ['https://example.net:8080/?u=jane@example.org', `https://example.net:8080/?u=${marker('email')}`],
  ];
  for (const [input, want] of cases) assert.equal(only('email', input).text, want, input);
});

test('email grammar: an address right after another one is redacted as well', () => {
  const r = only('email', 'a@ex.org@d.org');
  gone(r, 'd.org');
});

test('email known gap (accepted): a bare file name shaped like an address is redacted', () => {
  assert.equal(scrub('Button@v2.tsx').text, marker('email'));
});

test('email known gap (accepted): a domain label starting with a digit is not redacted', () => {
  assert.equal(scrub('mail name@163.com').text, 'mail name@163.com');
});

test('every built-in pattern has a test above', () => {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  for (const p of BUILT_IN_PATTERNS) assert.ok(src.includes(`test('${p.id}:`), `no test for ${p.id}`);
});

// ---- The must-not-touch set ----

test('must not touch: commit SHAs of 7 to 40 hex characters', () => {
  for (let n = 7; n <= 40; n++) {
    const sha = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a'.slice(0, n);
    const t = `commit ${sha} and evidence/ACME-12/${sha}/`;
    assert.equal(scrub(t).text, t, sha);
  }
  const upper = 'Merge 8BE41D0 into dev';
  assert.equal(scrub(upper).text, upper);
});

test('must not touch: UUIDs, dates, timestamps and versions', () => {
  const t = [
    'session 5f0c2b1e-8d3a-4c6f-9e7b-1a2b3c4d5e6f',
    'on 2026-11-10 at 2026-11-10T12:30Z and 2026-11-10T09:20:05Z',
    'version 0.1.0-dev, 1.2.3, v22.11.0, 1.2.3-rc.1, node>=20',
  ].join('\n');
  assert.equal(scrub(t).text, t);
});

test('must not touch: file paths', () => {
  const t = [
    '/home/jane/.ssh/id_rsa',
    '~/.claude/stax/runs/example-app/evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/logs/console.txt',
    'src/auth/api_key_store.ts',
    'src/tokens/refresh-token.test.mjs',
    'C:\\work\\secrets-manager\\README.md',
    'tests/scrub/fixtures/domain-extra/stax/domain.yml',
    'assets/icons/logo@2x.png',
    'logo@2x.png',
    'dist/pkg@1.2.3.tgz',
    'pkg@1.2.3.tgz',
    'node_modules/@example/pkg@1.2.3/index.js',
    'src/components/Button@v2.tsx',
    'img/hero@3x.webp and icon@1.5x.svg',
  ].join('\n');
  assert.equal(scrub(t).text, t);
});

test('must not touch: test names', () => {
  const t = [
    "test('redacts the API key from logs')",
    'it("rejects an expired token", async () => {})',
    'ok 12 - password reset sends one email',
    'not ok 3 - secret rotation: keeps the old key for 1 hour',
    'describe("Authorization header parsing")',
  ].join('\n');
  assert.equal(scrub(t).text, t);
});

// ---- The report ----

test('the report names the pattern and line, never the secret', () => {
  const secrets = [S.ghp, S.akia, S.jwt, 'fake-pass-0000', 'jane.doe@example.org'];
  const input = `a ${S.ghp}\nb ${S.akia}\nc ${S.jwt}\nDB_PASSWORD=fake-pass-0000\nd jane.doe@example.org\n`;
  const r = scrub(input);
  assert.deepEqual(r.report, [
    { id: 'github-token', line: 1 },
    { id: 'aws-access-key', line: 2 },
    { id: 'jwt', line: 3 },
    { id: 'secret-assignment', line: 4 },
    { id: 'email', line: 5 },
  ]);
  const printed = formatReport(r.report);
  for (const s of secrets) {
    assert.ok(!printed.includes(s), 'report text');
    assert.ok(!r.text.includes(s), 'scrubbed text');
  }
  assert.match(printed, /scrub: 5 redactions in stdin$/);
});

test('line numbers refer to the original text, also after a multi-line block', () => {
  const r = scrub(`${S.pem}\nx\n${S.ghp}`);
  assert.deepEqual(r.report, [{ id: 'pem-private-key', line: 1 }, { id: 'github-token', line: 6 }]);
});

test('clean text comes back unchanged with an empty report', () => {
  const t = 'Nothing secret here.\nJust prose, paths like src/a.ts and SHA 8be41d0.\n';
  assert.deepEqual(scrub(t), { text: t, report: [] });
});

// ---- Extra patterns from domain.yml ----

const depsFor = (dir) => ({ env: { CLAUDE_CONFIG_DIR: path.join(FIXTURES, dir) }, homedir: () => '/home/jane', readFile: (p) => fs.readFileSync(p, 'utf8') });

test('an extra pattern from domain.yml is redacted', () => {
  assert.equal(DOMAIN_KEY, 'secret_patterns');
  const extra = loadDomainPatterns(depsFor('domain-extra'));
  const token = 'ex' + 'm_' + fake(24);
  const r = scrub(`internal ${token} end`, { extra });
  assert.equal(r.text, `internal ${marker('example-internal-token')} end`);
  assert.deepEqual(r.report, [{ id: 'example-internal-token', line: 1 }]);
  // Without the domain pattern it is not a listed shape.
  assert.equal(scrub(`internal ${token} end`).text, `internal ${token} end`);
});

test('no domain.yml, or no secret_patterns key, means no extra patterns', () => {
  assert.deepEqual(loadDomainPatterns(depsFor('does-not-exist')), []);
  assert.deepEqual(loadDomainPatterns({ ...depsFor('x'), readFile: () => 'version: 1\n' }), []);
});

test('a malformed secret_patterns entry fails loudly', () => {
  assert.throws(() => loadDomainPatterns(depsFor('domain-bad')), /not a valid regular expression/);
  assert.throws(() => compileExtraPatterns('x'), /must be a list/);
  assert.throws(() => compileExtraPatterns([{ name: 'Bad Name', pattern: 'a' }]), /lowercase/);
  assert.throws(() => compileExtraPatterns([{ name: 'email', pattern: 'a' }]), /already used/);
  assert.throws(() => compileExtraPatterns([{ name: 'x', pattern: 'a*' }]), /matches empty text/);
  assert.throws(() => compileExtraPatterns([{ name: 'x', pattern: 'a', flags: 'i' }]), /unknown key/);
  assert.throws(() => loadDomainPatterns({ ...depsFor('x'), readFile: () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; } }), /cannot read/);
});

// ---- The doc lists the same patterns ----

test('hooks/scrub/README.md lists exactly the built-in patterns', () => {
  const doc = fs.readFileSync(README, 'utf8');
  const section = doc.split('## The secret patterns')[1].split('\n## ')[0];
  const ids = [...section.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]);
  assert.deepEqual(ids, BUILT_IN_PATTERNS.map((p) => p.id));
});

// ---- Command line ----

test('CLI: stdin to stdout, report on stderr without the secret', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-extra') };
  const token = 'ex' + 'm_' + fake(24);
  const r = spawnSync(process.execPath, [SCRIPT], { input: `a ${S.ghp}\nb ${token}\n`, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `a ${marker('github-token')}\nb ${marker('example-internal-token')}\n`);
  assert.match(r.stderr, /github-token at stdin line 1/);
  assert.ok(!r.stderr.includes(S.ghp) && !r.stderr.includes(token));
});

test('CLI: a broken domain.yml exits 1; --no-domain skips it; bad option exits 2', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(FIXTURES, 'domain-bad') };
  const bad = spawnSync(process.execPath, [SCRIPT], { input: 'x', encoding: 'utf8', env });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a valid regular expression/);
  assert.equal(bad.stdout, '');
  const skip = spawnSync(process.execPath, [SCRIPT, '--no-domain'], { input: 'x', encoding: 'utf8', env });
  assert.equal(skip.status, 0);
  assert.equal(skip.stdout, 'x');
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--nope'], { input: '', encoding: 'utf8' }).status, 2);
});

test('CLI: --help prints the usage and exits 0', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--help'], { input: '', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: node scripts\/scrub.mjs/);
});

// ---- Linear-time rewrites match their reference expressions ----
// secret-assignment was a single regular expression that backtracked super-linearly on
// long lines; it is now a code scan. On short inputs, where the original expression is
// fast, both must find exactly the same spans.

const OLD_ASSIGNMENT = /(?<![A-Za-z0-9_])([A-Za-z0-9_.-]*(?:[Kk][Ee][Yy]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd])[A-Za-z0-9_.-]*=)(?!\[REDACTED:)("[^"\r\n]+"|'[^'\r\n]+'|[^\s&"'#;,)]+)/dg;
const PIECES = ['KEY', 'key', 'Token', 'PASSWORD', 'secret', '=', '"', "'", 'a', 'b1', '.', '-', '_', ' ', '\n', '&', '#', ';', ',', ')', '[REDACTED:x]', ':', '//', '://', '@', 'example.org', 'x.io', '/', '<', '%', '+', '2x', '1.', 'v2', 'com', 'Ab', '?', '\\'];

function randomTexts(count, seed) {
  let x = seed;
  const next = (n) => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x % n;
  };
  const out = [];
  for (let i = 0; i < count; i++) {
    let s = '';
    const len = 1 + next(14);
    for (let j = 0; j < len; j++) s += PIECES[next(PIECES.length)];
    out.push(s);
  }
  return out;
}

function oldSpans(re, group, text) {
  const r = new RegExp(re.source, re.flags);
  const spans = [];
  let m;
  while ((m = r.exec(text)) !== null) spans.push(group === 0 ? [m.index, m.index + m[0].length] : m.indices[group]);
  return spans;
}

// The spans one built-in pattern finds, as scrub() collects them.
function newSpans(id, text) {
  const p = BUILT_IN_PATTERNS.find((x) => x.id === id);
  if (p.find) return p.find(text).map(([a, b]) => [a, b]);
  return oldSpans(p.re, p.group, text).map(([a, b]) => [a, b]);
}

test('secret-assignment scan finds the same values as the original expression', () => {
  for (const t of randomTexts(20000, 11)) assert.deepEqual(newSpans('secret-assignment', t), oldSpans(OLD_ASSIGNMENT, 2, t), JSON.stringify(t));
});

// ---- Reference classifiers written from the grammar, not from the implementation ----
// These follow the words of hooks/scrub/README.md ("The accepted URL-credential grammar"
// and "The accepted email grammar") one rule at a time, character by character, with no
// regular expression and no code from scripts/scrub.mjs. The implementation must agree
// with them exactly: a span the reference finds and the implementation misses is a
// fail-open gap; a span only the implementation finds is a fail-safe disagreement, still
// a mismatch between the grammar and the code.

const isLetter = (c) => c !== undefined && ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'));
const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';
const isLocalChar = (c) => isLetter(c) || isDigit(c) || (c !== undefined && '._%+-'.includes(c));
const isLabelChar = (c) => isLetter(c) || isDigit(c) || c === '-';
const isWhitespace = (c) => c !== undefined && c.trim() === '';
const ENDS_USERINFO = ['/', '@', '"', "'", '<', '>'];

// URL credentials: after "://", the userinfo runs to the first whitespace, "/", "@",
// quote, "<" or ">". It is a credential when that character is "@" and the userinfo is
// user ":" password, split at its first ":", the user possibly empty and the password
// not empty. Returns each userinfo span, the "@" after it, and whether the userinfo is
// clean (no "?" or "#").
function refUrlCredentials(text) {
  const out = [];
  for (let p = text.indexOf('://'); p !== -1; p = text.indexOf('://', p + 1)) {
    const from = p + 3;
    let k = from;
    while (k < text.length && !isWhitespace(text[k]) && !ENDS_USERINFO.includes(text[k])) k++;
    if (text[k] !== '@') continue;
    const info = text.slice(from, k);
    const colon = info.indexOf(':');
    if (colon === -1 || colon === info.length - 1) continue;
    out.push({ span: [from, k], at: k, clean: !info.includes('?') && !info.includes('#') });
  }
  return out;
}

// Email: for each "@", the local part is the whole run of local characters before it
// (one or more), not preceded by "/"; the domain is the whole run of labels joined by
// single dots after it, two or more labels, each starting with a letter, the last two or
// more letters only; the run is not followed by "/"; and the "@" is not the one that
// ends a clean URL credential.
function refEmails(text) {
  const credAts = new Set(refUrlCredentials(text).filter((c) => c.clean).map((c) => c.at));
  const out = [];
  for (let q = text.indexOf('@'); q !== -1; q = text.indexOf('@', q + 1)) {
    let s = q;
    while (s > 0 && isLocalChar(text[s - 1])) s--;
    if (s === q || text[s - 1] === '/') continue;
    const labels = [];
    let e = q + 1;
    for (;;) {
      const b = e;
      while (isLabelChar(text[e])) e++;
      labels.push(text.slice(b, e));
      if (text[e] === '.' && isLabelChar(text[e + 1])) e++;
      else break;
    }
    if (labels.length < 2 || labels.some((l) => !isLetter(l[0]))) continue;
    const tld = labels[labels.length - 1];
    if (tld.length < 2 || ![...tld].every(isLetter)) continue;
    if (text[e] === '/' || credAts.has(q)) continue;
    out.push([s, e]);
  }
  return out;
}

// A generated set of addresses and near-misses: local parts x domains and near-misses
// x what comes before (URLs with queries and fragments, CSV rows, paths, credentials)
// x what comes after.
const GEN_LOCALS = ['jane', 'jane.doe+test', 'j_d%x', 'a', 'x-y', 'Button', 'pw', '1'];
const GEN_DOMAINS = [
  'example.org', 'mail.example.co.uk', 'example.io', 'localhost', 'org', '2x.png', 'mail2.example.org', 'x.2x.org',
  '-x.example.org', 'example.c0m', 'example.o', 'example.org1', 'example.org-x', '1.2.3.tgz', 'v2.tsx', '163.com',
  'example.org.', 'example.org..x', 'example.org.5', 'ex_ample.org', 'a.b.c.d.ef', 'example.org/x', 'example.org@d.org',
  'my-mail.example.org', 'EXAMPLE.ORG', 'e.org:22', 'example.net?x=1', 'a-.bc',
];
const GEN_BEFORE = [
  '', ' ', '/', 'docs/', 'https://', 'https://example.net?email=', 'GET https://api.example.net?to=', 'https://example.net#',
  'https://acme.example,', 'https://a.example;', 'https://a.example!', '(https://a.example)', 'redis://:', 'postgres://user:',
  'https://user:p?x', 'https://example.net:8080?u=', 'https://example.net:8080/?u=', 'mailto:', 'email:', '"', "'", '<', '(',
  'x', '.', '-', '@', 'a@', '\\', 'C:\\Users\\', 'k=', 'ssh://', 'x://a:b@', '%', 'u+', 'a@b.org,', 'x://:@',
];
const GEN_AFTER = ['', ' ', '.', '/', '/inbox', ',', ';', '>', '"', ':22', ':5432/app', '?x=1', '#f', '-', '1', 'x', '.x', '..', '@', '@d.org', '&x=1', ')', '\n', '_', '.5'];

function* generated() {
  for (const l of GEN_LOCALS) for (const d of GEN_DOMAINS) for (const b of GEN_BEFORE) for (const a of GEN_AFTER) yield `${b}${l}@${d}${a}`;
}

test('the grammar reference itself gives the expected answers on the boundary cases', () => {
  const emails = (t) => refEmails(t).map(([a, b]) => t.slice(a, b));
  assert.deepEqual(emails('https://example.net?email=jane@example.org'), ['jane@example.org']);
  assert.deepEqual(emails('https://acme.example,jane@example.org'), ['jane@example.org']);
  assert.deepEqual(emails('https://jane@example.org'), []);
  assert.deepEqual(emails('postgres://u:pw@db.example.org'), []);
  assert.deepEqual(emails('https://example.net:8080?u=jane@example.org'), ['jane@example.org']);
  assert.deepEqual(emails('jane@example.org. and logo@2x.png, docs/jane@example.org'), ['jane@example.org']);
  assert.deepEqual(refUrlCredentials('redis://:pw@cache').map((c) => c.span), [[8, 11]]);
  assert.deepEqual(refUrlCredentials('https://jane:@example.org'), []);
});

test('email and url-credentials agree with the grammar reference on a generated set, with no fail-open case', () => {
  let count = 0;
  const failOpen = [];
  const failSafe = [];
  const key = (s) => s.join(',');
  const check = (t) => {
    count++;
    for (const [id, want] of [['email', refEmails(t)], ['url-credentials', refUrlCredentials(t).map((c) => c.span)]]) {
      const got = newSpans(id, t);
      const gotKeys = new Set(got.map(key));
      const wantKeys = new Set(want.map(key));
      if (want.some((s) => !gotKeys.has(key(s)))) failOpen.push(`${id} ${JSON.stringify(t)}`);
      if (got.some((s) => !wantKeys.has(key(s)))) failSafe.push(`${id} ${JSON.stringify(t)}`);
    }
  };
  for (const t of generated()) check(t);
  for (const t of randomTexts(20000, 23)) check(t);
  assert.ok(count > 200000, `only ${count} strings`);
  assert.deepEqual(failOpen.slice(0, 20), [], `${failOpen.length} fail-open disagreements`);
  assert.deepEqual(failSafe.slice(0, 20), [], `${failSafe.length} fail-safe disagreements`);
});

// Timing: the limit is on CPU time, which a busy machine barely inflates. Linear runs
// take a few milliseconds here; a super-linear pattern takes seconds, so 250 ms of CPU
// keeps a wide margin both ways. STAX_STRICT_TIMING=1 also checks wall time.
const STRICT_TIMING = process.env.STAX_STRICT_TIMING === '1';
function timed(fn) {
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  fn();
  const c = process.cpuUsage(c0);
  return { cpu: (c.user + c.system) / 1000, wall: performance.now() - t0 };
}

test('every pattern runs in linear time on 300 KB pathological lines', () => {
  const fill = (s) => s.repeat(Math.ceil(307200 / s.length)).slice(0, 307200);
  const shapes = [
    'my-token-value-', 'key.', 'TOKEN-', 'a:', 'eyJa.', 'a.b@', '@a.', 'b.', 'KEY="', "KEY='", 'a=', 'x://a:b@', 'ghp_', 'xoxb-', 'sk-', 'AIza', '-----BEGIN ', 'Authorization: ',
    // email grammar shapes
    'a@b.', 'a@b1.', 'a@b.c/', 'x@a', 'a@a.a.a', 'a@2x.', 'ab.', 'a-',
    // url-credentials with an empty user, and addresses after a URL
    'x://:', 'x://:a', '://', 'x://a?b:c', 'https://a.b?e=a@b.cd&', 'x://:a@b.cd', 'a@b.cd@', '@b.cd',
  ];
  for (const shape of shapes) {
    const t = timed(() => scrub(fill(shape)));
    assert.ok(t.cpu < 250, `${JSON.stringify(shape)}: ${t.cpu.toFixed(0)} ms CPU`);
    if (STRICT_TIMING) assert.ok(t.wall < 250, `${JSON.stringify(shape)}: ${t.wall.toFixed(0)} ms wall`);
  }
  for (const long of [`jane@${fill('b')}`, `jane@a.${fill('b')}1`, `${fill('a')}@example.org`, `x://${fill('a')}`, `x://:${fill('a')}`, `x://${fill('a:')}@b.cd`, `https://a.b?e=${fill('a')}@example.org`]) {
    const t = timed(() => scrub(long));
    assert.ok(t.cpu < 250, `long run: ${t.cpu.toFixed(0)} ms CPU`);
  }
});
