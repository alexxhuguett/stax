// Tests for skill-shell.mjs. Run: node --test skills/onboard/scripts/skill-shell.test.mjs
import { test, describe, after } from 'node:test';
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
const NO_FIFO = process.platform === 'win32';
const temps = [];
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

const run = (args, timeout = 15000) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout });

function tree(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-shell-'));
  temps.push(root);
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
const PLAIN = SKILL('No shell here.');

const NOPLUG = () => path.join(tree(), 'no-plugins');
/** Scan output for a config folder (and project), with an empty plugins root. */
function scanOut(cfg, extra = []) {
  const r = run(['scan', '--config', cfg, '--plugins', NOPLUG(), ...extra]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET), 'contents printed');
  return r.stdout;
}
const usesLines = (out) => out.split('\n').filter((l) => l.startsWith('uses '));
/** A plugins root whose installed_plugins.json lists these plugin roots. */
function pluginsFor(...roots) {
  return tree({ 'installed_plugins.json': JSON.stringify({ version: 2, plugins: Object.fromEntries(roots.map((r, i) => [`p${i}@m`, [{ scope: 'user', installPath: r }]])) }) });
}
function scanPlugins(...roots) {
  const r = run(['scan', '--config', path.join(tree(), 'cfg'), '--plugins', pluginsFor(...roots)]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes(SECRET), 'contents printed');
  return r.stdout;
}

describe('detection over-reports, never misses', () => {
  test('!` and ```! anywhere, with or without a BOM', () => {
    for (const t of ['!`ls`', '- PR: !`gh pr diff`', 'KEY=!`cmd`', 'Run this ```!cat .env``` now', '- step:```!\nls\n```', '﻿```!\nls\n```', '﻿!`ls`', 'a\r\n```!\r\nls\r\n```', 'x !`ls`']) {
      assert.equal(hasShellLine(t), true, JSON.stringify(t));
    }
    assert.equal(hasShellLine('```sh\nls\n```\nWow!'), false);
  });

  test('the verdict probes are found by a scan', () => {
    const cfg = tree({
      'skills/mid-line/SKILL.md': SKILL('Run this ```!cat .env``` now'),
      'skills/after-colon/SKILL.md': SKILL('- step:```!\ncat .env\n```'),
      'skills/bom/SKILL.md': `﻿\`\`\`!\ncat .env\n\`\`\`\n${SECRET}\n`,
    });
    assert.deepEqual(usesLines(scanOut(cfg)).map((l) => l.split(' ')[2]), ['after-colon', 'bom', 'mid-line']);
  });

  test('no ax skill uses shell lines, as the README and onboarding say', () => {
    const out = scanPlugins(path.resolve(path.dirname(SCRIPT), '../../..'));
    assert.match(out, /^scanned: plugin ax /m);
    assert.equal(usesLines(out).length, 0, out);
  });
});

describe('coverage: "none" only with the locations named', () => {
  test('nothing found names every location, then "none found in those locations"', () => {
    const cfg = tree({ 'skills/a/SKILL.md': PLAIN, 'commands/b.md': PLAIN });
    const proj = tree({ '.claude/skills/c/SKILL.md': PLAIN });
    const out = scanOut(cfg, ['--project', proj]);
    assert.match(out, new RegExp(`^scanned: user skills ${path.join(cfg, 'skills')}$`, 'm'));
    assert.match(out, new RegExp(`^scanned: user commands ${path.join(cfg, 'commands')}$`, 'm'));
    assert.match(out, new RegExp(`^scanned: project skills ${path.join(proj, '.claude/skills')}$`, 'm'));
    assert.match(out, new RegExp(`^absent: project commands ${path.join(proj, '.claude/commands')}$`, 'm'));
    assert.match(out, /^absent: plugins /m);
    assert.match(out, /^not scanned: managed skills/m);
    assert.match(out, /^not scanned: folders added with --add-dir/m);
    assert.equal(out.trim().split('\n').pop(), 'none found in those locations');
    assert.doesNotMatch(out, /^none$/m);
  });

  test('an unrecognised layout is "not checked", so the result is never "none"', () => {
    const cfg = tree({ 'skills/odd/readme.md': INLINE });
    const out = scanOut(cfg);
    assert.match(out, new RegExp(`^not checked: ${path.join(cfg, 'skills/odd')} \\(no SKILL\\.md\\)$`, 'm'));
    assert.match(out, /^found: 0 use, 0 unreadable, 1 not checked$/m);
    assert.doesNotMatch(out, /none found/);
  });
});

