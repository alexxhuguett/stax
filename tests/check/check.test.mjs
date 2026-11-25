import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../scripts/check.mjs');
const fixtures = path.join(here, 'fixtures');

function check(root, ...args) {
  const r = spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8' });
  const problems = r.stdout.split('\n').filter((l) => /^\S+:\d+: (error|warning): /.test(l));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, problems };
}

function tempRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-check-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return root;
}

// Each case: fixture folder, expected exit code, and the exact problem lines.
const cases = [
  ['good', 0, []],
  ['missing-frontmatter', 1, [/^skills\/no-frontmatter\/SKILL\.md:1: error: .*missing frontmatter/]],
  ['name-mismatch', 1, [/^skills\/alpha\/SKILL\.md:2: error: name "beta" does not match its folder "alpha"$/]],
  ['bad-name', 1, [/^skills\/Bad_Name\/SKILL\.md:2: error: name "Bad_Name" .*lowercase letters, digits and hyphens/]],
  ['missing-use-when', 1, [/^skills\/no-trigger\/SKILL\.md:3: error: description has no "Use when" clause/]],
  ['long-description', 1, [/^skills\/long-description\/SKILL\.md:3: error: description is \d+ characters; the limit is 1024$/]],
  ['warn-150', 0, [/^skills\/long-body\/SKILL\.md:151: warning: SKILL\.md is 200 lines; aim for about 150/]],
  ['over-500', 1, [/^skills\/too-long\/SKILL\.md:501: error: SKILL\.md is 520 lines; the limit is 500/]],
  ['broken-link', 1, [/^skills\/broken-link\/SKILL\.md:9: error: link target "missing\.md" does not exist$/]],
  ['bad-yaml', 1, [/^skills\/bad-yaml\/SKILL\.md:3: error: .*block scalars/]],
  ['missing-skill-file', 1, [/^skills\/empty-folder\/SKILL\.md:1: error: missing SKILL\.md in a skill folder$/]],
  ['no-question-tool', 1, [/^skills\/asks\/SKILL\.md:1: error: skill asks the owner questions \("\(Recommended\)" in questions\.md\) but SKILL\.md has no AskUserQuestion line marked <!-- cc -->$/]],
];

describe('skill lint fixtures', () => {
  for (const [name, status, expected] of cases) {
    test(`${name}: exit ${status}, ${expected.length} problem(s)`, () => {
      const r = check(path.join(fixtures, name));
      assert.equal(r.status, status, `exit code\n${r.stdout}${r.stderr}`);
      assert.equal(r.problems.length, expected.length, `problem lines:\n${r.problems.join('\n')}`);
      expected.forEach((re, i) => assert.match(r.problems[i], re));
    });
  }

  test('the summary counts errors and warnings', () => {
    assert.match(check(path.join(fixtures, 'over-500')).stdout, /1 error\(s\), 0 warning\(s\)/);
    assert.match(check(path.join(fixtures, 'warn-150')).stdout, /0 error\(s\), 1 warning\(s\)/);
    assert.match(check(path.join(fixtures, 'good')).stdout, /1 skill\(s\) linted, 0 error\(s\), 0 warning\(s\)/);
  });
});

