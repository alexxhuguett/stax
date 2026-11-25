# Questions

The questions onboarding asks, which call each one goes in, and what it sets. Each one
sets keys from `docs/contracts/config.md` in the stax plugin. Before asking, look up what
the "Infer from" column names; the recommended option comes from that, never from a guess.

## How to ask

Every question is asked with the `AskUserQuestion` tool, in the calls listed under "Screens", so a step is one or two screens. <!-- cc -->
Without a question tool, ask the same questions in plain text, one at a time,
recommendation first.

- **Shape of a question:** `header` (the chip, at most 12 characters, given below), the
  question in one sentence, and 2 to 4 options: a `label` of 1 to 5 words and a one-line
  `description` saying what it sets or why. The recommended option comes first, its
  label ending in ` (Recommended)`, and its description gives the reason, so no extra
  line of why is needed.
- **Never add an "Other" option:** the tool adds one. Typed values (a name, a path, a
  command, a time) come through it; the "Typed answers" column says what is accepted.
- **A typed answer outside the accepted set** gets one line saying what is accepted, and
  that one question again with the tool; never a guessed reading.
- **Skip what the repo settles.** If the answer is certain from the repo (one remote, one
  obvious branch pair), leave the question out of its call and show the value in the
  diff, so the owner only answers real choices. A call left with no questions is skipped.
- **On a re-run** the current value is the recommended option, its label ending in
  ` (current)` before ` (Recommended)`, so a re-run changes nothing unless the owner
  picks something else.
- **"Take all recommendations"** (M1) skips every setting question below that has a
  recommendation. The diffs and their "Write?" questions still come, so nothing is written
  unseen; D2 without a GitHub login, the server boundary, S1 and the smoke test are always
  asked, because no recommendation can answer them.
- **Never ask for a secret's value.** Ask for names and where they come from.

## Screens

| Call | Step | Questions | Asked when |
|---|---|---|---|
| 1 | before step 1 | M1 | always |
| 2 | Domain | D1, D2, D3 | `domain.yml` missing |
| 3 | Domain | D4, D5 | `domain.yml` missing |
| 4 | Domain | write `domain.yml` | after its diff |
| 5 | Project | P1, P2, P3, P4 | walking through |
| 6 | Project | P5, P6, P7, P8 | walking through |
| 7 | Project | P9, P10, P11, P12 | walking through |
| 8 | Project | P12b, P13, P14 | walking through |
| 9 | Project | write the files | after the diff |
| 10 | Safety check | Boundary, S1 | always |
| 11 | Smoke test | run the smoke test, commit | always |

Follow-ups get a call of their own, only when an answer needs one: P2's failed connection
test or label setup ([adapter.md](adapter.md)), P10's reserved account, S1's "Add this?",
and the smoke test's "Delete the throwaway files?". The verify skill asks its own.

## Setup mode (M1, header `Setup`)

"How do you want to set up stax here?"
- First run: `Walk me through (Recommended)`: "About 15 questions on 4 to 6 screens, each
  with a recommendation."; `Take all recommendations`: "Uses every recommendation; you
  still see the diff before anything is written."
- Re-run: `Keep current values (Recommended)`: "The current settings are the
  recommendations; nothing changes."; `Walk me through`: "Change any setting, a screen
  at a time."

## Domain setup (only when `domain.yml` is missing)

