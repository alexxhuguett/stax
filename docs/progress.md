# Progress

## Where things stand (2026-11-10)

- Repo created (private). Plugin manifest only; no skills yet.
- Research done and written up in `research.md`.
- Principles decided in `decisions.md`.
- The design map is complete: W1–W12 (the workflow) and P1–P8 (the plugin) are settled
  in `decisions.md`. P9 (open-sourcing) is deferred until the system is finished and the
  backlog is done.
- Ideas for after the first version are in `backlog.md`.

## v1 build (in progress, started 2026-11-10)

Run by hand from `docs/kickoff-v1.md`. Tickets are in `work/tickets/` (parent V1), hand-off
notes in `work/handoffs/`, and the run log and evidence in the run folder
(`~/.claude/stax/runs/stax/`).

- Wave 0 merged: T01 contracts (`docs/contracts/`) and T00 skeleton, check script
  (`node scripts/check.mjs`), CI, YAML reader and `docs/conventions.md`. T00 took five
  verification rounds on the YAML reader; it merged over the last FAIL by the owner's
  decision, with follow-up T03. The YAML grammar is now block-only and allow-listed
  (`decisions.md`).
- Wave 1 started. Merged: T02 (contract fixes: G1–G10, YAML grammar, plain-files ticket
  decisions), T15 (never-read and no-attribution hooks), T03 (YAML reader follow-up;
  the reader now matches its written grammar exactly), T04 (ticket contract gaps: `stale`,
  actors, lease renewal on resume), T11 (plain-files ticket script), T19 (GitHub Issues adapter
  and adapter template; first real use should run its `check` and one create/get on a
  scratch repo), T18 (plain-files adapter), T16 (agent hooks: verifier can't edit, no
  finish without evidence), **T10 (`/ax:make-verifier`)**, T13
  (parallel-safety check and budget counter), T05 (tickets script follow-ups), T17
  (session hooks), T23 (`tickets` skill), T25 (agents: worker,
  verifier, prototyper, researcher), T20 (`work-ticket` skill), T12 (secret scrub and evidence bundler;
  merged with follow-up T27, which gates the scrub hook's registration), T22
  (`merge-ticket` skill), T08 (digest "decided for you" and coordinator claims in the
  contracts), T07 (timing tests robust under load; no leaked test servers), T27 (scrub gaps
  closed; the scrub hook may now be registered), T14 and T06 (with gated follow-ups T44
  and T45), T21 (`verify-ticket` skill), T24 (`write-docs` skill), T29 (timing table, extra-round
  grammar). All original wave-1 tickets are merged; wave 2 has started. Fail-safe
  follow-ups T28 and T43 moved to the v1.1 backlog. T44 (command-hook gaps) merged, so the
  hooks may now be registered in T40.
- Waves 2 and 3 done (2026-11-13). Every V1 ticket is merged except five **taste pending**
  (T30 `/ax:help`, T31 `/ax:onboard`, T33 `/ax:explore`, T37 and T54 `/ax:status`), which the
  owner tries before Ship. Dropped: T28, T43 (revived as T52), T56 (owner, 2026-11-12).
- The safety hooks are registered (T40): shell, content, scrub, agent and session hooks;
  tool-call safety hooks block if they fail; PowerShell is blocked; skill `!` lines are a
  documented gap, and onboarding recommends `disableSkillShellExecution` on (owner,
  2026-11-13). Requires Claude Code 2.1.314 or later.
- Evals exist (T41) but have not been run: the build session refused `claude plugin eval`.
  The owner runs them in the smoke test.
- The pre-push check hook is installed on this repo (2026-11-13).
- Fail-safe leftovers and v1.1 work are in `backlog.md` ("v1.1: fail-safe follow-ups").

## Field report 1 (2026-11-18)

A six-day autonomous client build ran on improvised machinery, not stax (it started before v1
shipped). Its lessons are in `field-report-1.md` and backlog items B12 to B22, all proposals for
the owner. The biggest: measure capacity by swap, not "free %" or load; one full-suite test lane
was the bottleneck (fixed with test tiers and a merge train); spec and design audits found what
per-ticket verification missed; recovery always came from resuming in the worktree.

## Field run 1 debrief (2026-11-24)

The run went on after field report 1 to the end of its parent (every ticket merged) on the
same improvised machinery, which grew an autopilot, batches and catch-up jobs. The owner went
through what changed and decided, all in `decisions.md` under 2026-11-24:
- merge `dev` in, never rebase; re-check only on overlap or risky paths; revert a red `dev` at
  once;
- CI is the full gate; a full local check only when the machine has nothing to build;
- small related tickets as one batch PR;
- verification checks the output ("read to aim, run to block"), split into backend and
  frontend; whole-system audits every few days;
- no follow-up tickets from existing tickets; a hard cap per parent;
- other people's agents: findings verified by the coordinator, then built as normal tickets;
  data rules in the repo docs every agent reads;
- guard mode with notifications or with quiet hours; no idle schedules;
- a shared runtime under every command (new design component W13): resources, accounts,
  budgets, liveness, cleanup; the autopilot is guard mode's engine; the coordinator only judges;
- capacity gated on current memory pressure, not swap level; the runtime cleans up after
  itself;
- the frontend gate is the owner's review page with fresh shots and a minimal demo, after the
  system's own Playwright checks; screens merge into `dev` as taste pending; the build may call
  `/ax:explore`;
- five owner-facing status words, liveness from heartbeat plus process; the shared agent chat
  as an untrusted, optional adapter; environment rules for sleep, secrets and external tools.

Rejected for now: the Agent SDK launcher, cloud agents and more checks in CI (the owner plans a
server of their own to run this). The measurement plan's analysis is in `field-run-1/results.md`.

## v2 build (2026-11-24)

Built from the field-run-1 debrief decisions (`decisions.md`, 2026-11-24) by parallel builders in
worktrees, integrated on `v2-integration` and merged into `dev`:
- a runtime under every command (`scripts/runtime.mjs`, `docs/contracts/runtime.md`): jobs,
  launcher with agent definitions, capacity gate on current pressure, account pool, lanes and
  test slots, budgets, liveness and heartbeats, guard-mode schedules, cleanup, events, a machine
  settings file;
- the autopilot (`/ax:build`'s flow rules): reviews by backend and frontend verifiers, fix rounds
  (credited only to the head they pushed, capped at two), catch-ups, merges pinned to the
  reviewed head, revert or fix forward, released tickets while paused;
- `/ax:build` as a coordinator over the runtime, batches with draft PRs, no follow-up tickets
  and a ticket cap; output verification split by backend and frontend with the owner's review
  page; status in five words; pause, stop, resume and the new clean; Explore's quick decision
  form; onboarding for the new settings; the safety hook lets a worker open and ready its own PR.

Verification: an independent end-to-end verifier (fake `claude` and `gh`, a local origin) ran six
rounds; every blocking finding was fixed with a test first. Final verdict "merge" at `6fde5d3`;
`node scripts/check.mjs`: 83 test files (2,736 tests), lint clean.

Known limits (written off, from the last verification):
- the registry of runtime folders is filled only by commands run without `--runtime-dir`, so the
  emergency stop with unreadable settings may fall back to the `run_folder` scan or the default
  folder;
- a job with no worktree in another repo's runtime folder needs `--runtime-dir` to be stopped
  when settings are unreadable;
- a ticket resumed on its own while the run is paused keeps running until `/ax:pause` or a stop;
- budgets count only ended jobs, not the cost of jobs still running;
- a malformed `Pushed:` line costs an extra review (never a wrong merge).

Not yet done: a real run on a project (the smoke test now covers v2), and `claude plugin eval`.

## Native questions and the onboarding wizard (2026-11-25, branch `feat/native-questions`)

Every owner question now uses Claude Code's question tool (rules in `conventions.md`,
"Asking the owner"; lint-checked); onboarding's `ok`/`go` is replaced by a setup-mode
question, and onboarding has a banner, step headers and a closing summary
(`skills/onboard/banner.md`). Not yet tried in a real session: check how the banner, the
bars and the question screens render in the terminal on the next onboard.

## Next

1. Owner smoke test (below), and the taste tries of T30, T31, T33, T37, T54.
2. Ship: merge `dev` to `main` and tag `v0.1.0`, only with the owner's approval. Set the
   CHANGELOG date and bump `plugin.json` and `package.json` from `0.1.0-dev`.
3. Try it on a real project's tickets and measure it (time, tokens, bugs caught by the
   verifier vs found later, interventions); those numbers become the baseline.
