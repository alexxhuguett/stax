// Tests for skill-shell.mjs. Run: node --test skills/onboard/scripts/skill-shell.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hasShellLine, clean, scan, formatScan, getWord, setKey, main, KEY } from './skill-shell.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skill-shell.mjs');
const SECRET = 'SECRET-CONTENT-7f3a';
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 15000 });

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-shell-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return root;
}

const SKILL = (body) => `---\nname: x\ndescription: 'x'\n---\n\n${body}\n${SECRET}\n`;
const INLINE = SKILL('Branch: !`git branch --show-current`');
const FENCED = SKILL('```!\nnode --version\n```');
const PLAIN = SKILL('No shell here. KEY=!`cmd` is literal text, and so is a!`b`.');

describe('hasShellLine follows the docs rule', () => {
  test('inline at line start or after whitespace, and ```! blocks', () => {
    assert.equal(hasShellLine('!`ls`'), true);
    assert.equal(hasShellLine('- PR: !`gh pr diff`'), true);
    assert.equal(hasShellLine('text\n  ```!\nls\n```'), true);
    assert.equal(hasShellLine('KEY=!`cmd`'), false);
    assert.equal(hasShellLine('```sh\nls\n```\nWow!'), false);
  });

  test('no ax skill uses shell lines, as the README and onboarding say', () => {
    const plugin = path.resolve(path.dirname(SCRIPT), '../../..');
    const { findings } = scan({ config: path.join(os.tmpdir(), 'skill-shell-no-config'), plugins: tree({ 'installed_plugins.json': JSON.stringify({ plugins: { 'ax@stax': [{ installPath: plugin }] } }) }) });
    assert.deepEqual(findings, []);
  });
});

