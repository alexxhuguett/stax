# Contract: domain and project settings

**Purpose:** where stax finds who it works as, what it may touch, and how each project
runs. **Implements:** P5 (domain and project settings, lookup order, how a session knows
where it is), P4 (lists live outside the plugin), P6 (what onboarding asks), W1 and W6
(parallel limit, budgets, workday end), W5 (worktree setup, model per role), W8 (branch
names), W12 (never-read files, allowed repos, budgets), W13 and the 2026-11-24 decisions
("Runs outside work hours", "A shared runtime under every command", "No follow-up tickets",
"Verification checks the output", "Findings from other people's agents"): the `runtime:`
section, the ticket cap and the rules list. Both files use the stax YAML subset. Complete
examples: [examples/domain.yml](examples/domain.yml),
[examples/config.yml](examples/config.yml) and the machine file
[examples/machine.yml](examples/machine.yml).

## Where a session is
- **Claude config dir:** `$CLAUDE_CONFIG_DIR` if set, else `~/.claude`. One per domain,
  e.g. `~/.claude-<domain>`.
- **Domain:** the config dir the session was started with. Its settings are
  `<config dir>/stax/domain.yml`; company adapters live in `<config dir>/stax/adapters/`.
- **Project:** the repo the session runs in. Its name is the folder name of the main
  checkout (the parent of `git rev-parse --path-format=absolute --git-common-dir`), so a
  ticket worktree resolves to the same project. `project` in project settings overrides it.
- **Main checkout path** (`<MAIN>`, where tickets, docs and settings are written): printed
  by `scripts/main-checkout.mjs`. It is git's main worktree, accepted only when it is not
  bare, exists, and holds every top-level entry git tracks; otherwise the script exits 1
  and nothing is written. The project name above keeps its own rule.

## Lookup order
1. Built-in defaults (below).
2. `defaults` in `domain.yml`.
3. Project settings, the first that exists: `<repo>/.stax/config.yml` (committed, where I
   own the repo or the team agrees), else `<config dir>/stax/projects/<repo>.yml`. If both
   exist, the repo file wins and a warning names the other.
4. **The machine file** `<config dir>/stax/machine.yml`, for the runtime only: `version: 1`
   and `runtime:` with only `capacity`, `accounts`, `reserved` and `slots`, the limits and
   accounts of this machine, which never belong in a committed file. Any other key is an
   error. See [runtime.md](runtime.md), "Settings", and [examples/machine.yml](examples/machine.yml).

Later layers override earlier ones key by key. Domain-only keys (`identity`, `allowed`,
`never_read`, `password_manager`) are an error in a project file: a committed file must
never widen what agents may touch. A missing `domain.yml` starts domain setup; missing
project settings make skills point to `/ax:onboard`.

## domain.yml

| Key | Required | Value |
|---|---|---|
| `version` | yes | `1` |
| `domain` | yes | short name, e.g. `example-work` |
| `identity` | yes | `name`, `email`, `github` used for commits and the code host |
| `allowed.orgs` | yes | list of orgs agents may touch (may be `[]`) |
| `allowed.repos` | no | extra `owner/repo` entries outside those orgs |
| `never_read` | yes | list of glob patterns (`**` any folders, `~` home); quote each |
| `password_manager` | no | `null` for now (backlog B9) |
| `defaults.tracker` | no | adapter name for new projects |
| `defaults.docs` | no | `location` and `path`, as in project settings |

## Project settings

