---
name: onboard
description: 'Sets up stax for the current repo: the domain settings when they are missing, then the project settings (tracker with a connection test, docs and start-here note, branches, worktree files, parallel limit, budgets, guard mode and quiet hours, deploy commands, accounts pool, machine limits, risky paths, ticket cap, rules list), the verify skill and a throwaway-ticket smoke test, ending with a one-page "how to work here". With "tour" it only explains how stax works. Use when the owner types /ax:onboard, asks to "onboard this project", "set up stax here", "change the stax settings", or asks for a tour of how stax works.'
disable-model-invocation: true
argument-hint: '[tour]'
---

# Onboard

Gets a repo ready for stax in one sitting, and explains the system on request. The owner
answers one question at a time, each with a recommended answer; nothing is written until
they have seen the diff and said yes. Decisions P6, P5 and W3 in the stax plugin.

Reference files, read when the step names them:
- [questions.md](questions.md): every question, what it sets, how to infer it, what to recommend.
- [files.md](files.md): every file onboarding writes, with examples.
- [commands.md](commands.md): the shell blocks (context, staging, check, diff, install).
- [adapter.md](adapter.md): tracker connection tests, and writing an adapter that doesn't exist yet.
- [server-boundary.md](server-boundary.md): the threat model, and checking the server-side boundary.
- [smoke-test.md](smoke-test.md): the throwaway-ticket test.
- [how-to-work-here.md](how-to-work-here.md): the closing page.
- [tour.md](tour.md): what `tour` prints.
- [eval-cases.md](eval-cases.md): behaviour cases for evals; not needed at run time.

## Input

The arguments are `$ARGUMENTS`, with surrounding spaces ignored. <!-- cc -->

| Arguments | Does |
|---|---|
| none | full onboarding (the steps below) |
| exactly `tour` | prints the tour, then stops |
| anything else | prints `usage: /ax:onboard [tour]` and stops <!-- cc --> |

Check this before any question, read or write, so a typo such as `tuor` or `--tour` never
starts a setup the owner didn't ask for. Match it yourself and never put the typed text
in a shell command, not even quoted: the text could close the quotes and run. Matching is exact: `Tour`, `tour me` and
`tour tour` are "anything else".

## Tour

Print [tour.md](tour.md) from the line after `---`, as written, and stop. Ask nothing and
run no commands, so the tour can never change a file or a tracker.

## Steps

1. **Context.** Run the "Context" block of [commands.md](commands.md). Outside a git
   repo, stop and say onboarding runs from inside the project's repo, so that settings
   never land in a random folder. Note which settings files exist, and make the staging
   folder ("Stage"), where every file is drafted before the owner sees it.
2. **Say what will happen,** in at most four lines: domain setup (if `domain.yml` is
   missing), about fourteen questions with recommendations, a server-side safety check, then
   the verify skill and a smoke test; nothing is written before a diff and a yes; `go`
   takes all remaining recommendations. A re-run says instead that the current values are the
   recommendations, so pressing `go` changes nothing.
3. **Domain setup** when `<config dir>/stax/domain.yml` is missing. Ask D1 to D5 of
   [questions.md](questions.md), stage `domain.yml` ([files.md](files.md)) with the
   never-read and allowed lists the safety hooks read, check it,
   show the diff and ask "Write this to `<path>`?" (it is outside the repo). Install on
   yes. On no, stop: project setup needs a domain, because the hooks read its lists.
   An existing `domain.yml` is not asked about again; if it fails the check, stop with
   the problems, so that a broken file is fixed by the owner rather than overwritten.
4. **Read the repo first:** the "Read the repo" and "Read existing settings" blocks of
   [commands.md](commands.md). Note what each question can infer, so that the owner is
   asked only what the repo can't tell.
5. **Ask the project questions** P1 to P14 of [questions.md](questions.md), one per
   message, waiting for each answer. P2 includes the connection test of
   [adapter.md](adapter.md): do not go on to P3 until it passes or the owner picks
   another tracker, so that no settings name a tracker that doesn't answer.
6. **Stage and check.** Write into the staging folder every file of [files.md](files.md)
   that applies: the settings file (with the deploy list the always-stop hook reads), the
   machine file (accounts and limits), the start-here pointer in `CLAUDE.md`, a start-here
   note and decision log if missing, the rules list if P14 chose a new one, the tickets
   folder, `.gitignore` lines, and a new adapter if P2 or P3 made one. Run "Check" on every
   settings file and fix until it prints `ok`, so the owner never approves a file the hooks
   would reject.
