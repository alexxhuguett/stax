// The session hooks are convenience hooks: whatever breaks, they exit 0 and block nothing
// (P4). These tests break the installation itself: a module missing, an unknown hook name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOOKS, makeWorld, spawnHook } from './helpers.mjs';

/** A copy of hooks/session/ in a plugin tree without scripts/ (so scripts/lib/yaml.mjs is missing). */
function brokenInstall(w, { drop = [] } = {}) {
  const dir = path.join(w.base, 'plugin', 'hooks', 'session');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(HOOKS)) {
    if (f.endsWith('.mjs') && !drop.includes(f)) fs.copyFileSync(path.join(HOOKS, f), path.join(dir, f));
  }
  return path.join(dir, 'run.mjs');
}

for (const name of ['session-start', 'heartbeat']) {
  test(`${name}: a missing shared module exits 0 with a note on stderr`, (t) => {
    const w = makeWorld();
    t.after(w.cleanup);
    w.config();
    const run = brokenInstall(w);
    const payload = name === 'heartbeat' ? w.workerPayload() : w.startPayload();
    const r = spawnHook(name, payload, { CLAUDE_CONFIG_DIR: w.configDir, TMPDIR: w.base }, run);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, new RegExp(`ax ${name}: skipped, the hook failed \\(convenience hooks fail open\\)`));
    assert.match(r.stderr, /yaml\.mjs/);
  });

  test(`${name}: the hook module itself missing exits 0`, (t) => {
    const w = makeWorld();
    t.after(w.cleanup);
    const run = brokenInstall(w, { drop: [`${name}.mjs`, 'constants.mjs'] });
    const r = spawnHook(name, '{}', { CLAUDE_CONFIG_DIR: w.configDir }, run);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /fail open/);
  });
}

test('an unknown or missing hook name exits 0', (t) => {
  const w = makeWorld();
  t.after(w.cleanup);
  for (const args of [['nope'], []]) {
    const r = spawnHook(args[0], '{}', {});
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /unknown hook/);
  }
});