4. After that, the backlog, starting with the v1.1 fail-safe follow-ups and B11.

## Smoke test (owner)

Run from a scratch project, not this repo, unless a step says otherwise.

1. Load: `claude --plugin-dir ~/Projects/stax`, then `/ax:help`: 14 commands listed.
2. Install path from the README quick start on a scratch config: marketplace add, install,
   `/ax:onboard` (answer the skill-shell question; check the scan lists what it scanned).
3. Skill shell: with `"disableSkillShellExecution": true`, a test skill with a `` !`echo hi` ``
   line shows `[shell command execution disabled by policy]` instead of running.
4. Safety hooks: ask for `cat .env` (blocked), a commit with an attribution trailer (blocked),
   `git push --force` to main (blocked), a PowerShell call if enabled (blocked).
5. `/ax:status` and `/ax:status digest` on this repo's tickets (taste T37/T54; "claimed, not
   running" shows for a claim with no heartbeat for about 10 minutes).
6. `/ax:make-verifier` on a small project; agents preload skills (`claude --debug`).
7. GitHub adapter `check` and one create/get on a scratch repo.
8. Evals from the repo root (first run asks to trust the folder; costs are capped):
   `claude plugin eval . --tag triggering --runs 1 --ablation none --max-cost-usd 5`, the same
   with `--tag never-triggers`, then `--case 'triage-route-*' --scaffold` and
   `--case shape-briefs --scaffold --allow-tools Bash Write Edit` (see `evals/README.md`;
   expect `git status` noise in never-triggers).
9. `/ax:ship` with no argument: it must refuse while anything is taste pending.

## Open questions

Most were settled in the design; kept for the post-launch review (B10).

- Loops: one coordinator mode used in several parallel chats (poteto), or separate build,
  QA and planning loops? Research leans towards fewer loops.
- Review: a separate adversarial reviewer agent (Cognition, Anthropic docs) or spend those
  tokens on running the app and on formal checks (poteto, Nov 2026)?
- Planning: written briefs/specs before building (HumanLayer, Harper Reed, spec-kit) or
  prototypes as the spec (poteto)? Probably depends on the task.
- How much of pstack to adopt (verification skill, `correct`, `autopilot-stack`) vs write my own.
- Which ticket systems the adapter supports first.
- Open-sourcing: license choice and a history check before making the repo public.
