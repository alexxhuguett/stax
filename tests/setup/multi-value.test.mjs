// scripts/setup.mjs on a core.hooksPath given several times in the local config (only
// possible with `git config --add`; git uses the last value). Every value ours: setup
// replaces them with the one install path. Any foreign value: setup refuses, names it, and
// changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withWorld, git, gitRun, FAIL_TESTS } from './helpers.mjs';

const KEY = 'core.hooksPath';
const values = (dir) => {
  const r = gitRun(dir, 'config', '--local', '--get-all', KEY);
  return r.status === 0 ? r.stdout.replace(/\n$/, '').split('\n') : [];
};
const addAll = (w, list) => {
  for (const v of list) git(w.repo, 'config', '--local', '--add', KEY, v);
};
const configText = (w) => fs.readFileSync(path.join(w.repo, '.git', 'config'), 'utf8');

/** Asserts setup leaves exactly one value, the install path, and failing pushes are refused. */
function assertRepaired(w, before) {
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`replaced the ${before.length} values of core.hooksPath`), r.stdout);
  for (const v of before) assert.ok(r.stdout.includes(JSON.stringify(v)), `names ${v}\n${r.stdout}`);
  assert.deepEqual(values(w.repo), [w.installDir]);
  const c = w.setup(['--check']);
  assert.equal(c.status, 0, c.stdout);
  const again = w.setup();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already installed: .*nothing changed/);

  w.setCheck(w.repo, FAIL_TESTS);
  const push = w.push(w.repo, 'HEAD:refs/heads/dev');
  assert.notEqual(push.status, 0);
  assert.match(push.stderr, /at step tests\./);
  assert.equal(w.remoteHas('dev'), false);
}

test('multi-value, all ours (old clone path, then old relative path): --check fails, setup repairs', withWorld((w) => {
  const list = [path.join(w.base, 'old', '.git', 'stax-hooks'), 'scripts/git-hooks'];
  addAll(w, list);
  assert.equal(w.setup(['--check']).status, 1);
  assertRepaired(w, list);
}));

test('multi-value, all ours, last one pointing nowhere (pushes unchecked until repaired)', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  const list = [w.installDir, path.join(w.base, 'gone', '.git', 'stax-hooks') + '/'];
  git(w.repo, 'config', '--local', '--add', KEY, list[1]);
  assert.deepEqual(values(w.repo), list);
  assert.equal(w.setup(['--check']).status, 1);
  assertRepaired(w, list);
}));

test('multi-value, all ours, the install path given twice: collapsed to one value', withWorld((w) => {
  assert.equal(w.setup().status, 0);
  git(w.repo, 'config', '--local', '--add', KEY, w.installDir);
  const list = [w.installDir, w.installDir];
  assert.deepEqual(values(w.repo), list);
  // Git uses the last value, which is the install path, so this counts as installed.
  assert.equal(w.setup(['--check']).status, 0);
  assertRepaired(w, list);
}));

for (const [name, list] of [
  ['a foreign value first', ['/some/where', '<ours>']],
  ['a foreign value last', ['<ours>', '.other-hooks']],
  ['a near-miss name', ['<ours>', '/x/stax-hooks-x']],
  ['an empty value', ['<ours>', '']],
  ['two foreign values', ['/a/hooks', '/b/hooks']],
]) {
  test(`multi-value with ${name}: setup refuses, names it, and changes nothing`, withWorld((w) => {
    const real = list.map((v) => (v === '<ours>' ? w.installDir : v));
    addAll(w, real);
    assert.deepEqual(values(w.repo), real);
    const config = configText(w);
    const r = w.setup();
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`core\\.hooksPath is set ${real.length} times in this repository`));
    for (const v of real.filter((x) => x !== w.installDir)) {
      assert.ok(r.stderr.includes(`${JSON.stringify(v)}`), `names ${JSON.stringify(v)}\n${r.stderr}`);
    }
    assert.match(r.stderr, /not a stax-hooks install; setup will not replace/);
    assert.match(r.stderr, /git config --local --unset-all core\.hooksPath/);
    assert.doesNotMatch(r.stderr, /Command failed/);
    assert.equal(r.stdout, '');
    assert.equal(configText(w), config, 'config unchanged');
    assert.equal(fs.existsSync(w.installDir), false, 'nothing installed');
    assert.equal(w.setup(['--check']).status, 1);
  }));
}
