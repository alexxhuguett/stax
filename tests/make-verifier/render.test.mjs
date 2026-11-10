// make-verifier: rendering the verify skill from the templates, validating the
// answers, the draft mark and the re-run diff.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintSkill } from '../../scripts/lib/skill-lint.mjs';
import { parseFrontmatter } from '../../scripts/lib/frontmatter.mjs';
import {
  renderSkill,
  validateSpec,
  stripDraft,
  isDraft,
  diffDirs,
  lineDiff,
  normalizeTarget,
  DRAFT_BEGIN,
  DRAFT_END,
} from '../../skills/make-verifier/scripts/render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures');
const renderScript = path.resolve(here, '../../skills/make-verifier/scripts/render.mjs');
const loadSpec = (name) => JSON.parse(fs.readFileSync(path.join(fixtures, name, 'spec.json'), 'utf8'));
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `stax-mv-${prefix}-`));
const render = (...args) => spawnSync(process.execPath, [renderScript, ...args], { encoding: 'utf8' });

// API and library projects are rendered from the CLI fixture with the fields they need.
function variant(type) {
  const spec = loadSpec('cli-tool');
  if (type === 'api') {
    return {
      ...spec,
      project: 'example-api',
      type: 'api',
      smoke: null,
      ports: { base: 45000, per_slot: 1 },
      launch: { command: 'node api.mjs', ready_url: 'http://127.0.0.1:{port}/health', timeout_s: 30 },
      env: { PORT: '{port}' },
      credentials: [{ name: 'TEST_API_TOKEN', source: 'env' }],
      drive: { tool: 'curl', entry: 'http://127.0.0.1:{port}/api', notes: [] },
    };
  }
  return { ...spec, project: 'example-lib', type: 'library', smoke: 'node -e "import(\'./index.mjs\')"', drive: { tool: 'node', entry: 'example-lib', notes: [] } };
}

const projects = [
  ['web-app', () => loadSpec('web-app')],
  ['cli-tool', () => loadSpec('cli-tool')],
  ['api (variant)', () => variant('api')],
  ['library (variant)', () => variant('library')],
];

