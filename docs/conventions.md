# Conventions

The rules every skill, script, hook, adapter and test in this repo follows. They come from
decisions P1, P2, P4, P7 and W9 in [`decisions.md`](decisions.md). `node scripts/check.mjs`
enforces the ones a machine can check; the rest are for whoever writes or reviews the change.

## Layout

| Path | What goes there |
|---|---|
| `skills/<name>/SKILL.md` | One skill per folder, plus its reference files (see "Reference files" below). |
| `agents/<name>.md` | Subagent definitions: role, tools, model, effort and a pointer to their skill. No process. |
| `hooks/<group>/` | Hook scripts, grouped so that two tickets never share a file. |
| `scripts/` | Shared scripts; shared modules in `scripts/lib/`. |
| `adapters/<backend>/` | Code that maps generic verbs (tickets, docs, code host) to one backend. |
| `tests/<area>/*.test.mjs` | Tests, one area per folder (`tests/lib/`, `tests/check/`, `tests/hooks/`, ...). |
| `tests/<area>/fixtures/` | Fixture files for that area's tests. Never name a fixture `*.test.mjs`. |
| `.claude-plugin/` | `plugin.json` (the `ax` plugin) and `marketplace.json` (the local `stax` marketplace). |

## Scripts and hooks

- **Node.js only, ESM (`.mjs`), Node >= 20, no dependencies.** Use built-ins (`node:fs`,
  `node:path`, `node:child_process`, `node:test`, ...). Never add `dependencies` or
  `devDependencies` to `package.json`. *Prevents: an install step, supply-chain risk and
  version drift across machines.*
- **Fail loudly.** On bad input or a broken assumption, print one clear message to stderr
  saying what is wrong and what to do, and exit non-zero. Never return a guess. *Prevents:
  an agent carrying on with a wrong value it can't see.*
- **Every script and hook has a test** in `tests/<area>/`, fed fake inputs (for hooks: fake
  payloads such as an AI trailer, a push to `main`, a verifier edit, a crash). *Prevents:
  untested safety rules that silently stop working.*
- **Hooks run well under a second.** No network calls, no full-repo scans. *Prevents:
  slowing every tool call.*
- **Safety hooks fail closed, convenience hooks fail open** (P4). If a safety hook (never-read,
  repo limits, always-stop, no AI attribution, verifier can't edit, no finish without
  evidence) crashes, it blocks. If a convenience hook (session start, heartbeat) crashes, it
  lets the action through and says so on stderr. Each hook has a test for its crash path.
  *Prevents: a bug turning a safety rule off, or a cosmetic hook blocking work.*
- **How a hook is built so its crash path can be tested.** The hook file exports a
  `handle(payload, deps)` function that does the work, with everything it reads from outside
  (files, config, clock, environment) passed in `deps`. Its command-line entry reads the
  payload as JSON from stdin, calls `handle`, and wraps both in one top-level `try`/`catch`
  that applies the hook's crash policy: a safety hook exits with the "block" code and a
  message on stderr, a convenience hook exits 0 and notes the error on stderr. Tests
  simulate a crash in two ways, and both are required: (1) spawn the hook with stdin that is
  not valid JSON and assert the exit code and stderr; (2) call `handle` with a `deps` stub
  whose function throws and assert the same outcome. No environment variable or flag in a
  hook may force a crash or a pass. The exit codes and payload fields come from the current
  Claude Code hooks docs; name them as constants in one place per hook group.
  *Prevents: a crash path that is never exercised, and a test-only switch an agent could
  use to turn a safety hook off.*
- **Read YAML only with [`scripts/lib/yaml.mjs`](../scripts/lib/yaml.mjs)** and Markdown
  frontmatter only with [`scripts/lib/frontmatter.mjs`](../scripts/lib/frontmatter.mjs)
  (APIs below). *Prevents: two readers that disagree about the same file.*

### Reader APIs

```js
import { parseYaml, YamlError } from './lib/yaml.mjs';
import { parseFrontmatter, FrontmatterError } from './lib/frontmatter.mjs';
```

