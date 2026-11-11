# Contract: domain and project settings

**Purpose:** where stax finds who it works as, what it may touch, and how each project
runs. **Implements:** P5 (domain and project settings, lookup order, how a session knows
where it is), P4 (lists live outside the plugin), P6 (what onboarding asks), W1 and W6
(parallel limit, budgets, workday end), W5 (worktree setup, model per role), W8 (branch
names), W12 (never-read files, allowed repos, budgets). Both files use the stax YAML
subset. Complete examples: [examples/domain.yml](examples/domain.yml) and
[examples/config.yml](examples/config.yml).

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
| `branches.integration` | `dev` | where verified tickets merge |
| `branches.production` | `main` | reached only through `/ax:ship` |
| `worktree.copy` | `[]` | untracked repo-relative files copied into each ticket worktree, never committed |
| `parallel_limit` | `4` | Build workers at once; verifiers don't count |
| `budgets.per_ticket_usd` | `null` | cap per ticket; `null` = no cap |
| `budgets.per_day_usd` | `null` | cap per day |
| `budgets.per_ticket_tokens` | `null` | optional token cap per ticket |
| `budgets.per_day_tokens` | `null` | optional token cap per day |
| `workday_end` | `null` | `"HH:MM"`, quoted; Build starts nothing new after it |
| `timezone` | system | IANA name for `workday_end` and the digest date |
| `deploy.commands` | `[]` | command prefixes the always-stop hook asks about |
| `verify_skill` | `.claude/skills/verify/` | the project's verification skill |
| `roles.<role>.model`, `.effort` | `strongest`, `high` | per role: `coordinator`, `worker`, `verifier`, `prototyper`, `researcher` |
| `run_folder` | `null` | override for the run folder (`run-folder.md`) |

Rules:
- When both a USD and a token cap are set, whichever is reached first applies.
- `null` means "not set"; the built-in default applies.
- Unknown keys are an error.
