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
      y(['items:', '  - id: ACME-1', '    state: open', '  - id: ACME-2', '    tags:', '      - x']),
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
    assert.deepEqual(y(['a: one two  three', 'b: x:y']), {
      a: 'one two  three',
      b: 'x:y',
    });
  });

  test('integers', () => {
    assert.deepEqual(y(['a: 0', 'b: 42', 'c: -7', 'd: 1000000']), { a: 0, b: 42, c: -7, d: 1000000 });
  });

  test('booleans and null', () => {
    assert.deepEqual(y(['a: true', 'b: false', 'c: null']), {
      a: true,
      b: false,
      c: null,
    });
  });

  // Formerly accepted; now rejected because other readers type them.
  test('a signed integer "+3" is rejected', () => rejects(['d: +3'], 1, /quote/i));
  test('"~" is rejected as null', () => rejects(['d: ~'], 1, /quote/i));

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

  test('the exact token [] is an empty list', () => {
    assert.deepEqual(y(['a: []', 'b: [] # none yet']), { a: [], b: [] });
    assert.deepEqual(y(['- []', '- x']), [[], 'x']);
  });

  test('comments on their own line and after a value', () => {
    assert.deepEqual(
      y(['# heading comment', 'a: 1 # trailing', '  # indented comment', 'b: "x # y" # real', 'c: [] # empty list']),
      { a: 1, b: 'x # y', c: [] },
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
    assert.deepEqual(parseYaml('﻿a: 1\r\nb:\r\n  - x\r\n'), { a: 1, b: ['x'] });
  });

  test('UTF-8 text', () => {
    assert.deepEqual(y(['a: café 1024 ünïcode', 'b: "≤ ünïcode"']), { a: 'café 1024 ünïcode', b: '≤ ünïcode' });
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
  test('flow mappings with content', () => rejects(['a: {b: 1}'], 1, /flow collection/i));
  test('multi-line flow sequences', () => rejects(['a: [x,', '  y]'], 1, /flow collection/i));
  test('nested flow collections', () => rejects(['a: [x, [y]]'], 1, /flow collection/i));
  test('empty item in a flow sequence', () => rejects(['a: [x, , y]'], 1, /flow collection/i));
  test('text after a flow sequence', () => rejects(['a: [x] y'], 1, /flow collection/i));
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
  test('flow sequence items are checked too', () => rejects(['a: [x, 1.5]'], 1, /flow collection/i));
});

// Typed plain scalars are plain integers, true, false and null
// only. Every other plain value a YAML 1.1 or 1.2 reader would type as a number,
// boolean or null is rejected with a line-numbered error asking for quotes.
describe('plain values other YAML readers would type', () => {
  const typed = {
    'YAML 1.2 null': ['~', 'Null', 'NULL'],
    'YAML 1.1 null': ['~'],
    'YAML 1.2 bool': ['True', 'TRUE', 'False', 'FALSE'],
    'YAML 1.1 bool': ['y', 'Y', 'n', 'N', 'yes', 'Yes', 'YES', 'no', 'No', 'NO', 'on', 'On', 'ON', 'off', 'Off', 'OFF'],
    'bool and null in any case': ['yEs', 'nO', 'oN', 'oFf', 'TrUe', 'fAlSe', 'nULL'],
    'signed integers': ['+1', '+0', '-0', '+42'],
    'leading-zero integers (1.1 octal)': ['007', '-007', '+007', '00', '0_7', '-0_7'],
    'YAML 1.2 octal': ['0o7', '0o17'],
    'YAML 1.2 hex': ['0x1F', '0x1f', '0xABC', '0xff'],
    'YAML 1.1 hex, signed and underscored': ['-0x1F', '+0x1f', '0x1_F'],
    'YAML 1.1 binary': ['0b1', '0b1_0', '-0b10', '+0b10'],
    'underscore integers (1.1)': ['1_000', '685_230', '-1_000', '+1_000'],
    'sexagesimal integers (1.1)': ['1:30', '190:20:30', '-1:30', '+1:30'],
    'sexagesimal floats (1.1)': ['190:20:30.15', '-190:20:30.15', '1:30.5'],
    'comma-grouped numbers': ['1,000', '-1,000', '+1,000', '1,000.5'],
    'YAML 1.2 floats': ['1.5', '-1.5', '+1.5', '.5', '-.5', '1.', '1e3', '1E3', '-1e-3', '+1.5E+3', '0.0'],
    'YAML 1.1 floats': ['1.5e+3', '6.8523015e+5', '685_230.15', '1.2.3', '.'],
    'infinity and not-a-number': ['.inf', '.Inf', '.INF', '-.inf', '-.Inf', '+.INF', '.nan', '.NaN', '.NAN'],
  };

  for (const [form, values] of Object.entries(typed)) {
    test(`rejects ${form}: ${values.join(' ')}`, () => {
      for (const v of values) {
        rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
        rejects(['- ok', `- ${v}`], 2, /quote/i); // as a sequence item
      }
    });
  }

  test('bare versions are rejected; quoted versions and 0.1.0-dev stay strings', () => {
    rejects(['ok: 1', 'version: 0.1.0'], 2, /quote/i);
    rejects(['ok: 1', 'version: 1.2.3'], 2, /quote/i);
    assert.deepEqual(y(['a: "0.1.0"', "b: '1.2.3'", 'c: 0.1.0-dev']), { a: '0.1.0', b: '1.2.3', c: '0.1.0-dev' });
  });

  test('quoting keeps any of them as text', () => {
    assert.deepEqual(y(['a: "~"', "b: 'yes'", 'c: "0x1F"', 'd: "1_000"', 'e: "1:30"', 'f: "1,000"', 'g: "+1"']), {
      a: '~', b: 'yes', c: '0x1F', d: '1_000', e: '1:30', f: '1,000', g: '+1',
    });
  });

  test('still plain strings', () => {
    const strings = [
      '0.1.0-dev', '2026-11-10', '2026-11-10T10:00:00Z', 't/**', 'ACME-12', 'v1', 'v1.5', '1a', 'a1_000',
      '0x', '0xZZ', '0b2', '0X1F', 'x:30', 'nulls', 'trueish', 'Yesterday', 'e3', 'inf', 'nan',
      'example-org', '1-2', '-x', '--', 'a-', '12px',
    ];
    for (const s of strings) {
      assert.deepEqual(y([`v: ${s}`]), { v: s }, `"${s}" should stay a string`);
    }
  });

  test('plain integers, true, false and null are typed', () => {
    assert.deepEqual(y(['a: 0', 'b: 7', 'c: -7', 'd: 10', 'e: true', 'f: false', 'g: null']), {
      a: 0, b: 7, c: -7, d: 10, e: true, f: false, g: null,
    });
  });
});

describe('plain values that are lone indicators', () => {
  for (const v of ['-', ']', '}', ',', ',x', ']x']) {
    test(`rejects "${v}"`, () => {
      rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
      // "- -" is a valid nested sequence, so the lone "-" is checked after a key only.
      if (v !== '-') rejects(['- ok', `- ${v}`], 2, /quote/i);
    });
  }
});

// The block-only allow-list grammar (docs/conventions.md, "The stax YAML subset").
describe('flow collections', () => {
  test('only the exact token [] is accepted', () => {
    assert.deepEqual(y(['a: []']), { a: [] });
    assert.deepEqual(y(['- []']), [[]]);
  });

  for (const v of ['[ ]', '[a]', '[a, b]', '{}', '{ }', '{a: 1}', '[]x', '[] x', '[#y]', '[x,#y]', '[x, #y]', '[[]]', '[', '{']) {
    test(`rejects "${v}" as a value and as a sequence item`, () => {
      rejects(['ok: 1', `v: ${v}`], 2, /flow collection/i);
      rejects(['- ok', `- ${v}`], 2, /flow collection/i);
    });
  }

  test('brackets and braces inside a plain value are rejected', () => {
    for (const v of ['a]', 'a}', 'x[1]', 'a{b}', 'a[]']) rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
  });

  test('flow collections as keys are rejected', () => {
    rejects(['ok: 1', '[a]: 1'], 2, /flow collection/i);
    rejects(['ok: 1', '{a: 1}: 1'], 2, /flow collection/i);
  });

  test('brackets inside quotes are fine', () => {
    assert.deepEqual(y(['a: "[x, y]"', "b: '{}'"]), { a: '[x, y]', b: '{}' });
  });
});

describe('key grammar: [A-Za-z_][A-Za-z0-9_-]*, not a typed word', () => {
  test('accepted keys', () => {
    assert.deepEqual(Object.keys(y(['a: 1', 'Z: 1', '_x: 1', 'A-b_9: 1', 'a--: 1', 'yesno: 1', 'online: 1', 'null_value: 1'])), [
      'a', 'Z', '_x', 'A-b_9', 'a--', 'yesno', 'online', 'null_value',
    ]);
  });

  for (const k of ['1', '12', '0', '1a', '-a', '-', 'a.b', 'a/b', 'a:b', 'é', 'a$', '~']) {
    test(`rejects key "${k}"`, () => rejects(['ok: 1', `${k}: 1`], 2, /key/i));
  }

  for (const k of ['on', 'On', 'ON', 'off', 'OFF', 'yes', 'Yes', 'no', 'NO', 'y', 'Y', 'n', 'N', 'true', 'True', 'false', 'FALSE', 'null', 'Null', 'nULL']) {
    test(`rejects typed key "${k}"`, () => {
      rejects(['ok: 1', `${k}: 1`], 2, /typed|not allowed/i);
      rejects(['- ok', `- ${k}: 1`], 2, /typed|not allowed/i);
      rejects(['top:', `  ${k}: 1`], 2, /typed|not allowed/i);
    });
  }
});

describe('plain-scalar grammar', () => {
  test('accepted at the boundaries', () => {
    const ok = [
      'a', 'Z', '0a', '_a', '.env', '.claude-plugin/', '/usr/bin', '-x', '--', '-.x', 'é', 'ünï', '名前',
      'a*b+c@d=e%f-g', 'a_b.c/d', 'a:b', 'a:b:c', 'https://example.org/a', 'one two', 'one  two',
      't/**', 'ACME-12', 'v1', '2026-11-10', '2026-11-10T10:00:00Z', '0.1.0-dev', 'npm run migrate:prod',
    ];
    for (const v of ok) assert.deepEqual(y([`v: ${v}`]), { v }, `"${v}" should be a plain string`);
  });

  test('dates stay strings', () => {
    assert.deepEqual(y(['a: 2026-11-10', 'b:', '  - 2026-01-01']), { a: '2026-11-10', b: ['2026-01-01'] });
  });

  test('rejected first characters', () => {
    for (const v of ['+a', '=a', ':a', '(a)', '~a', '$a', '^a', '<a', '\\a', '-', ';a', '.a,b']) {
      rejects(['ok: 1', `v: ${v}`], 2, /quote|sequence item/i);
    }
  });

  test('rejected characters after the first', () => {
    for (const v of ['a,b', 'a(b)', "a'b", 'a"b', 'a!b', 'a?b', 'a&b', 'a$b', 'a~b', 'a;b', 'a#b', 'a<b', 'a>b', 'a|b', 'a\\b', 'a^b', 'a≤b', 'a::b', 'a :b', 'one,two', 'it\'s']) {
      rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
      rejects(['- ok', `- ${v}`], 2, /quote/i);
    }
  });

  test('a tab inside a plain value is rejected', () => rejects(['ok: 1', 'v: a\tb'], 2, /quote/i));

  test('the same values are fine when quoted', () => {
    assert.deepEqual(y(['a: "a,b"', "b: 'it''s'", 'c: "a#b"', 'd: "(x)"', 'e: "~/x"', 'f: "Fix it: now"']), {
      a: 'a,b', b: "it's", c: 'a#b', d: '(x)', e: '~/x', f: 'Fix it: now',
    });
  });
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
  rejects(['a: [x #y]'], 1, /flow collection/i));

test('a comment after a quoted flow item gets an accurate error', () =>
  rejects(['a: ["x" #y]'], 1, /flow collection/i));

test('an unclosed flow sequence followed by a comment is still multi-line', () =>
  rejects(['a: [x, y # more below'], 1, /flow collection/i));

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