describe('rendered verify skill', () => {
  for (const [label, spec] of projects) {
    test(`${label}: passes the skill lint with no errors or warnings`, () => {
      const root = tmp('lint');
      const files = renderSkill(spec(), '.claude/skills/verify/');
      fs.mkdirSync(path.join(root, 'skills', 'verify'), { recursive: true });
      for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(root, 'skills', 'verify', f), c);
      assert.deepEqual(lintSkill(root, 'verify'), []);
    });

    test(`${label}: has every part, the draft mark and the contract links`, () => {
      const skill = renderSkill(spec(), '.claude/skills/verify/')['SKILL.md'];
      for (const h of ['## Helpers', '## Doctor', '## Launch', '## Formal and behaviour checks', '## Drive', '## Evidence', '## Cleanup', '## Test credentials']) {
        assert.ok(skill.includes(`\n${h}\n`), `missing section ${h}`);
      }
      const { data } = parseFrontmatter(skill);
      assert.equal(data.name, 'verify');
      assert.equal(data['disable-model-invocation'], true);
      assert.match(data.description, /Use when/);
      assert.ok(isDraft(skill), 'starts marked draft');
      assert.match(skill, /run-folder\.md/);
      assert.match(skill, /evidence\.md/);
      assert.match(skill, /evidence\/<ticket>\/<full commit SHA>\//);
      assert.match(skill, /environment failure, a bug in this skill, not a\s+ticket failure/);
      assert.match(skill, /node \.claude\/skills\/verify\/helpers\.mjs cleanup/);
      assert.doesNotMatch(skill, /\{\{|\}\}/, 'no template placeholder left');
    });
  }

  test('each project type gets its own drive part', () => {
    assert.match(renderSkill(loadSpec('web-app'))['SKILL.md'], /Drive the app in a browser/);
    assert.match(renderSkill(variant('api'))['SKILL.md'], /Call the API the way a client would/);
    assert.match(renderSkill(loadSpec('cli-tool'))['SKILL.md'], /Run the command line tool/);
    assert.match(renderSkill(variant('library'))['SKILL.md'], /Use the library the way a consumer would/);
  });

  test('a server project launches; a CLI project has no long-running app', () => {
    const web = renderSkill(loadSpec('web-app'))['SKILL.md'];
    assert.match(web, /helpers\.mjs launch`\. It starts `node server\.mjs`/);
    const cli = renderSkill(loadSpec('cli-tool'))['SKILL.md'];
    assert.match(cli, /has no long-running app/);
    assert.match(cli, /smoke command `node cli\.mjs --help`/);
  });

  test('the target folder sets the skill name and the helper paths', () => {
    const files = renderSkill(loadSpec('cli-tool'), 'tools/check-app/');
    assert.equal(parseFrontmatter(files['SKILL.md']).data.name, 'check-app');
    assert.match(files['SKILL.md'], /node tools\/check-app\/helpers\.mjs doctor/);
  });

  test('helpers.mjs is copied as-is and verify.json is the validated answers', () => {
    const files = renderSkill(loadSpec('web-app'));
    const tpl = fs.readFileSync(path.resolve(here, '../../skills/make-verifier/templates/helpers.mjs'), 'utf8');
    assert.equal(files['helpers.mjs'], tpl);
    assert.deepEqual(JSON.parse(files['verify.json']), loadSpec('web-app'));
  });

  test('a description with a quote stays valid YAML', () => {
    const spec = { ...loadSpec('cli-tool'), project: "o'brien-tool" };
    assert.throws(() => renderSkill(spec), /project/);
    const ok = renderSkill({ ...loadSpec('cli-tool'), project: 'example.tool_2' })['SKILL.md'];
    assert.equal(parseFrontmatter(ok).data.name, 'verify');
  });
});

describe('the make-verifier skill itself', () => {
  const skillDir = path.resolve(here, '../../skills/make-verifier');
  const text = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');

  test('passes the skill lint and only runs when the owner asks', () => {
    assert.deepEqual(lintSkill(path.resolve(here, '../..'), 'make-verifier'), []);
    assert.equal(parseFrontmatter(text).data['disable-model-invocation'], true);
  });

  test('its steps diff and ask before writing, and say how the draft mark goes', () => {
    assert.match(text, /RENDER diff --staged/);
    assert.match(text, /Ask before writing/);
    assert.match(text, /wait for a\s+clear yes/);
    assert.match(text, /RENDER doctor --skill/);
    assert.match(text, /Only the doctor removes the draft note/);
  });

  test('the example in answers.md is valid answers', () => {
    const answers = fs.readFileSync(path.join(skillDir, 'answers.md'), 'utf8');
    const json = /```json\n([\s\S]*?)```/.exec(answers)[1];
    assert.doesNotThrow(() => renderSkill(JSON.parse(json)));
  });

  test('answers.md documents every field the renderer requires', () => {
    const answers = fs.readFileSync(path.join(skillDir, 'answers.md'), 'utf8');
    for (const key of Object.keys(loadSpec('web-app'))) assert.match(answers, new RegExp(`\\| \`${key}\` \\|`), key);
  });
});