| # | Header | Sets | Infer from | Options, recommended first | Typed answers |
|---|---|---|---|---|---|
| D1 | `Domain` | `domain` | the config dir name: `~/.claude-<name>` gives `<name>` | `<name>`, or `personal` for plain `~/.claude`; then `personal` (or `work` when the first is `personal`) | lowercase letters, digits, hyphens |
| D2 | `Identity` | `identity.name`, `.email`, `.github` | `git config user.name`, `git config user.email`, `gh api user --jq .login` (read only) | `<name>, @<login>` (email in the description); then the same without a login ("GitHub claims need one later"). When `gh` can't tell the login, recommend nothing: say why in the question and let the owner type it | name, email and login, comma-separated |
| D3 | `Repos` | `allowed.orgs`, `allowed.repos` | the owner of this repo's remotes (`git remote -v`) | `All of <owner>`; `Only <owner/repo>`; `None` (`orgs: []`) | org names and `owner/repo` entries |
| D4 | `Never read` | `never_read` | the built-in list of the never-read hook | `Built-in list`, the description naming `**/.env`, `**/.env.*`, `**/*.pem`, `**/*.key`, `**/id_rsa*`, `**/id_ed25519*`, `~/.ssh/**`, `**/recovery-codes*`; `Built-in plus mine` (then ask for them) | patterns to add, or `-pattern` to remove |
| D5 | `Defaults` | `defaults.tracker`, `defaults.docs.location`, `defaults.docs.path` | none | `Plain files, docs/` (`plain-files`, `repo`, `docs`); `GitHub issues, docs/` | an adapter name and a docs location |

`password_manager` is written as `null` without asking (backlog B9), and `version: 1`
always.

## Project setup

| # | Header | Sets | Infer from | Options, recommended first | Typed answers |
|---|---|---|---|---|---|
| P1 | `Settings` | the settings file path | the remote owner against `identity.github` and `allowed.orgs` | `In the repo` (`.stax/config.yml`, committed) first when the owner owns the repo or has no remote; `In my domain` (`<config dir>/stax/projects/<repo>.yml`) first otherwise, so a team repo gets no stax files the team didn't agree to | none |
| P2 | `Tracker` | `tracker.adapter`, `tracker.space`, `tracker.tickets_folder` | `defaults.tracker`; an existing tickets folder; `gh repo view --json nameWithOwner` | `defaults.tracker` if set, else `Plain files` in `work/tickets` (no account, works offline); `GitHub issues` with the repo as space when the repo is on GitHub | `plain-files [folder]`, `github-issues <owner/repo>`, or a tracker name (a new adapter, [adapter.md](adapter.md)) |
| P3 | `Docs` | `docs.location`, `docs.path`, `docs.start_here` | an existing `docs/` folder, a start-here note, `defaults.docs` | `docs/ in the repo` (`repo`, `docs`, `docs/start-here.md`, created if missing), or the existing folder and note; then the other | a folder, or a docs adapter name (vault, wiki) |
| P4 | `Branches` | `branches.integration`, `branches.production` | local and remote branches; the remote's default branch | `dev and <default>` (a missing integration branch is created from production); `develop and <default>` | two branch names |
| P5 | `Worktree` | `worktree.copy` | untracked, ignored files at the repo root that tests need, listed by name only (`.env.test`, local settings); never open them | `Copy <file>` when there is a test env file; `Copy nothing` (`[]`) | repo-relative paths |
| P6 | `Parallel` | `parallel_limit` and `runtime.max_jobs`, always the same value | none | `4 at once` (decision W1; raise it once runs are calm); `2 at once`; `6 at once` | a whole number from 1 |
| P7 | `Budgets` | `budgets.*` | none | `No caps yet`: stax has no token prices yet, so a USD cap can't be checked (cost reads as unknown), and token counts include cache reads; set token caps from the first digest's numbers. `Token caps` (then ask per ticket and per day) | token caps per ticket and per day |
| P8 | `Off hours` | `runtime.guard.mode`, `runtime.guard.quiet_hours`, or `workday_end`; and `timezone` | the system time zone (`readlink /etc/localtime`, or `date +%Z`) | see "Guard mode" below | `notify`, `quiet HH:MM-HH:MM`, `stop HH:MM`, each optionally with an IANA zone |
| P9 | `Deploys` | `deploy.commands` | package scripts, Makefile targets and CI steps whose names say deploy, release, publish or a production migration | `Ask before these` (the commands found, in the description); `None`. When nothing was found, `None` first | command prefixes, comma-separated |
| P10 | `Accounts` | `runtime.accounts`, `runtime.reserved`, in the machine file `<config dir>/stax/machine.yml` (never a committed file) | the names of Claude config dirs in the home folder (`ls -d ~/.claude*`, names only; never open them, they hold logins) | `This session only` (`none`); `Pool the others` (the dirs found, in the description). After a pool, a follow-up (header `Reserve`): which dir the owner keeps for their own use, one option per dir, so jobs never use up the owner's own account | `name=config dir` pairs |
| P11 | `Machine` | `runtime.capacity.*`, in the machine file `<config dir>/stax/machine.yml` (limits belong to this machine, not the project) | the machine's memory and cores (`sysctl -n hw.memsize hw.ncpu`, or `nproc` and `free -g`), and free disk (`df -g ~`) | "Does this machine lag before these limits?" `Defaults are fine` (the runtime's Settings table, from one field run's machine, in the description); `It lags earlier` (then ask for the values). Limits are where it starts to lag; the runtime stops launches a margin below them | load, free disk in GB, swap-out per minute |
| P12 | `Risky paths` | `runtime.risky_paths` | CI config (`.github/workflows/`, `.gitlab-ci.yml`), migration folders, the storage layer (folders named `db`, `migrations`, `schema`, `storage`) | `The paths found` (listed in the description); `None`. When nothing was found, `None` first | repo-relative paths |
| P12b | `Full check` | `runtime.full_local_check` | none | `When idle` (`idle`: a full local check only when nothing is building, since CI is the full gate); `Never`; `Always` | none |
| P13 | `Ticket cap` | `tickets.cap_extra_pct` | none | `10% over` (a parent may grow by 10% over the approved set, then the coordinator asks you); `No growth` (`0`); `25% over` | a whole number from 0 |
| P14 | `Rules list` | `docs.rules` | an existing file of rules agents read: `AGENTS.md`, `CLAUDE.md`, or a docs file whose name says rules, privacy, data or security | the file found; else `Create docs/rules.md` (the skeleton of [files.md](files.md)); `None yet`. See "Rules list" below | a repo-relative file |

