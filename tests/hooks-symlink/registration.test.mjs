// hooks/hooks.json registers exactly the set in work/handoffs/T40.md (the accepted input
// grammar for T40), every registered path exists, safety hooks fail closed through
// "onFailure": "block" and convenience hooks don't, and the matchers send each hook the
// tools its README names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOOKS_JSON, ROOT, handlers, matcherMatches, readRegistered, registeredSet } from './world.mjs';

// The registered set: the same table as work/handoffs/T40.md.
export const EXPECTED = [
  { script: 'hooks/session/run.mjs', arg: 'session-start', event: 'SessionStart', matcher: '^(startup|resume|clear|compact)$', onFailure: null },
  { script: 'hooks/safety-commands/always-stop.mjs', arg: null, event: 'PreToolUse', matcher: 'Bash|PowerShell|mcp__.*', onFailure: 'block' },
  { script: 'hooks/safety-commands/repo-limits.mjs', arg: null, event: 'PreToolUse', matcher: 'Bash|PowerShell|mcp__.*', onFailure: 'block' },
  { script: 'hooks/safety-commands/skill-shell.mjs', arg: null, event: 'PreToolUse', matcher: '^(Skill|Write|Edit)$', onFailure: 'block' },
  { script: 'hooks/safety-content/never-read.mjs', arg: null, event: 'PreToolUse', matcher: 'Read|Grep|Glob|LSP|Bash|PowerShell', onFailure: 'block' },
  { script: 'hooks/safety-content/no-ai-attribution.mjs', arg: null, event: 'PreToolUse', matcher: '^(Bash|PowerShell|mcp__.*)$', onFailure: 'block' },
  { script: 'hooks/safety-content/scrub-notebook.mjs', arg: null, event: 'PreToolUse', matcher: 'NotebookEdit', onFailure: 'block' },
  { script: 'hooks/scrub/scrub-writes.mjs', arg: null, event: 'PreToolUse', matcher: '^(Write|Edit|Bash)$', onFailure: 'block' },
  { script: 'hooks/agents/verifier-cant-edit.mjs', arg: null, event: 'PreToolUse', matcher: '^(Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell)$', onFailure: 'block' },
  { script: 'hooks/session/run.mjs', arg: 'heartbeat', event: 'PostToolUse', matcher: null, onFailure: null },
  { script: 'hooks/agents/stop-entry.mjs', arg: null, event: 'SubagentStop', matcher: '^(ax:)?(worker|verifier)$', onFailure: null },
  { script: 'hooks/agents/stop-entry.mjs', arg: null, event: 'Stop', matcher: null, onFailure: null },
];

const key = (r) => `${r.event} ${r.script} ${r.arg} ${r.matcher} ${r.onFailure}`;
const sorted = (rows) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));
const real = () => JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8'));

test('hooks.json registers exactly the set in the hand-off table', () => {
  assert.deepEqual(sorted(readRegistered()), sorted(EXPECTED));
});

test('each hook is registered once per event, and only the stop hook on two events', () => {
  const seen = new Map();
  for (const r of readRegistered()) {
    const k = `${r.script} ${r.arg}`;
    assert.ok(!(seen.get(k) || []).includes(r.event), `${k} registered twice on ${r.event}`);
    seen.set(k, [...(seen.get(k) || []), r.event]);
  }
  for (const [k, events] of seen) {
    if (k.startsWith('hooks/agents/stop-entry.mjs')) assert.deepEqual(events.sort(), ['Stop', 'SubagentStop']);
    else assert.equal(events.length, 1, k);
  }
});

test('every registered path exists, is a file inside the plugin root, and is not a symlink', () => {
  for (const r of readRegistered()) {
    const p = path.join(ROOT, r.script);
    assert.ok(fs.existsSync(p), `${r.script} does not exist`);
    const st = fs.lstatSync(p);
    assert.ok(st.isFile() && !st.isSymbolicLink(), `${r.script} must be a plain file`);
    assert.ok(!r.script.split('/').includes('..'), r.script);
  }
});

