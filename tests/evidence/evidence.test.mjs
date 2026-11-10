// Tests for scripts/evidence.mjs. Secrets here are obviously fake values built from parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  bundleDir,
  createBundle,
  validateVerdict,
  summarize,
  scrubBundle,
  finishBundle,
  SECTIONS,
  SUMMARY_MAX_LINES,
} from '../../scripts/evidence.mjs';
import { compileExtraPatterns } from '../../scripts/scrub.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../../scripts/evidence.mjs');
const VALID = fs.readFileSync(path.join(here, 'fixtures', 'valid-verdict.md'), 'utf8');
const SHA = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a';
const FAKE_TOKEN = 'gh' + 'p_' + 'FAKE0'.repeat(8);

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stax-evidence-'));
}

const set = (text, key, value) => text.replace(new RegExp(`^${key}: .*$`, 'm'), `${key}: ${value}`);
const messages = (v) => v.errors.map((e) => e.message).join('\n');

// ---- Validation ----

test('the contract example verdict is valid', () => {
  const v = validateVerdict(VALID);
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
});

test('each missing section fails, naming the section', () => {
  for (const name of SECTIONS) {
    const without = VALID.replace(new RegExp(`^## ${name}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm'), '');
    assert.ok(!without.includes(`## ${name}\n`), name);
    const v = validateVerdict(without);
    assert.equal(v.ok, false, name);
    assert.match(messages(v), new RegExp(`missing section "## ${name}"`), name);
  }
});

test('sections out of order, unknown, duplicated or empty fail', () => {
  const swapped = VALID.replace('## Not verified\nNone.\n', '').replace('## Header', '## Not verified\nNone.\n\n## Header');
  assert.match(messages(validateVerdict(swapped)), /out of order/);
  assert.match(messages(validateVerdict(`${VALID}\n## Extra\ntext\n`)), /unknown section "## Extra"/);
  assert.match(messages(validateVerdict(`${VALID}\n## Not verified\nNone.\n`)), /appears twice/);
  assert.match(messages(validateVerdict(VALID.replace('## Not verified\nNone.', '## Not verified\n'))), /"## Not verified" is empty/);
});

test('a heading inside a code fence is not a section', () => {
  const fenced = VALID.replace('## Not verified\nNone.', '## Not verified\n```text\n## Extra\n```');
  assert.equal(validateVerdict(fenced).ok, true, messages(validateVerdict(fenced)));
});

test('frontmatter errors: missing, unknown and wrong-typed keys, with lines', () => {
  const missing = validateVerdict(VALID.replace(/^tokens: .*\n/m, ''));
  assert.match(messages(missing), /"tokens" is missing/);
  const unknown = validateVerdict(VALID.replace('tampering: clean', 'tampering: clean\nreviewer: jane'));
  assert.match(messages(unknown), /unknown frontmatter key "reviewer"/);
  assert.equal(unknown.errors[0].line, 19);
  const cases = [
    ['commit', '"3f2a9c1"', /"commit" must be the full 40-character/],
    ['round', '3', /"round" must be 1 or 2/],
    ['date', '2026-11-10', /"date" must be a quoted UTC timestamp/],
    ['cost_usd', '"$3.40"', /"cost_usd"/],
    ['doctor', 'skipped', /"doctor" must be pass, fail or n\/a/],
    ['verdict', 'maybe', /"verdict" must be pass or fail/],
    ['tampering', 'none', /"tampering" must be clean or found/],
    ['duration_min', '"48"', /"duration_min" must be an integer/],
  ];
  for (const [k, val, re] of cases) assert.match(messages(validateVerdict(set(VALID, k, val))), re, k);
  assert.equal(validateVerdict(set(VALID, 'round', '3')).errors[0].line, 4);
});

test('frontmatter errors: no frontmatter, or YAML outside the subset', () => {
  assert.equal(validateVerdict('## Header\nx\n').ok, false);
  const bad = validateVerdict(VALID.replace('round: 1', 'round: [1]'));
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].line, 4);
});

test('counts must add up and match the item blocks', () => {
  assert.match(messages(validateVerdict(set(VALID, 'items_total', '3'))), /items_total is 3/);
  const swapped = set(set(VALID, 'items_pass', '0'), 'items_taste', '2');
  assert.match(messages(validateVerdict(swapped)), /1 items are marked pass, but items_pass is 0/);
  const noStatus = VALID.replace('**pass.**', 'passed');
  assert.match(messages(validateVerdict(noStatus)), /item 1 has no status/);
  assert.match(messages(validateVerdict(VALID.replace('### 1. Typing', '### Typing'))), /must be "### <number>. <item>"/);
});