## Guard mode (P8)

Runs may go on outside the owner's hours (decision 2026-11-24, "Runs outside work hours").
Ask "What happens outside your work hours?" with all three options, so the owner sees
them at once; each description names the system time zone:

- `Quiet 00:00-09:00 (Recommended)`: "Work goes on; nothing reaches you in that window,
  it waits for the digest."
- `Notify any hour`: "Work goes on and alerts reach you at any hour."
- `Stop new work at 18:00`: "Build starts nothing new after that time."

Another window or time is typed: `quiet 22:00-07:30`, `stop 19:00`.
- `notify` writes `runtime.guard.mode: notify`; `quiet` writes `mode: quiet` and the
  window, quoted (`"00:00-09:00"`); `stop` writes `workday_end` (quoted) and no guard key.
  A typed `quiet` without a window is re-asked, so quiet mode never runs with no window
  to hold alerts in.
- On a re-run with only `workday_end` set, `Stop new work at <that time>` is the current,
  recommended option, so the re-run changes nothing unless the owner says so.

## Rules list (P14)

The project's privacy, data, statistics and domain rules, which the verifier attacks and
every agent reads (decisions 2026-11-24, "Verification checks the output" and "Findings
from other people's agents").
- It must be a file **in the repo** that the agent instructions point to, even when the
  docs live elsewhere: a rule only in a chat or a brief is not read by other people's
  agents.
- A new file is staged with the skeleton of [files.md](files.md) and the owner's rules as
  they give them; never invent a rule. An empty skeleton goes on the closing page under
  "To fix first", so verification never runs on an empty list unnoticed.
- With the settings in the domain (P1 `In my domain`) and no rules file in the repo,
  recommend `None yet` and list "rules list missing" under "To fix first": adding a file
  to a team repo is the team's call.

Write every key a question set, so the file shows what the owner chose. Leave out the
keys no question asks about (`project`, `docs.decisions`, `docs.handoffs`,
`docs.digests`, `verify_skill`, `roles`, `run_folder`, and every `runtime` key other than
those P6, P8, P12 and P12b set), answers of `none` for a key whose default is `null` or
`[]`, and P11's `Defaults are fine` (the capacity defaults), so the built-in defaults of
`config.md` apply and a later stax release can improve them. P10 and P11 go only into the
machine file, and only when they set something; a machine file that already exists is
edited, not replaced, since other projects on this machine share it.

## Confirmations

One question each, the recommended choice first and the consequence in each description.
Any typed answer is a no, so nothing is written or run on an unclear reply.

| Header | Question | Options, recommended first |
|---|---|---|
| `Write` | "Write domain.yml to `<path>`?" (outside the repo) | `Write it`; `Don't write` (onboarding stops: project setup needs the domain, because the hooks read its lists) |
| `Write` | "Write these N files?" (the diff is printed above; paths outside the repo listed in the description) | `Write them`; `Don't write` (stops and gives the staging path) |
| `Smoke test` | "Run the smoke test? It creates one throwaway parent and child ticket, claims, logs and drops them." | `Run it`; `Skip`. On a re-run with the same tracker settings `Skip` comes first, so the test leaves no new throwaway tickets |
| `Commit` | "Commit these as 'Set up stax'?" (the paths in the description) | `Commit` first when the settings live in the repo; `Don't commit` first when they live in the domain (a team repo) |

## Skill shell lines (S1, header `Shell lines`, asked with the server boundary)

<!-- cc:begin -->
Not a stax setting: it is Claude Code's `disableSkillShellExecution`, in Claude Code's
own settings file (owner decision 2026-11-13, which replaces the 2026-11-12 "leave it
off"). "Take all recommendations" does not answer it, so the owner always sees the offer.

First run "Scan" and "Check" of "Skill shell lines" in [commands.md](commands.md), so the
owner learns exactly what the setting would stop before choosing. Print this block with
the scan's findings and last line as printed, then ask "Stop skills from running shell
lines?":

```text
Skill shell lines
A skill's !`…` lines and ```! blocks run shell commands that no stax safety hook sees.
disableSkillShellExecution replaces each with "[shell command execution disabled by policy]"
in user, project, plugin and additional-directory skills. "Bundled and managed skills are not affected."
Skills that would stop running their shell lines: none found in those locations
(user, project and plugin skills; ask to see the folders scanned)
No ax skill uses them.
```

- `On (Recommended)`: "Stops the skills listed above from running shell lines; adds one
  key to `<config dir>/settings.json`, after you see it."
- `Off`: "Shell lines keep running, unchecked by the hooks."

Never shorten the scan's result to "none": it holds only for the locations the scan
names, so say it with them.

- **The trade-off, from the Claude Code skills docs:** the setting covers "skills and
  custom commands from user, project, plugin, or additional-directory sources";
  "Bundled and managed skills are not affected"; skills synced from a claude.ai account
  never run such lines on the owner's machine, whatever the setting. The cost is the
  skills the scan lists, so state it with their names; never guess a wider one.
- **An `unreadable` or `not checked:` line** in the scan: say that skill or file could
  not be read or was not recognised, so it may use shell lines too. Never open it to look.
- **`On`:** show the change, one key added to `<config dir>/settings.json`
  (`"disableSkillShellExecution": true`; the file is created as
  `{ "disableSkillShellExecution": true }` if missing), and ask (header `Shell lines`)
  "Add this to `<path>`?": `Add it (Recommended)`, `Don't add`. Write only on `Add it`,
  with "Set" in [commands.md](commands.md), which keeps every other key (the file is
  rewritten with two-space indents; say so); on anything else, write nothing. That file
  is outside the repo and outside `<config dir>/stax/`, so it is named by path before the
  yes. Never open a settings file to edit it by hand: it can hold credentials.
- **`Off`:** write nothing; the closing page says shell lines still run unchecked.
- **Typed text** (`maybe`, `yes`): "Pick On or Off." and the same question, so a vague
  answer never decides it.
- **Already `true`** in any file "Check" reads: don't ask; say where it is on.
  Onboarding never removes the key. Any other word (`not valid JSON`, `invalid`, `unreadable`) is
  reported as printed, never the file's value.
<!-- cc:end -->

## What the answers write

- Domain answers: `<config dir>/stax/domain.yml`, shaped like the domain example in
  [files.md](files.md).
- Project answers: the file chosen in P1, shaped like the project example in
  [files.md](files.md).
- The never-read, allowed and deploy lists are the lists the safety hooks read; nothing
  else configures them.
