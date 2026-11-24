// Tests for onboard's check-settings.mjs: the contract's own examples pass, and the keys
// added on 2026-11-24 (runtime:, docs.rules, tickets.cap_extra_pct) are checked, the runtime
// section by the runtime's own validator.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../scripts/lib/yaml.mjs';
import { checkSettings } from '../../skills/onboard/scripts/check-settings.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(root, 'skills/onboard/scripts/check-settings.mjs');
const example = (name) => parseYaml(fs.readFileSync(path.join(root, 'docs/contracts/examples', name), 'utf8'));

describe('check-settings: the contract examples', () => {
  test('examples/config.yml is a valid project file', () => {
    assert.deepEqual(checkSettings('project', example('config.yml')), []);
  });
  test('examples/domain.yml is a valid domain file', () => {
    assert.deepEqual(checkSettings('domain', example('domain.yml')), []);
  });
  test('examples/machine.yml is a valid machine file; a project key there is refused', () => {
    assert.deepEqual(checkSettings('machine', example('machine.yml')), []);
    assert.deepEqual(checkSettings('machine', { version: 1, runtime: { max_jobs: 3 } }), ['runtime.max_jobs: not a machine setting (only runtime.capacity, runtime.accounts, runtime.reserved, runtime.slots)']);
    assert.deepEqual(checkSettings('machine', { version: 1, runtime: { capacity: { max_load5: 'high' } } }), ['runtime.capacity.max_load5: expected an integer >= 1']);
  });
  test("onboard's files.md examples are valid", () => {
    const text = fs.readFileSync(path.join(root, 'skills/onboard/files.md'), 'utf8');
    const block = (first) => {
      const start = text.indexOf(first);
      assert.ok(start >= 0, `no block starting with ${first}`);
      return parseYaml(text.slice(start, text.indexOf('\n```', start)));
    };
    assert.deepEqual(checkSettings('project', block('# stax project settings')), []);
    assert.deepEqual(checkSettings('domain', block('# Domain settings for stax')), []);
    assert.deepEqual(checkSettings('machine', block('# stax machine settings')), []);
  });
  test('the project example sets runtime, docs.rules and the ticket cap', () => {
    const d = example('config.yml');
    assert.ok(Object.hasOwn(d, 'runtime'));
    assert.equal(typeof d.docs.rules, 'string');
    assert.equal(d.tickets.cap_extra_pct, 10);
  });
});

describe('check-settings: runtime section', () => {
  const project = (runtime) => ({ version: 1, runtime });

  test('a minimal guard-mode section passes', () => {
    assert.deepEqual(checkSettings('project', project({ guard: { mode: 'quiet', quiet_hours: '00:00-09:00' } })), []);
  });
  test('null and an empty mapping pass (the defaults apply)', () => {
    assert.deepEqual(checkSettings('project', project(null)), []);
    assert.deepEqual(checkSettings('project', project({})), []);
  });
  test('an unknown runtime key is named in full', () => {
    assert.deepEqual(checkSettings('project', project({ max_job: 3 })), ['runtime.max_job: unknown key']);
  });
  test('a bad guard mode and a bad quiet window are both reported', () => {
    const p = checkSettings('project', project({ guard: { mode: 'night', quiet_hours: '0-9' } }));
    assert.deepEqual(p, ['runtime.guard.mode: expected notify or quiet', 'runtime.guard.quiet_hours: expected "HH:MM-HH:MM"']);
  });
  test('full_local_check accepts only idle, never or always', () => {
    assert.deepEqual(checkSettings('project', project({ full_local_check: 'never' })), []);
    assert.deepEqual(checkSettings('project', project({ full_local_check: 'sometimes' })), ['runtime.full_local_check: expected idle, never or always']);
  });
  test('an account without config_dir is refused, as the runtime would refuse it', () => {
    assert.deepEqual(checkSettings('project', project({ accounts: [{ name: 'main' }] })), ['runtime.accounts: every entry needs name and config_dir']);
  });
  test('capacity limits must be whole numbers', () => {
    assert.deepEqual(checkSettings('project', project({ capacity: { max_load5: 'high' } })), ['runtime.capacity.max_load5: expected an integer >= 1']);
  });
  test('runtime is not a domain key', () => {
    const d = { ...example('domain.yml'), runtime: { max_jobs: 2 } };
    assert.deepEqual(checkSettings('domain', d), ['runtime: unknown key']);
  });
});

