// Run with `node --test` by doctor.test.mjs, never by the check (no .test.mjs suffix):
// a test that launches the web app and then fails (LEAK_MODE=fail) or hangs until it is
// killed (LEAK_MODE=hang), to prove that no app outlives the test that started it.
// Writes { port, pids, test, runner } to LEAK_PROBE_OUT once the app answers: the app's
// port and pids, this test process and the `node --test` runner above it.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PORT_BASE, git, helpers, makeVerifier, project, stopAllApps } from '../helpers.mjs';

afterEach(() => stopAllApps());

test('launches the app, then fails or hangs', async () => {
  const p = project('web-app');
  assert.equal(makeVerifier(p).doctor.status, 0);
  git(p.repo, 'add', '.claude');
  git(p.repo, 'commit', '-q', '-m', 'Add the verify skill');
  const r = helpers(p, 'launch');
  assert.equal(r.status, 0, r.stderr);
  const pids = fs.readdirSync(p.env.FIXTURE_PID_DIR).map(Number);
  fs.writeFileSync(process.env.LEAK_PROBE_OUT, JSON.stringify({ port: PORT_BASE, pids, test: process.pid, runner: process.ppid }));
  if (process.env.LEAK_MODE === 'hang') await new Promise(() => setInterval(() => {}, 1000));
  assert.fail('a test failing while its app runs');
});