describe('answers are validated', () => {
  const bad = [
    ['unknown key', (s) => ({ ...s, extra: 1 }), /unknown key "extra"/],
    ['missing key', (s) => { const { smoke, ...rest } = s; return rest; }, /missing key "smoke"/],
    ['bad type', (s) => ({ ...s, type: 'desktop' }), /type: must be one of/],
    ['web without launch', (s) => ({ ...s, launch: null }), /launch: a web project needs/],
    ['web without ports', (s) => ({ ...s, ports: null }), /ports: a web project needs ports/],
    ['database shared across worktrees', (s) => ({ ...s, database: { ...s.database, name: 'example_shop_test' } }), /must contain \{slot\}/],
    ['undefined port token', (s) => ({ ...s, env: { ...s.env, OTHER: '{port3}' } }), /env\.OTHER: uses \{port3\}/],
    ['db token without a database', (s) => ({ ...s, database: null, env: { PORT: '{port}', DB_NAME: '{db}' } }), /uses \{db\}/],
    ['multi-line value', (s) => ({ ...s, summary: 'two\nlines' }), /summary: must be one line/],
    ['path outside the repo', (s) => ({ ...s, files: ['../secrets.txt'] }), /files\[0\]: must be a path inside the repo/],
    ['timeout out of range', (s) => ({ ...s, launch: { ...s.launch, timeout_s: 0 } }), /launch\.timeout_s/],
  ];
  for (const [label, change, re] of bad) {
    test(`rejects: ${label}`, () => assert.throws(() => validateSpec(change(loadSpec('web-app'))), re));
  }

  test('a CLI project needs a smoke command', () => {
    assert.throws(() => validateSpec({ ...loadSpec('cli-tool'), smoke: null }), /smoke: a cli project needs a smoke command/);
  });

  test('the fixtures are valid as they are', () => {
    assert.doesNotThrow(() => validateSpec(loadSpec('web-app')));
    assert.doesNotThrow(() => validateSpec(loadSpec('cli-tool')));
  });
});

