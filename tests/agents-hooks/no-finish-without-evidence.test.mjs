// Tests for hooks/agents/no-finish-without-evidence.mjs, fed fake Stop and SubagentStop
// payloads, against throwaway git repos and run folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertRuntime, measure, spawnTimed } from '../lib/timing.mjs';
import { handle } from '../../hooks/agents/no-finish-without-evidence.mjs';
import { EXIT_ALLOW, EXIT_BLOCK } from '../../hooks/agents/constants.mjs';
import { HOOKS, fixture, git, makeWorld, timedGit, verdictText } from './helpers.mjs';

const HOOK = path.join(HOOKS, 'no-finish-without-evidence.mjs');
const worlds = [];
after(() => worlds.forEach((w) => w.cleanup()));
function world(opts) {
  const w = makeWorld(opts);
  worlds.push(w);
  return w;
}

function stop(agent_type, cwd, event = 'SubagentStop') {
  const p = { session_id: 's1', transcript_path: '/x.jsonl', cwd, hook_event_name: event, stop_hook_active: false, last_assistant_message: 'Done.' };
  if (agent_type !== undefined) p.agent_type = agent_type;
  if (event === 'SubagentStop') p.agent_id = 'a1';
  return p;
}
const blocked = (r) => r.decision === 'block';
const NOTE = 'work/handoffs/ACME-12.md';

// ---- Worker ----

test('a worker stopping without a hand-off note is blocked', () => {
  const w = world();
  for (const agent of ['worker', 'ax:worker']) {
    const r = handle(stop(agent, w.repo), w.deps());
    assert.ok(blocked(r), agent);
    assert.match(r.reason, /no hand-off note for branch "t\/ACME-12-search-box" is committed at work\/handoffs\/<id>\.md/);
  }
});

test('a worker stopping with a valid committed hand-off note is allowed', () => {
  const w = world();
  w.commit(NOTE, fixture('handoff-valid.md'));
  assert.deepEqual(handle(stop('ax:worker', w.repo), w.deps()), { decision: 'allow' });
  assert.deepEqual(handle(stop('worker', path.join(w.repo, 'src')), w.deps()), { decision: 'allow' }, 'from a subfolder');
});

test('a note that is written but not committed does not count', () => {
  const w = world();
  w.write(path.join(w.repo, NOTE), fixture('handoff-valid.md'));
  assert.ok(blocked(handle(stop('ax:worker', w.repo), w.deps())));
  git(w.repo, 'add', NOTE);
  assert.ok(blocked(handle(stop('ax:worker', w.repo), w.deps())), 'staged is not committed');
});

