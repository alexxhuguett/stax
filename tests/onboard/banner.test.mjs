// The onboarding banner (decision 2026-11-25, "onboarding gets a wizard look"): it exists,
// its wordmark is plain ASCII of at most 60 columns, so it lines up in any monospace
// terminal, and the progress bars of its step table are all the same width.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const bannerPath = path.join(root, 'skills/onboard/banner.md');

function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `banner.md has a "## ${heading}" section`);
  const rest = text.slice(start + 1);
  const next = rest.indexOf('\n## ', 1);
  return next === -1 ? rest : rest.slice(0, next);
}

function firstFence(text) {
  const m = /^```[a-z]*\n([\s\S]*?)\n```$/m.exec(text);
  assert.ok(m, 'the section has a fenced block');
  return m[1].split('\n');
}

test('banner.md exists and is linked from the onboard skill', () => {
  assert.ok(fs.existsSync(bannerPath));
  assert.match(fs.readFileSync(path.join(root, 'skills/onboard/SKILL.md'), 'utf8'), /\]\(banner\.md\)/);
});

test('the banner is plain ASCII, at most 60 columns, with the version filled in', () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8'));
  const lines = firstFence(section(fs.readFileSync(bannerPath, 'utf8'), 'Banner'));
  const blank = lines.indexOf('');
  assert.ok(blank >= 3, 'a wordmark of at least three lines, then a blank line');
  const wordmark = lines.slice(0, blank);
  assert.ok(wordmark.some((l) => l.includes('{version}')), 'the wordmark carries {version}');
  for (const raw of wordmark) {
    const line = raw.replace('{version}', version);
    assert.match(line, /^[\x20-\x7e]*$/, `wordmark line is printable ASCII: ${JSON.stringify(line)}`);
    assert.ok(line.length <= 60, `wordmark line is ${line.length} columns: ${JSON.stringify(line)}`);
    assert.equal(line, line.trimEnd(), 'no trailing spaces, which some renderers drop');
  }
  for (const line of lines) assert.ok([...line].length <= 60, `banner line within 60 columns: ${line}`);
});

test('every progress bar is 20 cells, filled in proportion to the step', () => {
  const rows = section(fs.readFileSync(bannerPath, 'utf8'), 'Step header').split('\n').filter((l) => /^\| [45] \|/.test(l));
  assert.equal(rows.length, 2, 'a row for 5 steps and one for 4');
  for (const row of rows) {
    const steps = Number(row[2]);
    const bars = [...row.matchAll(/`([━░]+)`/g)].map((m) => m[1]);
    assert.equal(bars.length, steps);
    bars.forEach((bar, i) => {
      assert.equal([...bar].length, 20);
      assert.equal([...bar].filter((c) => c === '━').length, Math.round((20 * (i + 1)) / steps));
    });
  }
});