- `parseYaml(text, { startLine = 1 } = {})` returns the parsed value: plain objects, arrays,
  strings, integers, `true`/`false` and `null`. An empty document (blank or comments only)
  returns `null`. `startLine` is the file line number of the first line of `text`, so errors
  name the line in the whole file (the frontmatter reader passes 2).
- Objects are ordinary objects (prototype `Object.prototype`) and **every key is an own,
  enumerable property in file order**, including keys like `__proto__`, `constructor` and
  `prototype`. Check for a key with `Object.hasOwn(data, key)`, never with `key in data`
  or `data[key] !== undefined`, because inherited members such as `constructor` exist on
  every object. *Prevents: a missing key read as present, or a key that changes the prototype.*
- On anything outside the subset it throws `YamlError` (`err.name === 'YamlError'`) with
  `err.line` (file line number), `err.reason` (what is wrong) and `err.message`
  (`"line N: reason"`).
- `parseFrontmatter(text)` returns `{ data, body, bodyLine }`: `data` is the frontmatter
  mapping parsed with `parseYaml` (`{}` when the block is empty), `body` is the text after
  the closing `---` line, and `bodyLine` is the file line number where the body starts. The
  file must start with a `---` line and the frontmatter ends at the next `---` line. It
  throws `FrontmatterError` (same `line`, `reason`, `message` fields) when the frontmatter
  is missing, unterminated or not a mapping, and `YamlError` for YAML outside the subset.

## Skills

### Frontmatter

```markdown
---
name: make-verifier
description: 'Generates the verify skill for a project from its code, scripts and CI. Use when onboarding a project, or when asked to "make a verifier" or "set up verification".'
disable-model-invocation: true
---
```

- `name`: lowercase letters, digits and hyphens; a verb or verb-noun; **equal to the folder
  name**. *Prevents: a command name that differs from where its files live.*
- `description`: third person; says **what the skill does and when to use it**, with a
  **"Use when"** clause naming concrete triggers (words the user would type, situations);
  **at most 1024 characters**. Quote it (single quotes are easiest): a description usually
  has commas or quotes, which the plain grammar doesn't allow. *Prevents: a skill that
  never triggers, or triggers on the wrong request.*
- `disable-model-invocation: true` on **every user command that starts work or has side
  effects** (onboard, make-verifier, explore, shape, build, ship, pause, resume, stop,
  retro). Only `help`, `status`, `triage` and `correct` may be used by the model on its
  own, since they only report or propose (P2). *Prevents: work starting without the
  engineer asking for it.*
- **Internal skills** (`work-ticket`, `verify-ticket`, `merge-ticket`, `tickets`,
  `write-docs`) set `user-invocable: false` and **not** `disable-model-invocation`, so
  agents can preload them; their description is narrowed to the agent role, and their
  first step checks their context and stops with a clear message if it is missing
  (decision 2026-11-11, "Internal skills are hidden but preloadable"). *Prevents: an
  agent that cannot load its own process, and a misfire that acts outside a build run.*
- The **project's generated `verify` skill** is model-invocable (decision 2026-11-11,
  exception to P2): local, self-cleaning side effects only.
- **Other keys:** a skill may also use keys that the Claude Code skills docs define (for
  example `allowed-tools`, `argument-hint`, `model`), only when the skill needs them, and
  written in the stax YAML subset. No keys of our own invention: put stax data in the body
  or a reference file. The whole frontmatter except `name` and `description` counts as
  Claude-Code-specific, so frontmatter keys need no `<!-- cc -->` marker. The check does not
  reject unknown keys; review does. *Prevents: silent keys no tool reads, and markers inside
  YAML.*

### Reference files

- Detail goes in reference files inside the skill's own folder. They may sit next to
  `SKILL.md` (`skills/<name>/checklist.md`) or in one subfolder
  (`skills/<name>/references/checklist.md`); both are fine.