describe('repos without skills', () => {
  test('passes with no skills folder', () => {
    const r = check(tempRoot({ 'README.md': '# x\n' }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /0 skill\(s\) linted/);
  });

  test('passes with an empty skills folder (only .gitkeep)', () => {
    const r = check(tempRoot({ 'skills/.gitkeep': '' }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });
});

describe('frontmatter keys named like Object.prototype members', () => {
  const desc = 'description: Shows odd keys. Use when testing the lint.';
  test('a valid skill with __proto__, constructor and prototype keys passes', () => {
    const root = tempRoot({
      'skills/odd-keys/SKILL.md': `---\nname: odd-keys\n${desc}\n__proto__:\n  name: other\nconstructor: x\nprototype:\n  - a\n---\n# Odd\n`,
    });
    const r = check(root, '--lint-only');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.problems.length, 0);
  });

  test('a name hidden under __proto__ does not count as the name', () => {
    const root = tempRoot({
      'skills/odd-keys/SKILL.md': `---\n__proto__:\n  name: odd-keys\n${desc}\n---\n# Odd\n`,
    });
    const r = check(root, '--lint-only');
    assert.equal(r.status, 1);
    assert.deepEqual(r.problems, ['skills/odd-keys/SKILL.md:1: error: frontmatter has no "name"']);
  });

  test('a duplicate __proto__ key is reported with its line', () => {
    const root = tempRoot({
      'skills/odd-keys/SKILL.md': `---\nname: odd-keys\n${desc}\n__proto__: 1\n__proto__: 2\n---\n`,
    });
    const r = check(root, '--lint-only');
    assert.equal(r.status, 1);
    assert.deepEqual(r.problems, ['skills/odd-keys/SKILL.md:5: error: duplicate key "__proto__"']);
  });
});

describe('descriptions outside the plain-scalar grammar', () => {
  test('an unquoted description with a comma is an error asking for quotes', () => {
    const root = tempRoot({
      'skills/commas/SKILL.md': '---\nname: commas\ndescription: Reads files, then reports. Use when asked.\n---\n# Commas\n',
    });
    const r = check(root, '--lint-only');
    assert.equal(r.status, 1);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /^skills\/commas\/SKILL\.md:3: error: .*quote it$/);
  });
});

// Decision 2026-11-25: a skill that asks the owner names the question tool on a cc line.
describe('skills that ask the owner name the question tool', () => {
  const head = '---\nname: asks\ndescription: Asks one question. Use when testing.\n---\n# Asks\n';
  const lint = (body, extra = {}) => check(tempRoot({ 'skills/asks/SKILL.md': head + body, ...extra }), '--lint-only');

  test('a marked line passes', () => {
    const r = lint('Ask with the `AskUserQuestion` tool, `Yes (Recommended)` first. <!-- cc -->\n');
    assert.equal(r.status, 0, r.stdout);
    assert.equal(r.problems.length, 0);
  });

  test('a line inside a cc block passes', () => {
    const r = lint('<!-- cc:begin -->\nAsk with AskUserQuestion.\n<!-- cc:end -->\n', { 'skills/asks/ref/q.md': '`Go (Recommended)`\n' });
    assert.equal(r.status, 0, r.stdout);
  });

  test('an unmarked mention fails, naming the file with the recommendation', () => {
    const r = lint('Ask with AskUserQuestion.\n', { 'skills/asks/ref/q.md': '`Go (Recommended)`\n' });
    assert.equal(r.status, 1);
    assert.deepEqual(r.problems, ['skills/asks/SKILL.md:1: error: skill asks the owner questions ("(Recommended)" in ref/q.md) but SKILL.md has no AskUserQuestion line marked <!-- cc -->']);
  });

  test('a skill that recommends nothing needs no mention', () => {
    assert.equal(lint('Reports only.\n').status, 0);
  });
});

describe('running tests', () => {
  const pass = "import { test } from 'node:test';\ntest('ok', () => {});\n";
  const fail = "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('bad', () => assert.fail('boom'));\n";

  test('runs every tests/**/*.test.mjs and passes when they pass', () => {
    const root = tempRoot({ 'tests/a/one.test.mjs': pass, 'tests/b/c/two.test.mjs': pass, 'tests/helper.mjs': 'throw new Error("not a test")' });
    const r = check(root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /tests: 2 file\(s\), passed/);
  });

  test('fails when a test fails', () => {
    const root = tempRoot({ 'tests/a/one.test.mjs': pass, 'tests/a/bad.test.mjs': fail });
    const r = check(root);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /tests: 2 file\(s\), FAILED/);
  });

  test('--lint-only skips tests and --tests-only skips the lint', () => {
    const root = tempRoot({ 'tests/bad.test.mjs': fail, 'skills/x/SKILL.md': '# no frontmatter\n' });
    const lint = check(root, '--lint-only');
    assert.equal(lint.status, 1);
    assert.equal(lint.problems.length, 1);
    assert.doesNotMatch(lint.stdout, /tests:/);
    const tests = check(root, '--tests-only');
    assert.equal(tests.status, 1);
    assert.equal(tests.problems.length, 0);
    assert.doesNotMatch(tests.stdout, /linted/);
  });

  test('an unknown option fails loudly', () => {
    const r = check(fixtures, '--nope');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /unknown option "--nope"/);
  });
});