test('a committed note that breaks the hand-off format is blocked, saying why', () => {
  const valid = fixture('handoff-valid.md');
  const cases = [
    [valid.replace('## Not built\nNone.\n\n', ''), /expected "## Built", .*found/],
    [valid.replace('## Built', '## Done'), /sections: expected/],
    [valid.replace('## Follow-ups\nNone.\n', '## Follow-ups\n\n'), /"## Follow-ups" is empty/],
    [valid.replace(/## How to check it\n(.*\n)\n## Not built\nNone.\n/, '## Not built\nNone.\n\n## How to check it\n$1'), /in that order/],
    [`${valid}\n## Notes\nExtra.\n`, /sections: expected/],
    [valid.replace('branch: t/ACME-12-search-box', 'branch: t/ACME-12-other'), /"branch" is "t\/ACME-12-other"/],
    [valid.replace('ticket: ACME-12', 'ticket: ACME-13'), /"ticket" is "ACME-13"/],
    [valid.replace('base: "8be41d0"\n', ''), /missing "base"/],
    [valid.replace('date: "2026-11-10T11:40Z"', 'date: "yesterday"'), /"date" must be/],
    [valid.replace('base: "8be41d0"', 'base: 8be41d0'), /frontmatter: line 4/],
    [valid.replace('---\nticket', 'ticket'), /missing frontmatter/],
    [valid.replace('date:', 'owner: me\ndate:'), /unknown key "owner"/],
    ['', /missing frontmatter/],
  ];
  for (const [text, why] of cases) {
    const w = world();
    w.commit(NOTE, text);
    const r = handle(stop('ax:worker', w.repo), w.deps());
    assert.ok(blocked(r), String(why));
    assert.match(r.reason, why);
    assert.match(r.reason, /handoff\.md format/);
  }
});

test('the optional sixth section is accepted, and headings inside code fences are ignored', () => {
  const w = world();
  const text = `${fixture('handoff-valid.md')}\n## Decisions that can't be built as written\nNone.\n\n\`\`\`markdown\n## Not a section\n\`\`\`\n`;
  w.commit(NOTE, text);
  assert.equal(handle(stop('ax:worker', w.repo), w.deps()).decision, 'allow');
});

test('a note for another ticket does not count', () => {
  const w = world({ branch: 't/ACME-1-other' });
  w.commit(NOTE, fixture('handoff-valid.md'));
  const r = handle(stop('ax:worker', w.repo), w.deps());
  assert.ok(blocked(r));
  assert.match(r.reason, /no hand-off note for branch "t\/ACME-1-other"/);
});

test('a worker that is not on a ticket branch is blocked', () => {
  const w = world({ branch: null });
  assert.match(handle(stop('ax:worker', w.repo), w.deps()).reason, /on "dev", not a ticket branch/);
  git(w.repo, 'checkout', '-q', '--detach');
  assert.match(handle(stop('ax:worker', w.repo), w.deps()).reason, /detached HEAD/);
});

test('docs.handoffs moves the note; a docs location outside the repo blocks', () => {
  const w = world();
  w.write(path.join(w.configDir, 'stax', 'projects', 'example-app.yml'), 'version: 1\ndocs:\n  handoffs: notes/handoffs\n');
  w.commit(NOTE, fixture('handoff-valid.md'));
  assert.ok(blocked(handle(stop('ax:worker', w.repo), w.deps())), 'the default folder no longer counts');
  w.commit('notes/handoffs/ACME-12.md', fixture('handoff-valid.md'));
  assert.equal(handle(stop('ax:worker', w.repo), w.deps()).decision, 'allow');

  const v = world();
  v.write(path.join(v.configDir, 'stax', 'domain.yml'), 'version: 1\ndefaults:\n  docs:\n    location: example-vault\n');
  v.commit(NOTE, fixture('handoff-valid.md'));
  const r = handle(stop('ax:worker', v.repo), v.deps());
  assert.ok(blocked(r));
  assert.match(r.reason, /docs location "example-vault", which this hook can't read/);
});

test('a session started as the worker (--agent) is checked on Stop', () => {
  const w = world();
  assert.ok(blocked(handle(stop('ax:worker', w.repo, 'Stop'), w.deps())));
  w.commit(NOTE, fixture('handoff-valid.md'));
  assert.equal(handle(stop('ax:worker', w.repo, 'Stop'), w.deps()).decision, 'allow');
});

// ---- Verifier ----

test('a verifier stopping without a verdict is blocked', () => {
  const w = world();
  for (const agent of ['verifier', 'ax:verifier', 'backend-verifier', 'ax:backend-verifier', 'frontend-verifier', 'ax:frontend-verifier']) {
    const r = handle(stop(agent, w.repo), w.deps());
    assert.ok(blocked(r), agent);
    assert.match(r.reason, new RegExp(`no verdict\\.md for commit ${w.head}`));
  }
  fs.mkdirSync(w.evidence(), { recursive: true });
  assert.ok(blocked(handle(stop('ax:verifier', w.repo), w.deps())), 'an empty evidence folder');
});

test('a verifier stopping with a valid verdict is allowed', () => {
  const w = world();
  w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head));
  assert.deepEqual(handle(stop('ax:verifier', w.repo), w.deps()), { decision: 'allow' });
  const failing = world();
  failing.write(
    path.join(failing.evidence(), 'verdict.md'),
    verdictText(failing.head, (t) => t.replace('verdict: pass', 'verdict: fail').replace('items_pass: 1', 'items_pass: 0').replace('items_fail: 0', 'items_fail: 1')),
  );
  assert.equal(handle(stop('verifier', failing.repo), failing.deps()).decision, 'allow', 'a fail verdict is still evidence');
});

test('a verdict for another commit does not count', () => {
  const w = world();
  const old = w.head;
  w.write(path.join(w.evidence('ACME-12', old), 'verdict.md'), verdictText(old));
  w.commit('src/b.js', 'export const b = 2;\n');
  const r = handle(stop('ax:verifier', w.repo), w.deps());
  assert.ok(blocked(r));
  assert.match(r.reason, new RegExp(`no verdict\\.md for commit ${w.head}`));
});

test('a verdict that breaks the evidence format is blocked, saying why', () => {
  const cases = [
    [(t) => t.replace('## Tampering check\nNone.\n\n', ''), /sections: expected/],
    [(t) => t.replace('## Not verified\nNone.\n', '## Not verified\n'), /"## Not verified" is empty/],
    [(t) => t.replace('items_pass: 1', 'items_pass: 2'), /must equal items_total/],
    [(t) => t.replace('items_fail: 0', 'items_fail: 1').replace('items_pass: 1', 'items_pass: 0'), /pass needs items_fail: 0/],
    [(t) => t.replace('formal_fail: 0', 'formal_fail: 3'), /pass needs formal_fail: 0/],
    [(t) => t.replace('tampering: clean', 'tampering: found'), /pass needs tampering: clean/],
    [(t) => t.replace('doctor: pass', 'doctor: fail'), /pass needs doctor/],
    [(t) => t.replace('doctor: pass', 'doctor: n/a'), /doctor: n\/a is not allowed/],
    [(t) => t.replace('round: 1', 'round: 3'), /"round" must be 1 or 2/],
    [(t) => t.replace('cost_usd: "3.40"', 'cost_usd: 3'), /"cost_usd" must be/],
    [(t) => t.replace('tokens: 412000\n', ''), /missing "tokens"/],
    [(t) => t.replace('verdict: pass', 'verdict: maybe'), /"verdict" must be pass or fail/],
    [(t) => t.replace('### 2. Taste item', 'Taste item'), /has 1 "###" item\(s\), but items_total is 2/],
    [(t) => t.replace('ticket: ACME-12', 'ticket: ACME-99'), /"ticket" is "ACME-99"/],
    [(t) => t.replace(/commit: "[0-9a-f]+"/, `commit: "${'c'.repeat(40)}"`), /"commit" is/],
    [(t) => t.replace(/commit: "([0-9a-f]{7})[0-9a-f]+"/, 'commit: "$1"'), /full 40-character/],
    [() => 'not a verdict', /missing frontmatter/],
  ];
  for (const [edit, why] of cases) {
    const w = world();
    w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head, edit));
    const r = handle(stop('ax:verifier', w.repo), w.deps());
    assert.ok(blocked(r), String(why));
    assert.match(r.reason, why);
    assert.match(r.reason, /evidence\.md format/);
  }
});

