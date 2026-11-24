# Questions

The questions onboarding asks, in order. Each one sets keys from
`docs/contracts/config.md` in the stax plugin. Before asking, look up what the "Infer
from" column names; the recommended answer comes from that, never from a guess.

## How to ask

One question per message, then wait. Every question has this shape:

```text
3 of 14 · Branches
Verified work merges into an integration branch; only /ax:ship reaches production.
Recommended: dev and main (main exists, dev doesn't yet; I'll create it from main).
Reply ok, or give your two names.
```

- **Counter, topic, one line of why, the recommendation with its reason, how to answer.**
  At most five lines, so the owner can answer without scrolling.
- **`ok`** takes the recommendation. **`go`** takes it for this and every remaining
  question, so an owner who trusts the defaults is done in one reply.
- **Skip what the repo settles.** If the answer is certain from the repo (one remote,
  one obvious branch pair), state it in the summary at the end instead of asking, so the
  owner only answers real choices. Say "n of m" over the questions actually asked.
- **On a re-run** the recommendation is the current value ("Now: dev and main. Keep?"),
  so re-running changes nothing unless the owner says so.
- **An answer outside the accepted set** gets one line saying what is accepted, and the
  same question again; never a guessed reading.
- **Never ask for a secret's value.** Ask for names and where they come from.

## Domain setup (only when `domain.yml` is missing)

| # | Topic | Sets | Infer from | Recommend | Accepted answers |
|---|---|---|---|---|---|
| D1 | Domain name | `domain` | the config dir name: `~/.claude-<name>` gives `<name>` | that name; `personal` for plain `~/.claude` | lowercase letters, digits, hyphens |
| D2 | Identity | `identity.name`, `.email`, `.github` | `git config user.name`, `git config user.email`, `gh api user --jq .login` (read only) | those three values; when `gh` can't tell, ask for the login and say why there is no recommendation | ok, or three values |
| D3 | Repos agents may touch | `allowed.orgs`, `allowed.repos` | the owner of this repo's remotes (`git remote -v`) | that owner as the one org | org names and `owner/repo` entries; `none` gives `orgs: []` |
| D4 | Files agents never read | `never_read` | the built-in list of the never-read hook | `**/.env`, `**/.env.*`, `**/*.pem`, `**/*.key`, `**/id_rsa*`, `**/id_ed25519*`, `~/.ssh/**`, `**/recovery-codes*` | ok, or patterns to add or remove |
| D5 | Defaults for new projects | `defaults.tracker`, `defaults.docs.location`, `defaults.docs.path` | none | `plain-files`, `repo`, `docs` | ok, or an adapter name and a docs location |

`password_manager` is written as `null` without asking (backlog B9), and `version: 1`
always.

## Project setup

| # | Topic | Sets | Infer from | Recommend | Accepted answers |
|---|---|---|---|---|---|
| P1 | Where settings live | the settings file path | the remote owner against `identity.github` and `allowed.orgs` | in the repo (`.stax/config.yml`, committed) when the owner owns the repo or has no remote; otherwise in the domain (`<config dir>/stax/projects/<repo>.yml`), so a team repo gets no stax files the team didn't agree to | `repo` or `domain` |
| P2 | Tracker and space | `tracker.adapter`, `tracker.space`, `tracker.tickets_folder` | `defaults.tracker`; an existing tickets folder; `gh repo view --json nameWithOwner` | `defaults.tracker` if set, else `plain-files` in `work/tickets` (no account, works offline); offer `github-issues` with the repo as space when the repo is on GitHub | `plain-files [folder]`, `github-issues <owner/repo>`, or a tracker name (a new adapter, [adapter.md](adapter.md)) |
| P3 | Docs location and start-here | `docs.location`, `docs.path`, `docs.start_here` | an existing `docs/` folder, a start-here note, `defaults.docs` | `repo`, `docs`, `docs/start-here.md` (created if missing) | ok, a folder, or a docs adapter name (vault, wiki) |
| P4 | Branches | `branches.integration`, `branches.production` | local and remote branches; the remote's default branch | `dev` and the default branch (usually `main`); a missing integration branch is created from production | two branch names |
| P5 | Worktree setup | `worktree.copy` | untracked, ignored files at the repo root that tests need, listed by name only (`.env.test`, local settings); never open them | the test env file if there is one, else `[]` | ok, `none`, or repo-relative paths |
| P6 | Parallel limit | `parallel_limit` and `runtime.max_jobs`, always the same value | none | `4` (decision W1; raise it once runs are calm) | a whole number from 1 |
| P7 | Budgets | `budgets.*` | none | no caps for the first run: stax has no token prices yet, so a USD cap can't be checked (cost reads as unknown), and token counts include cache reads; set token caps from the first digest's numbers | `none`, or token caps per ticket and per day |
| P8 | Outside work hours (guard mode) | `runtime.guard.mode`, `runtime.guard.quiet_hours`, or `workday_end`; and `timezone` | the system time zone (`readlink /etc/localtime`, or `date +%Z`) | `quiet 00:00-09:00` in the system time zone: work goes on, nothing reaches you in that window, it waits for the digest. See "Guard mode" below | `notify`, `quiet HH:MM-HH:MM`, `stop HH:MM`, each optionally with an IANA zone |
| P9 | Deploy commands | `deploy.commands` | package scripts, Makefile targets and CI steps whose names say deploy, release, publish or a production migration | the commands found; `[]` when none | ok, `none`, or command prefixes |
| P10 | Accounts pool | `runtime.accounts`, `runtime.reserved`, in the machine file `<config dir>/stax/machine.yml` (never a committed file) | the names of Claude config dirs in the home folder (`ls -d ~/.claude*`, names only; never open them, they hold logins) | `none`: jobs run on this session's account. Offer the other config dirs found as a pool, and ask which one the owner keeps for their own use (`reserved`), so jobs never use up the owner's own account | `none`, or `name=config dir` pairs, then names to reserve |
| P11 | Machine limits | `runtime.capacity.*`, in the machine file `<config dir>/stax/machine.yml` (limits belong to this machine, not the project) | the machine's memory and cores (`sysctl -n hw.memsize hw.ncpu`, or `nproc` and `free -g`), and free disk (`df -g ~`) | the defaults of the runtime's Settings table, which came from one field run's machine; ask "does this machine lag before that?" Limits are where the machine starts to lag; the runtime stops launches a margin below them | `ok`, or values where it lags: load, free disk in GB, swap-out per minute |
| P12 | Risky paths and the full local check | `runtime.risky_paths`, `runtime.full_local_check` | CI config (`.github/workflows/`, `.gitlab-ci.yml`), migration folders, the storage layer (folders named `db`, `migrations`, `schema`, `storage`) | the paths found; `idle`: a full local check only when nothing is building, since CI is the full gate | ok, `none` or paths; then `idle`, `never` or `always` |
| P13 | Ticket cap | `tickets.cap_extra_pct` | none | `10`: a parent may grow by 10% over the approved set, then the coordinator asks you | a whole number from 0 |
| P14 | Rules list | `docs.rules` | an existing file of rules agents read: `AGENTS.md`, `CLAUDE.md`, or a docs file whose name says rules, privacy, data or security | the file found; else `docs/rules.md`, created with the skeleton of [files.md](files.md). See "Rules list" below | ok, a repo-relative file, or `none` |

