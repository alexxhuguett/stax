---
name: make-verifier
description: 'Generates or updates a project''s own verify skill (launch, doctor, drive, evidence, cleanup, helpers, backend and frontend parts) and its rules list (privacy, data, statistics and domain rules every agent reads) from its code, scripts and CI, asks the owner only what it cannot infer, then runs the new doctor once. Use when onboarding a project, when asked to "make a verifier", "set up verification" or "regenerate the verify skill", or when a doctor failure shows the verify skill needs fixing.'
disable-model-invocation: true
---

# Make verifier

Builds the project's `verify` skill: how to launch, health-check (doctor), drive, capture
evidence from, and clean up this project, plus helpers that give each worktree its own
ports and test database. Every later verification depends on it.

What it writes, into the folder named by `verify_skill` in the project settings (default
`.claude/skills/verify/`): `SKILL.md`, `helpers.mjs`, `verify.json` (the answers),
`sides.md` (the backend and frontend parts the two verifiers read: paths, repeat runs,
languages, design, demo, and where the rules list is) and `evidence-format.md` (the
evidence parts of the stax contracts, copied at render time and stamped with the stax
version, refreshed on every re-run). In the repo itself it also writes the project's
**rules list** (step 5), with the owner. The generated skill may be
loaded by agents on their own, unlike this command, so that a verifier can use it directly.
The templates are in [templates/](templates/SKILL.md.tmpl); the fields of `verify.json`
are in [answers.md](answers.md).

**Never-run means draft.** A freshly written skill starts with a draft note. Only a
passing doctor run, started by step 11, removes it; a failing one leaves it, so that no
one trusts a verify skill that has never worked.

## Commands

In the steps, `RENDER` stands for this command; type the command itself, not the word:
`node "${CLAUDE_SKILL_DIR}/scripts/render.mjs"` <!-- cc -->
Run it from the repo root. On bad input it prints one `make-verifier:` line naming the
problem and exits 2; fix that problem, never work around it.

## Steps

1. **Settings.** Run `RENDER settings`. Note `verify_skill`, `verify_skill_abs`,
   `project`, `run_folder` and `installed`. If it warns that there are no project
   settings, tell the owner the defaults are used and that onboarding sets them, so that
   the skill doesn't land somewhere they didn't expect.
2. **Start from what exists.** If `installed` is true, read `<verify_skill>/verify.json`
   and use it as the first draft, so that earlier answers aren't asked again. This is a
   re-run: steps 8 and 9 decide what changes.
3. **Read the repo.** Run `RENDER detect`, then read the README, `CLAUDE.md` or
   `AGENTS.md`, the CI workflow files it lists, the package scripts or Makefile targets,
   and the start and test commands they call, then the folders that tell the two sides
   apart (server and client code, translation files, a design folder). Env files are
   listed by name only: never open them, since they may hold secrets.
4. **Draft the answers.** Make a new temporary folder outside the repo (`mktemp -d`)
   and write `verify.json` there, filling every field you can infer per
   [answers.md](answers.md). Keep a list of the fields you could not settle from the repo.
   Writing it outside the repo means a half-done draft is never committed.
5. **Rules list.** The verifiers generate their attacks from it, and its data rules bind
   every agent, other people's included, so it must live in the repo where they read it.
   1. Look for one (a rules, data-policy or privacy doc that `AGENTS.md` or `CLAUDE.md`
      points to). Found: use its path as `rules`; never rewrite it.
   2. None: ask the owner whether to create it (`Create docs/rules.md (Recommended)`,
      `No rules list`, or a path typed in "Other"). On a create, run
      `RENDER rules --to <path>` (it writes a skeleton and refuses an existing file), then
      fill it with the owner, one question per kind: data, privacy, statistics, domain. Rules
      you found in the README, docs or tickets are offered as drafts, never written as
      settled; each is an option the owner keeps or not. On no, `rules` is `null`.
   3. Ask before adding one line to `AGENTS.md` (or `CLAUDE.md` when there is no
      `AGENTS.md`): "Read `<path>` before any work; its data rules apply to every agent."
      A rule that agents never read protects nothing.
