import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseShell, ShellParseError } from '../../hooks/safety-commands/lib/shell.mjs';
import { parseRemote } from '../../hooks/safety-commands/lib/analyze.mjs';

const texts = (cmd) => cmd.words.map((w) => w.text);

describe('shell reader', () => {
  test('splits on && || ; | & and newlines, keeping the separator', () => {
    const r = parseShell('a 1 && b || c; d | e & f\ng');
    assert.deepEqual(r.commands.map((c) => texts(c)[0]), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    assert.deepEqual(r.commands.map((c) => c.sep), ['&&', '||', ';', '|', '&', '\n', '']);
  });

  test('joins quoted parts into one word', () => {
    const [c] = parseShell(`git commit -m 'it'"'"'s done' -m "a \\"b\\" c"`).commands;
    assert.deepEqual(texts(c), ['git', 'commit', '-m', "it's done", '-m', 'a "b" c']);
  });

  test('marks variables and substitutions as unknown, quoted text as known', () => {
    const [c] = parseShell('git push "$REMOTE" \'$literal\' x${Y}').commands;
    assert.deepEqual(c.words.map((w) => w.unknown), [false, false, true, false, true]);
    assert.equal(c.words[3].text, '$literal');
  });

  test('marks unquoted globs, not quoted ones', () => {
    const [c] = parseShell(`ls *.md '*.txt'`).commands;
    assert.deepEqual(c.words.map((w) => Boolean(w.glob)), [false, true, false]);
  });

  test('a quoted cat heredoc in $( ) is a literal string', () => {
    const [c] = parseShell(`git commit -m "$(cat <<'EOF'\nTitle (with parens)\n\nBody; && | ok\nEOF\n)"`).commands;
    assert.equal(c.words[3].text, 'Title (with parens)\n\nBody; && | ok');
    assert.equal(c.words[3].unknown, false);
  });

  test('other command substitutions are parsed as nested commands', () => {
    const r = parseShell('echo "$(git push origin main)" `npm run deploy`');
    // The substituted words stay in place as unknown words (their value is only known
    // at run time); the commands inside them come after, marked nested.
    assert.deepEqual(r.commands[0].words.map((w) => [w.text, w.unknown]), [['echo', false], ['', true], ['', true]]);
    assert.deepEqual(r.commands.slice(1).map((c) => texts(c).join(' ')), ['git push origin main', 'npm run deploy']);
    assert.ok(r.commands[1].nested && r.commands[2].nested);
    assert.ok(!r.commands[0].nested);
  });

  test('each word keeps its source text, quotes and variables included', () => {
    const [c] = parseShell('AX="${CLAUDE_PLUGIN_ROOT}"; node "$AX/x.mjs" \'a b\' 2>/dev/null').commands;
    assert.equal(c.assigns[0].value.src, '"${CLAUDE_PLUGIN_ROOT}"');
    const d = parseShell('node "$AX/x.mjs" \'a b\' 2>/dev/null').commands[0];
    assert.deepEqual(d.words.map((w) => w.src), ['node', '"$AX/x.mjs"', "'a b'"]);
  });

  test('assignments before a command are kept apart from its words', () => {
    const [c] = parseShell('GH_REPO=example-org/app CI=1 gh pr list').commands;
    assert.deepEqual(c.assigns.map((a) => [a.name, a.value.text]), [['GH_REPO', 'example-org/app'], ['CI', '1']]);
    assert.deepEqual(texts(c), ['gh', 'pr', 'list']);
  });

  test('redirections are removed from the words; here-documents become stdin', () => {
    const [c] = parseShell(`psql -d app 2>&1 >/tmp/out <<'SQL'\nDELETE FROM t;\nSQL`).commands;
    assert.deepEqual(texts(c), ['psql', '-d', 'app']);
    assert.equal(c.stdin, 'DELETE FROM t;\n');
    assert.deepEqual(c.redirects.map((r) => r.op), ['>']);
  });

  test('comments and line continuations', () => {
    const r = parseShell('git status # git push origin main\ngit \\\n  log');
    assert.deepEqual(r.commands.map((c) => texts(c).join(' ')), ['git status', 'git log']);
  });

  test('if/then/fi and for/do/done wrap simple commands', () => {
    const r = parseShell('if git diff --quiet; then git push origin main; fi');
    assert.deepEqual(r.commands.map((c) => texts(c).join(' ')), ['git diff --quiet', 'git push origin main']);
    const f = parseShell('for b in a b; do git branch -d "$b"; done');
    assert.deepEqual(f.commands.map((c) => texts(c)[0]), ['git']);
  });

  const rejected = [
    ['unbalanced single quote', "echo 'x"],
    ['unbalanced double quote', 'echo "x'],
    ['subshell', '(git push)'],
    ['command group', '{ git push; }'],
    ['process substitution', 'diff <(ls) b'],
    ['arithmetic', 'echo $((1+1))'],
    ['case', 'case a in a) x;; esac'],
    ['function definition', 'f() { git push; }'],
    ['unterminated here-document', 'cat <<EOF\nx'],
    ['trailing backslash', 'echo \\'],
    ['redirection with no target', 'echo >'],
    ['pipe with nothing before it', '| git push'],
  ];
  for (const [name, src] of rejected) {
    test(`rejects ${name}`, () => {
      assert.throws(() => parseShell(src), ShellParseError);
    });
  }
});

describe('remote parser', () => {
  const cases = [
    ['git@github.com:example-org/app.git', { host: 'github.com', owner: 'example-org', repo: 'app' }],
    ['https://github.com/example-org/app', { host: 'github.com', owner: 'example-org', repo: 'app' }],
    ['ssh://git@github.com:22/example-org/app.git', { host: 'github.com', owner: 'example-org', repo: 'app' }],
    ['https://token@git.example.org/group/app.git', { host: 'git.example.org', owner: 'group', repo: 'app' }],
    ['../mirror.git', { local: true }],
    ['/srv/git/app.git', { local: true }],
    ['file:///srv/git/app.git', { local: true }],
    ['origin', null],
  ];
  for (const [text, expected] of cases) {
    test(text, () => assert.deepEqual(parseRemote(text), expected));
  }
});
