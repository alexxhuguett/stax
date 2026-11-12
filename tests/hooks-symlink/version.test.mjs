// Minimum Claude Code version (T40 fix round 1). A plugin can't declare one and
// SessionStart can't block (hooks reference), so session start puts a warning first in
// Claude's context when the running version is known and below 2.1.314 (onFailure needs
// 2.1.295, Monitor coverage 2.1.314). The version is read from AI_AGENT; when it is
// missing or in another form, nothing is said.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runningVersion, versionWarning } from '../../hooks/session/session-start.mjs';
import { MIN_CLAUDE_CODE } from '../../hooks/session/constants.mjs';
import { HOOKS_JSON, handlers, makeWorld, runRegistered } from './world.mjs';

const w = makeWorld();
after(() => w.cleanup());
const h = handlers(JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8'))).find((x) => x.event === 'SessionStart');
const start = (cwd = w.repo) => ({ session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd, hook_event_name: 'SessionStart', source: 'startup' });
const run = (agent, cwd) => {
  const env = w.env(w.link);
  delete env.AI_AGENT;
  if (agent !== undefined) env.AI_AGENT = agent;
  return runRegistered(h, w.link, start(cwd), env);
};

test('the minimum is 2.1.314', () => {
  assert.deepEqual(MIN_CLAUDE_CODE, [2, 1, 314]);
});

test('runningVersion reads only the claude-code_X-Y-Z form', () => {
  assert.deepEqual(runningVersion({ AI_AGENT: 'claude-code_2-1-322_agent' }), [2, 1, 322]);
  assert.deepEqual(runningVersion({ AI_AGENT: 'claude-code_3-0-1' }), [3, 0, 1]);
  for (const v of [undefined, '', 'claude-code', 'claude-code_2-1_agent', 'other_2-1-322', 'claude-code_2-1-322x', ' claude-code_2-1-322']) {
    assert.equal(runningVersion(v === undefined ? {} : { AI_AGENT: v }), null, String(v));
  }
});

test('versionWarning: below the minimum warns; at or above, or unknown, says nothing', () => {
  for (const v of ['claude-code_2-1-313_agent', 'claude-code_2-1-295_agent', 'claude-code_2-0-999_agent', 'claude-code_1-9-999_agent']) {
    assert.match(versionWarning({ AI_AGENT: v }), /^WARNING, tell the owner first: Claude Code \d+\.\d+\.\d+ is older than 2\.1\.314/, v);
  }
  for (const v of ['claude-code_2-1-314_agent', 'claude-code_2-1-322_agent', 'claude-code_2-2-0_agent', 'claude-code_3-0-0_agent', 'nonsense']) {
    assert.equal(versionWarning({ AI_AGENT: v }), null, v);
  }
  assert.equal(versionWarning({}), null);
});

test('the registered session-start hook puts the warning first, exits 0, and is silent about a new version', () => {
  const old = run('claude-code_2-1-300_agent');
  assert.equal(old.code, 0);
  const lines = old.stdout.trim().split('\n');
  assert.match(lines[0], /^WARNING, tell the owner first: Claude Code 2\.1\.300 is older than 2\.1\.314/);
  assert.ok(lines.length > 1, 'the usual context follows');
  assert.ok(lines[0].length <= 200);

  const now = run('claude-code_2-1-322_agent');
  const none = run(undefined);
  assert.equal(now.code, 0);
  assert.doesNotMatch(now.stdout, /WARNING/);
  assert.equal(now.stdout, none.stdout, 'a new enough version changes nothing');
  assert.deepEqual(old.stdout.trim().split('\n').slice(1), now.stdout.trim().split('\n'));
});

test('the warning is printed even where there is no project context', () => {
  const outside = fs.mkdtempSync(path.join(w.base, 'not-a-repo-'));
  assert.equal(run('claude-code_2-1-322_agent', outside).stdout, '');
  const r = run('claude-code_2-1-200_agent', outside);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^WARNING, tell the owner first: Claude Code 2\.1\.200/);
});