| Key | Default | Value |
|---|---|---|
| `version` | required | `1` |
| `project` | main checkout folder name | name used for the run folder |
| `tracker.adapter` | `plain-files` | `plain-files`, `github-issues`, or a domain adapter name |
| `tracker.space` | `null` | the tracker's project, board or repo, e.g. `ACME` |
| `tracker.tickets_folder` | `work/tickets` | plain files only, repo-relative |
| `docs.location` | `repo` | `repo` or a docs adapter name (vault, wiki) |
| `docs.path` | `docs` | folder inside that location |
| `docs.start_here` | `<docs.path>/start-here.md` | the start-here note |
| `docs.decisions` | `<docs.path>/decisions.md` | the decision log |
| `docs.handoffs` | `work/handoffs` when `docs.location` is `repo`, else `<docs.path>/handoffs` | hand-off notes, relative to the docs location's root (`handoff.md`) |
| `docs.digests` | `<docs.path>/digests` | morning digests (`digest.md`) |
| `docs.rules` | `null` | the project's **rules list** (privacy, data, statistics and domain rules), a repo-relative file; see "Rules list" below |
| `branches.integration` | `dev` | where verified tickets merge |
| `branches.production` | `main` | reached only through `/ax:ship` |
| `worktree.copy` | `[]` | untracked repo-relative files copied into each ticket worktree, never committed |
| `parallel_limit` | `4` | the planning width: how many tickets of a wave `parallel-safety` checks for overlap at once. The cap on jobs running at once is `runtime.max_jobs` (reviews: `runtime.max_reviews`); onboarding sets both to the same value |
| `budgets.per_ticket_usd` | `null` | cap per ticket, a number above 0 (a decimal quoted: `"12.5"`); `null` = no cap |
| `budgets.per_day_usd` | `null` | cap per day, same values; the runtime enforces both at launch (runtime.md, "Launching") |
| `budgets.per_ticket_tokens` | `null` | optional token cap per ticket |
| `budgets.per_day_tokens` | `null` | optional token cap per day |
| `tickets.cap_extra_pct` | `10` | hard cap per parent: the approved set plus this percentage (`tickets.md`, "Hard cap per parent"); an integer ≥ 0 |
| `workday_end` | `null` | `"HH:MM"`, quoted; Build starts nothing new after it. One option of guard mode, see below; `null` = runs go on under `runtime.guard` |
| `timezone` | system | IANA name for `workday_end`, `runtime.guard.quiet_hours` and the digest date |
| `deploy.commands` | `[]` | command prefixes the always-stop hook asks about |
| `verify_skill` | `.claude/skills/verify/` | the project's verification skill |
| `roles.<role>.model`, `.effort` | `strongest`, `high` | per role: `coordinator`, `worker`, `verifier`, `prototyper`, `researcher` |
| `run_folder` | `null` | override for the run folder (`run-folder.md`) |
| `runtime.*` | see [runtime.md](runtime.md), "Settings" | the runtime's settings: job and review limits, per-machine capacity limits (better in the machine file, above), the accounts pool, guard mode and quiet hours, risky paths, `runtime.frontend_paths` (which PRs get the frontend verifier; the verify skill's frontend paths must be the same list), `runtime.ticket_id_pattern` (how the autopilot reads ticket ids from a PR), `full_local_check`, cleanup |

Rules:
- When both a USD and a token cap are set, whichever is reached first applies.
- `null` means "not set"; the built-in default applies.
- Unknown keys are an error.
- `runtime:` is checked by `validateRuntime` in `scripts/lib/runtime/config.mjs`, the same
  code the runtime reads it with, so onboarding and the runtime never disagree about a key.
  Its keys, defaults and accepted values are only in runtime.md's "Settings" table; they are
  not repeated here, so the two never drift apart.

## Guard mode and the workday end
Decision 2026-11-24, "Runs outside work hours". Runs may go on outside the owner's hours;
running unattended is **guard mode**, set in `runtime.guard`:
- `notify`: the machinery works and owner alerts go out at any hour.
- `quiet`: the machinery works (building, reviewing, merging into the integration branch),
  but nothing reaches the owner inside `runtime.guard.quiet_hours`; it waits for the digest
  (`digest.md`, "Quiet hours").
- **Stop at the workday end** is the third option: set `workday_end`, and Build starts
  nothing new after it. It is no longer the rule, so leave it `null` unless the owner wants
  runs to stop. *Prevents: a run that stops at the workday end when the owner chose to keep
  it working through the night.*

## Rules list
Decisions 2026-11-24, "Verification checks the output" and "Findings from other people's
agents".
- `docs.rules` names one file **in the repo**, even when `docs.location` is a vault or wiki,
  and the repo's agent instructions (`CLAUDE.md`, `AGENTS.md`) point to it, so every agent
  reads it before implementing a ticket, other people's agents included. A rule stated only
  in a chat or a brief does not count. *Prevents: an agent breaking a data rule it was never
  shown, such as measuring real data under a "synthetic only" agreement.*
- It lists the project's privacy, data, statistics and domain rules, one per line, each
  checkable. The verifier writes its backend attacks from it (`/ax:make-verifier`).
- `null` means the project has no rules list yet; `/ax:onboard` asks for one and the
  closing page lists it under "To fix first", so the owner knows verification has no rules
  to attack yet.