describe('check-settings: docs.rules and tickets.cap_extra_pct', () => {
  test('docs.rules is a repo-relative path or null', () => {
    assert.deepEqual(checkSettings('project', { version: 1, docs: { rules: 'AGENTS.md' } }), []);
    assert.deepEqual(checkSettings('project', { version: 1, docs: { rules: null } }), []);
    assert.deepEqual(checkSettings('project', { version: 1, docs: { rules: '../rules.md' } }), ['docs.rules: expected a repo-relative path without ".."']);
    assert.deepEqual(checkSettings('project', { version: 1, docs: { rules: '/etc/rules.md' } }), ['docs.rules: expected a repo-relative path without ".."']);
  });
  test('tickets.cap_extra_pct is a whole number of at least 0, or null', () => {
    for (const v of [0, 10, 50, null]) assert.deepEqual(checkSettings('project', { version: 1, tickets: { cap_extra_pct: v } }), [], String(v));
    for (const v of [-1, '10', '10%']) {
      assert.deepEqual(checkSettings('project', { version: 1, tickets: { cap_extra_pct: v } }), ['tickets.cap_extra_pct: expected a whole number of at least 0, or null'], String(v));
    }
  });
  test('an unknown tickets key is an error', () => {
    assert.deepEqual(checkSettings('project', { version: 1, tickets: { cap: 10 } }), ['tickets.cap: unknown key']);
  });
});

describe('check-settings: command line', () => {
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-check-settings-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const write = (name, text) => {
    const f = path.join(tmp, name);
    fs.writeFileSync(f, text);
    return f;
  };

  test('a valid file with a runtime section prints ok and exits 0', () => {
    const f = write('ok.yml', 'version: 1\nruntime:\n  guard:\n    mode: quiet\n    quiet_hours: "00:00-09:00"\n');
    const r = run(['project', f]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `ok ${f}\n`);
  });
  test('a runtime problem exits 1 with one line naming the file and key', () => {
    const f = write('bad.yml', 'version: 1\nruntime:\n  guard:\n    mode: night\n');
    const r = run(['project', f]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `${f}: runtime.guard.mode: expected notify or quiet\n`);
  });
  test('bad usage exits 2', () => {
    assert.equal(run(['project']).status, 2);
    assert.equal(run(['read']).status, 2);
    assert.equal(run(['read', 'a', 'b']).status, 2);
  });
  test('read prints a settings file as JSON, through the stax YAML reader', () => {
    const f = write('read.yml', 'version: 1\ndomain: example-work\n');
    const r = run(['read', f]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { version: 1, domain: 'example-work' });
  });
  test('read of a file outside the YAML subset exits 1 with the file and line', () => {
    const f = write('read-bad.yml', 'version: 1\ndeploy: {commands: []}\n');
    const r = run(['read', f]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, new RegExp(`^${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .*line 2`));
  });
  test('read of a missing file exits 1', () => {
    const r = run(['read', path.join(tmp, 'missing.yml')]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot read: ENOENT/);
  });
});

test('budgets: USD caps accept a quoted decimal, like the runtime', () => {
  assert.deepEqual(checkSettings('project', { version: 1, budgets: { per_day_usd: '12.5', per_ticket_usd: 3 } }), []);
  assert.equal(checkSettings('project', { version: 1, budgets: { per_day_usd: 'lots' } }).length, 1);
});
