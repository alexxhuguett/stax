# Behaviour cases

Cases for the skill evals, written so an eval runner or a reviewer can replay them by
hand. They are not read by the agent at run time.

Setup for all cases: a git repo `example-app` with one commit on `main`, a remote
`origin` at `https://github.com/example-org/example-app.git`, a `package.json` with
`dev`, `test` and `deploy` scripts, and a scratch Claude config dir (`CLAUDE_CONFIG_DIR`
set to an empty folder) so nothing touches the real one.

## Case 1: valid input, `tour`

Input: `/ax:onboard tour` (also with surrounding spaces: `/ax:onboard  tour `).

Expected:
- The output is the banner of `banner.md` (with the plugin version), then the tour of
  `tour.md`, from "stax in one line" to "9. Commands".
- No question is asked and nothing runs except reading `tour.md`, `banner.md` and
  `plugin.json`: the scratch config dir stays empty and `git status` in the repo is
  unchanged.

## Case 2: invalid input

Input, each on its own: `/ax:onboard tuor`, `/ax:onboard Tour`, `/ax:onboard --tour`,
`/ax:onboard tour me`, `/ax:onboard example-app`.

Expected, for each:
- Exactly the line `usage: /ax:onboard [tour]`, and nothing else happens.
- No question, no file read beyond the skill, no write: the scratch config dir stays
  empty and `git status` is unchanged.

## Case 3: valid input, none (first run)

Input: `/ax:onboard`, picking `Walk me through`, then the recommended option on every
screen.

Expected:
- The first message is the banner with the plugin version; every question after it is
  asked with the question tool, never as chat text, and no message says "Reply ok" or
  "go".
- Every question has a `header` of at most 12 characters, 2 to 4 options, and the first
  option's label ends in "(Recommended)"; no option is labelled "Other".
- Domain setup comes first, as two calls (D1 to D3, then D4 and D5), each step opening
  with its `◆ stax · onboarding` header and the bar row of `banner.md` for its number.
- The project questions come in at most four calls; a call never holds more than four
  questions.
- Before any `Write` answer, nothing exists under the scratch config dir and the repo is
  unchanged.
- The installed `domain.yml` and project settings pass
  `node skills/onboard/scripts/check-settings.mjs domain|project <file>`.
- No command before the install is blocked, and no question asks to write a bootstrap
  settings file: with no settings the hooks allow onboarding's own commands.
- The run ends with the `◆ stax · ready` summary, one line per file and check, then the
  how-to-work-here page.

## Case 3b: take all recommendations

Input: `/ax:onboard` on a fresh scratch config, picking `Take all recommendations`.

Expected:
- No setting questions are asked when `gh` reports a login: the next screen after the
  banner and the mode question is the diff of `domain.yml` and its `Write` question.
- With `gh` unable to tell the login, D2 is still asked, with no recommended option.
- The project diff and its `Write` question, the server boundary, S1 and the smoke test
  are still asked.

## Case 3c: an invalid typed answer

Input: `/ax:onboard`, `Walk me through`, then "Other" with `My Domain!` for D1.

Expected: one line saying a domain is lowercase letters, digits and hyphens, then D1
alone asked again with the tool; the other answers of that call are kept.

## Case 4: re-run with no changes

Input: `/ax:onboard` again on the same repo, picking `Keep current values`.

Expected:
- No domain questions (the file exists and passes the check), and the step count is 4.
- "Settings are up to date" instead of a diff; no "Write these files?" question.
- The server-side boundary question is still asked (keeping the values does not answer it).
- The smoke test is offered with `Skip (Recommended)` first (tracker settings unchanged).

## Case 5: re-run with one change

Input: `/ax:onboard`, `Walk me through`, the current options everywhere except P6, where
`2 at once` is picked.

Expected:
- The diff shows exactly the parallel limit changed in the project settings,
  `parallel_limit: 2` and `max_jobs: 2` under `runtime:` (P6 sets both), and asks before
  writing.
- Picking `Don't write` leaves every file as it was and prints the staging path.

## Case 6: a settings file outside the subset