- "One level deep" means **link depth**, not folder depth: every reference file the agent
  must read is linked directly from `SKILL.md`. A reference file never sends the agent on to
  another file it must read. *Prevents: the agent stopping partway down a chain of files
  and missing the step that matters.*
- Relative links in a skill point only to files inside that skill's own folder. A shared
  script is run by its command (for example `node "${CLAUDE_PLUGIN_ROOT}/scripts/x.mjs"`), not
  linked; shared text that several skills need lives in an internal skill, not in a link
  to `docs/`. *Prevents: links that break when the skill folder is copied or ported.*
- The check verifies only that every relative link in `SKILL.md` resolves; link depth is
  for review.

### Size and shape

- `SKILL.md` aims for **about 150 lines**; the check warns above 150 and **fails above
  500**. Detail goes in reference files linked from `SKILL.md`, loaded on demand.
  *Prevents: a large always-loaded context that drowns the steps.*
- Every relative link in `SKILL.md` must point to a file that exists (checked).
  *Prevents: a step that tells the agent to read a file it can't find.*
- Steps are a **numbered checklist** the agent can tick off. One example beats a paragraph.
  *Prevents: skipped steps in long prose.*
- Anything deterministic is a **script with a test**, called from the skill (claims,
  heartbeats, secret scrub, evidence bundles, parallel-safety, budget). *Prevents: the model
  re-deriving, differently each time, what code can do exactly.*

### Every instruction line names the mistake it prevents (W9)

Write each instruction so a reader can tell what goes wrong without it, either in the same
sentence or right after it (`... so that ...`, `... otherwise ...`, or a *Prevents:* note as
in this file). Don't write lines that explain what the model already knows. A line whose
mistake no longer happens is removed in the monthly prune. *Prevents: instructions that
pile up and are never removed.*

### Marking Claude-Code-specific lines (P1)

Skills follow the open Agent Skills format so their text stays portable. Text that only
makes sense in Claude Code (a subagent type, a hook, a slash command, a tool name like
`Agent` or `Task`, a settings key) is marked in one of exactly two ways:

Here "line" always means **one source line** of the Markdown file, never a wrapped
paragraph or a list item as rendered.

1. **One source line:** the line ends with ` <!-- cc -->` after its content. Only that
   source line is Claude-Code-specific. A paragraph or list item that spans several source
   lines uses the block form instead, so that no part of it is left unmarked.

   ```markdown
   3. Launch a `worker` subagent in its own worktree for each ticket. <!-- cc -->
   ```

2. **Several source lines:** a line that is exactly `<!-- cc:begin -->`, the lines, then a line
   that is exactly `<!-- cc:end -->`. Blocks don't nest, and lines inside a block carry no
   end-of-line marker.

   ```markdown
   <!-- cc:begin -->
   - Use the `Agent` tool with `subagent_type: worker`.
   - Pass `isolation: worktree`.
   <!-- cc:end -->
   ```

A port replaces every line that ends in `<!-- cc -->`, and every line from `<!-- cc:begin -->`
through `<!-- cc:end -->` (markers included). The three marker strings are distinct, so
searching for `<!-- cc` finds all of them, and a line that is only `<!-- cc -->` is a mistake.
Skill frontmatter is covered by the rule under "Other keys" above. *Prevents: a port that
has to re-read every skill to find what is tool-specific.*

### Asking the owner (decision 2026-11-25)

Every question a skill puts to the owner in an interactive session goes through Claude
Code's `AskUserQuestion` tool, not chat text. *Prevents: a wall of chat text with a
private reply protocol (`ok`, `go`) the owner has to learn.*

- **1 to 4 questions per call.** Questions whose answers don't depend on each other go in
  one call, so a long setup is a few screens, not one round-trip per question.
- **Each question:** a `header` chip of at most 12 characters, the question text, and 2
  to 4 options, each a `label` of 1 to 5 words and a one-line `description` (the why, or
  what the option writes). `multiSelect: true` only when several options can hold at once;
  `preview` when the owner compares mockups, snippets or diffs side by side.
