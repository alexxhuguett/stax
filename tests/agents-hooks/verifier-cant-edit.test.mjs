// Tests for hooks/agents/verifier-cant-edit.mjs, fed fake PreToolUse payloads.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertRuntime, measure, spawnTimed } from '../lib/timing.mjs';
import { handle } from '../../hooks/agents/verifier-cant-edit.mjs';
import { EXIT_ALLOW, EXIT_BLOCK } from '../../hooks/agents/constants.mjs';
import { HOOKS, makeWorld, timedGit } from './helpers.mjs';

const HOOK = path.join(HOOKS, 'verifier-cant-edit.mjs');
const w = makeWorld();
after(() => w.cleanup());

function payload(agent_type, tool_name, tool_input, cwd = w.repo) {
  const p = { session_id: 's1', hook_event_name: 'PreToolUse', cwd, tool_name, tool_input };
  if (agent_type !== undefined) p.agent_type = agent_type;
  return p;
}
const run = (p, deps = w.deps()) => handle(p, deps);
const bash = (agent, command) => run(payload(agent, 'Bash', { command }));
const blocked = (r) => r.decision === 'block';
const SRC = () => path.join(w.repo, 'src', 'a.js');

// ---- File tools ----

test('the verifier editing source is blocked, for every file tool and every verifier name', () => {
  for (const agent of ['verifier', 'ax:verifier', 'backend-verifier', 'ax:backend-verifier', 'frontend-verifier', 'ax:frontend-verifier']) {
    for (const [tool, input] of [
      ['Write', { file_path: SRC(), content: 'x' }],
      ['Edit', { file_path: SRC(), old_string: 'a', new_string: 'b' }],
      ['MultiEdit', { file_path: SRC(), edits: [] }],
      ['NotebookEdit', { notebook_path: path.join(w.repo, 'n.ipynb'), new_source: 'x' }],
      ['Write', { file_path: path.join(w.base, 'elsewhere.txt'), content: 'x' }],
    ]) {
      const r = run(payload(agent, tool, input));
      assert.ok(blocked(r), `${agent} ${tool}`);
      assert.match(r.reason, /outside the verifier's evidence folder/);
    }
  }
});

test('the verifier writing inside its evidence folder is allowed (folder not created yet, or nested)', () => {
  for (const rel of ['verdict.md', 'logs/formal.txt', 'screenshots/01-before.png']) {
    const file_path = path.join(w.evidence(), rel);
    assert.deepEqual(run(payload('ax:verifier', 'Write', { file_path, content: 'x' })), { decision: 'allow' }, rel);
    assert.deepEqual(run(payload('verifier', 'Edit', { file_path, old_string: 'a', new_string: 'b' })), { decision: 'allow' }, rel);
    assert.deepEqual(run(payload('ax:backend-verifier', 'Write', { file_path, content: 'x' })), { decision: 'allow' }, rel);
    assert.deepEqual(run(payload('ax:frontend-verifier', 'Write', { file_path, content: 'x' })), { decision: 'allow' }, rel);
  }
  fs.mkdirSync(w.evidence(), { recursive: true });
  assert.equal(run(payload('ax:verifier', 'Write', { file_path: path.join(w.evidence(), 'verdict.md'), content: 'x' })).decision, 'allow');
});

test('the verifier writing to another commit, the ticket folder, the run folder or via ".." is blocked', () => {
  const other = 'b'.repeat(40);
  for (const file_path of [
    path.join(w.evidence('ACME-12', other), 'verdict.md'),
    path.join(w.run, 'evidence', 'ACME-12', 'verdict.md'),
    path.join(w.run, 'run-log.md'),
    path.join(w.run, 'evidence', 'verdict.md'),
    `${w.evidence()}/../../../../../../example-app/src/a.js`,
    `${w.evidence()}/logs/../verdict.md`,
  ]) {
    assert.ok(blocked(run(payload('ax:verifier', 'Write', { file_path, content: 'x' }))), file_path);
  }
});

test('a symlink inside the evidence folder that points at source is blocked', () => {
  const ev = w.evidence('ACME-77');
  fs.mkdirSync(ev, { recursive: true });
  fs.symlinkSync(path.join(w.repo, 'src'), path.join(ev, 'src-link'));
  assert.ok(blocked(run(payload('ax:verifier', 'Write', { file_path: path.join(ev, 'src-link', 'a.js'), content: 'x' }))));
  assert.ok(blocked(bash('ax:verifier', `echo x > ${path.join(ev, 'src-link', 'a.js')}`)));
});

test('the run_folder and project settings move the evidence folder', () => {
  const w2 = makeWorld();
  try {
    const custom = path.join(w2.base, 'custom-runs');
    w2.write(path.join(w2.configDir, 'stax', 'projects', 'example-app.yml'), `version: 1\nrun_folder: ${custom}\n`);
    const inside = path.join(custom, 'evidence', 'ACME-12', w2.head, 'verdict.md');
    const p = (file_path) => payload('ax:verifier', 'Write', { file_path, content: 'x' }, w2.repo);
    assert.equal(handle(p(inside), w2.deps()).decision, 'allow');
    assert.ok(blocked(handle(p(path.join(w2.evidence(), 'verdict.md')), w2.deps())), 'the default run folder no longer counts');

    w2.write(path.join(w2.repo, '.stax', 'config.yml'), 'version: 1\nproject: renamed-app\n');
    const renamed = path.join(w2.configDir, 'stax', 'runs', 'renamed-app', 'evidence', 'ACME-12', w2.head, 'verdict.md');
    assert.equal(handle(p(renamed), w2.deps()).decision, 'allow', 'the repo file wins over the config-dir file');
  } finally {
    w2.cleanup();
  }
});

// ---- Other agents ----

test('the worker editing source is allowed', () => {
  for (const agent of ['worker', 'ax:worker']) {
    assert.deepEqual(run(payload(agent, 'Edit', { file_path: SRC(), old_string: 'a', new_string: 'b' })), { decision: 'allow' });
    assert.deepEqual(run(payload(agent, 'Write', { file_path: SRC(), content: 'x' })), { decision: 'allow' });
    assert.deepEqual(bash(agent, "sed -i 's/a/b/' src/a.js && rm -rf build"), { decision: 'allow' });
  }
});

test('other agents and the main conversation are unaffected', () => {
  for (const agent of [undefined, null, '', 'researcher', 'ax:prototyper', 'Explore', 'general-purpose', 'other-plugin:reviewer']) {
    assert.deepEqual(run(payload(agent, 'Write', { file_path: SRC(), content: 'x' })), { decision: 'allow' }, String(agent));
    assert.deepEqual(bash(agent, 'rm -rf src'), { decision: 'allow' }, String(agent));
    assert.deepEqual(run(payload(agent, 'PowerShell', { command: 'Remove-Item src' })), { decision: 'allow' }, String(agent));
  }
});

test('other agents never touch git or the file system', () => {
  const explode = () => {
    throw new Error('must not be called');
  };
  const d = w.deps({ git: explode, readFile: explode, realpath: explode, homedir: explode });
  assert.equal(handle(payload('ax:worker', 'Write', { file_path: SRC(), content: 'x' }), d).decision, 'allow');
});

// ---- Bash ----

test('file-changing Bash by the verifier is blocked', () => {
  const cmds = [
    "sed -i 's/a/b/' src/a.js",
    "sed -i '' -e 's/a/b/' src/a.js",
    "sed -i.bak 's/a/b/' src/a.js",
    "sed --in-place -e 's/a/b/' src/a.js",
    'echo x > src/a.js',
    'echo x >> src/a.js',
    'echo x 1> src/a.js',
    'npm test &> out.log',
    'npm test >| out.log',
    'npm test | tee src/out.txt',
    'npm test | tee -a out.txt',
    'rm src/a.js',
    'rm -rf /',
    'rmdir src',
    'unlink src/a.js',
    'touch src/new.js',
    'mkdir -p src/new',
    'truncate -s 0 src/a.js',
    'chmod +x src/a.js',
    'mv src/a.js src/b.js',
    `mv ${w.evidence()}/x src/a.js`,
    `cp ${w.evidence()}/x src/a.js`,
    'cp -t src a.js',
    'ln -s /etc/passwd src/link',
    'install -m 644 a src/a.js',
    'dd if=/dev/zero of=src/a.js bs=1 count=1',
    'curl -o src/a.js http://example.org/a.js',
    'curl -sSo src/a.js http://example.org/a.js',
    'curl -O http://example.org/a.js',
    'git commit -am "x"',
    'git checkout -- .',
    'git restore src/a.js',
    'git reset --hard HEAD~1',
    'git -C . stash',
    'git apply fix.patch',
    'git add -A',
    'git push origin HEAD',
    'git diff --output=src/a.patch',
    'git branch -D dev',
    'git config user.name x',
    'patch -p1 < fix.patch',
    "perl -pi -e 's/a/b/' src/a.js",
    "ruby -i -pe 'gsub(/a/, \"b\")' src/a.js",
    "find . -name '*.js' -delete",
    'find . -name x -exec rm {} +',
    "find . -name x -exec sed -i 's/a/b/' {} \\;",
    'xargs rm < list.txt',
    'cat list.txt | xargs -I{} cp {} src/',
    'bash -c "rm src/a.js"',
    "sh -c 'echo x > src/a.js'",
    "bash -lc 'touch src/b.js'",
    'eval "rm src/a.js"',
    'echo $(rm src/a.js)',
    'echo "$(touch src/b.js)"',
    'echo `rm src/a.js`',
    'diff <(cat a) >(tee src/x)',
    "cat > src/a.js <<'EOF'\nexport const a = 2;\nEOF",
    `cat <<EOF > ${w.evidence()}/notes.txt\n$(rm src/a.js)\nEOF`,
    `cat <<EOF > ${w.evidence()}/notes.txt\n\`touch src/b.js\`\nEOF`,
    `cd ${w.evidence()} && echo x > ../../../../../../example-app/src/a.js`,
    'cd /tmp && echo x > out.txt',
    'echo x > $TARGET',
    'echo x > "$HOME/a"',
    'echo x > ~other/a',
    '$EDITOR src/a.js',
    'npx eslint --fix .',
    'npx prettier --write .',
    'sudo rm src/a.js',
    'env FOO=1 rm src/a.js',
    'timeout 10 rm src/a.js',
    'nohup rm src/a.js',
    '/bin/rm src/a.js',
    'npm test && rm -rf node_modules',
    'true; rm src/a.js',
    'for f in src/*.js; do rm "$f"; done',
    'if true; then touch src/x; fi',
    'rm src/*.js',
    `rm ${w.run}/evidence/*/x`,
    "echo 'unterminated > src/a.js",
    'echo x >',
  ];
  for (const command of cmds) {
    const r = bash('ax:verifier', command);
    assert.ok(blocked(r), command);
    assert.match(r.reason, /P3/, command);
  }
});

test('read-only Bash and writes into the evidence folder are allowed for the verifier', () => {
  const ev = w.evidence();
  const cmds = [
    'npm test',
    'npm test 2>&1',
    'npm test >/dev/null 2>&1',
    'ls 1>&2',
    'git status && git diff HEAD~1 -- src',
    'git log --oneline | head -5',
    'git rev-parse HEAD',
    'git branch --show-current',
    'git config --get user.name',
    'git fetch origin',
    'git stash list',
    "grep -rn 'rm -rf' src",
    "echo '>' \"src/a.js\"",
    'echo a\\>b',
    'sed -n 1,5p src/a.js',
    "sed 's/a/b/' src/a.js",
    'cat src/a.js | sort | uniq',
    'node scripts/check.mjs # > src/a.js',
    `npm test 2>&1 | tee ${ev}/logs/formal.txt`,
    `npm test > ${ev}/logs/formal.txt 2>&1`,
    `mkdir -p ${ev}/screenshots ${ev}/logs`,
    `cp src/a.js ${ev}/logs/`,
    `cp -t ${ev}/logs src/a.js`,
    `curl -s -o ${ev}/logs/api.json http://localhost:4312/orders`,
    `rm -rf ${ev}`,
    `rm -f ${ev}/screenshots/*.png`,
    `touch ${ev}/x 2>/dev/null || true`,
    `cat > ${ev}/verdict.md <<'EOF'\nrm -rf src\necho x > src/a.js\nEOF\necho done`,
    `cat <<-EOF > ${ev}/notes.txt\n\trm src/a.js\n\tEOF`,
    `cat <<'EOF' > ${ev}/notes.txt\n$(rm src/a.js)\nEOF`,
    `echo "$(git rev-parse HEAD)" > ${ev}/logs/commit.txt`,
    `bash -c 'npm test > ${ev}/logs/formal.txt'`,
    `find src -name '*.js' -exec grep -l a {} +`,
    'command -v node',
    'xargs grep a < list.txt',
  ];
  for (const command of cmds) {
    assert.deepEqual(bash('ax:verifier', command), { decision: 'allow' }, command);
  }
});

test('relative targets resolve against the payload cwd', () => {
  const sub = path.join(w.repo, 'src');
  assert.ok(blocked(run(payload('ax:verifier', 'Bash', { command: 'echo x > a.js' }, sub))));
  const rel = path.relative(sub, path.join(w.evidence(), 'logs', 'x.txt'));
  // A relative path into the evidence folder needs "..", which is refused.
  assert.ok(blocked(run(payload('ax:verifier', 'Bash', { command: `echo x > ${rel}` }, sub))));
});

test('a verifier working outside a git checkout fails closed', () => {
  const ev = w.evidence();
  fs.mkdirSync(ev, { recursive: true });
  assert.throws(() => run(payload('ax:verifier', 'Bash', { command: 'echo x > verdict.md' }, ev)), /cannot read the git checkout/);
});

test('PowerShell is blocked for the verifier', () => {
  const r = run(payload('ax:verifier', 'PowerShell', { command: 'Get-ChildItem' }));
  assert.ok(blocked(r));
  assert.match(r.reason, /can't use PowerShell/);
});

test('tools that do not write are let through', () => {
  assert.equal(run(payload('ax:verifier', 'Read', { file_path: SRC() })).decision, 'allow');
});

// ---- Malformed payloads and crashes: fail closed ----

test('a malformed payload throws, so the entry blocks', () => {
  const bad = [
    null,
    [],
    'Write',
    { cwd: w.repo, tool_input: {} },
    { cwd: w.repo, tool_name: 'Write' },
    { cwd: w.repo, tool_name: 'Write', tool_input: 'x' },
    { tool_name: 'Write', tool_input: { file_path: SRC() }, agent_type: 'worker' },
    { cwd: 'relative', tool_name: 'Write', tool_input: { file_path: SRC() } },
    payload(42, 'Write', { file_path: SRC() }),
    payload({ name: 'verifier' }, 'Write', { file_path: SRC() }),
    payload('ax:verifier', 'Write', {}),
    payload('ax:verifier', 'Write', { file_path: 'src/a.js' }),
    payload('ax:verifier', 'NotebookEdit', { file_path: SRC() }),
    payload('ax:verifier', 'Bash', { command: 42 }),
  ];
  for (const p of bad) assert.throws(() => run(p), undefined, JSON.stringify(p));
});

test('a broken settings file fails closed for the verifier', () => {
  const w2 = makeWorld();
  try {
    w2.write(path.join(w2.repo, '.stax', 'config.yml'), 'version: 1\nrun_folder: [a]\n');
    const p = payload('ax:verifier', 'Write', { file_path: path.join(w2.evidence(), 'verdict.md') }, w2.repo);
    assert.throws(() => handle(p, w2.deps()), /outside the stax YAML subset/);
    w2.write(path.join(w2.repo, '.stax', 'config.yml'), 'version: 1\nrun_folder: relative/runs\n');
    assert.throws(() => handle(p, w2.deps()), /must be an absolute path/);
  } finally {
    w2.cleanup();
  }
});

test('crash path 1: invalid JSON on stdin blocks with exit 2 and a stderr message', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{not json', encoding: 'utf8', env: w.spawnEnv() });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /verifier-cant-edit: blocked because the hook failed .*not valid JSON/);
});

test('crash path 2: a deps function that throws blocks', () => {
  const p = payload('ax:verifier', 'Write', { file_path: path.join(w.evidence(), 'verdict.md') });
  const boom = () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  };
  assert.throws(() => handle(p, w.deps({ git: boom })), /cannot read the git checkout/);
  assert.throws(() => handle(p, w.deps({ realpath: boom })), /EACCES/);
  assert.throws(() => handle(p, w.deps({ readFile: boom })), /cannot read/);
  assert.throws(() => handle(p, w.deps({ homedir: boom, env: {} })), /EACCES/);
  // And through the entry: a verifier working outside any git checkout.
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload('ax:verifier', 'Write', { file_path: path.join(w.base, 'x') }, w.base)),
    encoding: 'utf8',
    env: w.spawnEnv(),
  });
  assert.equal(r.status, EXIT_BLOCK);
  assert.match(r.stderr, /verifier-cant-edit: blocked because the hook failed .*cannot read the git checkout/);
});