describe('secrets are never written (W12)', () => {
  const web = () => loadSpec('web-app');
  const secrets = [
    ['a credential value', (s) => ({ ...s, credentials: [{ name: 'TEST_USER_PASSWORD', source: '.env.test', value: 'hunter2' }] }), /never write a credential's value/],
    ['a password in a database URL', (s) => ({ ...s, env: { ...s.env, DATABASE_URL: 'postgres://app:hunter2@localhost:5432/{db}' } }), /credential inside a URL/],
    ['a secret-named env entry', (s) => ({ ...s, env: { ...s.env, API_TOKEN: 'abc' } }), /env\.API_TOKEN: looks like a secret/],
    ['a GitHub token in a command', (s) => ({ ...s, setup: ['curl -H x ghp_abcdefghijklmnopqrstuvwxyz0123456789'] }), /token prefix/],
    ['a literal secret assignment', (s) => ({ ...s, setup: ['API_KEY=abc123 npm test'] }), /secret assigned a literal value/],
    ['a bearer token', (s) => ({ ...s, drive: { ...s.drive, notes: ['send Authorization: Bearer abcdefghijkl123'] } }), /Authorization header|bearer token/],
    ['a private key', (s) => ({ ...s, drive: { ...s.drive, notes: ['-----BEGIN RSA PRIVATE KEY-----'] } }), /private key/],
  ];
  for (const [label, change, re] of secrets) {
    test(`rejects ${label}`, () => assert.throws(() => renderSkill(change(web())), re));
  }

  test('references by name are fine', () => {
    const s = { ...web(), setup: ['API_KEY=$TEST_API_KEY npm test'], drive: { ...web().drive, notes: ['send Authorization: Bearer $TEST_API_TOKEN'] } };
    const skill = renderSkill(s)['SKILL.md'];
    assert.match(skill, /`TEST_USER_PASSWORD`: from \.env\.test/);
  });
});

describe('draft mark', () => {
  test('stripDraft removes exactly the block and its blank line', () => {
    const skill = renderSkill(loadSpec('cli-tool'))['SKILL.md'];
    const clean = stripDraft(skill);
    assert.ok(!isDraft(clean));
    assert.ok(!clean.includes(DRAFT_END));
    assert.ok(!clean.includes('Draft: this skill has never run'));
    assert.match(clean, /# Verify example-greet\n\nHow to launch/);
    assert.equal(stripDraft(clean), clean, 'stripping twice changes nothing');
  });

  test('a broken draft block fails loudly', () => {
    assert.throws(() => stripDraft(`a\n${DRAFT_BEGIN}\nb\n`), /draft block is broken/);
  });
});

describe('re-run: diff before writing (P6)', () => {
  function stage(spec) {
    const dir = path.join(tmp('stage'), 'verify');
    const r = render('render', '--spec', writeSpec(spec), '--target', '.claude/skills/verify/', '--out', dir);
    assert.equal(r.status, 0, r.stderr);
    return dir;
  }
  function writeSpec(spec) {
    const f = path.join(tmp('spec'), 'verify.json');
    fs.writeFileSync(f, JSON.stringify(spec));
    return f;
  }

  test('nothing installed yet: every file is new', () => {
    const r = render('diff', '--staged', stage(loadSpec('cli-tool')), '--installed', path.join(tmp('none'), 'verify'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /new {7}SKILL\.md/);
    assert.match(r.stdout, /^ {4}\+ # Verify example-greet$/m, 'a new SKILL.md is shown in full');
    assert.match(r.stdout, /^ {4}\+ {3}"project": "example-greet",$/m, 'a new verify.json is shown in full');
    assert.doesNotMatch(r.stdout, /\+ #!\/usr\/bin\/env node/, 'the fixed helpers script is not dumped');
    assert.match(r.stdout, /installed SKILL\.md: none/);
    assert.match(r.stdout, /diff: 3 file\(s\) would change/);
  });

  test('the diff says whether the installed skill is still draft', () => {
    const installed = stage(loadSpec('cli-tool'));
    assert.match(render('diff', '--staged', stage(loadSpec('cli-tool')), '--installed', installed).stdout, /installed SKILL\.md: draft/);
  });

  test('same answers: no changes, even when the installed copy is no longer draft', () => {
    const installed = stage(loadSpec('cli-tool'));
    const skillFile = path.join(installed, 'SKILL.md');
    fs.writeFileSync(skillFile, stripDraft(fs.readFileSync(skillFile, 'utf8')));
    const r = render('diff', '--staged', stage(loadSpec('cli-tool')), '--installed', installed);
    assert.match(r.stdout, /unchanged SKILL\.md/);
    assert.match(r.stdout, /installed SKILL\.md: not draft/);
    assert.match(r.stdout, /diff: no changes/);
  });

  test('changed answers: the changed lines are shown, and extra files are kept', () => {
    const installed = stage(loadSpec('cli-tool'));
    fs.writeFileSync(path.join(installed, 'notes.md'), 'hand-written\n');
    const changed = { ...loadSpec('cli-tool'), smoke: 'node cli.mjs --name smoke' };
    const r = render('diff', '--staged', stage(changed), '--installed', installed);
    assert.match(r.stdout, /changed {3}SKILL\.md/);
    assert.match(r.stdout, /- .*node cli\.mjs --help/);
    assert.match(r.stdout, /\+ .*node cli\.mjs --name smoke/);
    assert.match(r.stdout, /kept {6}notes\.md/);
    assert.match(r.stdout, /diff: 2 file\(s\) would change/);
  });

  test('render refuses a non-empty staging folder', () => {
    const out = tmp('busy');
    fs.writeFileSync(path.join(out, 'old.md'), 'x');
    const r = render('render', '--spec', path.join(fixtures, 'cli-tool', 'spec.json'), '--target', '.claude/skills/verify', '--out', out);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /is not empty/);
  });

  test('render fails loudly on bad answers, naming the field', () => {
    const r = render('render', '--spec', writeSpec({ ...loadSpec('web-app'), launch: null }), '--target', '.claude/skills/verify', '--out', path.join(tmp('o'), 'v'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /^make-verifier: launch: a web project needs/);
  });

  test('lineDiff marks removed and added lines', () => {
    assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc'), ['  a', '- b', '+ x', '  c']);
  });

  test('targets must be folders inside the repo with a valid skill name', () => {
    assert.equal(normalizeTarget('.claude/skills/verify/'), '.claude/skills/verify');
    assert.throws(() => normalizeTarget('/abs/verify'), /inside the repo/);
    assert.throws(() => normalizeTarget('../verify'), /inside the repo/);
    assert.throws(() => normalizeTarget('.claude/skills/Verify_App'), /lowercase/);
  });

  test('diffDirs is usable as a module too', () => {
    const a = stage(loadSpec('cli-tool'));
    assert.equal(diffDirs(a, a).changed, 0);
  });
});
