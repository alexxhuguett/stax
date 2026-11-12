// A safety hook that crashes before its own code runs still blocks (P4, T40 scope 4).
// In a scratch copy of the plugin, a module each hook imports is broken (deleted, a
// syntax error, a throw at load); the registered command must then never exit 0, which
// Claude Code would read as "allow". With "onFailure": "block" (asserted in
// registration.test.mjs) any other exit blocks on PreToolUse. On Stop and SubagentStop,
// where onFailure has no effect, stop-entry.mjs itself must exit 2 with the Stop decision
// JSON. Session hooks are convenience hooks and fail open.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOOKS_JSON, ROOT, handlers, makeWorld, runRegistered } from './world.mjs';

const w = makeWorld();
after(() => w.cleanup());
const all = handlers(JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8')));
const handler = (file, event = 'PreToolUse') => all.find((h) => h.event === event && h.command.includes(`/${file}"`));

let n = 0;
/** A fresh scratch copy of the plugin (hooks, scripts, skills, manifest) reached through a symlink. */
function copyPlugin() {
  const dir = path.join(w.base, `copy-${n++}`);
  for (const sub of ['hooks', 'scripts', 'skills', '.claude-plugin']) fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true });
  const link = `${dir}-link`;
  fs.symlinkSync(dir, link, 'dir');
  return { dir, link };
}

const BREAKS = {
  deleted: (p) => fs.rmSync(p),
  'syntax error': (p) => fs.writeFileSync(p, 'export const = ;\n'),
  'throws at load': (p) => fs.writeFileSync(p, "throw new Error('broken on purpose');\n"),
};

const payload = (tool_name, tool_input, extra = {}) => ({
  session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd: w.repo, hook_event_name: 'PreToolUse', tool_name, tool_input, ...extra,
});
const harmless = payload('Bash', { command: 'git status' });
const stopPayload = (event) => ({
  session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd: w.repo, hook_event_name: event,
  stop_hook_active: false, last_assistant_message: 'Done.', agent_id: 'a1', agent_type: 'ax:worker',
});

// [hook file, a module it loads, a payload it would otherwise allow]
const SAFETY = [
  ['always-stop.mjs', 'hooks/safety-commands/lib/analyze.mjs', harmless],
  ['repo-limits.mjs', 'hooks/safety-commands/lib/protocol.mjs', harmless],
  ['never-read.mjs', 'hooks/safety-content/credential-print.mjs', payload('Read', { file_path: path.join(w.repo, 'src', 'a.js') })],
  ['no-ai-attribution.mjs', 'hooks/safety-content/constants.mjs', harmless],
  ['scrub-writes.mjs', 'scripts/scrub.mjs', payload('Write', { file_path: path.join(w.repo, 'src', 'b.js'), content: 'x\n' })],
  ['scrub-notebook.mjs', 'hooks/scrub/handler.mjs', payload('NotebookEdit', { notebook_path: path.join(w.repo, 'n.ipynb'), cell_id: 'c1', new_source: 'x = 1\n' })],
  ['skill-shell.mjs', 'hooks/safety-content/never-read.mjs', payload('Skill', { skill: 'ax:help' })],
  ['verifier-cant-edit.mjs', 'hooks/agents/context.mjs', payload('Write', { file_path: path.join(w.repo, 'src', 'a.js'), content: 'x\n' })],
];

for (const [file, mod, input] of SAFETY) {
  test(`${file}: allows the payload when whole, never exits 0 when ${mod} is broken`, () => {
    const h = handler(file);
    assert.equal(h.onFailure, 'block');
    const whole = copyPlugin();
    assert.equal(runRegistered(h, whole.link, input, w.env(whole.link)).code, 0, 'the unbroken copy allows');
    for (const [how, brk] of Object.entries(BREAKS)) {
      const c = copyPlugin();
      brk(path.join(c.dir, mod));
      const r = runRegistered(h, c.link, input, w.env(c.link));
      assert.notEqual(r.code, 0, `${how}: ${JSON.stringify(r)}`);
      assert.doesNotMatch(r.stdout, /"permissionDecision"\s*:\s*"allow"/, how);
    }
  });
}

test('a registered safety script that is missing never exits 0', () => {
  for (const [file] of SAFETY) {
    const h = handler(file);
    const c = copyPlugin();
    const rel = h.command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/)[1];
    fs.rmSync(path.join(c.dir, rel));
    const r = runRegistered(h, c.link, harmless, w.env(c.link));
    assert.notEqual(r.code, 0, `${file}: ${JSON.stringify(r)}`);
  }
});

for (const event of ['SubagentStop', 'Stop']) {
  test(`stop-entry.mjs on ${event}: a broken module keeps the worker working (exit 2 and the Stop JSON)`, () => {
    const h = handler('stop-entry.mjs', event);
    for (const mod of ['hooks/agents/no-finish-without-evidence.mjs', 'hooks/agents/contracts.mjs', 'hooks/agents/run.mjs', 'scripts/lib/frontmatter.mjs']) {
      for (const [how, brk] of Object.entries(BREAKS)) {
        const c = copyPlugin();
        brk(path.join(c.dir, mod));
        const r = runRegistered(h, c.link, stopPayload(event), w.env(c.link));
        assert.equal(r.code, 2, `${mod} ${how}: ${JSON.stringify(r)}`);
        const out = JSON.parse(r.stdout.trim());
        assert.equal(out.decision, 'block', `${mod} ${how}`);
        assert.match(out.reason, /fail closed/);
        // Claude Code reads this wording on stop events as a non-blocking error.
        assert.doesNotMatch(r.stderr, /no such file or directory/i, `${mod} ${how}`);
      }
    }
  });
}

test('session hooks fail open: a broken module exits 0 with nothing on stdout', () => {
  for (const [arg, event, mod] of [['session-start', 'SessionStart', 'hooks/session/session-start.mjs'], ['heartbeat', 'PostToolUse', 'hooks/session/heartbeat.mjs']]) {
    const h = all.find((x) => x.event === event && x.command.endsWith(` ${arg}`));
    for (const [how, brk] of Object.entries(BREAKS)) {
      const c = copyPlugin();
      brk(path.join(c.dir, mod));
      const r = runRegistered(h, c.link, { ...harmless, hook_event_name: event, agent_type: 'ax:worker' }, w.env(c.link));
      assert.equal(r.code, 0, `${arg} ${how}: ${JSON.stringify(r)}`);
      assert.equal(r.stdout, '', `${arg} ${how}`);
      assert.match(r.stderr, /fail open/, `${arg} ${how}`);
    }
  }
});