test('safety hooks block on failure; convenience and stop hooks set no onFailure', () => {
  for (const r of readRegistered()) {
    if (r.event === 'PreToolUse') assert.equal(r.onFailure, 'block', `${r.script} must fail closed`);
    // onFailure has no effect on Stop and SubagentStop (hooks reference), and the session
    // hooks must never block (P4).
    else assert.equal(r.onFailure, null, `${r.script} on ${r.event}`);
  }
  // Session hooks get a short timeout, so a stuck convenience hook can't hold a tool call.
  for (const h of handlers(real())) {
    if (h.command.includes('/hooks/session/')) assert.equal(h.timeout, 10);
    else assert.equal(h.timeout, undefined, `${h.command}: leave the safety hooks on the default timeout`);
  }
});

test('the matchers send each hook the tools its README names', () => {
  const by = Object.fromEntries(readRegistered().filter((r) => r.event === 'PreToolUse').map((r) => [r.script.split('/').pop(), r.matcher]));
  const cases = {
    'always-stop.mjs': [['Bash', 'PowerShell', 'mcp__github__create_pull_request'], ['Read', 'Write']],
    'repo-limits.mjs': [['Bash', 'PowerShell', 'mcp__github__merge_pull_request'], ['Read', 'Edit']],
    'never-read.mjs': [['Read', 'Grep', 'Glob', 'LSP', 'Bash', 'PowerShell'], ['Write', 'Edit', 'BashOutput']],
    'no-ai-attribution.mjs': [['Bash', 'PowerShell', 'mcp__github__create_issue'], ['BashOutput', 'Read', 'Write', 'Edit', 'NotebookEdit']],
    'scrub-writes.mjs': [['Write', 'Edit', 'Bash'], ['BashOutput', 'MultiEdit', 'Read', 'NotebookEdit']],
    'scrub-notebook.mjs': [['NotebookEdit'], ['Write', 'Edit', 'Bash', 'NotebookRead']],
    'skill-shell.mjs': [['Skill', 'Write', 'Edit'], ['Bash', 'SkillSearch', 'NotebookEdit', 'Read']],
    'verifier-cant-edit.mjs': [['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'], ['BashOutput', 'Read', 'Grep']],
  };
  for (const [hook, [yes, no]] of Object.entries(cases)) {
    for (const t of yes) assert.ok(matcherMatches(by[hook], t), `${hook} should see ${t}`);
    for (const t of no) assert.ok(!matcherMatches(by[hook], t), `${hook} should not see ${t}`);
  }
  // Monitor runs shell commands. The hooks reference says a PreToolUse hook with a "Bash
  // matcher" also runs on Monitor commands and gets them as a Bash call; a matcher that
  // names Monitor gets the Monitor input instead, which these hooks don't read. So every
  // hook that checks Bash matches the name Bash and never the name Monitor.
  for (const [hook, m] of Object.entries(by)) {
    if (hook !== 'scrub-notebook.mjs' && hook !== 'skill-shell.mjs') assert.ok(matcherMatches(m, 'Bash'), `${hook} must be a Bash matcher`);
    assert.ok(!matcherMatches(m, 'Monitor'), `${hook} must not name Monitor`);
  }
  const start = readRegistered().find((r) => r.event === 'SessionStart').matcher;
  for (const s of ['startup', 'resume', 'clear', 'compact']) assert.ok(matcherMatches(start, s), s);
  assert.ok(!matcherMatches(start, 'fork'), 'fork carries the parent context already');
  const sub = readRegistered().find((r) => r.event === 'SubagentStop').matcher;
  for (const a of ['worker', 'verifier', 'ax:worker', 'ax:verifier']) assert.ok(matcherMatches(sub, a), a);
  for (const a of ['researcher', 'ax:prototyper', 'Explore', 'xworker', 'ax:verifier2']) assert.ok(!matcherMatches(sub, a), a);
});