test('verdict pass rules and doctor n/a with an L2 item', () => {
  assert.match(messages(validateVerdict(set(VALID, 'tampering', 'found'))), /verdict pass is not allowed: tampering is not clean/);
  assert.match(messages(validateVerdict(set(VALID, 'formal_fail', '1'))), /formal_fail is not 0/);
  assert.match(messages(validateVerdict(set(VALID, 'doctor', 'n/a'))), /doctor is n\/a, but item 1 is checked at layer L2/);
  const docsOnly = set(VALID.replace('Layer L1 + L2.', 'Layer L1.'), 'doctor', 'n/a');
  assert.equal(validateVerdict(docsOnly).ok, true, messages(validateVerdict(docsOnly)));
});

// ---- Summary ----

test('the summary of the contract example', () => {
  const s = summarize(validateVerdict(VALID));
  assert.equal(
    s,
    [
      'ACME-12 pass on 3f2a9c1 (round 1, 48 min)',
      'Done when: 1 pass, 0 fail, 0 not verified, 1 taste',
      'Formal: 212 pass, 0 fail',
      'Tampering: clean',
      'Taste 2: the empty-result message reads well: type "zzz" on /orders',
      `Bundle: evidence/ACME-12/${SHA}/`,
    ].join('\n'),
  );
});

function manyItems(n) {
  const blocks = [];
  for (let i = 1; i <= n; i++) blocks.push(`### ${i}. Item number ${i}\nLayer L1. **fail.** The test item-${i} fails.\n`);
  let t = VALID.replace(/## Done when\n[\s\S]*?(?=## Formal checks)/, `## Done when\n${blocks.join('\n')}\n`);
  t = set(set(set(set(t, 'items_total', String(n)), 'items_pass', '0'), 'items_fail', String(n)), 'items_taste', '0');
  return set(set(t, 'verdict', 'fail'), 'tampering', 'found').replace(/## Tampering check\n[^\n]*\n[^\n]*\n/, '## Tampering check\nThe test file tests/a.test.mjs lost two assertions.\n');
}

test('the summary is at most 15 lines; extra items fold into "... k more"', () => {
  for (const n of [1, 10, 11, 25]) {
    const v = validateVerdict(manyItems(n));
    assert.equal(v.ok, true, messages(v));
    const lines = summarize(v).split('\n');
    assert.ok(lines.length <= SUMMARY_MAX_LINES, `${n} items: ${lines.length} lines`);
    assert.equal(lines[3], 'Tampering: The test file tests/a.test.mjs lost two assertions.');
    assert.equal(lines.at(-1), `Bundle: evidence/ACME-12/${SHA}/`);
    if (n <= 10) {
      assert.equal(lines.length, 5 + n);
      assert.equal(lines[4], 'Fail 1: Item number 1: The test item-1 fails');
    } else {
      assert.equal(lines.length, 15);
      assert.equal(lines.at(-2), `... ${n - 9} more in the bundle`);
    }
  }
});

// ---- Bundle folder ----

test('createBundle never overwrites an earlier round unless asked to', () => {
  const run = tmp();
  const dir = createBundle(run, 'ACME-12', SHA);
  fs.writeFileSync(path.join(dir, 'verdict.md'), 'round 1');
  assert.throws(() => createBundle(run, 'ACME-12', SHA), /already exists.*--replace/);
  assert.equal(fs.readFileSync(path.join(dir, 'verdict.md'), 'utf8'), 'round 1');
  // A second round on a new commit gets its own folder; round 1 stays.
  const other = createBundle(run, 'ACME-12', 'a'.repeat(40));
  assert.notEqual(other, dir);
  assert.equal(fs.readFileSync(path.join(dir, 'verdict.md'), 'utf8'), 'round 1');
});

test('the L2 check reads only the layer field; an item needs one', () => {
  const proofMentionsL2 = set(VALID.replace('Layer L1 + L2.', 'Layer L1.').replace('typed "10042".', 'typed "10042" (the L2 drive was skipped: no app).'), 'doctor', 'n/a');
  assert.equal(validateVerdict(proofMentionsL2).ok, true, messages(validateVerdict(proofMentionsL2)));
  assert.match(messages(validateVerdict(VALID.replace('Layer L1 + L2. ', ''))), /item 1 has no layer/);
});

test('bundleDir and createBundle use the full SHA; --replace redoes a re-run', () => {
  const run = tmp();
  assert.equal(bundleDir(run, 'ACME-12', SHA), path.join(run, 'evidence', 'ACME-12', SHA));
  assert.throws(() => bundleDir(run, 'ACME-12', '3f2a9c1'), /full 40-character/);
  assert.throws(() => bundleDir(run, '../x', SHA), /not a ticket id/);
  const dir = createBundle(run, 'ACME-12', SHA);
  assert.ok(fs.statSync(path.join(dir, 'screenshots')).isDirectory());
  assert.ok(fs.statSync(path.join(dir, 'logs')).isDirectory());
  fs.writeFileSync(path.join(dir, 'logs', 'old.txt'), 'old');
  createBundle(run, 'ACME-12', SHA, { replace: true });
  assert.equal(fs.existsSync(path.join(dir, 'logs', 'old.txt')), false);
});

function bundleWith(files) {
  const run = tmp();
  const dir = createBundle(run, 'ACME-12', SHA);
  for (const [rel, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), content);
  return dir;
}

test('scrubBundle scrubs every text file, skips images, reports no secret', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  const dir = bundleWith({
    'verdict.md': VALID,
    'logs/console.txt': `token ${FAKE_TOKEN}\n`,
    'logs/network.txt': 'Authorization: Bearer fake-value-0000\n',
    'screenshots/01-a.png': png,
  });
  const r = scrubBundle(dir);
  assert.deepEqual(r, [
    { file: path.join('logs', 'console.txt'), id: 'github-token', line: 1 },
    { file: path.join('logs', 'network.txt'), id: 'authorization-header', line: 1 },
  ]);
  assert.ok(!JSON.stringify(r).includes(FAKE_TOKEN));
  assert.equal(fs.readFileSync(path.join(dir, 'logs', 'console.txt'), 'utf8'), 'token [REDACTED:github-token]\n');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'screenshots', '01-a.png')), png);
  assert.equal(fs.readFileSync(path.join(dir, 'verdict.md'), 'utf8'), VALID);
});

