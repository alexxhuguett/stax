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
      '0.1.0-dev', '2026-11-10', 't/**', 'ACME-12', 'v1', 'v1.5', 'a1_000',
      'x:30', 'nulls', 'trueish', 'Yesterday', 'e3', 'inf', 'nan',
      'example-org', 'a-',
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
      'a', 'Z', '_a', '.env', '.claude-plugin/', '/usr/bin', 'é', 'ünï', '名前',
      'a*b+c@d=e%f-g', 'a_b.c/d', 'a:b', 'a:b:c', 'https://example.org/a', 'one two', 'one  two',
      't/**', 'ACME-12', 'v1', '2026-11-10', '0.1.0-dev', 'npm run migrate:prod',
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

// Fix round 5: plain values are classified by their first character.
describe('first character is a digit, "+" or "-"', () => {
  test('(a) plain integers are numbers', () => {
    assert.deepEqual(y(['a: 0', 'b: 7', 'c: -7', 'd: 10', 'e: 9007199254740991']), {
      a: 0, b: 7, c: -7, d: 10, e: 9007199254740991,
    });
    rejects(['ok: 1', 'v: 9007199254740992'], 2, /out of range/);
  });

  test('integers are typed only within Number.isSafeInteger (T03)', () => {
    // 2^53 - 1 and -(2^53 - 1): the edges of the safe range, accepted as numbers.
    assert.deepEqual(y(['pos: 9007199254740991', 'neg: -9007199254740991']), {
      pos: Number.MAX_SAFE_INTEGER,
      neg: -Number.MAX_SAFE_INTEGER,
    });
    assert.deepEqual(y(['- 9007199254740991', '- -9007199254740991']), [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]);
    // 2^53 and -(2^53), and further out: rejected with a quote-it error.
    for (const v of ['9007199254740992', '-9007199254740992', '9007199254740993', '-9007199254740993', '99999999999999999999']) {
      rejects(['ok: 1', `v: ${v}`], 2, /out of range; quote it/);
      rejects(['- ok', `- ${v}`], 2, /out of range; quote it/);
      rejects(['a:', '  b: 1', `  v: ${v}`], 3, /out of range; quote it/);
    }
    // Quoted, they are strings.
    assert.deepEqual(y(['v: "9007199254740992"']), { v: '9007199254740992' });
  });

  test('(b) dates YYYY-MM-DD are strings', () => {
    assert.deepEqual(y(['a: 2026-11-10', 'b: 0000-00-00', 'c:', '  - 1999-12-31']), {
      a: '2026-11-10', b: '0000-00-00', c: ['1999-12-31'],
    });
  });

  test('(c) suffixed versions are strings', () => {
    const ok = ['0.1.0-dev', '1.2.3-rc.1', '1.2-x', '10.0.0-beta-2', '1.-dev', '1..2-a', '0.1.0-DEV.3'];
    for (const v of ok) assert.deepEqual(y([`v: ${v}`]), { v }, `"${v}" should be a plain string`);
  });

  test('everything else starting with a digit, "+" or "-" must be quoted', () => {
    const bad = [
      // numbers in every other format, whatever YAML would do with them
      '1.5', '1.2.3', '007', '-007', '00', '-0', '+0', '+1', '1_000', '685_230', '1:30', '190:20:30.15',
      '1e3', '1E3', '-1e-3', '0x1F', '-0x1F', '0o7', '0b1_0', '0_7', '1,000',
      // the round-4 cases: "_" after the decimal point
      '1.0_0', '1._5', '685.230_15e+03', '-1.0_0',
      // near misses of the three allowed forms
      '2026-1-10', '2026-11-1', '2026-11-10T10:00:00Z', '2026-11-10x', '2026/11/10',
      '1-dev', '1.2.3-', '1.2.3-a_b', '1.2.3-a/b', '1.2.3+build', '1.2-dev!',
      '1a', '0a', '12px', '1-2', '0x', '0X1F', '0b2', '-x', '--', '-.x', '-', '+', '+a', '-1.5', '1 2',
    ];
    for (const v of bad) {
      rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
      // "- -" is a valid nested sequence, so the lone "-" is checked after a key only.
      if (v !== '-') rejects(['- ok', `- ${v}`], 2, /quote/i);
    }
  });
});