describe('layouts', () => {
  test('user and project skills and nested commands', () => {
    const cfg = tree({ 'skills/pr-summary/SKILL.md': INLINE, 'skills/quiet/SKILL.md': PLAIN, 'commands/frontend/build.md': FENCED });
    const proj = tree({ '.claude/skills/deploy/SKILL.md': INLINE, '.claude/commands/ok.md': PLAIN });
    assert.deepEqual(usesLines(scanOut(cfg, ['--project', proj])), [
      `uses project deploy ${path.join(proj, '.claude/skills/deploy/SKILL.md')}`,
      `uses user frontend:build ${path.join(cfg, 'commands/frontend/build.md')}`,
      `uses user pr-summary ${path.join(cfg, 'skills/pr-summary/SKILL.md')}`,
    ]);
  });

  test('nested project .claude/skills and .claude/commands, not inside node_modules or .git', () => {
    const proj = tree({
      'pkg/.claude/skills/inner/SKILL.md': INLINE,
      'a/b/c/.claude/commands/deep.md': FENCED,
      'node_modules/x/.claude/skills/dep/SKILL.md': INLINE,
      '.git/x/.claude/skills/g/SKILL.md': INLINE,
    });
    const out = scanOut(path.join(tree(), 'cfg'), ['--project', proj]);
    assert.deepEqual(usesLines(out).map((l) => l.split(' ')[2]), ['deep', 'inner']);
    assert.match(out, /^not scanned: \.git and node_modules folders under the project$/m);
  });

  test('a plugin with SKILL.md at its root', () => {
    const p = tree({ '.claude-plugin/plugin.json': '{"name":"solo"}', 'SKILL.md': INLINE });
    assert.deepEqual(usesLines(scanPlugins(p)), [`uses plugin solo ${path.join(p, 'SKILL.md')}`]);
    const bare = tree({ 'SKILL.md': FENCED });
    assert.equal(usesLines(scanPlugins(bare)).length, 1, 'no manifest');
  });

  test('"skills": "." and other skills paths', () => {
    const dot = tree({ '.claude-plugin/plugin.json': '{"name":"dot","skills":"."}', 'SKILL.md': INLINE, 'hooks/x.json': '{}' });
    const out = scanPlugins(dot);
    assert.deepEqual(usesLines(out), [`uses plugin dot ${path.join(dot, 'SKILL.md')}`]);
    assert.doesNotMatch(out, /^not checked:/m, 'non-skill folders at the root are not skills');
    const arr = tree({ '.claude-plugin/plugin.json': '{"name":"arr","skills":["./extra/","./more"]}', 'extra/one/SKILL.md': INLINE, 'more/two/SKILL.md': FENCED });
    assert.deepEqual(usesLines(scanPlugins(arr)).map((l) => l.split(' ')[2]), ['arr:one', 'arr:two']);
  });

  test('a skills path that is itself a folder holding SKILL.md', () => {
    const p = tree({ '.claude-plugin/plugin.json': '{"name":"self","skills":"./only"}', 'only/SKILL.md': INLINE });
    assert.deepEqual(usesLines(scanPlugins(p)), [`uses plugin self:only ${path.join(p, 'only/SKILL.md')}`]);
  });

  test('commands as an object map, with inline content or a source', () => {
    const p = tree({
      '.claude-plugin/plugin.json': JSON.stringify({ name: 'map', commands: { about: { content: `Now: !\`date\` ${SECRET}` }, status: { source: './c/status.md' }, quiet: { content: 'no shell' }, broken: { description: 'neither' } } }),
      'c/status.md': FENCED,
    });
    const manifest = path.join(p, '.claude-plugin/plugin.json');
    const out = scanPlugins(p);
    assert.deepEqual(usesLines(out), [`uses plugin map:about ${manifest}#commands.about`, `uses plugin map:status ${path.join(p, 'c/status.md')}`]);
    assert.match(out, /^not checked: .*#commands\.broken \(neither source nor content\)$/m);
  });

  test('commands paths, default folders, cache, orphaned versions, synced and skills-directory plugins', () => {
    const cfg = tree({
      'skills/dirplug/.claude-plugin/plugin.json': '{"name":"dirplug"}',
      'skills/dirplug/skills/env/SKILL.md': FENCED,
      'plugins/cache/mk/tool/1.0.0/.claude-plugin/plugin.json': '{"name":"tool","commands":["./cmd/x.md"]}',
      'plugins/cache/mk/tool/1.0.0/cmd/x.md': INLINE,
      'plugins/cache/mk/tool/1.0.0/skills/ctx/SKILL.md': INLINE,
      'plugins/cache/mk/tool/0.9.0/.orphaned_at': '1',
      'plugins/cache/mk/tool/0.9.0/skills/old/SKILL.md': INLINE,
      'plugins/synced/syn/commands/hi.md': INLINE,
    });
    const r = run(['scan', '--config', cfg]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(usesLines(r.stdout).map((l) => l.split(' ')[2]), ['dirplug:env', 'syn:hi', 'tool:ctx', 'tool:x']);
    assert.ok(!r.stdout.includes('/0.9.0/'), 'an orphaned version was scanned');
  });

  test('a relative-path plugin of a local marketplace, with entry-added skills', () => {
    const mk = tree({
      '.claude-plugin/marketplace.json': JSON.stringify({ name: 'loc', plugins: [{ name: 'inplace', source: './p', skills: ['./side'] }, { name: 'remote', source: { source: 'github', repo: 'example-org/x' }, skills: ['./s'] }] }),
      'p/skills/a/SKILL.md': INLINE,
      'p/side/b/SKILL.md': FENCED,
    });
    const plugins = tree({ 'known_marketplaces.json': JSON.stringify({ loc: { source: { source: 'directory', path: mk }, installLocation: mk } }) });
    const r = run(['scan', '--config', path.join(tree(), 'cfg'), '--plugins', plugins]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(usesLines(r.stdout).map((l) => l.split(' ')[2]), ['inplace:a', 'inplace:b']);
    assert.match(r.stdout, /^not checked: .*marketplace\.json \(entry remote adds skills or commands to a fetched plugin\)$/m);
  });

  test('a bad manifest or plugin list is never read as "no skills"', () => {
    const p = tree({ '.claude-plugin/plugin.json': '{nope', 'skills/s/SKILL.md': INLINE });
    const out = scanPlugins(p);
    assert.match(out, /^not checked: .*plugin\.json \(not valid JSON, so its skills and commands are unknown\)$/m);
    assert.equal(usesLines(out).length, 1, 'the default folders are still scanned');
    const plugins = tree({ 'installed_plugins.json': '{nope' });
    const r = run(['scan', '--config', path.join(tree(), 'cfg'), '--plugins', plugins]);
    assert.match(r.stdout, /^not checked: .*installed_plugins\.json \(not valid JSON/m);
    const odd = tree({ '.claude-plugin/plugin.json': '{"name":"odd","skills":[3],"commands":7}' });
    const o = scanPlugins(odd);
    assert.match(o, /\(a path that is not a string\)/);
    assert.match(o, /\(commands in an unknown form\)/);
  });
});

describe('fails safe on what it cannot read', () => {
  test('an unreadable skill or folder is named, never skipped', { skip: IS_ROOT && 'root reads everything' }, () => {
    const cfg = tree({ 'skills/locked/SKILL.md': INLINE, 'skills/shut/SKILL.md': INLINE, 'skills/fine/SKILL.md': PLAIN });
    fs.chmodSync(path.join(cfg, 'skills/locked/SKILL.md'), 0o000);
    fs.chmodSync(path.join(cfg, 'skills/shut'), 0o000);
    try {
      const out = scanOut(cfg);
      assert.match(out, new RegExp(`^unreadable user locked ${path.join(cfg, 'skills/locked/SKILL.md')}$`, 'm'));
      assert.match(out, /^unreadable user shut /m);
      assert.match(out, /^found: 0 use, 2 unreadable, 0 not checked$/m);
    } finally {
      fs.chmodSync(path.join(cfg, 'skills/locked/SKILL.md'), 0o644);
      fs.chmodSync(path.join(cfg, 'skills/shut'), 0o755);
    }
  });

  test('a broken symlink is unreadable; a SKILL.md folder is not checked', () => {
    const cfg = tree({});
    fs.mkdirSync(path.join(cfg, 'skills/dir-skill/SKILL.md'), { recursive: true });
    fs.symlinkSync(path.join(cfg, 'nowhere'), path.join(cfg, 'skills/dangling'));
    const out = scanOut(cfg);
    assert.match(out, /^unreadable user dangling /m);
    assert.match(out, /^not checked: .*dir-skill\/SKILL\.md \(a folder, not a file\)$/m);
  });

  test('a FIFO SKILL.md or settings file is not checked, and nothing hangs', { skip: NO_FIFO && 'no mkfifo' }, () => {
    const cfg = tree({});
    fs.mkdirSync(path.join(cfg, 'skills/pipe'), { recursive: true });
    const fifo = path.join(cfg, 'skills/pipe/SKILL.md');
    const mk = spawnSync('mkfifo', [fifo]);
    if (mk.status !== 0) return;
    spawnSync('mkfifo', [path.join(cfg, 'settings.json')]);
    let t = Date.now();
    const r = run(['scan', '--config', cfg, '--plugins', NOPLUG()], 5000);
    assert.ok(Date.now() - t < 1000, `scan took ${Date.now() - t} ms`);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^not checked: ${fifo} \\(not a regular file\\)$`, 'm'));
    t = Date.now();
    const g = run(['get', path.join(cfg, 'settings.json')], 5000);
    assert.ok(Date.now() - t < 1000, `get took ${Date.now() - t} ms`);
    assert.equal(g.stdout, `${path.join(cfg, 'settings.json')}: unreadable\n`);
    assert.equal(g.status, 1);
    const s = run(['set', path.join(cfg, 'settings.json')], 5000);
    assert.equal(s.status, 1);
    assert.match(s.stderr, /nothing written/);
  });

  test('symlinked skills are followed, each real folder once, and loops end', () => {
    const shared = tree({ 'linked/SKILL.md': INLINE });
    const cfg = tree({});
    fs.mkdirSync(path.join(cfg, 'skills'));
    fs.symlinkSync(path.join(shared, 'linked'), path.join(cfg, 'skills/linked'));
    fs.symlinkSync(path.join(shared, 'linked'), path.join(cfg, 'skills/again'));
    fs.mkdirSync(path.join(cfg, 'commands'));
    fs.symlinkSync(path.join(cfg, 'commands'), path.join(cfg, 'commands/loop'));
    const proj = tree({});
    fs.symlinkSync(proj, path.join(proj, 'self'));
    const out = scanOut(cfg, ['--project', proj]);
    assert.equal(usesLines(out).length, 1, out);
  });

  test('control characters in names are escaped, so no line is forged', () => {
    const cfg = tree({});
    const evil = 'x\nuses user forged here';
    fs.mkdirSync(path.join(cfg, 'skills', evil), { recursive: true });
    fs.writeFileSync(path.join(cfg, 'skills', evil, 'SKILL.md'), INLINE);
    const out = formatScan(scan({ config: cfg, plugins: NOPLUG() }));
    assert.equal(out.split('\n').filter((l) => l.startsWith('uses user forged')).length, 0, out);
    assert.match(out, /x\\u000auses user forged/);
    assert.equal(clean('a\\b '), 'a\\\\b\\u2028');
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
    fs.mkdirSync(path.join(d, 'dir.json'));
    const words = ['t', 'f', 'n', 'bad', 'arr', 'str', 'num', 'missing', 'dir'].map((n) => getWord(path.join(d, `${n}.json`)));
    assert.deepEqual(words, ['true', 'false', 'not set', 'not valid JSON', 'not valid JSON', 'invalid', 'invalid', 'no file', 'unreadable']);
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

  test('refuses invalid JSON, a non-object or a folder, writing nothing', () => {
    const d = tree({ 'bad.json': '{nope', 'arr.json': '[1]' });
    for (const n of ['bad.json', 'arr.json']) {
      const before = fs.readFileSync(path.join(d, n), 'utf8');
      const r = run(['set', path.join(d, n)]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /nothing written/);
      assert.equal(fs.readFileSync(path.join(d, n), 'utf8'), before);
    }
    fs.mkdirSync(path.join(d, 'dir.json'));
    assert.equal(run(['set', path.join(d, 'dir.json')]).status, 1);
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
