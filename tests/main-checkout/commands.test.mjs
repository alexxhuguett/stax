// T46: skills and adapters never run git inside a command substitution, and every command
// the six files that find the main checkout show passes the command hooks
// (hooks/safety-commands/README.md, "Accepted shapes").
//
// The accepted form: git commands take every value as a literal (`git -C <MAIN> ...`, the
// path typed in), and a command with no git in it may use a substitution of the helper,
// `DIR="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs" --tickets)"`. The hooks
// read a command with no git or gh in it with the full shell grammar, and a `node`
// substitution is a plain command there.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle as alwaysStop } from '../../hooks/safety-commands/always-stop.mjs';
import { handle as repoLimits } from '../../hooks/safety-commands/repo-limits.mjs';
import { mentionsGit } from '../../hooks/safety-commands/lib/shapes.mjs';
import { makeDeps, bash, MAIN, WORKTREE, OWN } from '../safety-commands/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const SIX = [
  'skills/tickets/lookup.md',
  'skills/merge-ticket/commands.md',
  'skills/verify-ticket/commands.md',
  'skills/work-ticket/SKILL.md',
  'skills/write-docs/commands.md',
  'adapters/plain-files/ADAPTER.md',
];

// ---------------------------------------------------------------------------
// Grep: no git inside $(...) anywhere, and no git inside backticks in code blocks.

function markdownFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

/** The text of every `$( ... )` in `text`, nested ones included, with its line number. */
export function substitutions(text) {
  const found = [];
  for (let i = text.indexOf('$('); i !== -1; i = text.indexOf('$(', i + 2)) {
    let depth = 0;
    let end = text.length;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '(') depth++;
      else if (text[j] === ')' && --depth === 0) {
        end = j;
        break;
      }
    }
    found.push({ line: text.slice(0, i).split('\n').length, body: text.slice(i + 2, end) });
  }
  return found;
}

/**
 * Shell backtick substitutions: backtick pairs on one line inside a fenced shell block.
 * Elsewhere, and in markdown or text fences, backticks are code spans.
 */
export function backtickSubstitutions(text) {
  const found = [];
  let fence = null;
  text.split('\n').forEach((line, n) => {
    const m = /^\s*```\s*(\S*)/.exec(line);
    if (m) {
      fence = fence === null ? m[1] : null;
      return;
    }
    if (!SHELL_FENCES.has(fence)) return;
    for (const m of line.matchAll(/`([^`\n]*)`/g)) found.push({ line: n + 1, body: m[1] });
  });
  return found;
}

const SHELL_FENCES = new Set(['sh', 'bash', 'shell', 'zsh', 'console']);

export function gitSubstitutions(text) {
  return [...substitutions(text), ...backtickSubstitutions(text)].filter((s) => mentionsGit(s.body));
}

