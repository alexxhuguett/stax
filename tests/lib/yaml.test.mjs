import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml, YamlError } from '../../scripts/lib/yaml.mjs';

const y = (lines) => parseYaml(lines.join('\n'));

// Asserts that parsing fails with a YamlError on the given line, and that the
// message names the line and matches `pattern` (what is unsupported).
function rejects(lines, line, pattern) {
  assert.throws(
    () => y(lines),
    (err) => {
      assert.ok(err instanceof YamlError, `expected YamlError, got ${err}`);
      assert.equal(err.line, line, `wrong line in: ${err.message}`);
      assert.match(err.message, new RegExp(`\\bline ${line}\\b`));
      assert.match(err.message, pattern);
      return true;
    },
  );
}

describe('accepted constructs', () => {
  test('block mapping with plain values', () => {
    assert.deepEqual(y(['id: ACME-12', 'title: Fix the login page']), {
      id: 'ACME-12',
      title: 'Fix the login page',
    });
  });

  test('keys may use letters, digits, underscores and hyphens', () => {
    assert.deepEqual(y(['a_b-1: x', 'Z9: z']), { 'a_b-1': 'x', Z9: 'z' });
  });

  test('nested mappings by indentation', () => {
    assert.deepEqual(y(['a:', '  b:', '    c: 1', '  d: 2', 'e: 3']), {
      a: { b: { c: 1 }, d: 2 },
      e: 3,
    });
  });

  test('a key with nothing under it is null', () => {
    assert.deepEqual(y(['a:', 'b: 1']), { a: null, b: 1 });
  });

  test('block sequence of scalars', () => {
    assert.deepEqual(y(['owns:', '  - skills/', '  - "a b"', '  - 3']), {
      owns: ['skills/', 'a b', 3],
    });
  });

  test('block sequence at the same indentation as its key', () => {
    assert.deepEqual(y(['owns:', '- a', '- b', 'next: 1']), { owns: ['a', 'b'], next: 1 });
  });

  test('top-level block sequence', () => {
    assert.deepEqual(y(['- a', '- b']), ['a', 'b']);
  });

  test('block sequence of mappings', () => {
    assert.deepEqual(
      y(['items:', '  - id: ACME-1', '    state: open', '  - id: ACME-2', '    tags: [x]']),
      { items: [{ id: 'ACME-1', state: 'open' }, { id: 'ACME-2', tags: ['x'] }] },
    );
  });

  test('sequence item holding a nested block', () => {
    assert.deepEqual(y(['- id: 1', '  sub:', '    - a', '-', '  k: v']), [
      { id: 1, sub: ['a'] },
      { k: 'v' },
    ]);
  });

  test('empty sequence item is null', () => {
    assert.deepEqual(y(['- a', '-', '- c']), ['a', null, 'c']);
  });

  test('plain strings keep their text', () => {
    assert.deepEqual(
      y(['version: 0.1.0-dev', 'date: 2026-11-10', 'glob: t/**', 'url: https://example.org/a', 'v: v1.5']),
      {
        version: '0.1.0-dev',
        date: '2026-11-10',
        glob: 't/**',
        url: 'https://example.org/a',
        v: 'v1.5',
      },
    );
  });

  test('plain strings may contain inner spaces, colons not followed by space, and hashes not preceded by space', () => {
    assert.deepEqual(y(['a: one two  three', 'b: x:y', 'c: issue#4']), {
      a: 'one two  three',
      b: 'x:y',
      c: 'issue#4',
    });
  });

  test('integers', () => {
    assert.deepEqual(y(['a: 0', 'b: 42', 'c: -7', 'd: +3']), { a: 0, b: 42, c: -7, d: 3 });
  });

  test('booleans and null', () => {
    assert.deepEqual(y(['a: true', 'b: false', 'c: null', 'd: ~']), {
      a: true,
      b: false,
      c: null,
      d: null,
    });
  });

  test('single-quoted strings, with doubled quote as escape', () => {
    assert.deepEqual(y(["a: 'it''s # not a comment'", "b: ''", "c: 'true'"]), {
      a: "it's # not a comment",
      b: '',
      c: 'true',
    });
  });

  test('double-quoted strings with standard escapes', () => {
    assert.deepEqual(y(['a: "say \\"hi\\"\\\\ \\n\\t."', 'b: ""', 'c: "42"']), {
      a: 'say "hi"\\ \n\t.',
      b: '',
      c: '42',
    });
  });

  test('flow sequence of scalars on one line', () => {
    assert.deepEqual(y(['a: [x, 2, "c d", \'e, f\', true, null]']), {
      a: ['x', 2, 'c d', 'e, f', true, null],
    });
  });

  test('empty flow sequence and empty flow mapping', () => {
    assert.deepEqual(y(['a: []', 'b: {}', 'c: [ ]', 'd: { }']), { a: [], b: {}, c: [], d: {} });
  });

  test('comments on their own line and after a value', () => {
    assert.deepEqual(
      y(['# heading comment', 'a: 1 # trailing', '  # indented comment', 'b: "x # y" # real', 'c: [a, b] # list']),
      { a: 1, b: 'x # y', c: ['a', 'b'] },
    );
  });

  test('blank lines are ignored', () => {
    assert.deepEqual(y(['', 'a: 1', '', '', 'b: 2', '']), { a: 1, b: 2 });
  });

  test('a single leading document marker is allowed', () => {
    assert.deepEqual(y(['---', 'a: 1']), { a: 1 });
  });

  test('empty document is null', () => {
    assert.equal(parseYaml(''), null);
    assert.equal(parseYaml('# only a comment\n'), null);
  });

  test('CRLF line endings and a byte order mark', () => {
    assert.deepEqual(parseYaml('﻿a: 1\r\nb: [x]\r\n'), { a: 1, b: ['x'] });
  });

  test('UTF-8 text', () => {
    assert.deepEqual(y(['a: café ≤ 1024', 'b: "ünïcode"']), { a: 'café ≤ 1024', b: 'ünïcode' });
  });

  test('tabs inside a value are kept', () => {
    assert.deepEqual(y(['a: "x\ty"']), { a: 'x\ty' });
  });

  test('startLine option shifts reported line numbers', () => {
    assert.throws(
      () => parseYaml('a: 1\nb: &x 2', { startLine: 10 }),
      (err) => err.line === 11 && /line 11\b/.test(err.message),
    );
  });
});

