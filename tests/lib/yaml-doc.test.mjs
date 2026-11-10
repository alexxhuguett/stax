// The grammar in docs/conventions.md ("The stax YAML subset") and the exported
// constants in scripts/lib/yaml.mjs must be the same text. Every exported RegExp must
// be written in the doc as `NAME = /source/flags`, and every such line in the doc
// must equal the code.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from '../../scripts/lib/yaml.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const doc = fs.readFileSync(path.join(root, 'docs/conventions.md'), 'utf8');
const start = doc.indexOf('## The stax YAML subset');
const end = doc.indexOf('\n## ', start + 1);
const section = doc.slice(start, end === -1 ? undefined : end);

const constants = Object.entries(yaml).filter(([, v]) => v instanceof RegExp);

// Every `NAME = /.../flags` written in the section.
function definitions(name) {
  const re = new RegExp(String.raw`\b${name}\s*=\s*(/.*?/[dgimsuyv]*)(?=[\s\x60]|$)`, 'gm');
  return [...section.matchAll(re)].map((m) => m[1]);
}

// The one-line definition of a helper production such as CHAR or WORD.
function production(name) {
  const m = new RegExp(String.raw`^${name}\s*=\s*(\S+)`, 'm').exec(section);
  assert.ok(m, `${name} is not defined in docs/conventions.md`);
  return m[1];
}

describe('docs/conventions.md quotes the grammar constants of yaml.mjs (T03)', () => {
  test('the section exists and the code exports grammar constants', () => {
    assert.ok(start !== -1, 'missing "## The stax YAML subset"');
    assert.ok(constants.length >= 10, `only ${constants.length} exported RegExp constants`);
  });

  for (const [name, re] of constants) {
    test(`${name} is written in the doc exactly as in the code`, () => {
      const found = definitions(name);
      assert.ok(found.length > 0, `${name} is not written as "${name} = /.../" in docs/conventions.md`);
      for (let literal of found) {
        if (name === 'TEXT_RE') {
          // The doc writes TEXT_RE with the WORD and CHAR productions; expand them.
          const word = production('WORD').replaceAll('CHAR', production('CHAR'));
          literal = literal.replaceAll('WORD', word);
        }
        assert.equal(literal, String(re), `${name} in the doc differs from the code`);
      }
    });
  }

  test('the doc states the safe-integer range of INT_RE', () => {
    assert.match(section, /INT_RE = \/\^\(\?:0\|-\?\[1-9\]\[0-9\]\*\)\$\/`\s+\*\*and\*\* `Number\.isSafeInteger\(Number\(value\)\)`/);
    assert.match(section, /-9007199254740991 to\s+9007199254740991/);
  });

  test('the doc no longer says any character is allowed inside quotes', () => {
    assert.doesNotMatch(section, /any char(?:acter)? (?:is allowed|except)/i);
  });
});