describe('no git inside a command substitution in skills/ or adapters/', () => {
  test('the scanner finds the forms the hooks block', () => {
    const bad = [
      'MAIN="$(dirname "$(git rev-parse --git-common-dir)")"',
      'X=$( git log )',
      'C=$(cd x && git rev-parse HEAD)',
      'R="$(GIT -C x rev-parse HEAD)"',
      'P=$(gh pr view 1)',
      '```sh\nC=`git rev-parse HEAD`\n```',
    ];
    for (const t of bad) assert.ok(gitSubstitutions(t).length >= 1, t);
    const ok = [
      'DIR="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs" --tickets)"',
      'cat "$(dirname "$f")/.gitignore"',
      'Run `git fetch origin` first.',
      '```sh\nconsole.error(`write-docs: ${m}`)\n```',
      '```markdown\n1. Run `git rev-parse dev` first.\n```',
      'git commit -m "$(cat <<\'EOF\'\nFix it\nEOF\n)"',
    ];
    for (const t of ok) assert.deepEqual(gitSubstitutions(t), [], t);
  });

  const files = [...markdownFiles(path.join(root, 'skills')), ...markdownFiles(path.join(root, 'adapters'))];
  test('there are files to scan', () => assert.ok(files.length > 10));
  for (const file of files) {
    const rel = path.relative(root, file);
    test(rel, () => {
      const hits = gitSubstitutions(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(hits.map((h) => `${rel}:${h.line}: ${h.body.split('\n')[0]}`), []);
    });
  }
});

// ---------------------------------------------------------------------------
// Every command in the six files, fed to both command hooks.

const SHA = '0123456789abcdef0123456789abcdef01234567';
const TMP = '/tmp/stax-merge-x1';
// Literal values for the placeholders, as an agent would type them.
const VALUES = {
  MAIN, S: `${TMP}/stax-merge-ACME-12`, TMP, 'its path': `${TMP}/stax-merge-ACME-11`,
  C: SHA, R: SHA, BASE: SHA, COMMIT: SHA, PREV: SHA, 'full sha': SHA,
  'C short': '0123456', 'R short': '0123456', 'BASE short': '0123456',
  BR: 't/ACME-12-search-box', branch: 't/ACME-12-search-box',
  ID: 'ACME-12', id: 'ACME-12', INT: 'dev', integration: 'dev', T: 'dev',
  RUN: '/home/user/.claude-example/stax/runs/app', run_folder: '/home/user/.claude-example/stax/runs/app',
  BUNDLE: '/home/user/.claude-example/stax/runs/app/evidence/ACME-12/x',
};
function fill(command) {
  return command
    .replace(/<([^<>\n]+)>/g, (_, name) => VALUES[name] ?? 'sample')
    .replace(/^PRE /gm, 'node "${CLAUDE_SKILL_DIR}/scripts/preflight.mjs" ')
    .replace(/^EVIDENCE /gm, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs" ');
}

/**
 * Each fenced sh block as one command (an agent may run a block as one call, so a block
 * must pass whole), and each inline code span that is a whole git, gh or node call (three
 * words or more, no "...").
 */
export function commandsIn(text) {
  const blocks = [...text.matchAll(/^```sh\n([\s\S]*?)^```$/gm)].map((m) => m[1].replace(/\n$/, ''));
  const prose = text.replace(/^```[\s\S]*?^```$/gm, '');
  const spans = [...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((s) => /^(git|gh|node) \S/.test(s) && s.split(/\s+/).length >= 3 && !s.includes('...'));
  return [...blocks, ...spans];
}

// The always-stop hook asks the owner before these by design (they delete a branch that
// is not the session's own); the merge skill says so. Everything else must be allowed.
const ASK_BY_DESIGN = [/ push origin --delete /, / branch -D /];

describe('every command in the six files passes both command hooks', () => {
  for (const rel of SIX) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    const commands = commandsIn(text);
    test(`${rel} shows commands`, () => assert.ok(commands.length > 0));
    // A worker runs in its own worktree on its own branch; the others run from the main checkout.
    const cwd = rel.startsWith('skills/work-ticket/') ? WORKTREE : MAIN;
    for (const raw of commands) {
      const command = fill(raw).replace(/\b(BRANCH)\b/g, OWN).replace(/\bINTEGRATION\b/g, 'dev');
      test(`${rel}: ${raw.split('\n')[0].slice(0, 80)}`, () => {
        const rl = repoLimits(bash(command, cwd), makeDeps());
        assert.equal(rl.decision, 'allow', `repo-limits on:\n${command}\n${rl.reason}`);
        const as = alwaysStop(bash(command, cwd), makeDeps());
        const want = ASK_BY_DESIGN.some((re) => re.test(command)) ? 'ask' : 'allow';
        assert.equal(as.decision, want, `always-stop on:\n${command}\n${as.reason}`);
      });
    }
  }
});

describe('the helper forms the six files use', () => {
  const allowed = [
    'DIR="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs" --tickets)"',
    'MAIN="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs")"',
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/tickets-plain.mjs" get ACME-12 --dir "$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs" --tickets)"',
    `git -C ${MAIN} fetch origin --prune`,
  ];
  for (const c of allowed) {
    test(`allowed: ${c}`, () => {
      assert.equal(repoLimits(bash(c, WORKTREE), makeDeps()).decision, 'allow');
      assert.equal(alwaysStop(bash(c, WORKTREE), makeDeps()).decision, 'allow');
    });
  }
  // What the files used to say, and the variable form: both blocked, which is why the
  // git commands take the path as a literal.
  const blocked = [
    'MAIN="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"',
    'git -C "$MAIN" fetch origin --prune',
    `git -C "$(node scripts/main-checkout.mjs)" fetch origin`,
  ];
  for (const c of blocked) {
    test(`blocked: ${c}`, () => {
      assert.equal(repoLimits(bash(c, WORKTREE), makeDeps()).decision, 'block');
      assert.equal(alwaysStop(bash(c, WORKTREE), makeDeps()).decision, 'block');
    });
  }
});
