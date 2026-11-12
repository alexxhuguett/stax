// Every registered hook decides the same through a symlinked plugin root as through the
// real one (T50 verifier: before T40 the safety hooks printed nothing and exited 0 through
// a symlink, which Claude Code reads as "allow"). Each hook is run as Claude Code runs
// it: the registered shell-form command with ${CLAUDE_PLUGIN_ROOT} substituted, the
// payload on stdin. The scripts the hooks and skills call (evidence, budget, scrub) are
// checked the same way.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { HOOKS_JSON, ROOT, handlers, makeWorld, runRegistered } from './world.mjs';

const w = makeWorld();
after(() => w.cleanup());

const json = JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8'));
const all = handlers(json);
const find = (event, file, arg = '') => {
  const h = all.find((x) => x.event === event && x.command.includes(`/${file}"`) && x.command.endsWith(arg ? ` ${arg}` : '"'));
  assert.ok(h, `${file} on ${event} is registered`);
  return h;
};

const SECRET = `ghp_${'a1B2c3D4e5'.repeat(3)}abcdef`;
const pre = (tool_name, tool_input, extra = {}) => ({
  session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd: w.repo,
  hook_event_name: 'PreToolUse', tool_name, tool_input, ...extra,
});
const bash = (command, extra) => pre('Bash', { command }, extra);
const stop = (agent_type, event = 'SubagentStop') => ({
  session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd: w.repo, hook_event_name: event,
  stop_hook_active: false, last_assistant_message: 'Done.', agent_id: 'a1', agent_type,
});

const isAsk = (r) => r.code === 0 && /"permissionDecision"\s*:\s*"ask"/.test(r.stdout);
const isAllow = (r) => r.code === 0 && r.stdout === '';
const isBlock = (r) => r.code === 2 && r.stderr.trim() !== '';
const isRewrite = (r) => r.code === 0 && /"updatedInput"/.test(r.stdout) && !r.stdout.includes(SECRET);
const isStopBlock = (r) => r.code === 2 && /"decision"\s*:\s*"block"/.test(r.stdout);
const isPowerShellBlock = (r) => isBlock(r) && /don't parse PowerShell; use Bash/.test(r.stderr);
const ps = (command) => pre('PowerShell', { command });

