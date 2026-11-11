// The pre-push hook drift warning in scripts/check.mjs, on a scratch clone (never the real
// repo). The warning must fire exactly when the clone is not installed by the definition in
// scripts/git-hooks/install-state.mjs (the same answer as `setup.mjs --check`), stay silent
// when CI is set, and never change the exit code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withWorld, git, ENV } from '../setup/helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_SCRIPTS = path.resolve(here, '../../scripts');
const fixtures = path.join(here, 'fixtures');
const KEY = 'core.hooksPath';
const BASE_ENV = { ...ENV };
delete BASE_ENV.CI;

/** Puts the real check.mjs and its library next to the scratch clone's setup.mjs. */
function installRealCheck(dir) {
  fs.copyFileSync(path.join(REAL_SCRIPTS, 'check.mjs'), path.join(dir, 'scripts', 'check.mjs'));
  fs.cpSync(path.join(REAL_SCRIPTS, 'lib'), path.join(dir, 'scripts', 'lib'), { recursive: true });
}

function runCheck(checkout, { env = {}, root = checkout } = {}) {
  const r = spawnSync(process.execPath, [path.join(checkout, 'scripts', 'check.mjs'), '--lint-only', '--root', root], {
    cwd: os.tmpdir(), encoding: 'utf8', env: { ...BASE_ENV, ...env },
  });
  const warnings = r.stderr.split('\n').filter((l) => l.startsWith('check: warning:'));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, warnings };
}

function setupCheck(w, checkout) {
  const r = spawnSync(process.execPath, [path.join(checkout, 'scripts', 'setup.mjs'), '--check'], { cwd: w.base, encoding: 'utf8', env: BASE_ENV });
  return r.status;
}