describe('first character is "."', () => {
  test('"." and an ASCII letter is a plain string', () => {
    const ok = ['.env', '.env.test', '.vscode/settings.json', '.claude-plugin/', '.a', '.Z9', '.infinity', '.nano'];
    for (const v of ok) assert.deepEqual(y([`v: ${v}`]), { v }, `"${v}" should be a plain string`);
  });

  test('.inf and .nan in any letter case must be quoted (T03)', () => {
    const spellings = ['.iNf', '.inF', '.InF', '.iNF', '.Nan', '.nAn', '.naN', '.nAN', '.NaN'];
    for (const v of spellings) {
      rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
      rejects(['- ok', `- ${v}`], 2, /quote/i);
      rejects(['a:', '  b: 1', `  v: ${v}`], 3, /quote/i);
    }
    // Every one of the 2^3 case variants of each word.
    for (const word of ['inf', 'nan']) {
      for (let mask = 0; mask < 8; mask++) {
        const v = '.' + [...word].map((c, k) => (mask & (1 << k) ? c.toUpperCase() : c)).join('');
        rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
      }
    }
  });

  test('.info, .nano and other longer words stay plain strings (T03)', () => {
    for (const v of ['.info', '.nano', '.Info', '.NANO', '.infinity', '.nans', '.in', '.na', '.inf.x', '.nan-1']) {
      assert.deepEqual(y([`v: ${v}`]), { v }, `"${v}" should be a plain string`);
    }
  });

  test('.inf and .nan in YAML spellings must be quoted', () => {
    for (const v of ['.inf', '.Inf', '.INF', '.nan', '.NaN', '.NAN']) rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
  });

  test('anything else starting with "." must be quoted', () => {
    for (const v of ['.5', '.5_0', '.', '..', './x', '._x', '.-x', '.é', '.1a', '.a,b']) {
      rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
    }
  });
});

describe('first character is a letter', () => {
  test('exact lowercase true, false and null are typed', () => {
    assert.deepEqual(y(['a: true', 'b: false', 'c: null']), { a: true, b: false, c: null });
  });

  test('every case variant of the closed word list must be quoted', () => {
    const variants = [
      'True', 'TRUE', 'tRuE', 'False', 'FALSE', 'fAlSe', 'Null', 'NULL', 'nUlL',
      'yes', 'Yes', 'YES', 'yEs', 'no', 'No', 'NO', 'nO', 'on', 'On', 'ON', 'oN',
      'off', 'Off', 'OFF', 'oFf', 'y', 'Y', 'n', 'N', '~',
    ];
    for (const v of variants) {
      rejects(['ok: 1', `v: ${v}`], 2, /quote/i);
      rejects(['- ok', `- ${v}`], 2, /quote/i);
    }
  });
});