test('one broken verdict for the commit blocks even when another is valid', () => {
  const w = world();
  w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head));
  w.write(path.join(w.evidence('ACME-13'), 'verdict.md'), verdictText(w.head));
  const r = handle(stop('ax:verifier', w.repo), w.deps());
  assert.ok(blocked(r));
  assert.match(r.reason, /ACME-13.*"ticket" is "ACME-12"/);
});

test('the verdict is looked for in the configured run folder', () => {
  const w = world();
  const custom = path.join(w.base, 'runs-elsewhere');
  w.write(path.join(w.repo, '.stax', 'config.yml'), `version: 1\nrun_folder: ${custom}\n`);
  w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head));
  assert.ok(blocked(handle(stop('ax:verifier', w.repo), w.deps())));
  w.write(path.join(custom, 'evidence', 'ACME-12', w.head, 'verdict.md'), verdictText(w.head));
  assert.equal(handle(stop('ax:verifier', w.repo), w.deps()).decision, 'allow');
});

// ---- Other agents ----

test('other agents and the main conversation stop freely, without touching git or files', () => {
  const explode = () => {
    throw new Error('must not be called');
  };
  const w = world();
  const d = w.deps({ git: explode, readFile: explode, readdir: explode, realpath: explode, homedir: explode });
  for (const agent of [undefined, null, '', 'researcher', 'ax:prototyper', 'Explore', 'general-purpose', 'other-plugin:worker']) {
    assert.deepEqual(handle(stop(agent, w.repo), d), { decision: 'allow' }, String(agent));
    assert.deepEqual(handle(stop(agent, w.base, 'Stop'), d), { decision: 'allow' }, String(agent));
  }
});

// ---- Malformed payloads and crashes: fail closed ----

test('a malformed payload throws, so the entry blocks', () => {
  const w = world();
  const bad = [
    null,
    [],
    'Stop',
    { cwd: w.repo, agent_type: 'ax:worker' },
    { ...stop('ax:worker', w.repo), hook_event_name: 'PreToolUse' },
    { ...stop('researcher', w.repo), hook_event_name: undefined },
    { ...stop('ax:worker', w.repo), cwd: undefined },
    { ...stop('researcher', w.repo), cwd: 'relative/path' },
    stop(7, w.repo),
    stop(['ax:worker'], w.repo),
  ];
  for (const p of bad) assert.throws(() => handle(p, w.deps()), undefined, JSON.stringify(p));
});

