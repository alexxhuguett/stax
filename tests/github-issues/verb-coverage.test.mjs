// Every verb of docs/contracts/verbs.md has a row in the GitHub adapter and in the
// adapter template, so a verb added to the contract can't be left unmapped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// First-column verbs of a file's tables: lines like "| `find ready` | ...".
const VERB_ROW_RE = /^\| `([A-Za-z][A-Za-z -]*[A-Za-z])` \|/;

function tableVerbs(file) {
  const verbs = new Set();
  for (const line of read(file).split('\n')) {
    const m = VERB_ROW_RE.exec(line);
    if (m) verbs.add(m[1]);
  }
  return verbs;
}

function contractVerbs() {
  const verbs = tableVerbs('docs/contracts/verbs.md');
  verbs.add('stale'); // the T04 contract addition, mapped ahead of its merge
  return [...verbs];
}

test('the contract lists the verbs this check expects', () => {
  const verbs = contractVerbs();
  for (const v of ['find ready', 'claim', 'heartbeat', 'read start-here', 'open PR', 'CI status', 'merge']) {
    assert.ok(verbs.includes(v), `verbs.md should list ${v}`);
  }
});

for (const file of ['adapters/github-issues/ADAPTER.md', 'adapters/TEMPLATE.md']) {
  test(`${file} maps every contract verb`, () => {
    const mapped = tableVerbs(file);
    const missing = contractVerbs().filter((v) => !mapped.has(v));
    assert.deepEqual(missing, [], `${file} has no row for: ${missing.join(', ')}`);
  });
}