// [event, file, arg, label, payload, expected decision]
const CASES = [
  ['PreToolUse', 'always-stop.mjs', '', 'push to main asks', bash('git push origin main'), isAsk],
  ['PreToolUse', 'always-stop.mjs', '', 'git status allows', bash('git status'), isAllow],
  ['PreToolUse', 'repo-limits.mjs', '', 'push outside the domain blocks', bash('git push https://github.com/outside-org/tool.git t/ACME-12-search-box'), isBlock],
  ['PreToolUse', 'repo-limits.mjs', '', 'push to the allowed origin allows', bash('git push origin t/ACME-12-search-box'), isAllow],
  ['PreToolUse', 'never-read.mjs', '', 'reading .env blocks', pre('Read', { file_path: path.join(w.repo, '.env') }), isBlock],
  ['PreToolUse', 'never-read.mjs', '', 'reading source allows', pre('Read', { file_path: path.join(w.repo, 'src', 'a.js') }), isAllow],
  ['PreToolUse', 'no-ai-attribution.mjs', '', 'an attribution trailer blocks', bash('git commit -m "Fix the box" -m "Co-Authored-By: Claude <noreply@anthropic.com>"'), isBlock],
  ['PreToolUse', 'no-ai-attribution.mjs', '', 'a plain commit allows', bash('git commit -m "Fix the box"'), isAllow],
  ['PreToolUse', 'scrub-writes.mjs', '', 'a secret written to the run folder is scrubbed', pre('Write', { file_path: path.join(w.run, 'notes.md'), content: `token ${SECRET}\n` }), isRewrite],
  ['PreToolUse', 'scrub-writes.mjs', '', 'a secret sent to the run folder by Bash blocks', bash(`echo ${SECRET} > ${path.join(w.run, 'log.txt')}`), isBlock],
  ['PreToolUse', 'scrub-writes.mjs', '', 'a write outside the run folder allows', pre('Write', { file_path: path.join(w.repo, 'src', 'b.js'), content: 'x\n' }), isAllow],
  // Fix round 1: PowerShell is blocked by every shell safety hook, never parsed.
  ['PreToolUse', 'always-stop.mjs', '', 'PowerShell blocks', ps('git push origin main'), isPowerShellBlock],
  ['PreToolUse', 'repo-limits.mjs', '', 'PowerShell blocks', ps('git status'), isPowerShellBlock],
  ['PreToolUse', 'never-read.mjs', '', 'PowerShell blocks', ps('Get-Content .env'), isPowerShellBlock],
  ['PreToolUse', 'no-ai-attribution.mjs', '', 'PowerShell blocks', ps('Get-Date'), isPowerShellBlock],
  ['PreToolUse', 'verifier-cant-edit.mjs', '', 'PowerShell by the verifier blocks', pre('PowerShell', { command: 'Get-Date' }, { agent_type: 'ax:verifier' }), isBlock],
  // Fix round 1: LSP is under never-read.
  ['PreToolUse', 'never-read.mjs', '', 'an LSP call on .env blocks', pre('LSP', { operation: 'hover', filePath: path.join(w.repo, '.env'), line: 1, character: 1 }), isBlock],
  ['PreToolUse', 'never-read.mjs', '', 'an LSP file URI on .env blocks', pre('LSP', { operation: 'hover', uri: `file://${path.join(w.repo, '.env')}`, line: 1, character: 1 }), isBlock],
  ['PreToolUse', 'never-read.mjs', '', 'an LSP call with no file blocks', pre('LSP', { operation: 'workspaceSymbol', query: 'x' }), isBlock],
  ['PreToolUse', 'never-read.mjs', '', 'an LSP call on source allows', pre('LSP', { operation: 'hover', filePath: path.join(w.repo, 'src', 'a.js'), line: 1, character: 1 }), isAllow],
  // Fix round 1: NotebookEdit into the run folder is scrubbed.
  ['PreToolUse', 'scrub-notebook.mjs', '', 'a secret in a notebook cell in the run folder is scrubbed', pre('NotebookEdit', { notebook_path: path.join(w.run, 'probe.ipynb'), cell_id: 'c1', new_source: `token = "${SECRET}"\n`, edit_mode: 'replace' }), isRewrite],
  ['PreToolUse', 'scrub-notebook.mjs', '', 'a notebook cell outside the run folder allows', pre('NotebookEdit', { notebook_path: path.join(w.repo, 'n.ipynb'), cell_id: 'c1', new_source: `token = "${SECRET}"\n` }), isAllow],
  ['PreToolUse', 'scrub-notebook.mjs', '', 'a notebook cell with no text blocks', pre('NotebookEdit', { notebook_path: path.join(w.run, 'probe.ipynb'), cell_id: 'c1' }), isBlock],
  // Round 2: injected skill commands are checked on use and on write.
  ['PreToolUse', 'skill-shell.mjs', '', 'a plugin skill with no injected command allows', pre('Skill', { skill: 'ax:help' }), isAllow],
  ['PreToolUse', 'skill-shell.mjs', '', 'an unknown skill blocks', pre('Skill', { skill: 'no-such-skill' }), isBlock],
  ['PreToolUse', 'skill-shell.mjs', '', 'writing a skill that injects a push to main blocks', pre('Write', { file_path: path.join(w.repo, '.claude', 'skills', 'p', 'SKILL.md'), content: '!`git push origin main`\n' }), isBlock],
  ['PreToolUse', 'verifier-cant-edit.mjs', '', 'a verifier edit to source blocks', pre('Write', { file_path: path.join(w.repo, 'src', 'a.js'), content: 'x\n' }, { agent_type: 'ax:verifier' }), isBlock],
  ['PreToolUse', 'verifier-cant-edit.mjs', '', 'the main session edits', pre('Write', { file_path: path.join(w.repo, 'src', 'a.js'), content: 'x\n' }), isAllow],
  ['SubagentStop', 'stop-entry.mjs', '', 'a worker with no hand-off note is kept working', stop('ax:worker'), isStopBlock],
  ['SubagentStop', 'stop-entry.mjs', '', 'another agent stops', stop('ax:researcher'), isAllow],
  ['Stop', 'stop-entry.mjs', '', 'a verifier session with no verdict is kept working', stop('ax:verifier', 'Stop'), isStopBlock],
  ['SessionStart', 'run.mjs', 'session-start', 'session start prints its context', { session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd: w.repo, hook_event_name: 'SessionStart', source: 'startup' }, (r) => r.code === 0 && r.stdout.trim() !== ''],
  ['PostToolUse', 'run.mjs', 'heartbeat', 'heartbeat is silent outside a worker', { ...bash('npm test'), hook_event_name: 'PostToolUse' }, (r) => r.code === 0 && r.stdout === ''],
];

