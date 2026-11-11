// make-verifier end to end on two fixture projects (a web app and a CLI tool):
// read settings, render, install, run the doctor once (draft mark removed only on a
// pass), then the generated helpers: slots, launch, exec, evidence folder, cleanup.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FAKE_TOKEN, SECRET_VALUE, filesContaining, git, helpers, makeVerifier, mv, pidAlive, portFree,
  project, run, skillText, stopAllApps, tmp,
} from './helpers.mjs';

// Whatever a test did or failed to do, no app it started outlives it.
afterEach(() => stopAllApps());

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

describe('no app outlives the test that started it', () => {
  const probe = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'leak-probe.mjs');
  // A nested `node --test` must not report into this one (as scripts/check.mjs does).
  const probeEnv = (mode, out) => {
    const env = { ...process.env, LEAK_MODE: mode, LEAK_PROBE_OUT: out };
    delete env.NODE_TEST_CONTEXT;
    return env;
  };
  // Polls until check() holds; generous, since a loaded machine is slow to reap processes.
  async function waitFor(check, ms) {
    const end = Date.now() + ms;
    for (;;) {
      if (await check()) return true;
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const killIfCommand = (pid, needle) => {
    const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? '';
    if (cmd.includes(needle)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  };
  const gone = async ({ port, pids }) => pids.every((pid) => !pidAlive(pid)) && (await portFree(port));

  test('a test that fails while its app runs leaves no process and no listener', async () => {
    const out = path.join(tmp('probe'), 'out.json');
    const r = spawnSync(process.execPath, ['--test', probe], { env: probeEnv('fail', out), encoding: 'utf8', timeout: 10 * 60_000 });
    assert.equal(r.status, 1, 'the probe test fails, as intended');
    assert.match(r.stdout, /a test failing while its app runs/);
    const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.ok(seen.pids.length >= 1, 'the app was running');
    assert.ok(await waitFor(() => gone(seen), 60_000), `app ${seen.pids} still running or port ${seen.port} still taken`);
  });

  test('killing only the top process of a run while a test hangs leaves no runner, test process or app', async () => {
    const out = path.join(tmp('probe'), 'out.json');
    // The top process starts the runner the way scripts/check.mjs does.
    const top = `require('node:child_process').spawnSync(process.execPath, ['--test', ${JSON.stringify(probe)}], { stdio: 'inherit' })`;
    const child = spawn(process.execPath, ['-e', top], { env: probeEnv('hang', out), detached: true, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    let seen = null;
    try {
      assert.ok(await waitFor(() => fs.existsSync(out), 5 * 60_000), 'the probe never launched its app');
      seen = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.ok(pidAlive(seen.runner) && pidAlive(seen.test) && !(await portFree(seen.port)), 'runner, test and app are up before the kill');
      process.kill(child.pid, 'SIGKILL'); // the top process only: its children are orphaned
      await exited;
      const allGone = async () => !pidAlive(seen.runner) && !pidAlive(seen.test) && (await gone(seen));
      assert.ok(await waitFor(allGone, 60_000), `left behind: runner ${seen.runner} ${pidAlive(seen.runner)}, test ${seen.test} ${pidAlive(seen.test)}, app ${seen.pids}`);
    } finally {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
      // Whatever survived a failure: only processes that are still ours (pids get reused).
      if (seen) for (const pid of [seen.runner, seen.test]) killIfCommand(pid, 'leak-probe');
      if (seen) for (const pid of seen.pids) killIfCommand(pid, 'server.mjs');
    }
  });

  test('a test run killed outright (SIGKILL) still leaves no process and no listener', async () => {
    const out = path.join(tmp('probe'), 'out.json');
    const child = spawn(process.execPath, ['--test', probe], { env: probeEnv('hang', out), detached: true, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    try {
      assert.ok(await waitFor(() => fs.existsSync(out), 5 * 60_000), 'the probe never launched its app');
      const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.ok(seen.pids.length >= 1 && !(await portFree(seen.port)), 'the app is listening before the kill');
      process.kill(-child.pid, 'SIGKILL'); // the runner and its test process: no cleanup code runs
      await exited;
      assert.ok(await waitFor(() => gone(seen), 60_000), `app ${seen.pids} still running or port ${seen.port} still taken`);
    } finally {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
  });
});