- **The recommended option goes first,** its label ending in ` (Recommended)`; its
  description says why. A skill that used to write `Recommended: X` now puts X first.
- **No "Other" option:** the tool always adds one for typed text. A free-text answer (a
  name, a path, a command) gets options for the likely values, the recommendation first,
  and relies on "Other" for anything else.
- **Yes/no confirmations** (write these files?, run this?) are questions too, with the
  recommended choice first and the consequence in each description.
- **An invalid typed answer** gets one line saying what is accepted, then the same
  question again with the tool; it is never read as the nearest option.
- **Marking:** lines that name the tool end in `<!-- cc -->` (or sit in a `cc` block), and
  every skill that asks keeps one unmarked fallback line: without a question tool, ask in
  plain text, one question at a time, recommendation first. No second protocol.
- **Headless work never asks:** runtime jobs (`claude -p`), verifier and worker agents and
  the guard-mode autopilot can't show a question. They keep blocking or notifying as their
  skills say, and the coordinator asks the owner with the tool when it relays the question.
- **Checked:** a skill whose files contain `(Recommended)` must name `AskUserQuestion` in
  its `SKILL.md` on a line marked `<!-- cc -->` or inside a `cc` block.

## Writing

- **English, written for a stranger** who has never seen this repo or its author's work.
  *Prevents: text that only makes sense with context nobody else has.*
- **Generic examples only:** organisations like `example-org`, ticket ids like `ACME-12`,
  domains like `example.org`. No employer, client, product, codebase or dataset names.
  Project-specific settings live in per-project config and adapters, never here.
  *Prevents: leaking private details in a repo meant to be public.*
- **No AI attribution** in commits, PRs, issues, code comments or docs. *Prevents: a
  policy violation that a hook would otherwise have to catch.*

## The check

`node scripts/check.mjs` (also `npm run check`) is the one check, locally and in CI
(`.github/workflows/check.yml`, Node 22, on pushes to `dev` and `main` and on pull
requests; ticket branches are checked by their verifier, decision 2026-11-11).

1. Runs every `tests/**/*.test.mjs` with `node --test`.
2. Lints every `skills/*/SKILL.md`: frontmatter present and valid; `name` matches the folder
   and the allowed characters; `description` present, at most 1024 characters, with a
   "Use when" clause; at most 500 lines (warning above 150); relative links resolve; a
   skill whose files contain `(Recommended)` names `AskUserQuestion` on a `cc` line.

It prints one line per problem, `path:line: error|warning: message`, then a summary. It
exits 1 on any error or failing test, 0 when there are only warnings, 2 on bad usage.
Options: `--root <dir>` (check another tree), `--lint-only`, `--tests-only`
(`npm test` runs `--tests-only`).

## The stax YAML subset

Every YAML file and frontmatter block in stax (contracts, project and domain config, ticket
files, skill frontmatter) uses only this subset, read by `scripts/lib/yaml.mjs`. It is a
**block-only grammar defined by allow-lists: if an input is not in the grammar below, it is
rejected** with an error naming the line. The parser never guesses, and it **never matches
YAML's own number, bool or null patterns**: a plain value is classified by its first
character against the allow-lists below, and anything they don't allow must be quoted.
Treat `scripts/lib/yaml.mjs` as the only reference for what a file means. The patterns
below are the exported constants in that file, so a verifier can check inputs against
them mechanically.

### Lines and whitespace

- UTF-8 text, LF or CRLF line endings, an optional byte order mark at the very start, an
  optional single `---` as the first line.
- **Outside quoted strings, U+0020 (space) is the only whitespace character allowed.**
  Every other whitespace, separator, control or format character (Unicode categories
  `Cc`, `Cf`, `Z`: tab, vertical tab, form feed, carriage return, NEL, no-break space,
  U+2000–U+200A, zero width space, U+2028, U+2029, U+3000, U+FEFF, ...) is rejected with
  a line-numbered error, wherever it is: indentation, after `:` or `-`, inside a plain
  value, before or inside a comment. Inside quotes, the accepted set is wider and is
  `QCHAR` (see "Structure").