describe('rejected constructs', () => {
  test('tabs in indentation', () => rejects(['a:', '\tb: 1'], 2, /tab/i));
  test('anchors', () => rejects(['a: &anchor 1'], 1, /anchor/i));
  test('anchors on a sequence item', () => rejects(['- a', '- &x b'], 2, /anchor/i));
  test('aliases', () => rejects(['a: 1', 'b: *anchor'], 2, /alias/i));
  test('tags', () => rejects(['a: !!str 1'], 1, /tag/i));
  test('literal block scalars', () => rejects(['a: 1', 'b: |', '  text'], 2, /block scalar/i));
  test('folded block scalars', () => rejects(['b: >-', '  text'], 1, /block scalar/i));
  test('multiple documents', () => rejects(['a: 1', '---', 'b: 2'], 2, /multiple documents|document marker/i));
  test('document end marker', () => rejects(['a: 1', '...'], 2, /document marker/i));
  test('directives', () => rejects(['%YAML 1.2', 'a: 1'], 1, /directive/i));
  test('flow mappings with content', () => rejects(['a: {b: 1}'], 1, /flow mapping/i));
  test('multi-line flow sequences', () => rejects(['a: [x,', '  y]'], 1, /multi-line flow sequence/i));
  test('nested flow collections', () => rejects(['a: [x, [y]]'], 1, /nested flow/i));
  test('empty item in a flow sequence', () => rejects(['a: [x, , y]'], 1, /empty item/i));
  test('text after a flow sequence', () => rejects(['a: [x] y'], 1, /after the flow sequence/i));
  test('complex keys', () => rejects(['? a', ': b'], 1, /complex key/i));
  test('keys outside the allowed characters', () => rejects(['a.b: 1'], 1, /key/i));
  test('keys with spaces', () => rejects(['my key: 1'], 1, /key/i));
  test('quoted keys', () => rejects(['"a": 1'], 1, /quoted key/i));
  test('duplicate keys', () => rejects(['a: 1', 'b: 2', 'a: 3'], 3, /duplicate key "a"/i));
  test('duplicate keys in a nested mapping', () =>
    rejects(['top:', '  x: 1', '  x: 2'], 3, /duplicate key "x"/i));
  test('inconsistent indentation in a mapping', () => rejects(['a:', '    b: 1', '  c: 2'], 3, /indentation/i));
  test('unexpected deeper indentation', () => rejects(['a: 1', '  b: 2'], 2, /indentation/i));
  test('unterminated double-quoted string', () => rejects(['a: "abc', '  def"'], 1, /unterminated/i));
  test('unterminated single-quoted string', () => rejects(["a: 'abc"], 1, /unterminated/i));
  test('text after a quoted string', () => rejects(['a: "x" y'], 1, /after the quoted string/i));
  test('unsupported escapes in double quotes', () => rejects(['a: "\\u0041"'], 1, /escape/i));
  test('a colon-space inside a plain value', () => rejects(['a: b: c'], 1, /": "/));
  test('a line that is not key: value', () => rejects(['a: 1', 'just text'], 2, /key: value/));
  test('a key without a space after the colon', () => rejects(['a:1'], 1, /key: value/));
  test('a sequence item where a key was expected', () => rejects(['a: 1', '- b'], 2, /sequence item/i));
  test('a key where a sequence item was expected', () => rejects(['- a', 'b: 1'], 2, /sequence item/i));
  test('reserved indicators', () => rejects(['a: @x'], 1, /reserved/i));
  // Other YAML parsers read these as numbers or booleans; the subset refuses
  // to guess and asks for quotes instead.
  test('floats', () => rejects(['a: 1', 'b: 1.5'], 2, /number format/i));
  test('exponents and hex numbers', () => rejects(['a: 0x1F'], 1, /number format/i));
  test('integers with a leading zero', () => rejects(['a: 007'], 1, /leading zero/i));
  test('YAML 1.1 style booleans', () => rejects(['a: yes'], 1, /ambiguous/i));
  test('capitalised booleans and nulls', () => rejects(['a: True'], 1, /ambiguous/i));
  test('flow sequence items are checked too', () => rejects(['a: [x, 1.5]'], 1, /number format/i));
});

