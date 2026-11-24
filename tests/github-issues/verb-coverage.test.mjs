// Every verb of docs/contracts/verbs.md has a row in every adapter doc (GitHub, plain
// files) and in the adapter template, so a verb added to the contract can't be left
// unmapped.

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
  for (const v of ['find ready', 'claim', 'heartbeat', 'read start-here', 'open PR', 'mark PR ready', 'CI status', 'merge']) {
    assert.ok(verbs.includes(v), `verbs.md should list ${v}`);
  }
});

for (const file of ['adapters/github-issues/ADAPTER.md', 'adapters/plain-files/ADAPTER.md', 'adapters/TEMPLATE.md']) {
  test(`${file} maps every contract verb`, () => {
    const mapped = tableVerbs(file);
    const missing = contractVerbs().filter((v) => !mapped.has(v));
    assert.deepEqual(missing, [], `${file} has no row for: ${missing.join(', ')}`);
  });
}

test('open PR takes a draft input in the contract', () => {
  const row = read('docs/contracts/verbs.md').split('\n').find((l) => l.startsWith('| `open PR` |'));
  assert.ok(row && /\bdraft\b/.test(row), 'the open PR row of verbs.md names no draft input');
});

test('merge is the code host\'s merge commit, never a rebase or a fast-forward', () => {
  const gh = read('adapters/github-issues/ADAPTER.md').split('\n').find((l) => l.startsWith('| `merge` |'));
  assert.ok(gh, 'the GitHub adapter has no merge row');
  assert.match(gh, /gh pr merge <PR> --repo <space> --merge --match-head-commit <head>/);
  assert.doesNotMatch(gh, /--squash --|--rebase --|git push origin <commit>/);
  const plain = read('adapters/plain-files/ADAPTER.md').split('\n').find((l) => l.startsWith('| `merge` |'));
  assert.match(plain, /--no-ff/);
});