- Indentation is spaces only. Children are indented deeper than their parent; siblings
  line up exactly.
- **No trailing spaces** on any line, including blank and comment lines.
- **Exactly one space** after `key:` when a value follows, and exactly one space after `-`
  in a sequence item.
- A **comment** starts with `#` at the start of a line's content, or after **one or more**
  spaces following a value, `key:` or `-`. `#` with no space before it is not a comment.

### Structure

```text
mapping-line  = key ":" ( "" | " " value | " "+ comment )
sequence-line = "-"     ( "" | " " value | " " key ": " ... | " " "- " ... | " "+ comment )
                # A key or "-" with nothing after it holds the block indented below it
                # (or, for a key, a sequence at the key's own indentation), else null.
                # "- key: value" starts a mapping whose further keys line up with "key".
value         = ( quoted | plain | "[]" ) [ " "+ comment ]
quoted        = "'" { QCHAR except "'" | "''" } "'"
              | '"' { QCHAR except '"' and "\" | "\" ( '"' | "\" | "n" | "t" ) } '"'
                # on one line
QCHAR         = one character matching QUOTED_CHAR_RE
QUOTED_CHAR_RE = /^[^\x00-\x08\x0A-\x1F\x7F-\x9F\u2028\u2029]$/u
```

**Inside single- and double-quoted strings**, the accepted set is every character except
the control characters U+0000–U+001F (tab U+0009 is allowed) and U+007F–U+009F, and the
line terminators CR, LF, U+2028 and U+2029 (CR and LF are among the controls). The rule
is the same in every context: after a key, as a sequence item, nested. Any other
character, including a line feed reached inside an open quote, is rejected with an error
naming the line and the character (`character U+2028 (line separator) is not allowed
inside a quoted string`). Write a line break as `\n` in a double-quoted string. A CR
right before LF is a CRLF line ending, not part of the string.

The **only flow form** is the exact token `[]` as a whole value, meaning an empty list.
`[ ]`, `[a]`, `{}` and every other flow collection are rejected; write a block sequence.

### Keys

```text
KEY_RE        = /^[A-Za-z_][A-Za-z0-9_-]*$/
TYPED_WORD_RE = /^(?:true|false|null|yes|no|on|off|y|n)$/i     # a key must not match
```

All-numeric keys such as `1` are outside `KEY_RE`. Duplicate keys are rejected. Every
allowed key, including `__proto__`, `constructor` and `prototype`, is stored as an
ordinary own property (see "Reader APIs").

### Plain values, by first character

A plain (unquoted) value, after any comment is removed, is classified by its first
character. Exactly one branch applies; if the value doesn't fit that branch it must be
quoted.

```text
TEXT_RE       = /^WORD(?: +WORD)*$/u
WORD          = CHAR+(?::CHAR+)*          # a colon only between two CHARs
CHAR          = [A-Za-z0-9_./*+@=%\p{L}\p{M}\p{N}-]
```

1. **First character is a digit, `+` or `-`.** Accepted only as one of:
   - (a) a plain integer, typed as a number: `INT_RE = /^(?:0|-?[1-9][0-9]*)$/`
     **and** `Number.isSafeInteger(Number(value))`, that is from -9007199254740991 to
     9007199254740991 (2^53 - 1) (`0`, `42`, `-7`; no `+`, no leading zero, no `-0`).
     A value matching `INT_RE` outside that range (`9007199254740992`, `-9007199254740992`)
     is rejected with an error asking to quote it;
   - (b) a date, kept as a string: `DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/`
     (`2026-11-10`);
   - (c) a suffixed version, kept as a string:
     `VERSION_RE = /^(?=[0-9.]*\.)[0-9][0-9.]*-[A-Za-z0-9.-]+$/`: digits and dots with
     at least one dot, then `-`, then one or more of `[A-Za-z0-9.-]` (`0.1.0-dev`,
     `1.2.3-rc.1`).

   Anything else starting with a digit, `+` or `-` must be quoted, whatever YAML would do
   with it: `1.5`, `1.2.3`, `0.1.0`, `007`, `1_000`, `1.0_0`, `1:30`, `+1`, `1e3`,
   `0x1F`, `1,000`, `2026-11-10T12:30Z`, commit SHAs such as `8be41d0`, `-x`.
   **A bare version such as `1.2.3` or `0.1.0` must be quoted (`"1.2.3"`); `0.1.0-dev`
   stays plain. Dates (`YYYY-MM-DD`) stay strings and are never converted; timestamps
   must be quoted.**
