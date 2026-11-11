// make-verifier end to end on two fixture projects (a web app and a CLI tool):
// read settings, render, install, run the doctor once (draft mark removed only on a
// pass), then the generated helpers: slots, launch, exec, evidence folder, cleanup.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures');
const renderScript = path.resolve(here, '../../skills/make-verifier/scripts/render.mjs');
const SECRET_VALUE = 'fixture-secret-value-7f3a9';
const FAKE_TOKEN = 'fake-api-token-3c9e1d77b2';

// Every file under `dir` (recursively) whose content includes `needle`.
function filesContaining(dir, needle) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.join(d.parentPath ?? d.path, d.name))
    .filter((f) => fs.readFileSync(f, 'utf8').includes(needle));
}

function tmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `stax-mv-${prefix}-`)));
}

// The timeout only stops a hung step; a doctor run on a busy machine can take long.
const STEP_TIMEOUT_MS = 10 * 60_000;

function run(cmd, args, { cwd, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: STEP_TIMEOUT_MS });
  assert.equal(r.signal, null, `${cmd} ${args.join(' ')} was stopped (${r.signal}) after the ${STEP_TIMEOUT_MS} ms hang guard`);
  return r;
}

function git(cwd, ...args) {
  const r = run('git', ['-c', 'user.name=Example', '-c', 'user.email=dev@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// Ports for this run of the tests, not the fixture's fixed base: another checkout running
// the same tests at the same time (parallel workers on one machine) must not collide.
// Slots 0 and 1 at 2 ports each: 4 ports, all free when the file starts.
const portFree = (port) => new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', () => resolve(false));
  srv.listen(port, () => srv.close(() => resolve(true)));
});
async function freePortBase(count = 4) {
  for (let i = 0; i < 200; i++) {
    const base = 20000 + 4 * Math.floor(Math.random() * 7000);
    const free = await Promise.all(Array.from({ length: count }, (_, k) => portFree(base + k)));
    if (free.every(Boolean)) return base;
  }
  throw new Error('no 4 free ports found');
}
const PORT_BASE = await freePortBase();

// A throwaway git repo holding a copy of a fixture project, with its own Claude config dir
// and temp folder (the app log lives there), and its spec on this run's ports.
function project(fixture, { withEnvFile = true } = {}) {
  const repo = path.join(tmp(fixture), fixture);
  fs.cpSync(path.join(fixtures, fixture), repo, { recursive: true });
  fs.rmSync(path.join(repo, 'spec.json'));
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env.test\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Start');
  // Untracked, never committed: copied into the worktree like a real test env file.
  if (withEnvFile) fs.writeFileSync(path.join(repo, '.env.test'), `TEST_USER_EMAIL=user@example.org\nTEST_USER_PASSWORD=${SECRET_VALUE}\nexport TEST_API_TOKEN="${FAKE_TOKEN}"  # fake, for tests\n`);
  const env = { CLAUDE_CONFIG_DIR: tmp('config'), FIXTURE_DB_DIR: tmp('db'), TMPDIR: tmp('tmp') };
  const spec = JSON.parse(fs.readFileSync(path.join(fixtures, fixture, 'spec.json'), 'utf8'));
  if (spec.ports) spec.ports.base = PORT_BASE;
  const specFile = path.join(tmp('spec'), 'spec.json');
  fs.writeFileSync(specFile, JSON.stringify(spec, null, 2));
  return { repo, env, spec: specFile };
}

function mv(p, ...args) {
  return run(process.execPath, [renderScript, ...args], { cwd: p.repo, env: p.env });
}

function helpers(p, ...args) {
  return run(process.execPath, [path.join(p.repo, '.claude/skills/verify/helpers.mjs'), ...args], { cwd: p.repo, env: p.env });
}

// The make-verifier steps up to and including the first doctor run.
function makeVerifier(p) {
  const settings = JSON.parse(mv(p, 'settings').stdout);
  const staged = path.join(tmp('stage'), 'verify');
  let r = mv(p, 'render', '--spec', p.spec, '--target', settings.verify_skill, '--out', staged);
  assert.equal(r.status, 0, r.stderr);
  r = mv(p, 'diff', '--staged', staged, '--installed', settings.verify_skill_abs);
  assert.match(r.stdout, /diff: 4 file\(s\) would change/);
  r = mv(p, 'install', '--staged', staged, '--to', settings.verify_skill_abs);
  assert.equal(r.status, 0, r.stderr);
  return { settings, doctor: mv(p, 'doctor', '--skill', settings.verify_skill_abs) };
}

const skillText = (p) => fs.readFileSync(path.join(p.repo, '.claude/skills/verify/SKILL.md'), 'utf8');

describe('settings and detect', () => {
  test('defaults when the project has no settings', () => {
    const p = project('cli-tool');
    const s = JSON.parse(mv(p, 'settings').stdout);
    assert.equal(s.verify_skill, '.claude/skills/verify');
    assert.equal(s.project, 'cli-tool');
    assert.equal(s.settings_file, null);
    assert.equal(s.installed, false);
    assert.match(s.warnings[0], /no project settings found/);
  });

  test('the repo settings file wins and names the other', () => {
    const p = project('cli-tool');
    fs.mkdirSync(path.join(p.repo, '.stax'));
    fs.writeFileSync(path.join(p.repo, '.stax/config.yml'), 'version: 1\nproject: example-greet\nverify_skill: tools/check-greet/\n');
    fs.mkdirSync(path.join(p.env.CLAUDE_CONFIG_DIR, 'stax/projects'), { recursive: true });
    fs.writeFileSync(path.join(p.env.CLAUDE_CONFIG_DIR, 'stax/projects/cli-tool.yml'), 'version: 1\nverify_skill: other/\n');
    const s = JSON.parse(mv(p, 'settings').stdout);
    assert.equal(s.verify_skill, 'tools/check-greet');
    assert.equal(s.project, 'example-greet');
    assert.match(s.warnings[0], /the repo file wins/);
  });

  test('the domain project file is used when the repo has none', () => {
    const p = project('cli-tool');
    fs.mkdirSync(path.join(p.env.CLAUDE_CONFIG_DIR, 'stax/projects'), { recursive: true });
    fs.writeFileSync(path.join(p.env.CLAUDE_CONFIG_DIR, 'stax/projects/cli-tool.yml'), 'version: 1\nrun_folder: "~/runs/greet"\n');
    const s = JSON.parse(mv(p, 'settings').stdout);
    assert.equal(s.run_folder, '~/runs/greet');
    assert.equal(s.verify_skill, '.claude/skills/verify');
  });

  test('bad settings fail loudly', () => {
    const p = project('cli-tool');
    fs.mkdirSync(path.join(p.repo, '.stax'));
    fs.writeFileSync(path.join(p.repo, '.stax/config.yml'), 'verify_skill: "../outside/"\n');
    const r = mv(p, 'settings');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /must be a folder inside the repo/);
  });

  test('detect lists scripts and env files by name, never their content', () => {
    const p = project('web-app');
    const facts = JSON.parse(mv(p, 'detect').stdout);
    assert.deepEqual(facts.package_json.scripts, { start: 'node server.mjs', check: 'node --check server.mjs' });
    assert.ok(facts.markers.includes('package.json'));
    assert.deepEqual(facts.env_files, ['.env.test']);
    assert.ok(!JSON.stringify(facts).includes(SECRET_VALUE));
  });
});

