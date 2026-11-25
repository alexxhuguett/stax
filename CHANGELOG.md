# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

The second version: a deterministic runtime under every command that launches agent work,
an autopilot that keeps a build moving while the owner is away, batches, and verification
that runs the output.

### Added
- **Runtime** (`scripts/runtime.mjs`, contract `docs/contracts/runtime.md`): job records,
  a launcher for headless sessions, a capacity gate on current memory pressure, load and
  disk with limits set per machine, caps per job profile, test slots and lanes with an
  owner and a lease, an account pool with health checks (jobs park on a usage limit and
  resume after the reset), budgets, liveness from the process plus its activity, cleanup
  of merged worktrees and old output, and an event log. Used by `/ax:explore`,
  `/ax:shape`, `/ax:build` and `/ax:ship`.
- **Autopilot**, the `/ax:build` flow rules as tested code: review on green CI, fix
  rounds, catch-ups, merges, one merge at a time. It is the engine of guard mode.
- **Guard mode** for runs outside working hours, with notifications or with quiet hours
  (alerts held for the next digest); reporting schedules slow down when nothing runs.
- **Batches:** small related tickets share one branch, worktree and draft PR, marked
  ready once for one CI run and one review.
- **Two kinds of verification:** backend checks (repeat runs of the changed packages,
  attacks written from the project's rules list) and frontend checks (every "done when"
  item driven in the real app, side-by-side screenshots against the design, a keyboard
  pass). The verifier blocks only with evidence from running something.
- **The owner's review page** for screen changes: fresh side-by-side screenshots and a
  running local demo, with a verdict per screen; screens merge as taste pending meanwhile.
- **`/ax:clean`** for a paused or stopped run that will not continue.
- **Status words** for the owner: Not started, In progress, Built, In review, Done, with
  marks (taste pending, blocked, dropped, stalled) and where the work waits.
- Generic verbs: a `draft` input to `open PR`, and `mark PR ready`.
- Run-log events `revert`, `fix-forward`, `written-off` and `handover`, each with an
  accepted grammar.

### Changed
- **Merging:** a ticket branch merges the integration branch in and never rebases; it
  catches up only on overlapping files, a conflict or a risky path, and otherwise merges
  with no re-check. The `merge` verb is now the code host's merge commit of a reviewed
  PR, pinned to its head, instead of a fast-forward to a rebased commit.
- **CI on the code host is the full gate;** workers run targeted checks before they push,
  and a full local check runs only when the machine has spare capacity.
- **When the integration branch goes red,** merging stops and the coordinator reverts the
  breaking merge, or fixes forward when the break is small, known and in tests or CI only.
- **No follow-up tickets:** a gap is fixed in the PR or written off in its body, and each
  parent has a hard cap on its ticket count. `merged-with-follow-up` run-log lines are
  still read but no longer written.
- **`/ax:stop`** kills running jobs at once and keeps everything needed to resume;
  `/ax:stop <ticket>` gives up one ticket and keeps the rest running; `/ax:pause` is the
  slow exit with a checkpoint.
- **always-stop** lets a worker open (also as a draft) and mark ready its own ticket PR
  into the integration branch, so headless workers no longer stall on a question nobody
  can answer; merging a PR and anything aimed at the production branch still ask.
- Findings from other people's agents are checked by the coordinator and, once
  confirmed, built as normal tickets without a per-ticket approval.
- **A repo without stax settings** no longer blocks every shell command: always-stop
  allows onboarding's read-only commands (and the plugin's own scripts) until settings
  exist, so `/ax:onboard` no longer asks to write a bootstrap settings file first. Its
  settings read uses `check-settings.mjs read` instead of `node -e`.
- **Questions to the owner** use Claude Code's question tool (pick lists with the
  recommended answer first, up to four per screen) instead of chat text; onboarding's
  `ok`/`go` replies are replaced by a "walk me through or take all recommendations"
  question, and onboarding opens with a banner, shows a progress header per step and ends
  with a summary. Without the tool, skills ask in plain text.
- **Machine settings** (`<config dir>/stax/machine.yml`): capacity limits, the account
  pool, reserved accounts and test slots live there, never in a committed project file;
  onboarding writes them there.

### Removed
- The combined `verifier` agent: reviews launch `backend-verifier` or `frontend-verifier`
  (the hooks still match the old name).
- The GitHub adapter's fast-forward `merge` subcommand (`tickets-gh.mjs merge`).

## [0.1.0] - not yet released

The first working version of the `ax` plugin: one owner drives, agents build and verify
tickets in parallel, and safety hooks catch their mistakes.

### Added
- **Commands** (`/ax:help` lists them):
  - setup: `onboard` (settings in one sitting, server-side safety check, verify skill,
    smoke test; `tour` explains the system), `make-verifier`, `help`;
  - explore and shape: `triage`, `explore`, `shape`;
  - build and ship: `build`, `ship`;
  - control: `status`, `pause`, `resume`, `stop`, `correct`, `retro`.
- **Internal skills** that agents preload: `work-ticket`, `verify-ticket`,
  `merge-ticket`, `tickets` and `write-docs`.
- **Agents:** `worker`, `verifier`, `prototyper` and `researcher`.
- **Safety hooks**: always-stop (asks before production
  pushes, force-pushes to the integration branch, tags, releases and deploy commands),
  repo-limits (an allowed list of orgs and repos), never-read (secret files and
  credential prints), no-ai-attribution (commit, pull request and issue text), the
  run-folder secret scrub, verifier-cant-edit and no-finish-without-evidence. The ones
  that run before a tool call block it when they fail; PowerShell calls are blocked,
  because the hooks read only Bash's grammar.
- Onboarding scans the user, project and plugin skills for shell lines that no hook
  sees, lists them, and recommends Claude Code's `disableSkillShellExecution` setting.
- **Convenience hooks**, which never block: session-start context (with a warning on
  Claude Code older than 2.1.314) and the worker heartbeat with budget tracking.
- **Tracker adapters:** `plain-files` (tickets as Markdown files in the repo) and
  `github-issues`, plus a template for writing new ones.
- **Contracts** in `docs/contracts/`: settings, tickets, generic verbs, evidence bundles,
  hand-offs, the run folder, the run log and the digest.
- **Scripts:** the plain-files ticket script, evidence bundler, secret scrub,
  parallel-safety check, budget counter, main-checkout lookup, readers for the stax YAML
  subset and Markdown frontmatter, `scripts/check.mjs` (every test and the skill lint)
  and `scripts/setup.mjs` (a pre-push hook that runs the check).
- **Tests** for every script and hook (`node:test`, no dependencies), including one that
  feeds every shell block in the skills and adapters to the safety hooks.
- **Skill evals** for `claude plugin eval` in `evals/` (triggering, never-triggers and
  behaviour cases).
- CI workflow that runs the check on Node 22.
- README: requirements (Node 20, Claude Code 2.1.314), quick start, safety hooks and the
  known gap for shell lines in skills (`disableSkillShellExecution`).