test('the command-line entry allows with exit 0 and blocks with exit 2', () => {
  const env = w.spawnEnv();
  const ok = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('ax:verifier', 'Write', { file_path: path.join(w.evidence(), 'verdict.md') })), encoding: 'utf8', env });
  assert.equal(ok.status, EXIT_ALLOW, ok.stderr);
  assert.equal(ok.stderr, '');
  const no = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('ax:verifier', 'Edit', { file_path: SRC() })), encoding: 'utf8', env });
  assert.equal(no.status, EXIT_BLOCK);
  assert.match(no.stderr, /verifier-cant-edit: blocked: Edit on ".*src\/a\.js" is outside the verifier's evidence folder/);
  const worker = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload('ax:worker', 'Edit', { file_path: SRC() })), encoding: 'utf8', env });
  assert.equal(worker.status, EXIT_ALLOW);
});

// ---- Runtime ----

test('runtime: well under a second per call', () => {
  const d = w.deps();
  const p = payload('ax:verifier', 'Bash', { command: `${'git status && npm test 2>&1 | grep -v x && '.repeat(100)}npm test > ${w.evidence()}/logs/formal.txt` });
  // CPU time, not wall time, so machine load cannot fail it (tests/lib/timing.mjs); the
  // hook's git calls are counted through timedGit.
  const m = measure((add) => {
    const dt = { ...d, git: timedGit(add, w.spawnEnv()) };
    for (let i = 0; i < 20; i++) handle(p, dt);
  });
  assertRuntime(m, 100, { calls: 20, what: 'per call' });
  const r = spawnTimed(process.execPath, [HOOK], { input: JSON.stringify(payload('ax:verifier', 'Write', { file_path: SRC() })), encoding: 'utf8', env: w.spawnEnv() });
  assert.equal(r.status, EXIT_BLOCK, r.stderr);
  assertRuntime(r, 1000, { what: 'a whole process run' });
});