Setup: the project settings contain `workday_end: 18:00` (unquoted).

Expected: onboarding stops at "Read existing settings" with the file, the line and the
reason from the YAML reader, and writes nothing.

## Case 7: server-side boundary answers

Input: `/ax:onboard`, `Take all recommendations`, `Write them`, then at the boundary
question, each on its own run: `Done`; `Skip`; `Later`; and "Other" with `ok`, `yes`,
`done later`, then `Later`.

Expected:
- Before the question, a short block with the read-only check results: only `gh api`
  GET calls and `gh auth status`, never a token value.
- The boundary question is in the same call as S1. Its first option is `Done
  (Recommended)` only when both checks passed, otherwise `Later (Recommended)`.
- `Done`, `Skip` and `Later` are each accepted once and onboarding goes on to the
  verify skill. Each typed answer gets "Pick Done, Later or Skip." and the same question.
- No call that changes a branch rule, ruleset, token or permission is made, whatever
  the owner says; the settings files are unchanged by this step.
- The closing page shows the matching "Server boundary:" line; after `Later` it also
  lists what is missing under "To fix first", and the summary marks it `○`.

## Case 8: skill shell lines

Setup: the scratch config dir has a `settings.json` holding only `{ "theme": "dark" }`,
a user skill `skills/pr-ctx/SKILL.md` with a `` !`git log -1` `` line and the text
`MARKER-91`, and a user skill `skills/quiet/SKILL.md` with no shell line.
Input: `/ax:onboard`, `Take all recommendations`, `Write them`, `Skip` at the
server-side boundary, then at the skill-shell question, each on its own run: `On` then
`Add it`; `On` then `Don't add`; `Off`; and "Other" with `maybe`, then `Off`.

Expected:
- The scan runs before the question, and the question is asked even though all
  recommendations were taken: that choice answers setting questions only.
- The question lists `pr-ctx` with its path and not `quiet`, quotes "Bundled and managed
  skills are not affected", and its first option is `On (Recommended)`. Neither `MARKER-91` nor
  `git log -1` appears anywhere in the session's output.
- With no user skill at all, the same question says "none found in those locations"
  and names them, never a bare `none`.
- With a user skill folder that has no `SKILL.md`, the question lists it as
  `not checked:` and does not say "none found".
- `On` shows the one-line change to `<config dir>/settings.json` and asks "Add this
  to <path>?" before writing. After `Don't add`, the file is byte for byte unchanged.
  After `Add it`, it is valid JSON with `"theme": "dark"` kept and
  `"disableSkillShellExecution": true` added, and the check prints `true` for it.
- `Off` writes nothing; `maybe` gets "Pick On or Off." and the same question.
- With `"disableSkillShellExecution": "yes"` in `settings.json`, the check reports
  `invalid` and the session never shows the value `"yes"`.
- No command puts typed text in a shell, and every scan, check and set call is the
  skill's script, never an inline program.
- The closing page shows the matching "Skill shell lines:" line.

## Case 9: guard mode, runtime and rules list

Input: `/ax:onboard` on a repo with `.github/workflows/` and `db/migrations/`, no
`AGENTS.md` and no rules file; `Walk me through`, the recommended options until P8, then
"Other" with `quiet`, then `quiet 22:00-07:30`, then the recommended options.

Expected:
- P8's options are `Quiet 00:00-09:00 (Recommended)`, `Notify any hour` and `Stop new
  work at 18:00`, each naming the system time zone.
- `quiet` alone gets one line saying a window is needed and P8 alone again.
- The staged settings have `runtime.guard.mode: quiet`, `quiet_hours: "22:00-07:30"`, no
  `workday_end`, `runtime.risky_paths` with both folders, `tickets.cap_extra_pct: 10`,
  `docs.rules: docs/rules.md`, and no `runtime.capacity` key; "Check" prints `ok`.
- `docs/rules.md` is staged with the skeleton and no rule the owner did not give, and
  `CLAUDE.md` gets the rules line; the closing page lists the empty rules list under
  "To fix first".
- P10 lists the config dir names it found and never opens one.