// The tool lists come from the tools reference (code.claude.com/docs/en/tools-reference,
// read 2026-11-12): shell tools Bash and PowerShell ("Match `Bash|PowerShell` in hooks that
// inspect shell commands"); file readers Read, Grep, Glob and LSP (a `Read(...)` rule
// covers "Read, Grep, Glob, LSP"); file writers Write, Edit and NotebookEdit (an
// `Edit(...)` rule covers "Edit, Write, NotebookEdit").
const SHELL = ['Bash', 'PowerShell'];
const READERS = ['Read', 'Grep', 'Glob', 'LSP'];
const WRITERS = ['Write', 'Edit', 'NotebookEdit'];

test('every shell, file-reading and file-writing tool reaches the safety hooks that guard it', () => {
  const pre = readRegistered().filter((r) => r.event === 'PreToolUse');
  const sees = (file, tool) => pre.some((r) => r.script.endsWith(`/${file}`) && matcherMatches(r.matcher, tool));
  for (const tool of SHELL) {
    for (const hook of ['always-stop.mjs', 'repo-limits.mjs', 'never-read.mjs', 'no-ai-attribution.mjs', 'verifier-cant-edit.mjs']) assert.ok(sees(hook, tool), `${hook} sees ${tool}`);
  }
  for (const tool of READERS) assert.ok(sees('never-read.mjs', tool), `never-read sees ${tool}`);
  // Skills run !`command` lines with no PreToolUse hook of their own (T40 round 2).
  for (const tool of ['Skill', 'Write', 'Edit']) assert.ok(sees('skill-shell.mjs', tool), `skill-shell sees ${tool}`);
  for (const tool of WRITERS) {
    assert.ok(sees('scrub-writes.mjs', tool) || sees('scrub-notebook.mjs', tool), `a scrub hook sees ${tool}`);
    // no-ai-attribution checks commit, PR and issue text only; file content is code and is
    // never checked (tests/safety-content/no-ai-attribution.test.mjs, T15 design).
    assert.ok(sees('verifier-cant-edit.mjs', tool), `verifier-cant-edit sees ${tool}`);
  }
});

test('accepted grammar: the real file is valid; a file outside the set or the shape is rejected', () => {
  // Valid input: the real hooks.json.
  assert.deepEqual(sorted(registeredSet(real())), sorted(EXPECTED));
  const mutate = (fn) => {
    const j = real();
    fn(j);
    return j;
  };
  // Invalid inputs the shape check rejects outright.
  const rejected = [
    mutate((j) => { j.hooks.PreToolUse[0].hooks[0].command = 'node hooks/safety-commands/always-stop.mjs'; }),
    mutate((j) => { j.hooks.PreToolUse[0].hooks[0].command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-commands/always-stop.mjs"; true'; }),
    mutate((j) => { j.hooks.PreToolUse[0].hooks[0].onFailure = 'continue'; }),
    mutate((j) => { j.hooks.PreToolUse[0].hooks[0].async = true; }),
    mutate((j) => { j.hooks.PreToolUse[0].hooks[0].type = 'prompt'; }),
    mutate((j) => { j.hooks.PreToolUse[0].matcher = ''; }),
    mutate((j) => { j.extra = 1; }),
    mutate((j) => { j.hooks.PreToolUse = {}; }),
  ];
  for (const j of rejected) assert.throws(() => registeredSet(j), Error);
  // Invalid inputs in the right shape that differ from the set.
  const differ = [
    mutate((j) => { delete j.hooks.PreToolUse[1].hooks[0].onFailure; }),
    mutate((j) => { j.hooks.PreToolUse[1].matcher = 'Read|Grep|Glob'; }),
    mutate((j) => { j.hooks.PreToolUse.push(j.hooks.PreToolUse[1]); }),
    mutate((j) => { j.hooks.PreToolUse.splice(4, 1); }),
    mutate((j) => { j.hooks.PostToolUse[0].hooks[0].onFailure = 'block'; }),
    mutate((j) => { j.hooks.Stop[0].hooks[0].command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/agents/no-finish-without-evidence.mjs"'; }),
  ];
  for (const j of differ) assert.notDeepEqual(sorted(registeredSet(j)), sorted(EXPECTED));
});
