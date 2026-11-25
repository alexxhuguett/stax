---
name: onboard
description: 'Sets up stax for the current repo: the domain settings when they are missing, then the project settings (tracker with a connection test, docs and start-here note, branches, worktree files, parallel limit, budgets, guard mode and quiet hours, deploy commands, accounts pool, machine limits, risky paths, ticket cap, rules list), the verify skill and a throwaway-ticket smoke test, ending with a one-page "how to work here". With "tour" it only explains how stax works. Use when the owner types /ax:onboard, asks to "onboard this project", "set up stax here", "change the stax settings", or asks for a tour of how stax works.'
disable-model-invocation: true
argument-hint: '[tour]'
---

# Onboard

Gets a repo ready for stax in one sitting, and explains the system on request. It reads
like a setup wizard: a banner, a header per step, a few screens of questions with a
recommended answer each, a closing summary. Nothing is written until the owner has seen
the diff and said yes. Decisions P6, P5 and W3 in the stax plugin.

Reference files, read when the step names them:
- [questions.md](questions.md): every question, which screen it is on, what it sets, what to recommend.
- [banner.md](banner.md): the banner, the step headers and the closing summary.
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

Print the banner of [banner.md](banner.md), then [tour.md](tour.md) from the line after
`---`, as written, and stop. Ask nothing and run no commands, so the tour can never change
a file or a tracker.

## Steps

Each owner-facing step opens with its header from [banner.md](banner.md) and at most two
lines of prose, so the run reads as a few screens rather than a wall of text.

1. **Banner, then context.** Print the banner of [banner.md](banner.md), then run the
   "Context" block of [commands.md](commands.md). Outside a git repo, stop and say
   onboarding runs from inside the project's repo, so that settings never land in a
   random folder. Note which settings files exist, and make the staging folder
   ("Stage"), where every file is drafted before the owner sees it.
2. **Say what will happen** in two lines (the steps ahead; nothing is written before a
   diff and a yes), then ask M1 of [questions.md](questions.md): walk through, or take all
   recommendations. On a re-run, the current values are the recommendations, so taking
   them changes nothing.
3. **Domain setup** when `<config dir>/stax/domain.yml` is missing. Ask D1 to D5 in the
   two calls of [questions.md](questions.md), stage `domain.yml` ([files.md](files.md))
   with the never-read and allowed lists the safety hooks read, check it, show the diff
   and ask the domain "Write" confirmation (it is outside the repo). Install on
   `Write it`; otherwise stop: project setup needs a domain, because the hooks read its lists.
   An existing `domain.yml` is not asked about again; if it fails the check, stop with
   the problems, so that a broken file is fixed by the owner rather than overwritten.
4. **Read the repo first:** the "Read the repo" and "Read existing settings" blocks of
   [commands.md](commands.md). Note what each question can infer, so that the owner is
   asked only what the repo can't tell.
5. **Ask the project questions** P1 to P14 in the four calls of [questions.md](questions.md).
   After the first call, run P2's connection test of [adapter.md](adapter.md) and do
   not go on until it passes or the owner picks another tracker, so that no settings
   name a tracker that doesn't answer.
6. **Stage and check.** Write into the staging folder every file of [files.md](files.md)
   that applies: the settings file (with the deploy list the always-stop hook reads), the
   machine file (accounts and limits), the start-here pointer in `CLAUDE.md`, a start-here
   note and decision log if missing, the rules list if P14 chose a new one, the tickets
   folder, `.gitignore` lines, and a new adapter if P2 or P3 made one. Run "Check" on every
   settings file and fix until it prints `ok`, so the owner never approves a file the hooks
   would reject.
7. **Diff and ask.** Run "Diff" and show the output in a fenced block, then ask the
   "Write these files?" confirmation, with the paths outside the repo named in it. If
   there is no diff, say "Settings are up to date" and skip to step 9. On anything but
   `Write them`, stop and give the staging path, so a re-run never overwrites hand edits
   without consent.
8. **Install** ("Install" in [commands.md](commands.md)), then check the installed
   settings again. Create the integration branch if P4 needs it ([files.md](files.md)).
9. **Safety check: server-side boundary** per [server-boundary.md](server-boundary.md)
   (decision 2026-11-11, T14 threat model): run its read-only checks (production branch
   protected, token limited to the allowed repos) and show the results. Never change a
   server setting, even if asked (W8: permissions always stop); the owner does it. The
   answer goes on the closing page, as no setting holds it yet.
<!-- cc:begin -->
10. **Skill shell lines** (owner decision 2026-11-13): scan first ([commands.md](commands.md)),
    then ask S1 of [questions.md](questions.md) in one call with the boundary question,
    even after "Take all recommendations". Write only after `On` and `Add it`, so the
    owner sees the real cost before any settings file changes.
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
12. **Smoke test and commit:** one call with both confirmations of [questions.md](questions.md),
    the commit one listing the repo files this run changed (settings, `CLAUDE.md`, docs,
    verify skill, `.gitignore`). Run the test per [smoke-test.md](smoke-test.md); on a
    re-run with the same tracker settings, skipping is recommended (no new throwaway tickets).
13. **Commit** on `Commit` only those paths, with literal `git add <paths>` and
    `git commit -m "Set up stax"`, and never push, because pushing is the owner's call.
14. **Close** with the summary of [banner.md](banner.md), then the page of
    [how-to-work-here.md](how-to-work-here.md) filled in with this project's values.
    Everything that failed or is still a draft goes under "To fix first", in plain
    words, so the owner sees what isn't ready.

## Rules

- **Ask with the `AskUserQuestion` tool, in the screens of [questions.md](questions.md):** recommended option first, labelled " (Recommended)", with its reason; a typed "Other" answer that isn't valid gets one line why and the same question again. <!-- cc -->
- **Without a question tool,** ask in plain text, one question at a time,
  recommendation first, so a headless session can still finish onboarding.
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

First run, plain files; each `[...]` is one question-tool screen:

```text
owner  /ax:onboard
ax     banner · [Setup: Walk me through (Recommended) | Take all recommendations]
ax     step 1 of 5 · Domain    [Domain, Identity, Repos] [Never read, Defaults] diff [Write]
ax     step 2 of 5 · Project   [Settings, Tracker, Docs, Branches] ... diff [Write]
ax     step 3 of 5 · Safety check   [Boundary, Shell lines] [Add this?]
ax     step 4 of 5 · Verify skill   (make-verifier's own screens)
ax     step 5 of 5 · Smoke test     [Smoke test, Commit]
ax     ◆ stax · ready  ✔ domain  ✔ project settings  ✔ smoke test ... then the page
```