/** The warning is printed exactly when setup --check says "not installed". */
function assertMatchesInstalled(w, checkout, label) {
  const installed = setupCheck(w, checkout) === 0;
  const r = runCheck(checkout);
  assert.equal(r.status, 0, `${label}: exit code\n${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /check: OK/);
  if (installed) {
    assert.deepEqual(r.warnings, [], `${label}: installed, so silent\n${r.stderr}`);
    assert.equal(r.stderr, '', label);
  } else {
    assert.equal(r.warnings.length, 1, `${label}: one warning line\n${r.stderr}`);
    assert.match(r.warnings[0], /^check: warning: the pre-push hook is not installed in this clone, so pushes are not checked \(.+\)\. Run: node scripts\/setup\.mjs$/, label);
    // The warning never matches the "path:line: error|warning:" problem format.
    assert.doesNotMatch(r.warnings[0], /^\S+:\d+: (error|warning): /);
    // CI set: silent, same exit code.
    for (const ci of ['true', '1', '']) {
      const c = runCheck(checkout, { env: { CI: ci } });
      assert.equal(c.status, r.status, `${label}: CI=${JSON.stringify(ci)} exit code`);
      assert.deepEqual(c.warnings, [], `${label}: CI=${JSON.stringify(ci)} silent`);
      assert.equal(c.stdout, r.stdout, `${label}: CI=${JSON.stringify(ci)} same output`);
    }
  }
  return installed;
}

// Each drift case: a name, and a function that puts the world into that state and returns
// the checkout to run from. All must be "not installed".
const driftCases = [
  ['core.hooksPath unset', (w) => w.repo],
  ['old relative scripts/git-hooks', (w) => { git(w.repo, 'config', '--local', KEY, 'scripts/git-hooks'); return w.repo; }],
  ['foreign value', (w) => { git(w.repo, 'config', '--local', KEY, '.other-hooks'); return w.repo; }],
  ['relative stax-hooks', (w) => { git(w.repo, 'config', '--local', KEY, 'stax-hooks'); return w.repo; }],
  ['stax-hooks into another clone', (w) => { install(w); git(w.repo, 'config', '--local', KEY, path.join(w.base, 'other', '.git', 'stax-hooks')); return w.repo; }],
  ['trailing slash on the install path', (w) => { install(w); git(w.repo, 'config', '--local', KEY, w.installDir + '/'); return w.repo; }],
  ['moved clone', (w) => { install(w); const moved = path.join(w.base, 'moved'); fs.renameSync(w.repo, moved); return moved; }],
  ['install folder deleted', (w) => { install(w); fs.rmSync(w.installDir, { recursive: true }); return w.repo; }],
  ['pre-push missing', (w) => { install(w); fs.rmSync(path.join(w.installDir, 'pre-push')); return w.repo; }],
  ['pre-push not executable', (w) => { install(w); fs.chmodSync(path.join(w.installDir, 'pre-push'), 0o644); return w.repo; }],
  ['pre-push.mjs not executable', (w) => { install(w); fs.chmodSync(path.join(w.installDir, 'pre-push.mjs'), 0o644); return w.repo; }],
  ['pre-push replaced', (w) => { install(w); fs.writeFileSync(path.join(w.installDir, 'pre-push'), '#!/bin/sh\nexit 0\n'); return w.repo; }],
  ['stale pre-push.mjs', (w) => { install(w); fs.appendFileSync(path.join(w.installDir, 'pre-push.mjs'), '// old\n'); return w.repo; }],
  ['several values, the last pointing elsewhere', (w) => { install(w); git(w.repo, 'config', '--local', '--add', KEY, path.join(w.base, 'gone', 'stax-hooks')); return w.repo; }],
  ['several values, the last foreign', (w) => { install(w); git(w.repo, 'config', '--local', '--add', KEY, '/some/where'); return w.repo; }],
];

function install(w) {
  const r = w.setup();
  assert.equal(r.status, 0, r.stderr);
}

function worldWithCheck(fn) {
  return withWorld((w) => {
    installRealCheck(w.repo);
    fn(w);
  });
}

test('installed: check prints no warning', worldWithCheck((w) => {
  install(w);
  assert.equal(assertMatchesInstalled(w, w.repo, 'installed'), true);
}));

test('installed, run from a linked worktree: no warning', worldWithCheck((w) => {
  git(w.repo, 'add', '.');
  git(w.repo, 'commit', '-q', '-m', 'Add the real check');
  install(w);
  const wt = path.join(w.base, 'wt-ACME-12');
  git(w.repo, 'worktree', 'add', '-q', '-b', 't/ACME-12', wt);
  assert.equal(assertMatchesInstalled(w, wt, 'linked worktree'), true);
}));

test('installed with the install path given twice (git uses the last): no warning', worldWithCheck((w) => {
  install(w);
  git(w.repo, 'config', '--local', '--add', KEY, w.installDir);
  assert.equal(assertMatchesInstalled(w, w.repo, 'install path twice'), true);
}));

for (const [name, arrange] of driftCases) {
  test(`drift, ${name}: one warning naming the fix; silent in CI; exit code unchanged`, worldWithCheck((w) => {
    const checkout = arrange(w);
    assert.equal(assertMatchesInstalled(w, checkout, name), false, `${name} must be drift`);
  }));
}

test('after setup repairs a drift, the warning is gone', worldWithCheck((w) => {
  install(w);
  fs.chmodSync(path.join(w.installDir, 'pre-push'), 0o644);
  assert.equal(runCheck(w.repo).warnings.length, 1);
  install(w);
  assert.deepEqual(runCheck(w.repo).warnings, []);
}));

test('the warning never changes the exit code: a failing check still exits 1, a usage error 2', worldWithCheck((w) => {
  const failing = path.join(fixtures, 'over-500');
  const drifted = runCheck(w.repo, { root: failing });
  assert.equal(drifted.status, 1, drifted.stdout);
  assert.equal(drifted.warnings.length, 1);
  assert.match(drifted.stdout, /check: FAILED/);
  const ci = runCheck(w.repo, { root: failing, env: { CI: 'true' } });
  assert.equal(ci.status, 1);
  assert.deepEqual(ci.warnings, []);
  assert.equal(ci.stdout, drifted.stdout);

  install(w);
  const installed = runCheck(w.repo, { root: failing });
  assert.equal(installed.status, 1);
  assert.deepEqual(installed.warnings, []);

  const usage = spawnSync(process.execPath, [path.join(w.repo, 'scripts', 'check.mjs'), '--bogus'], { encoding: 'utf8', env: BASE_ENV });
  assert.equal(usage.status, 2);
}));

test('a state that cannot be read is itself a warning, and the exit code is unchanged', worldWithCheck((w) => {
  install(w);
  fs.rmSync(path.join(w.repo, 'scripts', 'git-hooks', 'pre-push.mjs'));
  const r = runCheck(w.repo);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.warnings.length, 1, r.stderr);
  assert.match(r.warnings[0], /^check: warning: could not tell whether the pre-push hook is installed \(.*pre-push\.mjs is missing.*\), so pushes may not be checked\. Run: node scripts\/setup\.mjs$/);
  assert.deepEqual(runCheck(w.repo, { env: { CI: 'true' } }).warnings, []);

  fs.rmSync(path.join(w.repo, 'scripts', 'git-hooks'), { recursive: true });
  const gone = runCheck(w.repo);
  assert.equal(gone.status, 0, gone.stderr);
  assert.equal(gone.warnings.length, 1, gone.stderr);
  assert.match(gone.warnings[0], /could not tell whether the pre-push hook is installed/);
}));

test('outside a git working tree (no clone to install into): no warning', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ax-check-nogit-')));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    installRealCheck(dir);
    fs.cpSync(path.join(REAL_SCRIPTS, 'git-hooks'), path.join(dir, 'scripts', 'git-hooks'), { recursive: true });
    const r = runCheck(dir, { env: { GIT_CEILING_DIRECTORIES: path.dirname(dir) } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.warnings, [], r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