test('a broken settings file fails closed', () => {
  const w = world();
  w.commit(NOTE, fixture('handoff-valid.md'));
  w.write(path.join(w.repo, '.stax', 'config.yml'), 'version: 1\ndocs: yes\n');
  assert.throws(() => handle(stop('ax:worker', w.repo), w.deps()), /outside the stax YAML subset/);
  w.write(path.join(w.repo, '.stax', 'config.yml'), 'version: 1\ndocs:\n  handoffs: "../outside"\n');
  assert.throws(() => handle(stop('ax:worker', w.repo), w.deps()), /must be a folder inside the repo/);
});

test('crash path 1: invalid JSON on stdin blocks with exit 2, a stderr message and the Stop block JSON', () => {
  const w = world();
  const r = spawnSync(process.execPath, [HOOK], { input: '{not json', encoding: 'utf8', env: w.spawnEnv() });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /no-finish-without-evidence: blocked because the hook failed .*not valid JSON/);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /not valid JSON/);
});

test('crash path 2: a deps function that throws blocks', () => {
  const w = world();
  w.commit(NOTE, fixture('handoff-valid.md'));
  w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head));
  const boom = () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  };
  assert.throws(() => handle(stop('ax:worker', w.repo), w.deps({ git: boom })), /cannot read the git checkout/);
  assert.throws(() => handle(stop('ax:worker', w.repo), w.deps({ readFile: boom })), /cannot read/);
  assert.throws(() => handle(stop('ax:verifier', w.repo), w.deps({ readdir: boom })), /EACCES/);
  assert.throws(() => handle(stop('ax:verifier', w.repo), w.deps({ readFile: (p) => (p.endsWith('verdict.md') ? boom() : fs.readFileSync(p, 'utf8')) })), /EACCES/);
  // Through the entry: a worker outside any git checkout. The "file is missing" wording
  // that Claude Code would read as a non-blocking error never reaches stderr.
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(stop('ax:worker', path.join(w.base, 'missing'))), encoding: 'utf8', env: w.spawnEnv() });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /no-finish-without-evidence: blocked because the hook failed .*cannot read the git checkout/);
  assert.doesNotMatch(r.stderr, /no such file or directory/i);
  assert.equal(JSON.parse(r.stdout).decision, 'block');
});

test('the command-line entry allows with exit 0 and blocks with exit 2', () => {
  const w = world();
  const env = w.spawnEnv();
  const no = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(stop('ax:verifier', w.repo)), encoding: 'utf8', env });
  assert.equal(no.status, EXIT_BLOCK);
  assert.match(no.stderr, /no-finish-without-evidence: blocked: there is no verdict\.md/);
  assert.equal(JSON.parse(no.stdout).decision, 'block');
  w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head));
  const ok = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(stop('ax:verifier', w.repo)), encoding: 'utf8', env });
  assert.equal(ok.status, EXIT_ALLOW, ok.stderr);
  assert.equal(ok.stdout, '');
  assert.equal(ok.stderr, '');
  const other = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(stop('Explore', w.base)), encoding: 'utf8', env });
  assert.equal(other.status, EXIT_ALLOW);
});

// ---- Runtime ----

test('runtime: well under a second per call', () => {
  const w = world();
  w.commit(NOTE, fixture('handoff-valid.md'));
  w.write(path.join(w.evidence(), 'verdict.md'), verdictText(w.head));
  for (let i = 0; i < 200; i++) fs.mkdirSync(path.join(w.run, 'evidence', `ACME-${1000 + i}`, 'a'.repeat(40)), { recursive: true });
  const d = w.deps();
  // CPU time, not wall time, so machine load cannot fail it (tests/lib/timing.mjs); the
  // hook's git calls are counted through timedGit.
  const m = measure((add) => {
    const dt = { ...d, git: timedGit(add, w.spawnEnv()) };
    for (let i = 0; i < 10; i++) {
      handle(stop('ax:worker', w.repo), dt);
      handle(stop('ax:verifier', w.repo), dt);
    }
  });
  assertRuntime(m, 200, { calls: 20, what: 'per call' });
  const r = spawnTimed(process.execPath, [HOOK], { input: JSON.stringify(stop('ax:worker', w.repo)), encoding: 'utf8', env: w.spawnEnv() });
  assert.equal(r.status, EXIT_ALLOW, r.stderr);
  assertRuntime(r, 1000, { what: 'a whole process run' });
});