test('scrubBundle uses extra domain patterns and fails loudly on non-text files', () => {
  const extra = compileExtraPatterns([{ name: 'example-internal-token', pattern: 'exm_[A-Za-z0-9]{24}' }]);
  const dir = bundleWith({ 'logs/a.txt': `x ${'ex' + 'm_' + 'FAKE0'.repeat(5).slice(0, 24)}` });
  assert.deepEqual(scrubBundle(dir, extra).map((r) => r.id), ['example-internal-token']);
  const bad = bundleWith({ 'logs/dump.bin': Buffer.from([0xff, 0xfe, 0x00]) });
  assert.throws(() => scrubBundle(bad), /not UTF-8 text/);
});

test('finishBundle: scrubs, validates, checks ticket and commit, summarises', () => {
  const ok = finishBundle(bundleWith({ 'verdict.md': VALID, 'logs/console.txt': FAKE_TOKEN }));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.summary.split('\n')[0], 'ACME-12 pass on 3f2a9c1 (round 1, 48 min)');
  assert.equal(ok.redactions.length, 1);

  const other = finishBundle(bundleWith({ 'verdict.md': set(VALID, 'ticket', 'ACME-13') }));
  assert.match(other.errors.map((e) => e.message).join('\n'), /folder is for ACME-12/);
  const missing = finishBundle(bundleWith({}));
  assert.match(missing.errors[0].message, /verdict.md is missing/);
  assert.throws(() => finishBundle(tmp()), /not a bundle folder/);
});

// ---- Command line ----

test('CLI: create, validate and finish', () => {
  const run = tmp();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(run, 'no-config') };
  const c = spawnSync(process.execPath, [SCRIPT, 'create', '--run-folder', run, '--ticket', 'ACME-12', '--commit', SHA], { encoding: 'utf8', env });
  assert.equal(c.status, 0, c.stderr);
  const dir = c.stdout.trim();
  fs.writeFileSync(path.join(dir, 'verdict.md'), VALID);
  fs.writeFileSync(path.join(dir, 'logs', 'console.txt'), `x ${FAKE_TOKEN}`);

  const f = spawnSync(process.execPath, [SCRIPT, 'finish', dir], { encoding: 'utf8', env });
  assert.equal(f.status, 0, f.stdout + f.stderr);
  assert.ok(f.stdout.split('\n').filter(Boolean).length <= SUMMARY_MAX_LINES);
  assert.match(f.stderr, /github-token at logs\/console.txt line 1/);
  assert.ok(!f.stderr.includes(FAKE_TOKEN) && !f.stdout.includes(FAKE_TOKEN));

  const badPath = path.join(run, 'bad.md');
  fs.writeFileSync(badPath, VALID.replace('## Formal checks', '## Formal'));
  const v = spawnSync(process.execPath, [SCRIPT, 'validate', badPath], { encoding: 'utf8', env });
  assert.equal(v.status, 1);
  assert.match(v.stdout, /bad\.md:\d+: error: missing section "## Formal checks"/);

  const again = spawnSync(process.execPath, [SCRIPT, 'create', '--run-folder', run, '--ticket', 'ACME-12', '--commit', SHA], { encoding: 'utf8', env });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
  assert.ok(fs.existsSync(path.join(dir, 'verdict.md')), 'round 1 is kept');
  const replaced = spawnSync(process.execPath, [SCRIPT, 'create', '--run-folder', run, '--ticket', 'ACME-12', '--commit', SHA, '--replace'], { encoding: 'utf8', env });
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(fs.existsSync(path.join(dir, 'verdict.md')), false);

  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage:/);
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'create', '--ticket', 'A'], { encoding: 'utf8' }).status, 2);
  const shortSha = spawnSync(process.execPath, [SCRIPT, 'create', '--run-folder', run, '--ticket', 'A', '--commit', 'abc1234'], { encoding: 'utf8' });
  assert.equal(shortSha.status, 1);
});
