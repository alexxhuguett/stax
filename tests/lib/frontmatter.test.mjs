import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, FrontmatterError } from '../../scripts/lib/frontmatter.mjs';
import { YamlError } from '../../scripts/lib/yaml.mjs';

test('splits frontmatter and body', () => {
  const md = ['---', 'name: example', 'tags:', '  - a', '  - b', '---', '# Title', '', 'Body.'].join('\n');
  const { data, body, bodyLine } = parseFrontmatter(md);
  assert.deepEqual(data, { name: 'example', tags: ['a', 'b'] });
  assert.equal(body, '# Title\n\nBody.');
  assert.equal(bodyLine, 7);
});

test('empty frontmatter gives an empty object', () => {
  const { data, body } = parseFrontmatter('---\n---\nText\n');
  assert.deepEqual(data, {});
  assert.equal(body, 'Text\n');
});

test('handles CRLF line endings and a byte order mark', () => {
  const { data, body } = parseFrontmatter('﻿---\r\nname: x\r\n---\r\nBody\r\n');
  assert.deepEqual(data, { name: 'x' });
  assert.equal(body, 'Body\r\n');
});

test('missing frontmatter is an error on line 1', () => {
  assert.throws(
    () => parseFrontmatter('# Title\n\nNo frontmatter.'),
    (err) => err instanceof FrontmatterError && err.line === 1 && /missing frontmatter/i.test(err.message),
  );
});

test('unterminated frontmatter is an error naming the opening line', () => {
  assert.throws(
    () => parseFrontmatter('---\nname: x\n# Title\n'),
    (err) => err instanceof FrontmatterError && err.line === 1 && /unterminated/i.test(err.message),
  );
});

test('YAML errors report the line number in the whole file', () => {
  assert.throws(
    () => parseFrontmatter('---\nname: x\ndescription: |\n  text\n---\n'),
    (err) => err instanceof YamlError && err.line === 3 && /line 3\b/.test(err.message),
  );
});

test('frontmatter that is not a mapping is an error', () => {
  assert.throws(
    () => parseFrontmatter('---\n- a\n- b\n---\n'),
    (err) => err instanceof FrontmatterError && err.line === 2 && /mapping/i.test(err.message),
  );
});

test('keys named like Object.prototype members stay own properties', () => {
  const { data } = parseFrontmatter('---\nname: x\n__proto__:\n  polluted: true\nconstructor: c\n---\n');
  assert.deepEqual(Object.keys(data), ['name', '__proto__', 'constructor']);
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
  assert.equal(data.polluted, undefined);
  assert.equal(data.name, 'x');
  assert.equal(data.constructor, 'c');
});
