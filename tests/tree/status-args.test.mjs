// T54: /ax:status never puts the typed argument into a shell command (the T53 rule). The
// skill matches it against the grammar in prose; only a matched value, which holds only
// [A-Za-z0-9 _-], reaches a command; anything else prints the usage and runs nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseScope, USAGE } from '../../skills/status/scripts/status.mjs';
import { ROOT, scratch } from './fixtures.mjs';

const DIR = path.join(ROOT, 'skills', 'status');
const ST = path.join(DIR, 'scripts', 'status.mjs');
const docs = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => [f, fs.readFileSync(path.join(DIR, f), 'utf8')]);

test('grep: no fenced block in skills/status/ holds $ARGUMENTS, and no command takes ARG', () => {
  for (const [f, text] of docs()) {
    for (const block of text.match(/^```[^\n]*\n[\s\S]*?^```/gm) ?? []) assert.ok(!block.includes('$ARGUMENTS'), `${f}: $ARGUMENTS in a fenced block`);
    assert.doesNotMatch(text, /\bST (?:scope|show) ['"]?ARG\b/, `${f}: the typed argument goes into a command`);
    assert.doesNotMatch(text, /scope "'"/, `${f}: a command built from the typed text`);
  }
  const skill = fs.readFileSync(path.join(DIR, 'SKILL.md'), 'utf8');
  assert.match(skill, /Check the argument, with no command/);
  assert.match(skill, /`\[A-Za-z0-9 _-\]`/);
  assert.match(skill, /ST show 'SCOPE'/);
  // The usage the skill prints in prose is the script's usage, word for word.
  assert.ok(fs.readFileSync(path.join(DIR, 'commands.md'), 'utf8').includes(`\`\`\`text\n${USAGE}\n\`\`\``));
});

test('valid input: each scope matches, and a matched value holds only [A-Za-z0-9 _-]', () => {
  for (const [arg, want] of [['', { kind: 'overview' }], ['wave 2', { kind: 'wave', wave: 2 }], [' ACME-12 ', { kind: 'id', id: 'ACME-12' }], ['agents', { kind: 'agents' }], ['digest', { kind: 'digest' }], ['A_1', { kind: 'id', id: 'A_1' }]]) {
    assert.deepEqual(parseScope(arg), want, arg);
  }
  // Every printable ASCII character alone and in a word: whatever matches is safe in single quotes.
  for (let c = 0x20; c < 0x7f; c++) {
    for (const s of [String.fromCharCode(c), `T1${String.fromCharCode(c)}`, `wave ${String.fromCharCode(c)}`]) {
      if (parseScope(s)) assert.match(s.trim(), /^[A-Za-z0-9 _-]*$/, JSON.stringify(s));
    }
  }
});

test('invalid input: the shell probes are refused and run nothing', () => {
  const s = scratch();
  const marker = path.join(s.root, 'X');
  for (const arg of [`'$(touch ${marker})'`, `'; touch ${marker} #`, `$(touch ${marker})`, `\`touch ${marker}\``, "it's", 'wave x', 'T1 T2', '--json']) {
    assert.equal(parseScope(arg), null, arg);
    // Passed as one argv word, never through a shell: the usage, exit 2, nothing read or run.
    const r = spawnSync(process.execPath, [ST, 'show', arg, '--tickets', s.dir, '--find-ready', `touch '${marker}'`], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 2, arg);
    assert.match(r.stderr, /nothing was read/, arg);
    assert.ok(r.stderr.includes(USAGE), arg);
    assert.equal(fs.existsSync(marker), false, arg);
  }
});
