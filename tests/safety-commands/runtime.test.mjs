// End-to-end: the hooks as Claude Code runs them (a process reading the payload on
// stdin), against a real temporary git repository and settings files. Checks the exit
// codes and output format, the crash path, and that each hook runs well under a second.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle as alwaysStop } from '../../hooks/safety-commands/always-stop.mjs';
import { handle as repoLimits } from '../../hooks/safety-commands/repo-limits.mjs';
import { defaultDeps } from '../../hooks/safety-commands/lib/protocol.mjs';
import { PROJECT_YML, DOMAIN_YML } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOKS = {
  'always-stop': path.resolve(here, '../../hooks/safety-commands/always-stop.mjs'),
  'repo-limits': path.resolve(here, '../../hooks/safety-commands/repo-limits.mjs'),
};
const BRANCH = 't/T14-runtime';
const LIMIT_MS = 1000; // "well under a second": the whole process, node start-up included

let root;
let repo;
let configDir;

function git(...args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stax-safety-')));
  repo = path.join(root, 'app');
  configDir = path.join(root, 'claude-config');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', BRANCH);
  git('remote', 'add', 'origin', 'git@github.com:example-org/app.git');
  fs.mkdirSync(path.join(repo, '.stax'));
  fs.writeFileSync(path.join(repo, '.stax', 'config.yml'), PROJECT_YML);
  fs.mkdirSync(path.join(configDir, 'stax'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'stax', 'domain.yml'), DOMAIN_YML);
});

after(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function run(hook, stdin) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
  const start = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [HOOKS[hook]], { input: stdin, encoding: 'utf8', env });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms };
}

const payload = (command) => JSON.stringify({
  session_id: 'test', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo, tool_use_id: 'toolu_test',
});

describe('hooks as processes', () => {
  test('always-stop: an always-stop action prints an "ask" decision and exits 0', () => {
    const r = run('always-stop', payload('git push origin main'));
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /production branch "main"/);
  });

  test('always-stop: an allowed action exits 0 with no output (no decision)', () => {
    const r = run('always-stop', payload(`git push -u origin ${BRANCH}`));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
  });

  test('repo-limits: an out-of-list repo exits 2 with the reason on stderr', () => {
    const r = run('repo-limits', payload('git clone https://github.com/outside-org/tool'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /outside-org\/tool.*outside this domain's allowed orgs and repos/);
    assert.equal(r.stdout, '');
  });

  test('repo-limits: an allowed push exits 0 with no output', () => {
    const r = run('repo-limits', payload(`git push -u origin ${BRANCH}`));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
  });

  for (const hook of Object.keys(HOOKS)) {
    test(`${hook}: stdin that is not JSON blocks (crash fails closed)`, () => {
      const r = run(hook, 'this is not json');
      assert.equal(r.status, 2);
      assert.match(r.stderr, new RegExp(`${hook} hook failed, so the action is blocked \\(fail closed\\)`));
    });

    test(`${hook}: empty stdin blocks`, () => {
      const r = run(hook, '');
      assert.equal(r.status, 2);
      assert.match(r.stderr, /fail closed/);
    });

    test(`${hook}: a typical payload runs well under a second`, () => {
      const r = run(hook, payload(`git fetch origin && git rebase origin/dev && git push --force-with-lease origin ${BRANCH}`));
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.ms < LIMIT_MS, `${hook} took ${r.ms.toFixed(0)} ms; the limit is ${LIMIT_MS} ms`);
    });
  }

  test('handle() itself, with real git, takes a small fraction of a second', () => {
    const deps = { ...defaultDeps(), env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } };
    const p = JSON.parse(payload(`git add -A && git commit -m "x" && git push -u origin ${BRANCH} && gh pr view 1`));
    for (const [name, handle] of [['always-stop', alwaysStop], ['repo-limits', repoLimits]]) {
      const start = process.hrtime.bigint();
      const r = handle(p, deps);
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      assert.equal(r.decision, 'allow', `${name}: ${r.reason}`);
      assert.ok(ms < 300, `${name} handle() took ${ms.toFixed(0)} ms; the limit is 300 ms`);
    }
  });
});