describe('whitespace: U+0020 is the only whitespace outside quotes', () => {
  const others = {
    'U+0009': '\t', 'U+000B': '\v', 'U+000C': '\f', 'U+000D': '\r', 'U+0085': '\u0085', 'U+00A0': ' ',
    'U+1680': ' ', 'U+2000': ' ', 'U+2007': ' ', 'U+200A': ' ', 'U+200B': '​',
    'U+2028': ' ', 'U+2029': ' ', 'U+202F': ' ', 'U+205F': ' ', 'U+3000': '　',
    'U+FEFF': '﻿', 'U+0000': '\u0000', 'U+0001': '\u0001', 'U+001F': '\u001f', 'U+007F': '\u007f',
    'U+00AD': '­', 'U+200E': '‎',
  };
  for (const [code, ch] of Object.entries(others)) {
    test(`${code} is rejected as a separator and inside a value`, () => {
      const re = new RegExp(`character ${code.replace('+', '\\+')}`);
      rejects(['ok: 1', `v:${ch}x`], 2, re); // after the colon
      rejects(['ok: 1', `v: x${ch}y`], 2, re); // inside a plain value
      rejects(['ok: 1', `v: x${ch}`], 2, re); // at the end of a value
      rejects(['ok: 1', `-${ch}x`], 2, re); // after a sequence dash
      rejects(['ok: 1', `${ch}v: x`], 2, re); // in the indentation
      rejects(['ok: 1', `v: x ${ch}# c`], 2, re); // before a comment
      rejects(['ok: 1', `v: x # c${ch}c`], 2, re); // inside a comment
      rejects(['ok: 1', `# c${ch}c`], 2, re); // inside a whole-line comment
      rejects(['ok: 1', `v: "x"${ch}`], 2, re); // after a quoted string
    });
  }

  test('other whitespace is fine inside quotes', () => {
    assert.deepEqual(y(['a: "x y　z"', "b: 'x\ty'"]), { a: 'x y　z', b: 'x\ty' });
  });

  test('exactly one space after "key:" before a value', () => {
    rejects(['ok: 1', 'v:  x'], 2, /exactly one space/);
    rejects(['ok: 1', 'v:   "x"'], 2, /exactly one space/);
    rejects(['ok: 1', 'top:', '  v:  1'], 3, /exactly one space/);
  });

  test('exactly one space after "-" before a value', () => {
    rejects(['- ok', '-  x'], 2, /exactly one space/);
    rejects(['- ok', '-   k: v'], 2, /exactly one space/);
  });

  test('no trailing spaces on any line', () => {
    rejects(['ok: 1', 'v: x '], 2, /trailing space/);
    rejects(['ok: 1', 'v: "x" '], 2, /trailing space/);
    rejects(['ok: 1', 'v: '], 2, /trailing space/);
    rejects(['ok: 1', 'v:', '  - x '], 3, /trailing space/);
    rejects(['ok: 1', '- '], 2, /trailing space/);
    rejects(['ok: 1', '# comment '], 2, /trailing space/);
    rejects(['ok: 1', '   ', 'b: 2'], 2, /trailing space/);
  });

  test('a comment needs one or more spaces before "#"', () => {
    assert.deepEqual(y(['a: x # one', 'b: yz   # three', 'c: "z"  # two', 'd: # empty', 'e:   # spaces', 'f: 1']), {
      a: 'x', b: 'yz', c: 'z', d: null, e: null, f: 1,
    });
    rejects(['ok: 1', 'v: x#c'], 2, /quote/i);
    rejects(['ok: 1', 'v: "x"#c'], 2, /after the quoted string/);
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

// T03: the accepted set inside single- and double-quoted strings is every character
// except the controls U+0000-U+001F (tab excepted) and U+007F-U+009F, and the line
// terminators CR, LF, U+2028 and U+2029. The rule is the same in every context. The
// excluded set is written out here independently of QUOTED_CHAR_RE.
describe('characters inside quotes (T03)', () => {
  const isExcluded = (cp) =>
    (cp <= 0x1f && cp !== 0x09) || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029;
  const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

  // Each context: the lines around a quoted string q, and the line the string is on.
  const contexts = {
    'mapping value': (q) => [['ok: 1', `v: ${q}`], 2],
    'sequence item': (q) => [['- ok', `- ${q}`], 2],
    'nested value': (q) => [['a:', '  b: 1', `  v: ${q}`], 3],
    'nested sequence item': (q) => [['a:', '  - x', `  - ${q}`], 3],
    'sequence-item mapping value': (q) => [['- ok', '- k: 1', `  v: ${q}`], 3],
    'first key of a sequence-item mapping': (q) => [['- ok', `- k: ${q}`], 2],
  };
  // Each quoted form, with the character in it.
  const forms = {
    'double-quoted': (ch) => `"a${ch}b"`,
    'double-quoted, alone': (ch) => `"${ch}"`,
    'double-quoted, after a backslash': (ch) => `"a\\${ch}b"`,
    'double-quoted, after an escape': (ch) => `"a\\n${ch}"`,
    'single-quoted': (ch) => `'a${ch}b'`,
    "single-quoted, after ''": (ch) => `'it''s${ch}'`,
  };

  // Returns the error reason, after checking it is a YamlError on the given line.
  function reasonFor(lines, line) {
    try {
      y(lines);
    } catch (err) {
      assert.ok(err instanceof YamlError, `expected YamlError, got ${err}`);
      assert.equal(err.line, line, `wrong line in: ${err.message}`);
      assert.match(err.message, new RegExp(`^line ${line}: `));
      return err.reason;
    }
    return assert.fail(`should have been rejected: ${JSON.stringify(lines)}`);
  }

  const excluded = [];
  for (let cp = 0; cp <= 0x9f; cp++) if (isExcluded(cp) && cp !== 0x0a) excluded.push(cp);
  excluded.push(0x2028, 0x2029);

  for (const cp of excluded) {
    test(`${hex(cp)} gives the same line-numbered error in every context and form`, () => {
      const ch = String.fromCodePoint(cp);
      const reasons = new Set();
      for (const make of Object.values(contexts)) {
        for (const form of Object.values(forms)) {
          const [lines, line] = make(form(ch));
          reasons.add(reasonFor(lines, line));
        }
      }
      assert.equal(reasons.size, 1, `different errors: ${[...reasons].join(' | ')}`);
      const [reason] = reasons;
      assert.match(reason, new RegExp(`^character ${hex(cp).replace('+', '\\+')}\\b`));
      assert.match(reason, /inside a quoted string/);
    });
  }

  test('U+000A (a line feed inside an open quote) gives the same error in every context', () => {
    const reasons = new Set();
    for (const make of Object.values(contexts)) {
      for (const [open, close] of [['"a', 'b"'], ["'a", "b'"], ['"a\\', 'b"']]) {
        const [lines, line] = make(open);
        reasons.add(reasonFor([...lines, close, 'z: 1'], line));
      }
    }
    assert.equal(reasons.size, 1, `different errors: ${[...reasons].join(' | ')}`);
    const [reason] = reasons;
    assert.match(reason, /^character U\+000A \(line feed\) is not allowed inside a quoted string/);
    assert.match(reason, /unterminated/);
  });

  test('a CR right before LF is a line ending, not part of the string', () => {
    assert.deepEqual(parseYaml('v: "a"\r\nw: \'b\'\r\n'), { v: 'a', w: 'b' });
  });

  test('the boundary characters just inside the set are accepted in every context and form', () => {
    // Neighbours of each excluded range, plus the ends of the code space.
    const inside = [0x09, 0x20, 0x7e, 0xa0, 0xa1, 0x2027, 0x202a, 0xfeff, 0xfffd, 0xffff, 0x1f600, 0x10ffff];
    const accepted = {
      'double-quoted': (ch) => [`"a${ch}b"`, `a${ch}b`],
      'double-quoted, after an escape': (ch) => [`"a\\n${ch}"`, `a\n${ch}`],
      'single-quoted': (ch) => [`'a${ch}b'`, `a${ch}b`],
      "single-quoted, after ''": (ch) => [`'it''s${ch}'`, `it's${ch}`],
    };
    for (const cp of inside) {
      const ch = String.fromCodePoint(cp);
      for (const make of Object.values(contexts)) {
        for (const form of Object.values(accepted)) {
          const [q, want] = form(ch);
          const [lines] = make(q);
          const got = JSON.stringify(y(lines));
          assert.ok(got.includes(JSON.stringify(want)), `${hex(cp)} in ${JSON.stringify(lines)} gave ${got}`);
        }
      }
    }
  });

  test('every code point is accepted exactly when it is in the set', () => {
    const cps = [];
    for (let cp = 0; cp <= 0xffff; cp++) if (cp < 0xd800 || cp > 0xdfff) cps.push(cp);
    cps.push(0x10000, 0x1f600, 0xe0001, 0x10ffff);
    for (const cp of cps) {
      if (cp === 0x27 || cp === 0x0a) continue; // the closing quote; LF is tested above
      const ch = String.fromCodePoint(cp);
      if (isExcluded(cp)) {
        assert.match(reasonFor(['ok: 1', `v: '${ch}'`], 2), /inside a quoted string/, hex(cp));
      } else {
        assert.deepEqual(y(['ok: 1', `v: '${ch}'`]), { ok: 1, v: ch }, hex(cp));
      }
    }
  });
});