const normal = (r, root) => ({ code: r.code, stdout: r.stdout.split(root).join('<root>'), stderr: r.stderr.split(root).join('<root>') });

test('every registered hook has a case here', () => {
  for (const h of all) {
    assert.ok(CASES.some(([event, file, arg]) => h.event === event && h.command.includes(`/${file}"`) && (arg === '' || h.command.endsWith(` ${arg}`))), h.command);
  }
});

for (const [event, file, arg, label, payload, expected] of CASES) {
  test(`${file}${arg ? ` ${arg}` : ''} on ${event}: ${label}, through the real root and a symlinked root alike`, () => {
    const h = find(event, file, arg);
    const real = runRegistered(h, ROOT, payload, w.env(ROOT));
    const linked = runRegistered(h, w.link, payload, w.env(w.link));
    assert.ok(expected(real), `real root: ${JSON.stringify(real)}`);
    assert.ok(expected(linked), `symlinked root: ${JSON.stringify(linked)}`);
    assert.deepEqual(normal(linked, w.link), normal(real, ROOT));
  });
}

test('a safety hook given no payload blocks through the symlinked root, never a silent exit 0', () => {
  for (const h of all.filter((x) => x.event === 'PreToolUse' || x.command.includes('stop-entry.mjs'))) {
    for (const input of ['', '{not json', 'null']) {
      const r = runRegistered(h, w.link, input, w.env(w.link));
      assert.equal(r.code, 2, `${h.command} on ${JSON.stringify(input)}: ${r.stderr}`);
      assert.match(r.stderr, /blocked/, h.command);
    }
  }
});

test('evidence.mjs, budget.mjs and scrub.mjs run through a symlinked root as through the real one', () => {
  const env = w.env(w.link);
  const runScript = (root, name, args, input = '') => {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', name), ...args], { input, encoding: 'utf8', env, cwd: w.base });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const scripts = [
    ['scrub.mjs', ['--no-domain'], `key ${SECRET}\n`],
    ['scrub.mjs', ['--bogus'], ''],
    ['evidence.mjs', [], ''],
    ['budget.mjs', [], ''],
  ];
  for (const [name, args, input] of scripts) {
    const real = runScript(ROOT, name, args, input);
    const linked = runScript(w.link, name, args, input);
    assert.ok(real.stdout !== '' || real.stderr !== '', `${name} ${args.join(' ')} says something`);
    assert.deepEqual(normal(linked, w.link), normal(real, ROOT), `${name} ${args.join(' ')}`);
  }
  const scrubbed = runScript(w.link, 'scrub.mjs', ['--no-domain'], `key ${SECRET}\n`);
  assert.equal(scrubbed.code, 0);
  assert.ok(!scrubbed.stdout.includes(SECRET), 'the secret is scrubbed through the link');
});