## Guard mode (P8)

Runs may go on outside the owner's hours (decision 2026-11-24, "Runs outside work hours").
Ask in this shape, so the owner sees all three options at once:

```text
8 of 14 · Outside work hours
notify: work goes on and alerts reach you at any hour.
quiet HH:MM-HH:MM: work goes on; nothing reaches you in that window, it waits for the digest.
stop HH:MM: Build starts nothing new after that time.
Recommended: quiet 00:00-09:00 (Europe/London). Reply ok, or one of the three.
```

- `notify` writes `runtime.guard.mode: notify`; `quiet` writes `mode: quiet` and the
  window, quoted (`"00:00-09:00"`); `stop` writes `workday_end` (quoted) and no guard key.
  `quiet` without a window is re-asked, so quiet mode never runs with no window to hold
  alerts in.
- On a re-run with only `workday_end` set, the recommendation is `stop <that time>`, so the
  re-run changes nothing unless the owner says so.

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
- With the settings in the domain (P1 `domain`) and no rules file in the repo, recommend
  `none` and list "rules list missing" under "To fix first": adding a file to a team repo
  is the team's call.

Write every key a question set, so the file shows what the owner chose. Leave out the
keys no question asks about (`project`, `docs.decisions`, `docs.handoffs`,
`docs.digests`, `verify_skill`, `roles`, `run_folder`, and every `runtime` key other than
those P6, P8 and P12 set), answers of `none` for a key whose default is `null` or
`[]`, and P11's `ok` (the capacity defaults), so the built-in defaults of `config.md` apply
and a later stax release can improve them. P10 and P11 go only into the machine file, and
only when they set something; a machine file that already exists is edited, not replaced,
since other projects on this machine share it.

## Skill shell lines (S1, asked after the server-side boundary)

<!-- cc:begin -->
Not a stax setting: it is Claude Code's `disableSkillShellExecution`, in Claude Code's
own settings file (owner decision 2026-11-13, which replaces the 2026-11-12 "leave it
off"). An earlier `go` does not answer it, so the owner always sees the offer.

First run "Scan" and "Check" of "Skill shell lines" in [commands.md](commands.md), so the
owner learns exactly what the setting would stop before choosing. Then ask in this shape,
with the scan's findings and last line as printed:

```text
Skill shell lines
A skill's !`…` lines and ```! blocks run shell commands that no stax safety hook sees.
disableSkillShellExecution replaces each with "[shell command execution disabled by policy]"
in user, project, plugin and additional-directory skills. "Bundled and managed skills are not affected."
Skills that would stop running their shell lines: none found in those locations
(user, project and plugin skills; ask to see the folders scanned)
No ax skill uses them. Recommended: on. Reply on or off.
```

Never shorten the scan's result to "none": it holds only for the locations the scan
names, so say it with them.

- **The trade-off, from the Claude Code skills docs:** the setting covers "skills and
  custom commands from user, project, plugin, or additional-directory sources";
  "Bundled and managed skills are not affected"; skills synced from a claude.ai account
  never run such lines on the owner's machine, whatever the setting. The cost is the
  skills the scan lists, so state it with their names; never guess a wider one.
- **An `unreadable` or `not checked:` line** in the scan: say that skill or file could
  not be read or was not recognised, so it may use shell lines too. Never open it to look.
- **`on` or `ok`:** show the change, one key added to `<config dir>/settings.json`
  (`"disableSkillShellExecution": true`; the file is created as
  `{ "disableSkillShellExecution": true }` if missing), and ask "Add this? Recommended:
  yes." Write only on `yes`, with "Set" in [commands.md](commands.md), which keeps every
  other key (the file is rewritten with two-space indents; say so); on anything else,
  write nothing. That file is outside the repo and outside `<config dir>/stax/`, so it
  is named by path before the yes. Never open a settings file to edit it by hand: it
  can hold credentials.
- **`off`:** write nothing; the closing page says shell lines still run unchecked.
- **Anything else** (`On`, `maybe`, `yes`): "Reply on or off." and the same question,
  so a vague answer never decides it.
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
