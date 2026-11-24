// T50: every shell block in skills/ and adapters/ passes the command hooks.
//
// Each fenced shell block (```sh, ```bash, ...) in `skills/**/*.md` and `adapters/**/*.md`
// is filled with literal values, as an agent would type them, and fed whole (an agent may
// run a block as one call) to the two command hooks (hooks/safety-commands/) and the two
// content hooks (hooks/safety-content/), with a scratch config. Every block must be
// allowed, except a block that matches a documented ask below: there the always-stop hook
// must ask, and the skill text must say so.
//
// It also asserts the T53 rule: no `$ARGUMENTS` in any shell block, since Claude Code
// puts the typed text in its place and no quoting makes that safe.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle as alwaysStop } from '../../hooks/safety-commands/always-stop.mjs';
import { handle as repoLimits } from '../../hooks/safety-commands/repo-limits.mjs';
import { handle as neverRead } from '../../hooks/safety-content/never-read.mjs';
import { handle as noAiAttribution } from '../../hooks/safety-content/no-ai-attribution.mjs';
import { makeDeps, bash, MAIN, WORKTREE, OWN, CONFIG_DIR, HOME } from '../safety-commands/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ---------------------------------------------------------------------------
// Extraction.

const SHELL_INFO = new Set(['sh', 'bash', 'shell', 'zsh', 'console']);
const FENCE_RE = /^(\s*)```\s*(\S*)\s*$/;
// The grep the count is checked against: an opening fence of a shell block.
const SHELL_OPEN_RE = /^\s*```\s*(?:sh|bash|shell|zsh|console)\s*$/;