6. **Ask.** For the unsettled fields, in the order of [answers.md](answers.md), ask with
   your recommended answer first and why, up to 4 independent fields per call ("How to
   ask" there). Ask nothing you could infer. For credentials ask for names and where they
   come from, never values, otherwise a secret ends up in a committed file.
7. **Render.** Run `RENDER render --spec <tmp>/verify.json --target <verify_skill>
   --out <tmp>/staged`. If it rejects a field, fix the answer (ask the owner if the fix
   is not obvious) and render again into a new `--out` folder.
8. **Diff.** Run `RENDER diff --staged <tmp>/staged --installed <verify_skill_abs>` and
   show the owner the output. On a first run every file is `new` and shown in full
   (except `helpers.mjs`, the same stax script everywhere). If it ends with
   `diff: no changes` and `installed SKILL.md: not draft`, stop and say the skill is
   already up to date; with no changes but `draft`, skip to step 11.
9. **Ask before writing:** "Write these files to `<verify_skill>`?", options `Write them
   (Recommended)` and `Don't write`, and wait for a clear yes (only the write option), so
   that a re-run never overwrites hand edits without consent. Otherwise stop and give
   the staging path. Files marked `kept` are not generated and stay as they are.
10. **Install.** Run `RENDER install --staged <tmp>/staged --to <verify_skill_abs>`.
   The installed `SKILL.md` is marked draft, even if an earlier version had passed,
   because the changed skill has never run.
11. **Run the doctor once.** Run `RENDER doctor --skill <verify_skill_abs>`. It runs the
    generated doctor from the repo root; on `doctor: pass` it removes the draft note
    and prints `draft mark removed`.
12. **On a doctor failure,** the environment or the answers are wrong, not any ticket.
    Read the `FAIL` lines, fix `verify.json` (asking the owner when the fix needs a fact
    you don't have, such as a missing tool or file), then repeat steps 7 to 11. After
    three failed rounds, stop and report the failing checks with the skill left as
    draft, so that the owner fixes the environment instead of you guessing further.
13. **Free the slot.** Run `node <verify_skill>/helpers.mjs cleanup`, otherwise the
    doctor's database and slot stay claimed for this worktree.
14. **Report** in at most 10 lines: where the skill is, project type, doctor result,
    whether it is still draft, anything not covered (no behaviour tests, no health
    route, no rules list, no design, no demo), and the files to commit (the skill
    folder, the rules list, the `AGENTS.md` line). Do not commit them yourself unless the owner asks,
    so that onboarding commits them together.

## Rules

- **Ask with the `AskUserQuestion` tool**, recommended option first ending in " (Recommended)", up to 4 independent questions per call, so the owner answers in clicks, not a chat protocol. <!-- cc -->
- Without a question tool, ask in plain text, one question at a time, recommendation first.
- **Only the doctor removes the draft note,** through step 11. Never delete it by hand,
  otherwise a skill that never ran looks trusted.
- **Environment failures are fixed in the skill,** by changing `verify.json` and
  re-running these steps, never by a per-ticket workaround, so that every worker gets the
  fix at once.
- **No secrets in the skill.** Credentials are names plus a source (`.env.test`, `env`);
  the renderer rejects values that look like secrets. Never paste a value into
  `verify.json`, a question or the report.
- **Generic verbs only.** This skill touches no tracker or docs tool; if the owner wants
  the result logged on a ticket, that is the caller's job.

## Example

A web project with no settings, first run (output trimmed):

```text
settings  -> verify_skill .claude/skills/verify, installed false, warning: no project settings
detect    -> package.json scripts dev, test, e2e; env_files .env.test
ask       -> Browser: "Which browser tool should verifiers use?"
             [Project's Playwright (Recommended)] [Playwright MCP] (@playwright/test is installed)
rules     -> none found; owner: Create docs/rules.md -> skeleton written, 6 rules filled in with the owner
diff      -> new SKILL.md, evidence-format.md, helpers.mjs, sides.md, verify.json; diff: 5 file(s) would change
install   -> installed SKILL.md, evidence-format.md, helpers.mjs, sides.md, verify.json (marked draft ...)
doctor    -> ok prerequisite node ... ok app ready at http://localhost:4300/api/health
             doctor: pass; draft mark removed
```