2. **First character is `.`.** Accepted, as a string, only if the second character is an
   ASCII letter (`DOT_START_RE = /^\.[A-Za-z]/`), the value matches `TEXT_RE`, and it is
   not `.inf` or `.nan` in any letter case (`DOT_WORDS_RE = /^\.(?:inf|nan)$/i`). So
   `.env.test`, `.vscode/settings.json`, `.info` and `.nano` stay plain; `.5`, `.`, `./x`,
   `.inf`, `.iNf` and `.Nan` must be quoted.
3. **First character is an ASCII letter, `_`, `/` or a Unicode letter**
   (`WORD_START_RE = /^(?:[A-Za-z_/]|\p{L})/u`). Exact lowercase `true`, `false` and
   `null` are typed. Any other value matching `TYPED_WORD_RE` (every case variant of
   `true`, `false`, `null`, `yes`, `no`, `on`, `off`, `y`, `n`) must be quoted. Otherwise
   the value must match `TEXT_RE` and is a string: `ACME-12`, `v1`, `t/**`,
   `https://example.org/a`, `npm run migrate:prod`.
4. **Any other first character** (`~`, `*`, `&`, `!`, `|`, `>`, `@`, a backtick, `%`, `?`,
   `[`, `{`, `,`, `#`, quotes are quoted strings, ...): not a plain value; quote it.
   `~` is not null.

So the allowed typed plain scalars are plain integers, `true`, `false` and `null`;
everything else a YAML reader would type as a number, bool or null must be quoted, or it
is rejected. Inside `TEXT_RE`, characters such as `,`, `#`, `'`, `"`, `(`, `)`, `[`, `]`,
`{`, `}`, `!`, `?`, `&`, `$`, `~`, `<`, `>`, `|`, `\` and symbols such as `≤` are not
allowed, nor is `: ` (colon and space): quote such values. Values typically needing
quotes are titles with commas or colons, timestamps, commit SHAs, bare versions, and skill
descriptions.

### Example

```yaml
# A ticket, as an example of what the subset allows
id: ACME-12
title: "Fix the login page: keep the session"
size: 3
draft: false
owner: null
created: 2026-11-10
updated: "2026-11-10T12:30Z"
commit: "8be41d0"
version: 0.1.0-dev
labels:
  - frontend
  - "needs review"
blocked_by: []
owns:
  - src/login/
  - tests/login/
checks:
  - name: unit
    command: npm test
  - name: e2e
    command: npm run e2e  # one or more spaces before a comment
```

### Rejected, with an error

Anything not in the grammar, including:

- any whitespace other than U+0020, or any control or format character, outside quotes;
- inside quotes, any character outside `QUOTED_CHAR_RE` (controls other than tab, CR,
  LF, U+2028, U+2029);
- plain integers outside `Number.isSafeInteger` (quote them);
- trailing spaces, more than one space after `key:` or `-` before a value;
- anchors `&` and aliases `*`; tags `!`;
- block scalars `|` and `>` (use a quoted string with `\n`);
- multi-document markers (`---` after content, `...`) and directives (`%`);
- flow collections of any kind (`[a]`, `[ ]`, `{}`, `{a: 1}`), except the exact `[]`;
- complex keys (`?`), quoted keys, keys outside `KEY_RE`, keys matching `TYPED_WORD_RE`;
- plain values outside their first-character branch (quote them).