export function markdownFiles(dir) {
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

/** Every fenced block: { info, line (of the opening fence), body (indent removed) }. */
export function fencedBlocks(text) {
  const blocks = [];
  let open = null;
  text.split('\n').forEach((line, i) => {
    const m = FENCE_RE.exec(line);
    if (m && (open === null || m[2] === '')) {
      if (open === null) open = { indent: m[1].length, info: m[2], line: i + 1, lines: [] };
      else {
        blocks.push({ info: open.info, line: open.line, body: open.lines.join('\n') });
        open = null;
      }
      return;
    }
    if (open) {
      const lead = line.length - line.trimStart().length;
      open.lines.push(line.slice(Math.min(open.indent, lead)));
    }
  });
  return blocks;
}

export const shellBlocks = (text) => fencedBlocks(text).filter((b) => SHELL_INFO.has(b.info));

const files = [...markdownFiles(path.join(root, 'skills')), ...markdownFiles(path.join(root, 'adapters'))];
const all = files.flatMap((f) => {
  const rel = path.relative(root, f);
  return shellBlocks(fs.readFileSync(f, 'utf8')).map((b) => ({ rel, ...b }));
});

// ---------------------------------------------------------------------------
// Literal values for the placeholders.

const SHA = '0123456789abcdef0123456789abcdef01234567';
const TMP = '/tmp/stax-x1';
const RUN = `${CONFIG_DIR}/stax/runs/app`;
const VALUES = {
  MAIN, main: MAIN, S: `${TMP}/stax-merge-ACME-12`, TMP, SCR: TMP,
  C: SHA, R: SHA, P: SHA, BASE: SHA, COMMIT: SHA, PREV: SHA, commit: SHA, 'full sha': SHA,
  'C short': '0123456', 'R short': '0123456', 'BASE short': '0123456',
  BR: 't/ACME-12-search-box', branch: 't/ACME-12-search-box',
  ID: 'ACME-12', id: 'ACME-12', ticket: 'ACME-12', 'ticket or -': 'ACME-12',
  INT: 'dev', integration: 'dev', 'integration branch': 'dev', PROD: 'main', production: 'main',
  TAG: 'v0.2.0', V: '0.2.0', LAST: 'v0.1.0', 'tag date': '2026-11-01T10:00:00Z',
  RUN, run_folder: RUN, BUNDLE: `${RUN}/evidence/ACME-12/${SHA}`,
  tickets_folder: `${MAIN}/work/tickets`, 'tickets folder': 'work/tickets',
  owner: 'example-org', repo: 'app', space: 'example-org/app', github: 'jane-example',
  slug: 'search', letter: 'a', pid: '4242', n: '2', name: 'plain-files',
  'ticket flags': `--tickets '${MAIN}/work/tickets'`,
  // Where a step runs the project's own check or deploy command, a sample one.
  CHECK: 'npm test', 'each check command': 'npm test', 'the failing check command': 'npm test',
  'the deploy command, exactly as shown at stop 3': 'npm run deploy',
};

// A placeholder that stands for an untracked or secret file (a `worktree.copy` entry) is
// filled twice: with `sample`, and with `.env.test`, the file onboarding recommends, which
// the default never_read list (`**/.env.*`) guards. A step that names such a file in a
// command is blocked once never-read is registered (T50 round 1).
const SECRET_FILE_RE = /worktree\.copy|untracked|env file|secret/i;
export const SECRET_FILES = ['sample', '.env.test'];

/** The block as an agent would type it: placeholders filled, command words expanded. */
export function fill(body, secretFile = 'sample') {
  return body
    .replace(/<([^<>\n]+)>/g, (_, name) => (Object.hasOwn(VALUES, name) ? VALUES[name] : SECRET_FILE_RE.test(name) ? secretFile : 'sample'))
    // A capital-letter word that starts a command names a script (`CTL`, `SHIP`, `PRE`).
    .replace(/(^|\| |&& )([A-Z][A-Z0-9]+)(?= )/gm, (_, before, w) => `${before}node "\${CLAUDE_SKILL_DIR}/scripts/${w.toLowerCase()}.mjs"`);
}

// ---------------------------------------------------------------------------
// Scratch config for the content hooks: the domain settings and clean git config files.

const DOMAIN = 'version: 1\ndomain: example-work\nnever_read:\n  - "**/.env"\n  - "**/.env.*"\n  - "**/*.pem"\n  - "**/*.key"\n  - "~/.ssh/**"\n';
const CLEAN_GIT_CONFIG = '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@github.com:example-org/app.git\n';
const CONTENT_FILES = {
  [`${CONFIG_DIR}/stax/domain.yml`]: DOMAIN,
  [`${MAIN}/.git/config`]: CLEAN_GIT_CONFIG,
  [`${MAIN}/.git/HEAD`]: 'ref: refs/heads/dev\n',
  [`${WORKTREE}/.git`]: `gitdir: ${MAIN}/.git/worktrees/t14\n`,
  [`${MAIN}/.git/worktrees/t14/commondir`]: '../..\n',
  [`${MAIN}/.git/worktrees/t14/HEAD`]: `ref: refs/heads/${OWN}\n`,
};
// builtIn: no domain.yml, so never-read uses its built-in list (FALLBACK_NEVER_READ).
function contentDeps({ builtIn = false } = {}) {
  return {
    env: { CLAUDE_CONFIG_DIR: CONFIG_DIR },
    homedir: () => HOME,
    cwd: () => MAIN,
    readFile: (p) => {
      if (Object.hasOwn(CONTENT_FILES, p) && !(builtIn && p.endsWith('/stax/domain.yml'))) return CONTENT_FILES[p];
      const err = new Error(`ENOENT: ${p}`);
      err.code = 'ENOENT';
      throw err;
    },
  };
}

// ---------------------------------------------------------------------------
// Documented asks: the always-stop hook asks the owner before these by design. Each
// entry names the file, the command it covers, and the words in that file that tell the
// agent the hook will ask, so an ask is never a surprise to the skill's reader.

const ASKS = [
  { rel: 'skills/merge-ticket/commands.md', command: / push origin --delete | branch -D /, says: /Deleting `BR` on the remote and `branch -D` ask for the\s+owner's OK \(the always-stop hook/ },
  { rel: 'skills/ship/commands.md', command: / push origin \S+:refs\/heads\/main\b/, says: /The\s+always-stop hook asks before it;/ },
  { rel: 'skills/ship/commands.md', command: / push \. \S+:refs\/heads\/main\b/, says: /The always-stop hook asks before either one moves `PROD`/ },
  { rel: 'skills/ship/commands.md', command: / tag -a | push origin refs\/tags\//, says: /The always-stop hook asks before `tag -a` and before the tag push/ },
  { rel: 'skills/stop/levels.md', command: / branch -D | pr close /, says: /`branch -D` and the PR close ask for the owner's OK \(the always-stop hook\s+asks before/ },
  { rel: 'skills/ship/commands.md', command: /npm run deploy/, says: /The always-stop hook asks before every command in `deploy\.commands`/ },
];

// Where each file's commands run: a worker and a verifier in a ticket worktree, the rest
// from the main checkout.
const cwdFor = (rel) => (/^skills\/(work-ticket|verify-ticket)\//.test(rel) ? WORKTREE : MAIN);

// ---------------------------------------------------------------------------

describe('the extraction covers every shell block', () => {
  test('fencedBlocks reads indented blocks and only shell ones count', () => {
    const t = '1. Run:\n   ```sh\n   git status\n   ```\n```text\ngit push\n```\n```bash\nls\n```\n';
    assert.deepEqual(shellBlocks(t).map((b) => b.body), ['git status', 'ls']);
  });

  test('the block count equals a grep over skills/ and adapters/', () => {
    const grep = files.reduce((n, f) => n + fs.readFileSync(f, 'utf8').split('\n').filter((l) => SHELL_OPEN_RE.test(l)).length, 0);
    console.log(`skill-commands: ${all.length} shell blocks in ${new Set(all.map((b) => b.rel)).size} files`);
    assert.equal(all.length, grep);
    assert.ok(all.length > 50, `only ${all.length} shell blocks found`);
  });
});

describe('every shell block passes the command and content hooks', () => {
  for (const b of all) {
    const cwd = cwdFor(b.rel);
    test(`${b.rel}:${b.line}: ${b.body.split('\n')[0].slice(0, 70)}`, () => {
      for (const secretFile of SECRET_FILES) checkBlock(b, fill(b.body, secretFile), cwd);
    });
  }

  function checkBlock(b, command, cwd) {
    {
      const rl = repoLimits(bash(command, cwd), makeDeps());
      assert.equal(rl.decision, 'allow', `repo-limits on:\n${command}\n${rl.reason}`);
      const ask = ASKS.find((a) => a.rel === b.rel && a.command.test(command));
      const as = alwaysStop(bash(command, cwd), makeDeps());
      assert.equal(as.decision, ask ? 'ask' : 'allow', `always-stop on:\n${command}\n${as.reason}`);
      if (ask) assert.match(fs.readFileSync(path.join(root, b.rel), 'utf8'), ask.says, `${b.rel} must say the hook asks`);
      for (const builtIn of [false, true]) {
        const nr = neverRead(bash(command, cwd), contentDeps({ builtIn }));
        assert.equal(nr.decision, 'allow', `never-read (${builtIn ? 'built-in list' : 'domain list'}) on:\n${command}\n${nr.reason}`);
      }
      const ai = noAiAttribution(bash(command, cwd), contentDeps());
      assert.equal(ai.decision, 'allow', `no-ai-attribution on:\n${command}\n${ai.reason}`);
    }
  }

  test('the .env.test fill is real: a cp of a worktree.copy file is blocked, the helper is not', () => {
    const old = fill('cp <MAIN>/<each worktree.copy file> <S>/<same path>', '.env.test');
    assert.match(old, /\.env\.test/);
    for (const builtIn of [false, true]) assert.equal(neverRead(bash(old, MAIN), contentDeps({ builtIn })).decision, 'block', old);
    const helper = fill('node "${CLAUDE_PLUGIN_ROOT}/skills/tickets/scripts/worktree-copy.mjs" --main <MAIN> --to <S>', '.env.test');
    for (const builtIn of [false, true]) assert.equal(neverRead(bash(helper, MAIN), contentDeps({ builtIn })).decision, 'allow', helper);
    assert.equal(alwaysStop(bash(helper, MAIN), makeDeps()).decision, 'allow');
    assert.equal(repoLimits(bash(helper, MAIN), makeDeps()).decision, 'allow');
  });

  test('no skill or adapter copies worktree.copy files itself: every step uses the helper', () => {
    for (const f of files) {
      const rel = path.relative(root, f);
      const text = fs.readFileSync(f, 'utf8');
      const spans = [...text.replace(/^\s*```[\s\S]*?^\s*```$/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
      for (const cmd of [...shellBlocks(text).map((b) => b.body), ...spans]) {
        assert.doesNotMatch(cmd, /<[^<>\n]*(worktree\.copy|untracked)[^<>\n]*>/i, `${rel}: a command names a worktree.copy file; use skills/tickets/scripts/worktree-copy.mjs`);
      }
    }
  });

  test('every documented ask is used by some block', () => {
    for (const a of ASKS) {
      assert.ok(all.some((b) => b.rel === a.rel && a.command.test(fill(b.body))), `unused ask ${a.command} in ${a.rel}`);
    }
  });
});

// Decision 2026-11-25: in a repo without settings the always-stop hook allows onboarding's
// read-only commands, so /ax:onboard runs before any settings exist. Every block of the
// onboard skill's commands.md must pass then, alone and (blocks without git, which runs on
// its own) after the Context values.
describe('onboarding runs in a repo without settings', () => {
  const rel = 'skills/onboard/commands.md';
  const blocks = all.filter((b) => b.rel === rel);
  const context = blocks.find((b) => b.body.startsWith('MAIN='));
  const noSettings = () => makeDeps({ files: { [`${MAIN}/.stax/config.yml`]: null } });
  test('the Context block is found', () => {
    assert.ok(context, 'no Context block starting with MAIN=');
  });
  test('no block runs node -e', () => {
    for (const b of blocks) assert.doesNotMatch(b.body, /node\s+(--[a-z-]+=\S+\s+)*-e\b/, `${rel}:${b.line}`);
  });
  for (const b of blocks) {
    test(`${rel}:${b.line}: ${b.body.split('\n')[0].slice(0, 70)}`, () => {
      const withContext = /\bgit\b/.test(b.body) ? [] : [`${fill(context.body)}\nSTAGE=/tmp/stax-stage\n${fill(b.body)}`];
      for (const command of [fill(b.body), ...withContext]) {
        const r = alwaysStop(bash(command, MAIN), noSettings());
        assert.equal(r.decision, 'allow', `always-stop without settings on:\n${command}\n${r.reason}`);
      }
    });
  }
});

// Claude Code replaces `$ARGUMENTS` (also `${ARGUMENTS}` and `$ARGUMENTS[N]`) with the
// typed text, and in a SKILL.md also the positional `$N`, so a block holding one runs
// whatever was typed. Reference files are read as they are, so `$2` in an awk program
// there stays as written.
const ARGS_RE = /\$\{?ARGUMENTS/;
const POSITIONAL_RE = /\$[0-9]/;
export const argumentHits = (rel, text) => shellBlocks(text).filter((b) => ARGS_RE.test(b.body) || (path.basename(rel) === 'SKILL.md' && POSITIONAL_RE.test(b.body)));

describe('no $ARGUMENTS in any shell block (T53)', () => {
  test('the scan finds the forms', () => {
    const bad = [
      ['x/SKILL.md', '```sh\nX args <<\'E\'\n$ARGUMENTS\nE\n```'],
      ['x/commands.md', '```bash\nnode x.mjs "${ARGUMENTS}"\n```'],
      ['x/commands.md', '```sh\nnode x.mjs \'$ARGUMENTS[0]\'\n```'],
      ['x/SKILL.md', '  ```sh\n  node x.mjs \'$1\'\n  ```'],
    ];
    for (const [rel, t] of bad) assert.equal(argumentHits(rel, t).length, 1, t);
    assert.equal(argumentHits('x/commands.md', "```sh\nawk '{ print $2 }' f\n```").length, 0);
    assert.equal(argumentHits('x/SKILL.md', 'The text typed: `$ARGUMENTS`').length, 0, 'prose is read, never run');
  });
  for (const f of files) {
    const rel = path.relative(root, f);
    test(rel, () => {
      assert.deepEqual(argumentHits(rel, fs.readFileSync(f, 'utf8')).map((h) => `${rel}:${h.line}`), []);
    });
  }
});

// ---------------------------------------------------------------------------
// Typed text never reaches a shell, whatever stands for it (T50 round 1: /ax:shape ran
// `node "$SHAPE" input '<typed>'` with no `$ARGUMENTS` in sight). Every user command that
// takes an argument shows it in prose (`$ARGUMENTS`), says the typed text never goes in a
// shell command, never tells the agent to pass the argument on as typed, and no command
// it shows has a placeholder for the typed text.

const norm = (t) => t.replace(/\s+/g, ' ');
const NEVER_RULE_RE = /never put (?:the [a-z ]*typed[a-z ]*|`ARG` itself) in a shell command/i;
const PASS_AS_TYPED_RE = /\b(?:run|pass|passes|feed|give)\b[^.]{0,80}\b(?:argument|input|text)\b[^.]{0,60}\b(?:exactly as typed|as typed|unchanged|verbatim|what was typed)\b/i;
const TYPED_PLACEHOLDER_RE = /\$\{?ARGUMENTS|\bARG\b|<[^<>\n]*(?:typed|argument|question|description|the work|what went wrong)[^<>\n]*>/i;
const COMMAND_SPAN_RE = /^(?:node|git|gh|printf|echo|cat|sh|bash|[A-Z][A-Z0-9]+) /;

/** Shell blocks and inline code spans that are commands, in a Markdown text. */
export function commandTexts(text) {
  const spans = [...text.replace(/^\s*```[\s\S]*?^\s*```$/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((s) => COMMAND_SPAN_RE.test(s));
  return [...shellBlocks(text).map((b) => b.body), ...spans];
}

/** The problems of one skill folder: its SKILL.md text and its other files as [name, text]. */
export function typedTextProblems(skill, others) {
  const problems = [];
  if (!skill.includes('$ARGUMENTS')) problems.push('SKILL.md does not show the typed text in prose ($ARGUMENTS)');
  if (!NEVER_RULE_RE.test(norm(skill))) problems.push('SKILL.md does not say the typed text never goes in a shell command');
  for (const [name, text] of [['SKILL.md', skill], ...others]) {
    if (name !== 'eval-cases.md' && PASS_AS_TYPED_RE.test(norm(text))) problems.push(`${name}: tells the agent to pass the argument on as typed`);
    for (const c of commandTexts(text)) if (TYPED_PLACEHOLDER_RE.test(c)) problems.push(`${name}: a command holds the typed text: ${c.split('\n')[0]}`);
  }
  return problems;
}

describe('typed text never reaches a shell, in every skill that takes an argument', () => {
  test('the checks catch the old forms', () => {
    const ok = 'What was typed: `$ARGUMENTS` <!-- cc -->\nNever put the typed text in a shell command, not even quoted.\n';
    assert.deepEqual(typedTextProblems(ok, []), []);
    const oldShape = '1. **Check the input.** Run `node "$SHAPE" input` with the argument exactly as typed\n   (commands.md).\n';
    assert.equal(typedTextProblems(oldShape, []).length, 3);
    assert.ok(typedTextProblems(ok, [['commands.md', "```sh\nnode \"$SHAPE\" input '<typed argument>'\n```\n"]]).some((p) => /holds the typed text/.test(p)));
    assert.ok(typedTextProblems(ok, [['commands.md', 'Run `ST show ARG` now.']]).some((p) => /holds the typed text/.test(p)));
    assert.ok(typedTextProblems('Pass the argument text, unchanged, on stdin: `$ARGUMENTS`\nNever put the typed text in a shell command.', []).some((p) => /as typed/.test(p)));
  });

  const skills = fs.readdirSync(path.join(root, 'skills')).filter((s) => {
    const f = path.join(root, 'skills', s, 'SKILL.md');
    if (!fs.existsSync(f)) return false;
    const text = fs.readFileSync(f, 'utf8');
    const front = text.split('\n---')[0];
    return !/^user-invocable: false$/m.test(front) && (text.includes('$ARGUMENTS') || /^argument-hint:/m.test(front));
  }).sort();
  test('the skills that take an argument are found', () => {
    for (const s of ['build', 'correct', 'explore', 'help', 'onboard', 'pause', 'resume', 'retro', 'shape', 'ship', 'status', 'stop', 'triage']) assert.ok(skills.includes(s), s);
  });
  for (const s of skills) {
    test(`skills/${s}`, () => {
      const dir = path.join(root, 'skills', s);
      const others = markdownFiles(dir).filter((f) => path.basename(f) !== 'SKILL.md').map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')]);
      assert.deepEqual(typedTextProblems(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), others), []);
    });
  }
});