describe('web app: make-verifier end to end', () => {
  test('doctor passes once, the draft mark goes, and nothing secret is written', () => {
    const p = project('web-app');
    const { doctor } = makeVerifier(p);
    assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
    assert.match(doctor.stdout, /ok {3}file \.env\.test/);
    assert.match(doctor.stdout, /ok {3}database example_shop_test_0 rebuilt/);
    assert.match(doctor.stdout, /ok {3}app ready at http:\/\/127\.0\.0\.1:\d+\/health/);
    assert.match(doctor.stdout, /doctor: pass/);
    assert.match(doctor.stdout, /draft mark removed/);
    assert.ok(!skillText(p).includes('verify:draft'));
    assert.ok(!skillText(p).includes('Draft: this skill has never run'));
    for (const f of fs.readdirSync(path.join(p.repo, '.claude/skills/verify'))) {
      assert.ok(!fs.readFileSync(path.join(p.repo, '.claude/skills/verify', f), 'utf8').includes(SECRET_VALUE), `${f} holds a secret`);
    }
    assert.ok(!doctor.stdout.includes(SECRET_VALUE));

    // A second doctor run keeps it undrafted; a re-render with the same answers shows no diff.
    const again = mv(p, 'doctor', '--skill', '.claude/skills/verify');
    assert.equal(again.status, 0);
    assert.match(again.stdout, /not marked draft/);
    const staged = path.join(tmp('stage'), 'verify');
    mv(p, 'render', '--spec', p.spec, '--target', '.claude/skills/verify', '--out', staged);
    assert.match(mv(p, 'diff', '--staged', staged, '--installed', '.claude/skills/verify').stdout, /diff: no changes/);
    helpers(p, 'cleanup');
  });

  test('a failing doctor keeps the draft mark and blames the skill, not the ticket', () => {
    const p = project('web-app', { withEnvFile: false });
    const { doctor } = makeVerifier(p);
    assert.equal(doctor.status, 1);
    assert.match(doctor.stdout, /FAIL file \.env\.test: missing in this worktree/);
    assert.match(doctor.stdout, /doctor: fail/);
    assert.match(doctor.stdout, /environment failure: fix the verify skill/);
    assert.match(doctor.stdout, /still draft/);
    assert.ok(skillText(p).includes('<!-- verify:draft:begin -->'));
  });

  test('an app that never gets ready fails the doctor with its log', () => {
    const p = project('web-app');
    const spec = JSON.parse(fs.readFileSync(p.spec, 'utf8'));
    spec.launch.command = 'node -e "console.log(\'boot failed\'); process.exit(3)"';
    p.spec = path.join(tmp('spec'), 'verify.json');
    fs.writeFileSync(p.spec, JSON.stringify(spec));
    const { doctor } = makeVerifier(p);
    assert.equal(doctor.status, 1);
    assert.match(doctor.stdout, /FAIL launch: the app exited before .* was ready/);
    assert.match(doctor.stdout, /boot failed/);
    assert.ok(skillText(p).includes('<!-- verify:draft:begin -->'));
  });

  test('helpers: slot env, launch, stop, run, evidence folder and cleanup', async () => {
    const p = project('web-app');
    assert.equal(makeVerifier(p).doctor.status, 0);
    // Commit the installed skill so the worktree is clean for evidence.
    git(p.repo, 'add', '.claude');
    git(p.repo, 'commit', '-q', '-m', 'Add the verify skill');

    const env = Object.fromEntries(helpers(p, 'env').stdout.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
    assert.equal(env.VERIFY_SLOT, '0');
    assert.equal(env.PORT, env.VERIFY_PORT);
    assert.equal(env.VERIFY_PORT2, String(Number(env.VERIFY_PORT) + 1));
    assert.equal(env.DB_NAME, 'example_shop_test_0');
    assert.equal(env.RUN_FOLDER, path.join(p.env.CLAUDE_CONFIG_DIR, 'stax/runs/example-shop'));

    let r = helpers(p, 'launch');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ready at http:\/\/127\.0\.0\.1:\d+\/health/);
    const page = await (await fetch(`http://127.0.0.1:${env.VERIFY_PORT}/`)).text();
    assert.match(page, /database example_shop_test_0/);
    assert.match(helpers(p, 'launch').stdout, /^already running/);
    assert.equal(helpers(p, 'stop').stdout.trim(), 'stopped');
    await assert.rejects(fetch(`http://127.0.0.1:${env.VERIFY_PORT}/health`));

    r = helpers(p, 'run', 'formal');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /-- syntax: pass/);
    assert.match(r.stdout, /run formal: 1 pass, 0 fail/);
    assert.match(helpers(p, 'run', 'behaviour').stdout, /run behaviour: 0 pass, 0 fail \(none configured\)/);

    r = helpers(p, 'exec', '--', 'node -e "console.log(process.env.DB_NAME)"');
    assert.equal(r.stdout.trim(), 'example_shop_test_0');

    r = helpers(p, 'evidence-dir', 'ACME-12');
    assert.equal(r.status, 0, r.stderr);
    const sha = git(p.repo, 'rev-parse', 'HEAD');
    assert.equal(r.stdout.trim(), path.join(env.RUN_FOLDER, 'evidence', 'ACME-12', sha));
    assert.ok(fs.existsSync(path.join(r.stdout.trim(), 'screenshots')));
    assert.ok(fs.existsSync(path.join(r.stdout.trim(), 'logs')));
    fs.writeFileSync(path.join(r.stdout.trim(), 'logs', 'old.txt'), 'x');
    assert.ok(fs.existsSync(path.join(helpers(p, 'evidence-dir', 'ACME-12').stdout.trim(), 'logs', 'old.txt')), 'kept without --fresh');
    assert.ok(!fs.existsSync(path.join(helpers(p, 'evidence-dir', 'ACME-12', '--fresh').stdout.trim(), 'logs', 'old.txt')), 'emptied with --fresh');
    assert.ok(!fs.existsSync(path.join(p.repo, 'evidence')), 'nothing written into the repo');

    fs.appendFileSync(path.join(p.repo, 'server.mjs'), '// change\n');
    r = helpers(p, 'evidence-dir', 'ACME-12');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /uncommitted changes to tracked files/);
    assert.equal(helpers(p, 'evidence-dir', '../x').status, 2);

    r = helpers(p, 'cleanup');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /dropped example_shop_test_0/);
    assert.match(r.stdout, /slot 0 released/);
    const table = JSON.parse(fs.readFileSync(path.join(env.RUN_FOLDER, 'helpers.json'), 'utf8'));
    assert.deepEqual(table.slots, {});
    assert.ok(!fs.existsSync(path.join(p.env.FIXTURE_DB_DIR, 'example_shop_test_0.db')));
  });

  test('file credentials reach the app and the drive step by name, and are written nowhere', () => {
    const p = project('web-app');
    const d = makeVerifier(p).doctor;
    assert.equal(d.status, 0, d.stdout);
    assert.match(d.stdout, /ok {3}credential TEST_API_TOKEN set in \.env\.test/);
    git(p.repo, 'add', '.claude');
    git(p.repo, 'commit', '-q', '-m', 'Add the verify skill');
    const outputs = [d.stdout, d.stderr];
    const keep = (r) => (outputs.push(r.stdout, r.stderr), r);

    const bundle = keep(helpers(p, 'evidence-dir', 'ACME-12')).stdout.trim();
    assert.equal(keep(helpers(p, 'launch')).status, 0);
    // The drive step as the generated skill documents it: one single-quoted argument.
    const authed = keep(helpers(p, 'exec', '--', 'curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $TEST_API_TOKEN" http://127.0.0.1:$PORT/whoami'));
    assert.equal(authed.stdout, '200', 'the token reached both the app and the drive command');
    const anon = keep(helpers(p, 'exec', '--', 'curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/whoami'));
    assert.equal(anon.stdout, '401');
    fs.writeFileSync(path.join(bundle, 'logs', 'api-01-whoami.txt'), `GET /whoami -> ${authed.stdout}\n`);
    keep(helpers(p, 'env'));
    keep(helpers(p, 'run', 'formal'));
    keep(helpers(p, 'cleanup'));

    for (const value of [FAKE_TOKEN, SECRET_VALUE]) {
      assert.deepEqual(filesContaining(path.join(p.repo, '.claude'), value), [], 'not in any generated file');
      assert.deepEqual(filesContaining(path.join(p.env.CLAUDE_CONFIG_DIR, 'stax'), value), [], 'not in the run folder or evidence');
      for (const o of outputs) assert.ok(!o.includes(value), 'not in any helper output');
    }
  });

  test('a credential missing from its file fails the doctor by name', () => {
    const p = project('web-app');
    fs.writeFileSync(path.join(p.repo, '.env.test'), 'TEST_USER_EMAIL=user@example.org\nTEST_USER_PASSWORD=\n');
    const d = makeVerifier(p).doctor;
    assert.equal(d.status, 1);
    assert.match(d.stdout, /FAIL credential TEST_USER_PASSWORD set in \.env\.test: no TEST_USER_PASSWORD= line with a value in \.env\.test/);
    assert.match(d.stdout, /FAIL credential TEST_API_TOKEN set in \.env\.test: no TEST_API_TOKEN= line/);
    assert.match(d.stdout, /ok {3}credential TEST_USER_EMAIL set in \.env\.test/);
  });

  test('two worktrees of one project get different slots, ports and databases', () => {
    const p = project('web-app');
    assert.equal(makeVerifier(p).doctor.status, 0);
    git(p.repo, 'add', '.claude');
    git(p.repo, 'commit', '-q', '-m', 'Add the verify skill');
    const second = path.join(path.dirname(p.repo), 'second');
    git(p.repo, 'worktree', 'add', '-q', second);
    // Copied in, as worktree.copy does for every ticket worktree.
    fs.copyFileSync(path.join(p.repo, '.env.test'), path.join(second, '.env.test'));
    const envOf = (cwd) => Object.fromEntries(run(process.execPath, ['.claude/skills/verify/helpers.mjs', 'env'], { cwd, env: p.env }).stdout.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
    const a = envOf(p.repo);
    const b = envOf(second);
    assert.notEqual(a.VERIFY_SLOT, b.VERIFY_SLOT);
    assert.notEqual(a.PORT, b.PORT);
    assert.notEqual(a.DB_NAME, b.DB_NAME);
    assert.equal(a.RUN_FOLDER, b.RUN_FOLDER, 'worktrees share one run folder');
    const d = run(process.execPath, ['.claude/skills/verify/helpers.mjs', 'doctor'], { cwd: second, env: p.env });
    assert.equal(d.status, 0, d.stdout);
    assert.match(d.stdout, new RegExp(`database ${b.DB_NAME} rebuilt`));
    helpers(p, 'cleanup');
    run(process.execPath, ['.claude/skills/verify/helpers.mjs', 'cleanup'], { cwd: second, env: p.env });
  });
});