7. **Diff and ask.** Run "Diff" and show the output, then ask once: "Write these
   files? Recommended: yes." List the paths outside the repo separately. If there is no
   diff, say "Settings are up to date" and skip to step 9. On no, stop and give the
   staging path, so a re-run never overwrites hand edits without consent.
8. **Install** ("Install" in [commands.md](commands.md)), then check the installed
   settings again. Create the integration branch if P4 needs it ([files.md](files.md)).
   If a bootstrap file from "Context" is now shadowed by a repo file, ask to delete it,
   so two settings files don't disagree later.
9. **Server-side boundary** per [server-boundary.md](server-boundary.md) (decision
   2026-11-11, T14 threat model): say in two lines that the hooks catch our own agents'
   mistakes and the real boundary is on the code host, run its read-only checks
   (production branch protected, token limited to the allowed repos), then ask `done`,
   `skip` or `later`; anything else re-asks. Never change a server setting, even if
   asked (W8: permissions always stop); the owner does it. The answer goes on the
   closing page, as no setting holds it yet.
<!-- cc:begin -->
10. **Skill shell lines** (owner decision 2026-11-13): scan first ([commands.md](commands.md)),
    then ask S1 of [questions.md](questions.md) even after `go`, listing the skills it
    would stop and recommending on. Write only after `on` and a `yes`, so the owner
    sees the real cost before any settings file changes.
<!-- cc:end -->
11. **Verify skill.** Follow the make-verifier skill's steps; a failed doctor goes into
    the closing page and does not stop onboarding. It asks its own questions and its own
    "write these files?", and leaves its files for step 13 to commit.
<!-- cc:begin -->
   `/ax:make-verifier` is manual-only, so it can't be invoked from here: read
   `${CLAUDE_PLUGIN_ROOT}/skills/make-verifier/SKILL.md` and use
   `RENDER` = `node "${CLAUDE_PLUGIN_ROOT}/skills/make-verifier/scripts/render.mjs"`,
   because its own `${CLAUDE_SKILL_DIR}` would point at this skill's folder.
<!-- cc:end -->
12. **Smoke test** per [smoke-test.md](smoke-test.md), after asking; on a re-run with the
    same tracker settings, recommend skipping it, so it leaves no new throwaway tickets.
13. **Commit, if the owner wants.** List the repo files this run changed (settings,
    `CLAUDE.md`, docs, verify skill, `.gitignore`) and ask "Commit these as 'Set up
    stax'? Recommended: yes" when the settings live in the repo, "no" when they live in
    the domain (a team repo). Commit only those paths, with literal `git add <paths>` and
    `git commit -m "Set up stax"`, and never push, because pushing is the owner's call.
14. **Close with the page** of [how-to-work-here.md](how-to-work-here.md), filled in
    with this project's values. Everything that failed or is still a draft goes under
    "To fix first", in plain words, so the owner sees what isn't ready.

## Rules

- **One question per message, each with a recommendation and its reason** (format in
  [questions.md](questions.md)), so the owner can answer with `ok`.
- **Nothing is written before a diff and a yes,** in the repo or outside it. The only
  places onboarding writes are the repo, `<config dir>/stax/` and the tracker; anything
  else is asked about by path first.
- **Never read or ask for secret values.** Env files are listed by name only; credentials
  are names plus where they come from.
- **Generic verbs only** for tickets and docs (`docs/contracts/verbs.md`), each run as
  the project's adapter maps it, like the `tickets` skill does; never a raw tracker
  call, so the smoke test proves the calls a build will make.
- **Never improvise a setting.** A value the owner didn't give and the repo doesn't show
  is left to its default from `config.md`, not guessed.

## Example

First run, plain files, abridged:

```text
owner  /ax:onboard
ax     No stax settings yet. Domain first (5 questions), then 14 about this repo,
       then the verify skill and a smoke test. Nothing is written until you see a diff.
       Reply ok to take a recommendation, go to take all of them.
ax     1 of 5 · Domain name
       Recommended: personal (this session uses ~/.claude). Reply ok or a name.
...
ax     Write these 5 files? Recommended: yes.
       In the repo: .stax/config.yml, CLAUDE.md, docs/start-here.md, ...
owner  yes
ax     Smoke test passed: SMOKE1 and SMOKE2 created, claimed, logged and dropped.
ax     ## How to work in example-app ...
```