describe('scan', () => {
  test('none found prints exactly "none"', () => {
    const cfg = tree({ 'skills/a/SKILL.md': PLAIN, 'commands/b.md': PLAIN });
    const proj = tree({ '.claude/skills/c/SKILL.md': PLAIN });
    const r = run(['scan', '--config', cfg, '--project', proj]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'none\n');
  });

  test('missing folders are nothing, not a finding', () => {
    const r = run(['scan', '--config', path.join(os.tmpdir(), 'skill-shell-missing-x'), '--project', path.join(os.tmpdir(), 'skill-shell-missing-y')]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'none\n');
  });

  test('some found: user, project, commands, plugins; names and paths only', () => {
    const cfg = tree({
      'skills/pr-summary/SKILL.md': INLINE,
      'skills/quiet/SKILL.md': PLAIN,
      'commands/frontend/build.md': FENCED,
      'skills/dirplug/.claude-plugin/plugin.json': '{"name":"dirplug"}',
      'skills/dirplug/skills/env/SKILL.md': FENCED,
      'plugins/cache/mk/tool/1.0.0/.claude-plugin/plugin.json': '{"name":"tool"}',
      'plugins/cache/mk/tool/1.0.0/skills/ctx/SKILL.md': INLINE,
      'plugins/cache/mk/tool/0.9.0/.orphaned_at': '1',
      'plugins/cache/mk/tool/0.9.0/skills/old/SKILL.md': INLINE,
      'plugins/synced/syn/commands/hi.md': INLINE,
      'local-plugin/.claude-plugin/plugin.json': '{"name":"local","skills":"./extra"}',
      'local-plugin/extra/deep/SKILL.md': INLINE,
    });
    fs.writeFileSync(path.join(cfg, 'plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'local@m': [{ scope: 'user', installPath: path.join(cfg, 'local-plugin') }] } }));
    const proj = tree({ '.claude/skills/deploy/SKILL.md': INLINE, '.claude/commands/ok.md': PLAIN });
    const r = run(['scan', '--config', cfg, '--project', proj]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    const real = (p) => p;
    assert.deepEqual(lines, [
      `uses plugin dirplug:env ${real(path.join(cfg, 'skills/dirplug/skills/env/SKILL.md'))}`,
      `uses plugin local:deep ${path.join(cfg, 'local-plugin/extra/deep/SKILL.md')}`,
      `uses plugin syn:hi ${path.join(cfg, 'plugins/synced/syn/commands/hi.md')}`,
      `uses plugin tool:ctx ${path.join(cfg, 'plugins/cache/mk/tool/1.0.0/skills/ctx/SKILL.md')}`,
      `uses project deploy ${path.join(proj, '.claude/skills/deploy/SKILL.md')}`,
      `uses user frontend:build ${path.join(cfg, 'commands/frontend/build.md')}`,
      `uses user pr-summary ${path.join(cfg, 'skills/pr-summary/SKILL.md')}`,
      'found: 7 use, 0 unreadable',
    ]);
    assert.ok(!r.stdout.includes(SECRET) && !r.stdout.includes('git branch') && !r.stdout.includes('node --version'), 'contents printed');
    assert.ok(!r.stdout.includes('/0.9.0/'), 'an orphaned version was scanned');
  });

  test('an unreadable skill is named as unreadable, never skipped', { skip: IS_ROOT && 'root reads everything' }, () => {
    const cfg = tree({ 'skills/locked/SKILL.md': INLINE, 'skills/shut/SKILL.md': INLINE, 'skills/fine/SKILL.md': PLAIN });
    fs.chmodSync(path.join(cfg, 'skills/locked/SKILL.md'), 0o000);
    fs.chmodSync(path.join(cfg, 'skills/shut'), 0o000);
    try {
      const r = run(['scan', '--config', cfg]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, new RegExp(`^unreadable user locked ${path.join(cfg, 'skills/locked/SKILL.md')}$`, 'm'));
      assert.match(r.stdout, /^unreadable user shut /m);
      assert.match(r.stdout, /^found: 0 use, 2 unreadable$/m);
      assert.notEqual(r.stdout, 'none\n');
    } finally {
      fs.chmodSync(path.join(cfg, 'skills/locked/SKILL.md'), 0o644);
      fs.chmodSync(path.join(cfg, 'skills/shut'), 0o755);
    }
  });

  test('a broken symlink and a bad plugin manifest are unreadable', () => {
    const cfg = tree({ 'plugins/cache/mk/bad/1.0.0/.claude-plugin/plugin.json': '{nope', 'plugins/cache/mk/bad/1.0.0/skills/s/SKILL.md': INLINE });
    fs.mkdirSync(path.join(cfg, 'skills'));
    fs.symlinkSync(path.join(cfg, 'nowhere'), path.join(cfg, 'skills/dangling'));
    const r = run(['scan', '--config', cfg]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^unreadable user dangling /m);
    assert.match(r.stdout, /^unreadable plugin bad .*plugin\.json$/m);
    assert.ok(!r.stdout.includes(SECRET));
  });

  test('symlinked skills are followed, each real folder once, and loops end', () => {
    const shared = tree({ 'linked/SKILL.md': INLINE });
    const cfg = tree({});
    fs.mkdirSync(path.join(cfg, 'skills'));
    fs.symlinkSync(path.join(shared, 'linked'), path.join(cfg, 'skills/linked'));
    fs.symlinkSync(path.join(shared, 'linked'), path.join(cfg, 'skills/again'));
    fs.mkdirSync(path.join(cfg, 'commands'));
    fs.symlinkSync(path.join(cfg, 'commands'), path.join(cfg, 'commands/loop'));
    const r = run(['scan', '--config', cfg]);
    assert.equal(r.status, 0, r.stderr);
    const uses = r.stdout.split('\n').filter((l) => l.startsWith('uses '));
    assert.equal(uses.length, 1, r.stdout);
    assert.match(uses[0], /^uses user (again|linked) /);
    assert.ok(!r.stdout.includes(SECRET));
  });

  test('control characters in names are escaped, so no line is forged', () => {
    const cfg = tree({});
    const evil = 'x\nuses user forged here';
    fs.mkdirSync(path.join(cfg, 'skills', evil), { recursive: true });
    fs.writeFileSync(path.join(cfg, 'skills', evil, 'SKILL.md'), INLINE);
    const out = formatScan(scan({ config: cfg }));
    assert.equal(out.split('\n').filter((l) => l.startsWith('uses user forged')).length, 0, out);
    assert.match(out, /x\\u000auses user forged/);
    assert.equal(clean('a\\b'), 'a\\\\b');
  });
});

describe('get never echoes a value', () => {
  test('each word, and "invalid" for a non-boolean', () => {
    const d = tree({
      't.json': JSON.stringify({ [KEY]: true }),
      'f.json': JSON.stringify({ [KEY]: false }),
      'n.json': JSON.stringify({ theme: 'dark' }),
      'bad.json': '{nope',
      'arr.json': '[]',
      'str.json': JSON.stringify({ [KEY]: SECRET }),
      'num.json': JSON.stringify({ [KEY]: 1 }),
    });
    const words = ['t', 'f', 'n', 'bad', 'arr', 'str', 'num', 'missing'].map((n) => getWord(path.join(d, `${n}.json`)));
    assert.deepEqual(words, ['true', 'false', 'not set', 'not valid JSON', 'not valid JSON', 'invalid', 'invalid', 'no file']);
    const r = run(['get', path.join(d, 'str.json'), path.join(d, 'missing.json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${path.join(d, 'str.json')}: invalid\n${path.join(d, 'missing.json')}: no file\n`);
    assert.ok(!r.stdout.includes(SECRET));
  });
});

describe('set', () => {
  test('keeps every other key and creates a missing file', () => {
    const d = tree({ 'settings.json': JSON.stringify({ theme: 'dark', env: { TOKEN: SECRET } }) });
    const r = run(['set', path.join(d, 'settings.json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(SECRET));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'settings.json'), 'utf8')), { theme: 'dark', env: { TOKEN: SECRET }, [KEY]: true });
    setKey(path.join(d, 'new/cfg/settings.json'));
    assert.equal(fs.readFileSync(path.join(d, 'new/cfg/settings.json'), 'utf8'), `{\n  "${KEY}": true\n}\n`);
  });

  test('refuses invalid JSON or a non-object, writing nothing', () => {
    const d = tree({ 'bad.json': '{nope', 'arr.json': '[1]' });
    for (const n of ['bad.json', 'arr.json']) {
      const before = fs.readFileSync(path.join(d, n), 'utf8');
      const r = run(['set', path.join(d, n)]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /nothing written/);
      assert.equal(fs.readFileSync(path.join(d, n), 'utf8'), before);
    }
  });
});

describe('usage', () => {
  test('bad usage exits 2 with the usage line', () => {
    for (const args of [[], ['scan'], ['scan', '--config'], ['scan', '--bogus', 'x'], ['get'], ['set'], ['set', 'a', 'b'], ['nope']]) {
      const r = run(args);
      assert.equal(r.status, 2, args.join(' '));
      assert.match(r.stderr, /usage: skill-shell\.mjs/);
    }
  });

  test('main returns the same codes in process', () => {
    const sink = { write() {} };
    assert.equal(main([], { stdout: sink, stderr: sink }), 2);
    assert.equal(main(['get', path.join(os.tmpdir(), 'skill-shell-none.json')], { stdout: sink, stderr: sink }), 0);
  });
});
