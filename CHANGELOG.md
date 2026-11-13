# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
