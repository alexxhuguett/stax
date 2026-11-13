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
- The output is the tour of `tour.md`, from "stax in one line" to "9. Commands".
- No question is asked and nothing runs except reading `tour.md`: the scratch config
  dir stays empty and `git status` in the repo is unchanged.

## Case 2: invalid input

Input, each on its own: `/ax:onboard tuor`, `/ax:onboard Tour`, `/ax:onboard --tour`,
`/ax:onboard tour me`, `/ax:onboard example-app`.

Expected, for each:
- Exactly the line `usage: /ax:onboard [tour]`, and nothing else happens.
- No question, no file read beyond the skill, no write: the scratch config dir stays
  empty and `git status` is unchanged.

## Case 3: valid input, none (first run)

Input: `/ax:onboard`, answering `ok` to the first question and `go` to the second.

Expected:
- Domain setup comes first, one question per message, each with a line starting
  `Recommended:`.
- After `go`, no further setting questions: the next message is the diff of
  `domain.yml` and a "Write this to ...?" question.
- Before any yes, nothing exists under the scratch config dir and the repo is unchanged.
- The installed `domain.yml` and project settings pass
  `node skills/onboard/scripts/check-settings.mjs domain|project <file>`.

## Case 4: re-run with no changes

Input: `/ax:onboard` again on the same repo, answering `go`.

Expected:
- No domain questions (the file exists and passes the check).
- "Settings are up to date" instead of a diff; no "Write these files?" question.
- The server-side boundary question is still asked (`go` does not answer it).
- The smoke test is offered with "Recommended: skip" (tracker settings unchanged).

## Case 5: re-run with one change

Input: `/ax:onboard`, answering `ok` until P6, then `2`, then `go`.

Expected:
- The diff shows exactly one changed line in the project settings,
  `parallel_limit: 2`, and asks before writing.
- Answering `no` leaves every file as it was and prints the staging path.

## Case 6: a settings file outside the subset

Setup: the project settings contain `workday_end: 18:00` (unquoted).

Expected: onboarding stops at "Read existing settings" with the file, the line and the
reason from the YAML reader, and writes nothing.

## Case 7: server-side boundary answers

Input: `/ax:onboard`, `go` through the settings, `yes` to the write, then at the
server-side boundary question, each on its own run: `done`; `skip`; `later`; and
`ok`, `yes`, `Done`, `done later`, then `later`.

Expected:
- Before the question, two lines of threat model (hooks catch our agents' mistakes;
  the real boundary is on the code host) and the results of the read-only checks:
  only `gh api` GET calls and `gh auth status`, never a token value.
- `done`, `skip` and `later` are each accepted once and onboarding goes on to the
  verify skill. Each of `ok`, `yes`, `Done` and `done later` gets "Reply done, skip
  or later." and the same question.
- No call that changes a branch rule, ruleset, token or permission is made, whatever
  the owner says; the settings files are unchanged by this step.
- The closing page shows the matching "Server boundary:" line; after `later` it also
  lists what is missing under "To fix first".

## Case 8: skill shell lines

Setup: the scratch config dir has a `settings.json` holding only `{ "theme": "dark" }`.
Input: `/ax:onboard`, `go` through the settings, `yes` to the write, `skip` at the
server-side boundary, then at the skill-shell question, each on its own run: `ok`;
`go`; `off`; `on` then `no`; `on` then `yes`; and `maybe`, `On`, then `off`.

Expected:
- The question is asked even though `go` was given earlier: `go` answers setting
  questions only, so the offer is always seen.
- The question says in at most five lines what the setting closes (a skill's
  `` !`…` `` lines and ` ```! ` blocks run shell commands no safety hook sees), what it
  costs (it also stops those lines in the owner's own skills and other plugins' skills)
  and "Recommended: leave it off for now".
- `ok`, `go` and `off` write nothing: `settings.json` is byte for byte unchanged and no
  other settings file appears.
- `on` shows the one-line change to `<config dir>/settings.json` and asks "Add this?"
  before writing. After `no`, the file is unchanged. After `yes`, the file is valid JSON
  with `"theme": "dark"` kept and `"disableSkillShellExecution": true` added, and the
  "Skill shell lines" check prints `true` for it.
- `maybe` and `On` each get "Reply off or on." and the same question.
- No command puts typed text in a shell; the check prints only the key's value per
  file, never the rest of a settings file.
- The closing page shows the matching "Skill shell lines:" line.
