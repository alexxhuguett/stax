// The CI workflow runs only on pushes to dev and main and on pull requests (decision
// 2026-11-11, "Nobody pushes without a passing check").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../scripts/lib/yaml.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = path.resolve(here, '../../.github/workflows/check.yml');

test('the workflow triggers only on dev, main and pull requests', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8');
  // `on` is a typed word the stax YAML subset refuses as a key. Rename exactly that one
  // top-level line, then read the whole file with the stax reader.
  const onLines = text.split('\n').filter((l) => l === 'on:');
  assert.equal(onLines.length, 1, 'expected exactly one top-level "on:" line');
  const data = parseYaml(text.replace(/^on:$/m, 'on_:'));
  assert.deepEqual(Object.keys(data), ['name', 'on_', 'permissions', 'jobs']);
  assert.deepEqual(data.on_, { push: { branches: ['dev', 'main'] }, pull_request: null });
  assert.ok(!text.includes('t/**'), 'ticket branches must not trigger CI');
  assert.equal(data.jobs.check.steps.at(-1).run, 'node scripts/check.mjs');
});
