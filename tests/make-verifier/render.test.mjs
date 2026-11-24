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
  renderEvidenceFormat,
  contractSection,
  DRAFT_BEGIN,
  DRAFT_END,
  STAMP_RE,
  EVIDENCE_SECTIONS,
} from '../../skills/make-verifier/scripts/render.mjs';
import { relativeLinks } from '../../scripts/lib/skill-lint.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const contractsDir = path.join(repoRoot, 'docs/contracts');
const pluginVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude-plugin/plugin.json'), 'utf8')).version;

// A copy of the contracts and plugin.json that a test can change.
function contractsCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-mv-contracts-'));
  fs.cpSync(contractsDir, path.join(dir, 'contracts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name: 'ax', version: '9.9.9-test' }));
  return { contractsDir: path.join(dir, 'contracts'), pluginJson: path.join(dir, 'plugin.json') };
}

describe('evidence-format.md: the contracts carried into the project', () => {
  const text = renderSkill(loadSpecFor('web-app'))['evidence-format.md'];
  const evidence = fs.readFileSync(path.join(contractsDir, 'evidence.md'), 'utf8');
  const runFolder = fs.readFileSync(path.join(contractsDir, 'run-folder.md'), 'utf8');

  test('is rendered and stamped with the stax version from plugin.json', () => {
    assert.equal(STAMP_RE.exec(text)?.[1], pluginVersion);
    assert.match(text, new RegExp(`stax version ${pluginVersion.replace(/\./g, '\\.')}\\.`));
  });

  test('carries each needed contract section verbatim, as the contracts are now', () => {
    for (const [file, heading] of EVIDENCE_SECTIONS) {
      const body = contractSection(fs.readFileSync(path.join(contractsDir, file), 'utf8'), heading);
      assert.ok(text.includes(`## ${heading} (from ${file})\n\n${body}\n`), `${file} "${heading}"`);
    }
  });

  test('has every verdict.md frontmatter key, section and rule the contract defines', () => {
    // Read from the contract itself, so a contract change the file missed fails here.
    const table = contractSection(evidence, 'verdict.md');
    const keys = [...table.matchAll(/^\| `([a-z_]+)`(?:, `([a-z_]+)`)*/gm)].flatMap((m) => m[0].match(/`[a-z_]+`/g));
    assert.ok(keys.length >= 15, `found ${keys.length} keys in the contract`);
    for (const k of keys) assert.ok(text.includes(k), `verdict key ${k}`);
    for (const s of ['## Header', '## Done when', '## Formal checks', '## Tampering check', '## Not verified', '## For the owner']) {
      assert.ok(evidence.includes(s) && text.includes(s), s);
    }
    assert.ok(text.includes('<claude config dir>/stax/runs/<project>/'), 'run folder rule');
    assert.ok(runFolder.includes('<claude config dir>/stax/runs/<project>/'));
    assert.match(text, /full 40-character/);
    assert.match(text, /Never secrets or personal data/);
  });

  test('has no relative links that would break in the project', () => {
    assert.deepEqual(relativeLinks(text.split('\n')), []);
  });

  test('follows a contract change, and the re-run diff shows it', () => {
    const c = contractsCopy();
    const file = path.join(c.contractsDir, 'evidence.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('| `round` |', '| `reviewer_note` | free text |\n| `round` |'));
    const changed = renderSkill(loadSpecFor('cli-tool'), '.claude/skills/verify', c);
    assert.match(changed['evidence-format.md'], /`reviewer_note`/);
    assert.match(changed['evidence-format.md'], /<!-- stax-version: 9\.9\.9-test -->/);

    const before = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stax-mv-a-')), 'verify');
    const after = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stax-mv-b-')), 'verify');
    for (const [dir, files] of [[before, renderSkill(loadSpecFor('cli-tool'))], [after, changed]]) {
      fs.mkdirSync(dir);
      for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
    }
    const { report } = diffDirs(after, before);
    assert.ok(report.includes('changed   evidence-format.md'), report.join('\n'));
    assert.ok(report.some((l) => /\+ .*reviewer_note/.test(l)));
    assert.ok(report.includes('unchanged SKILL.md'));
  });

  test('a contract section that moved fails the render loudly', () => {
    const c = contractsCopy();
    const file = path.join(c.contractsDir, 'evidence.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('## verdict.md', '## The verdict file'));
    assert.throws(() => renderEvidenceFormat(c), /evidence\.md has no "## verdict\.md" section/);
  });

  test('headings inside code fences are not sections', () => {
    assert.equal(contractSection('## A\none\n```\n## B\n```\ntwo\n## C\nthree', 'A'), 'one\n```\n## B\n```\ntwo');
  });
});

function loadSpecFor(name) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'tests/make-verifier/fixtures', name, 'spec.json'), 'utf8'));
}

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
      credentials: [{ name: 'TEST_API_TOKEN', source: '.env.test' }],
      files: ['.env.test'],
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
      // Owner decision 2026-11-11: the generated verify skill is model-invocable.
      assert.ok(!Object.hasOwn(data, 'disable-model-invocation'), 'the verify skill is model-invocable');
      assert.match(data.description, /^Verifies a ticket or change in \S+ against its "done when" items/);
      assert.match(data.description, /Use when verifying a ticket, branch or change in \S+ against its "done when" items\.$/);
      assert.ok(isDraft(skill), 'starts marked draft');
      assert.match(skill, /\[evidence-format\.md\]\(evidence-format\.md\)/, 'links the evidence format');
      assert.match(skill, /evidence\/<ticket>\/<full commit SHA>\//);
      assert.match(skill, /environment failure, a bug in this skill, not a\s+ticket failure/);
      assert.match(skill, /node \.claude\/skills\/verify\/helpers\.mjs cleanup/);
      assert.doesNotMatch(skill, /\{\{|\}\}/, 'no template placeholder left');
    });
  }

  test('the description names only the slot parts the project has', () => {
    const desc = (s) => parseFrontmatter(renderSkill(s)['SKILL.md']).data.description;
    assert.match(desc(loadSpec('web-app')), /starts the app with this worktree's own ports and test database,/);
    assert.match(desc(variant('api')), /starts the app with this worktree's own ports,/);
    assert.match(desc(loadSpec('cli-tool')), /runs it with this worktree's own environment,/);
  });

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

  // W5: never the project's default port or database.
  const ownSlot = [
    ['a ready URL on a fixed port', (s) => ({ ...s, launch: { ...s.launch, ready_url: 'http://127.0.0.1:3000/health' } }), /launch\.ready_url: must use \{port\}/],
    ['an app that never gets the slot port', (s) => ({ ...s, env: { DB_NAME: '{db}' } }), /launch: the app must get this slot's port/],
    ['driving a fixed port', (s) => ({ ...s, drive: { ...s.drive, entry: 'http://localhost:3000/' } }), /drive\.entry: must use \{port\}/],
    ['a database command on the default database', (s) => ({ ...s, env: { PORT: '{port}' }, database: { ...s.database, drop: 'node db.mjs drop example_shop' } }), /database\.drop: must use \{db\}/],
    ['an app that never gets the slot database', (s) => ({ ...s, env: { PORT: '{port}' } }), /env: the app must get this slot's database/],
  ];
  for (const [label, change, re] of ownSlot) {
    test(`rejects ${label}`, () => assert.throws(() => validateSpec(change(loadSpec('web-app'))), re));
  }

  test('accepts the slot values passed through env or named in the command', () => {
    const s = loadSpec('web-app');
    assert.doesNotThrow(() => validateSpec({ ...s, env: { DB_NAME: '{db}' }, launch: { ...s.launch, command: 'PORT={port} node server.mjs' } }));
    assert.doesNotThrow(() => validateSpec({ ...s, env: { APP_PORT: '{port}', DB_NAME: '{db}' }, launch: { ...s.launch, command: 'node server.mjs --port $APP_PORT' } }));
    assert.doesNotThrow(() => validateSpec({ ...s, env: { PORT: '{port}' }, launch: { ...s.launch, command: 'node server.mjs --db {db}' }, database: { ...s.database, create: 'node db.mjs create {db}', migrate: 'node db.mjs migrate {db}' } }));
  });

  test('the rendered web skill names no fixed port anywhere', () => {
    const files = renderSkill(loadSpec('web-app'));
    for (const f of ['SKILL.md', 'verify.json']) {
      assert.doesNotMatch(files[f], /(?:localhost|127\.0\.0\.1):\d/, `${f} has a fixed port`);
      assert.match(files[f], /127\.0\.0\.1:\{port\}/);
    }
  });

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
    assert.match(r.stdout, /new {7}evidence-format\.md\n {4}\+ # Evidence format/, 'a new evidence-format.md is shown in full');
    assert.doesNotMatch(r.stdout, /\+ #!\/usr\/bin\/env node/, 'the fixed helpers script is not dumped');
    assert.match(r.stdout, /installed SKILL\.md: none/);
    assert.match(r.stdout, /new {7}sides\.md\n {4}\+ # Backend, frontend and the rules list/, 'a new sides.md is shown in full');
    assert.match(r.stdout, /diff: 5 file\(s\) would change/);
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

describe('sides.md and the rules list (backend and frontend verifiers)', () => {
  const sides = (spec) => renderSkill(spec)['sides.md'];
  const full = () => ({
    ...loadSpec('web-app'),
    rules: 'docs/rules.md',
    backend: { paths: ['src/server/'], repeat: 'npx vitest run {targets}', runs: 5 },
    frontend: { paths: ['src/app/'], languages: ['en', 'pt-BR'], design: 'design/', demo: { command: 'npm run start -- --fake-model', ready_url: 'http://localhost:{port}/' } },
  });

  test('a verify.json from before the three keys still renders, and says they are not set up', () => {
    const text = sides(loadSpec('web-app'));
    for (const k of ['rules', 'backend', 'frontend']) assert.match(text, new RegExp(`verify\\.json has no \`${k}\``), k);
    assert.ok(!Object.hasOwn(JSON.parse(renderSkill(loadSpec('web-app'))['verify.json']), 'rules'));
  });

  test('the full answers render every part, and SKILL.md links sides.md', () => {
    const files = renderSkill(full());
    assert.match(files['SKILL.md'], /\[sides\.md\]\(sides\.md\)/);
    const text = files['sides.md'];
    assert.match(text, /`docs\/rules\.md` in the repo/);
    assert.match(text, /other people's agents included/);
    assert.match(text, /helpers\.mjs exec -- "npx vitest run \{targets\}"`, 5 times/);
    assert.match(text, /`en`, `pt-BR`/);
    assert.match(text, /take the runtime's `demo` lane first/);
    assert.match(text, /http:\/\/localhost:\{port\}\//);
    assert.doesNotMatch(text, /\{\{|\}\}/);
    assert.deepEqual(JSON.parse(files['verify.json']).frontend.languages, ['en', 'pt-BR']);
  });

  test('null means the project has no such side, or no rules list by the owner\'s choice', () => {
    const text = sides({ ...loadSpec('cli-tool'), rules: null, backend: null, frontend: null });
    assert.match(text, /no rules list \(the owner chose none\)/);
    assert.match(text, /This project has no backend side\./);
    assert.match(text, /This project has no frontend side\./);
  });

  test('bad side answers are refused with the field named', () => {
    const bad = [
      [{ rules: '/etc/rules.md' }, /rules: must be a path inside the repo/],
      [{ rules: 'docs/rules.txt' }, /rules: the rules list is a Markdown file/],
      [{ backend: { paths: [], repeat: 'npm test', runs: 5 } }, /backend\.repeat: must use \{targets\}/],
      [{ backend: { paths: [], repeat: null, runs: 1 } }, /backend\.runs/],
      [{ backend: { paths: ['../x'], repeat: null, runs: 3 } }, /backend\.paths\[0\]/],
      [{ backend: { paths: [], repeat: null } }, /backend: missing key "runs"/],
      [{ frontend: { paths: [], languages: [], design: null, demo: null } }, /frontend\.languages: name at least one/],
      [{ frontend: { paths: [], languages: ['English'], design: null, demo: null } }, /frontend\.languages\[0\]/],
      [{ frontend: { paths: [], languages: ['en'], design: null, demo: { command: 'npm start', ready_url: 'http://localhost:3000/' } } }, /frontend\.demo\.ready_url: must use \{port\}/],
      [{ frontend: { paths: [], languages: ['en'], design: null, demo: { command: 'npm start', ready_url: 'localhost:{port}' } } }, /frontend\.demo\.ready_url: must be an http/],
      [{ frontend: { paths: [], languages: ['en'], design: null, demo: { command: 'TOKEN=abc12345xyz npm start', ready_url: 'http://localhost:{port}/' } } }, /looks like it contains/],
    ];
    for (const [extra, re] of bad) assert.throws(() => renderSkill({ ...full(), ...extra }), re, JSON.stringify(extra));
    const noPortEnv = { ...loadSpec('cli-tool'), frontend: { paths: [], languages: ['en'], design: null, demo: { command: 'npm start', ready_url: 'http://localhost:{port}/' } } };
    assert.throws(() => renderSkill(noPortEnv), /\{port\}/);
  });

  test('rules writes the skeleton once and never replaces a rules list', () => {
    const repo = tmp('rules');
    const r = render('rules', '--to', 'docs/rules.md', '--repo', repo);
    assert.equal(r.status, 0, r.stderr);
    const text = fs.readFileSync(path.join(repo, 'docs/rules.md'), 'utf8');
    for (const h of ['## Data', '## Privacy', '## Statistics', '## Domain']) assert.ok(text.includes(h), h);
    assert.match(text, /other people's agents included/);
    fs.writeFileSync(path.join(repo, 'docs/rules.md'), 'owner edits\n');
    const again = render('rules', '--to', 'docs/rules.md', '--repo', repo);
    assert.equal(again.status, 2);
    assert.match(again.stderr, /already exists/);
    assert.equal(fs.readFileSync(path.join(repo, 'docs/rules.md'), 'utf8'), 'owner edits\n');
    for (const bad of ['../rules.md', '/tmp/rules.md', 'docs/rules.txt']) assert.equal(render('rules', '--to', bad, '--repo', repo).status, 2, bad);
  });
});
