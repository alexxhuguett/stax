// Shared setup for the make-verifier end-to-end tests: throwaway fixture projects, the
// render and helper commands, and the guarantee that no app a test starts outlives it.
//
// Leak-proofing, in four layers:
// 1. stopAllApps() (run by the test file after each test, and on exit) kills every app
//    a project started, whether or not the test got to its own cleanup.
// 2. The fixture app records its pid in the project's FIXTURE_PID_DIR, so layer 1 finds
//    it even when the generated helpers lost track of it.
// 3. The fixture app watches FIXTURE_WATCH_PIDS: the test process and every ancestor of
//    it (the `node --test` runner, scripts/check.mjs, the shell that started it, ...). It
//    exits by itself as soon as any of them is gone, so killing any process of the run,
//    the top one alone or the whole group, leaves no listener.
// 4. The test process watches the same ancestors: when one is gone it stops its apps
//    and exits, so a hung test does not keep the test process (and through it the
//    runner) alive after its run was killed.
// Ports are picked free per run, never a fixed base, so parallel runs cannot collide.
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
export const SECRET_VALUE = 'fixture-secret-value-7f3a9';
export const FAKE_TOKEN = 'fake-api-token-3c9e1d77b2';

// Every file under `dir` (recursively) whose content includes `needle`.
export function filesContaining(dir, needle) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.join(d.parentPath ?? d.path, d.name))
    .filter((f) => fs.readFileSync(f, 'utf8').includes(needle));
}

export function tmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `stax-mv-${prefix}-`)));
}

// The timeout only stops a hung step; a doctor run on a busy machine can take long.
const STEP_TIMEOUT_MS = 10 * 60_000;

export function run(cmd, args, { cwd, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: STEP_TIMEOUT_MS });
  assert.equal(r.signal, null, `${cmd} ${args.join(' ')} was stopped (${r.signal}) after the ${STEP_TIMEOUT_MS} ms hang guard`);
  return r;
}

export function git(cwd, ...args) {
  const r = run('git', ['-c', 'user.name=Example', '-c', 'user.email=dev@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** True when nothing listens on the port. */
export const portFree = (port) => new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', () => resolve(false));
  srv.listen(port, () => srv.close(() => resolve(true)));
});

// Slots 0 and 1 at 2 ports each: 4 ports, all free when the file starts.
async function freePortBase(count = 4) {
  for (let i = 0; i < 200; i++) {
    const base = 20000 + 4 * Math.floor(Math.random() * 7000);
    const free = await Promise.all(Array.from({ length: count }, (_, k) => portFree(base + k)));
    if (free.every(Boolean)) return base;
  }
  throw new Error('no 4 free ports found');
}
export const PORT_BASE = await freePortBase();

// This process and its ancestors, up to but not including pid 1.
function ancestry(pid) {
  const out = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '';
  const parent = new Map(out.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)));
  const chain = [];
  for (let p = pid; p > 1 && !chain.includes(p); p = parent.get(p) ?? 0) chain.push(p);
  return chain;
}
/** The processes whose end ends this run: this one and its ancestors. */
export const RUN_PIDS = ancestry(process.pid);

// Every 500 ms: if any ancestor is gone (or a zombie), stop our apps and exit.
const ancestors = RUN_PIDS.slice(1);
if (ancestors.length > 0) {
  setInterval(() => {
    const r = spawnSync('ps', ['-o', 'pid=,stat=', '-p', ancestors.join(',')], { encoding: 'utf8' });
    if (r.error || r.stdout === undefined) return; // cannot tell: keep running
    const live = new Set(r.stdout.trim().split('\n').map((l) => l.trim().split(/\s+/)).filter(([, st]) => st && !st.startsWith('Z')).map(([p]) => Number(p)));
    if (ancestors.some((p) => !live.has(p))) {
      stopAllApps();
      process.exit(1);
    }
  }, 500).unref();
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

const projects = new Set();

/** Kills every fixture app this project started (pids from its FIXTURE_PID_DIR). */
export function stopApps(p) {
  const dir = p.env.FIXTURE_PID_DIR;
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    // Only our own app: a pid file left by a killed app may name a reused pid by now.
    const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? '';
    if (cmd.includes('server.mjs')) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    fs.rmSync(path.join(dir, name), { force: true });
  }
}

export function stopAllApps() {
  for (const p of projects) stopApps(p);
}
process.on('exit', stopAllApps);

// A throwaway git repo holding a copy of a fixture project, with its own Claude config dir
// and temp folder (the app log lives there), and its spec on this run's ports.
export function project(fixture, { withEnvFile = true } = {}) {
  const repo = path.join(tmp(fixture), fixture);
  fs.cpSync(path.join(fixtures, fixture), repo, { recursive: true });
  fs.rmSync(path.join(repo, 'spec.json'));
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env.test\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Start');
  // Untracked, never committed: copied into the worktree like a real test env file.
  if (withEnvFile) fs.writeFileSync(path.join(repo, '.env.test'), `TEST_USER_EMAIL=user@example.org\nTEST_USER_PASSWORD=${SECRET_VALUE}\nexport TEST_API_TOKEN="${FAKE_TOKEN}"  # fake, for tests\n`);
  const env = {
    CLAUDE_CONFIG_DIR: tmp('config'),
    FIXTURE_DB_DIR: tmp('db'),
    TMPDIR: tmp('tmp'),
    FIXTURE_PID_DIR: tmp('pids'),
    FIXTURE_WATCH_PIDS: RUN_PIDS.join(','),
  };
  const spec = JSON.parse(fs.readFileSync(path.join(fixtures, fixture, 'spec.json'), 'utf8'));
  if (spec.ports) spec.ports.base = PORT_BASE;
  const specFile = path.join(tmp('spec'), 'spec.json');
  fs.writeFileSync(specFile, JSON.stringify(spec, null, 2));
  const p = { repo, env, spec: specFile };
  projects.add(p);
  return p;
}

export function mv(p, ...args) {
  return run(process.execPath, [renderScript, ...args], { cwd: p.repo, env: p.env });
}

export function helpers(p, ...args) {
  return run(process.execPath, [path.join(p.repo, '.claude/skills/verify/helpers.mjs'), ...args], { cwd: p.repo, env: p.env });
}

// The make-verifier steps up to and including the first doctor run.
export function makeVerifier(p) {
  const settings = JSON.parse(mv(p, 'settings').stdout);
  const staged = path.join(tmp('stage'), 'verify');
  let r = mv(p, 'render', '--spec', p.spec, '--target', settings.verify_skill, '--out', staged);
  assert.equal(r.status, 0, r.stderr);
  r = mv(p, 'diff', '--staged', staged, '--installed', settings.verify_skill_abs);
  assert.match(r.stdout, /diff: 5 file\(s\) would change/);
  r = mv(p, 'install', '--staged', staged, '--to', settings.verify_skill_abs);
  assert.equal(r.status, 0, r.stderr);
  return { settings, doctor: mv(p, 'doctor', '--skill', settings.verify_skill_abs) };
}

export const skillText = (p) => fs.readFileSync(path.join(p.repo, '.claude/skills/verify/SKILL.md'), 'utf8');