describe('CLI tool: make-verifier end to end', () => {
  test('doctor runs the smoke command and passes; launch is refused; exec drives it', () => {
    const p = project('cli-tool');
    const { doctor } = makeVerifier(p);
    assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
    assert.match(doctor.stdout, /ok {3}smoke "node cli\.mjs --help"/);
    assert.match(doctor.stdout, /draft mark removed/);

    const launch = helpers(p, 'launch');
    assert.equal(launch.status, 2);
    assert.match(launch.stderr, /no long-running app/);

    let r = helpers(p, 'exec', '--', 'node', 'cli.mjs', '--name', 'Ada Lovelace');
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'Hello, Ada Lovelace');
    r = helpers(p, 'exec', '--', 'node', 'cli.mjs');
    assert.equal(r.status, 2, 'the exit code of the driven command is passed through');

    assert.match(helpers(p, 'env').stdout, /^VERIFY_SLOT=0\nRUN_FOLDER=/);
    assert.equal(helpers(p, 'db', 'setup').status, 2);
    assert.match(helpers(p, 'cleanup').stdout, /slot 0 released/);
  });

  test('a failing smoke command fails the doctor', () => {
    const p = project('cli-tool');
    const spec = JSON.parse(fs.readFileSync(p.spec, 'utf8'));
    spec.smoke = 'node cli.mjs';
    p.spec = path.join(tmp('spec'), 'verify.json');
    fs.writeFileSync(p.spec, JSON.stringify(spec));
    const { doctor } = makeVerifier(p);
    assert.equal(doctor.status, 1);
    assert.match(doctor.stdout, /FAIL smoke "node cli\.mjs": exited 2/);
    assert.match(doctor.stdout, /--name is required/);
  });

  test('a missing prerequisite is reported by name', () => {
    const p = project('cli-tool');
    const spec = JSON.parse(fs.readFileSync(p.spec, 'utf8'));
    spec.prerequisites.push({ name: 'example-missing-tool', check: 'example-missing-tool --version' });
    p.spec = path.join(tmp('spec'), 'verify.json');
    fs.writeFileSync(p.spec, JSON.stringify(spec));
    const { doctor } = makeVerifier(p);
    assert.equal(doctor.status, 1);
    assert.match(doctor.stdout, /ok {3}prerequisite node/);
    assert.match(doctor.stdout, /FAIL prerequisite example-missing-tool/);
  });

  test('helpers with a broken verify.json fail loudly', () => {
    const p = project('cli-tool');
    assert.equal(makeVerifier(p).doctor.status, 0);
    fs.writeFileSync(path.join(p.repo, '.claude/skills/verify/verify.json'), '{ not json');
    const r = helpers(p, 'env');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /verify\.json is not valid JSON/);
  });
});
