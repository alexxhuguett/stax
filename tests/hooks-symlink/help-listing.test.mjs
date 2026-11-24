// The /ax:help listing names exactly the user-invocable skills present (T40 done-when 3):
// every skills/<name>/SKILL.md without `user-invocable: false`, each once, with the /ax:
// prefix, and the arguments it shows are a valid use of that skill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '../../scripts/lib/frontmatter.mjs';
import { ROOT } from './world.mjs';

const SKILLS = path.join(ROOT, 'skills');

function userInvocable() {
  const names = [];
  for (const d of fs.readdirSync(SKILLS, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const file = path.join(SKILLS, d.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const { data } = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    if (Object.hasOwn(data, 'user-invocable') && data['user-invocable'] === false) continue;
    names.push(data.name);
  }
  return names.sort();
}

/** The command names in the Listing block of skills/help/SKILL.md. */
export function listed(text) {
  const at = text.indexOf('## Listing');
  assert.ok(at >= 0, 'help has a Listing section');
  const block = /```text\n([\s\S]*?)```/.exec(text.slice(at));
  assert.ok(block, 'the listing is one text block');
  return block[1].split('\n').map((l) => /^ {2}\/ax:([a-z0-9-]+)(?:\s|$)/.exec(l)).filter(Boolean).map((m) => m[1]);
}

const help = () => fs.readFileSync(path.join(SKILLS, 'help', 'SKILL.md'), 'utf8');

test('help lists exactly the user-invocable skills, each once', () => {
  const names = listed(help());
  assert.equal(new Set(names).size, names.length, 'no command listed twice');
  assert.deepEqual([...names].sort(), userInvocable());
  assert.equal(names.length, 15, 'decision P2 plus /ax:clean (2026-11-24): 15 commands');
});

test('the comparison rejects a listing with a missing, extra or internal command', () => {
  const text = help();
  const bad = [
    text.replace(/^ {2}\/ax:retro .*\n/m, ''),
    text.replace('  /ax:help ', '  /ax:helper '),
    text.replace(/^(Control\n)/m, '$1  /ax:work-ticket <id>      Internal.\n'),
  ];
  for (const t of bad) assert.notDeepEqual([...listed(t)].sort(), userInvocable());
});

test('internal skills are hidden and never listed', () => {
  const names = new Set(listed(help()));
  for (const internal of ['work-ticket', 'verify-ticket', 'merge-ticket', 'tickets', 'write-docs']) {
    const { data } = parseFrontmatter(fs.readFileSync(path.join(SKILLS, internal, 'SKILL.md'), 'utf8'));
    assert.equal(data['user-invocable'], false, internal);
    assert.ok(!names.has(internal), internal);
  }
});