// Keys that name Object.prototype members must become ordinary own properties:
// never dropped, never a prototype, always caught as duplicates.
describe('keys named like Object.prototype members', () => {
  const own = (json) => JSON.parse(json); // JSON.parse defines "__proto__" as an own key

  for (const key of ['__proto__', 'constructor', 'prototype']) {
    test(`${key} as a top-level key is an own property`, () => {
      const data = y([`${key}: 1`, 'b: 2']);
      assert.deepEqual(Object.keys(data), [key, 'b']);
      assert.ok(Object.prototype.hasOwnProperty.call(data, key));
      assert.equal(Object.getPrototypeOf(data), Object.prototype);
      assert.deepEqual(data, own(`{"${key}": 1, "b": 2}`));
    });

    test(`${key} as a nested key holding a block is an own property`, () => {
      const data = y(['top:', `  ${key}:`, '    polluted: true']);
      assert.equal(Object.getPrototypeOf(data.top), Object.prototype);
      assert.equal(Object.keys(data.top).length, 1);
      assert.deepEqual(data.top, own(`{"${key}": {"polluted": true}}`));
      assert.equal({}.polluted, undefined);
    });

    test(`${key} inside a sequence item mapping is an own property`, () => {
      const data = y([`- ${key}: x`]);
      assert.deepEqual(data, [own(`{"${key}": "x"}`)]);
    });

    test(`${key} repeated is a duplicate key`, () =>
      rejects([`${key}: 1`, `${key}: 2`], 2, new RegExp(`duplicate key "${key}"`)));

    test(`${key} repeated in a nested mapping is a duplicate key`, () =>
      rejects(['top:', `  ${key}:`, '    a: 1', `  ${key}: 2`], 4, new RegExp(`duplicate key "${key}"`)));
  }

  test('a nested __proto__ block does not change the result prototype', () => {
    const data = y(['__proto__:', '  polluted: true']);
    assert.equal(data.polluted, undefined);
    assert.deepEqual(Object.keys(data), ['__proto__']);
  });
});

test('a comment inside a one-line flow sequence gets an accurate error', () =>
  rejects(['a: [x #y]'], 1, /comment inside a flow sequence/i));

test('a comment after a quoted flow item gets an accurate error', () =>
  rejects(['a: ["x" #y]'], 1, /comment inside a flow sequence/i));

test('an unclosed flow sequence followed by a comment is still multi-line', () =>
  rejects(['a: [x, y # more below'], 1, /multi-line flow sequence/i));

test('errors are YamlError instances with a line property', () => {
  try {
    parseYaml('a: *x');
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err instanceof Error);
    assert.equal(err.name, 'YamlError');
    assert.equal(err.line, 1);
  }
});
