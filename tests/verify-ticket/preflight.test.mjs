// Tests for skills/verify-ticket/scripts/preflight.mjs. Run: node --test tests/verify-ticket/preflight.test.mjs
// It sits next to the script because this skill's ticket owns only skills/verify-ticket/;
// moving it to tests/verify-ticket/ (so that scripts/check.mjs runs it) is a follow-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkInputs, checkStamp, resolveRunFolder, ID_RE, SHA_RE } from '../../skills/verify-ticket/scripts/preflight.mjs';
import { renderEvidenceFormat, staxVersion } from '../../skills/make-verifier/scripts/render.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../skills/verify-ticket/scripts/preflight.mjs');
const SHA = '3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a';
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('one valid input is accepted and echoed', () => {
  const r = run('inputs', 'ACME-12', SHA);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `inputs: ok ACME-12 ${SHA}\n`);
  assert.equal(r.stderr, '');
});

test('one invalid input stops with a one-line usage message and no output', () => {
  const r = run('inputs', 'ACME-12', SHA.slice(0, 7));
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^verify-ticket: .*not a full 40-character lowercase commit SHA; nothing was done\. usage: /);
});

test('the usage message is one line whatever the rejected input holds', () => {
  const nasty = ['T21\n', '\nT21', 'T21\r\nx', 'T\u2028x', 'T\u2029x', 'T\u0085x', 'T\tx', 'T\u001b[2Jx', `${'x'.repeat(500)}!`, '\n'.repeat(50)];
  for (const v of nasty) {
    for (const args of [[v, SHA], ['T21', v]]) {
      const r = run('inputs', ...args);
      assert.equal(r.status, 2, JSON.stringify(args));
      assert.equal(r.stdout, '');
      assert.ok(r.stderr.endsWith('\n'), JSON.stringify(args));
      const body = r.stderr.slice(0, -1);
      assert.doesNotMatch(body, /[\n\r\u2028\u2029\u0085]/, JSON.stringify(args));
      assert.ok(body.length < 400, `message too long for ${JSON.stringify(args)}`);
    }
  }
});

test('ids the evidence script would refuse are refused here too', () => {
  for (const id of ['_T21', '-T21', 'T.21']) assert.notEqual(checkInputs([id, SHA]), null, id);
  assert.equal(checkInputs(['T21', SHA]), null);
});

// Reference matchers written from the grammar in the brief, character by character,
// independent of the regexes in the script.
// The id grammar is what both tickets.md and evidence.mjs accept: a letter or digit first.
const ALNUM = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789');
const ID_CHARS = new Set([...ALNUM, '_', '-']);
const HEX = new Set('0123456789abcdef');
const refId = (s) => s.length > 0 && ALNUM.has(s[0]) && [...s].every((c) => ID_CHARS.has(c));
const refSha = (s) => s.length === 40 && [...s].every((c) => HEX.has(c));

function candidates() {
  const probes = ['', ' ', '\t', '\n', '\u00a0', '\u200b', '\u2028', '.', '/', ':', '#', '@', 'é', 'A', 'z', '0', '9', '_', '-', 'F', 'g', 'G'];
  const ids = ['ACME-12', 'T21', '34', '_', '-', 'a_b-C9'];
  const shas = [SHA, SHA.toUpperCase(), SHA.slice(0, 39), `${SHA}0`, SHA.slice(0, 7)];
  for (const p of probes) {
    ids.push(p, `ACME${p}12`, `${p}ACME`, `ACME${p}`);
    shas.push(`${SHA.slice(0, 20)}${p}${SHA.slice(21)}`, `${p}${SHA}`, `${SHA}${p}`, `${SHA.slice(1)}${p}`);
  }
  return { ids, shas };
}

test('the accepted grammar matches a reference built from it, on generated inputs', () => {
  const { ids, shas } = candidates();
  for (const id of ids) assert.equal(ID_RE.test(id), refId(id), `id ${JSON.stringify(id)}`);
  for (const sha of shas) assert.equal(SHA_RE.test(sha), refSha(sha), `sha ${JSON.stringify(sha)}`);
  for (const id of ids) {
    for (const sha of shas) {
      assert.equal(checkInputs([id, sha]) === null, refId(id) && refSha(sha), `${JSON.stringify(id)} ${JSON.stringify(sha)}`);
    }
  }
});

test('anything but exactly two inputs is refused', () => {
  assert.notEqual(checkInputs([]), null);
  assert.notEqual(checkInputs(['ACME-12']), null);
  assert.notEqual(checkInputs([`ACME-12 ${SHA}`]), null);
  assert.notEqual(checkInputs(['ACME-12', SHA, '2']), null);
  assert.notEqual(checkInputs(['ACME-12', 3]), null);
  assert.equal(run('inputs').status, 2);
});

test('run folder: override, ~ and default', () => {
  assert.equal(resolveRunFolder('/x/runs', 'p', {}, '/home/u'), '/x/runs');
  assert.equal(resolveRunFolder('~/r', 'p', {}, '/home/u'), '/home/u/r');
  assert.throws(() => resolveRunFolder('rel/r', 'p', {}, '/home/u'), /absolute/);
  assert.equal(resolveRunFolder(null, 'example-app', { CLAUDE_CONFIG_DIR: '/c' }, '/home/u'), '/c/stax/runs/example-app');
  assert.throws(() => resolveRunFolder(null, '..', {}, '/home/u'), /folder name/);
});

test('stamp: current, other version, changed contracts, missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-ticket-stamp-'));
  try {
    const v = staxVersion();
    fs.writeFileSync(path.join(dir, 'evidence-format.md'), renderEvidenceFormat());
    assert.deepEqual(checkStamp(dir), { current: true, line: `stamp: current (stax ${v})` });

    fs.writeFileSync(path.join(dir, 'evidence-format.md'), renderEvidenceFormat().replace(`stax-version: ${v} -->`, 'stax-version: 0.0.1 -->'));
    const old = checkStamp(dir);
    assert.equal(old.current, false);
    assert.match(old.line, /stamped 0\.0\.1, installed stax is .*re-run make-verifier/);

    fs.writeFileSync(path.join(dir, 'evidence-format.md'), `${renderEvidenceFormat()}\nold text\n`);
    assert.match(checkStamp(dir).line, /contracts changed since; re-run make-verifier/);

    fs.writeFileSync(path.join(dir, 'evidence-format.md'), '# Evidence format\n');
    assert.match(checkStamp(dir).line, /no stax-version stamp/);

    fs.rmSync(path.join(dir, 'evidence-format.md'));
    assert.match(checkStamp(dir).line, /is missing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
