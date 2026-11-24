# Backlog: ideas to pick up after the system is built

Not part of the first version. Each item says why it matters and what to decide when we
pick it up.

**Order:** once the system is done, go through this list one by one, starting with B11.

## B1. Verifier-trust analyst
An agent that runs periodically, analyses how well the system is working, and sends me a
report on the current bottlenecks and what to improve.
- **Signals:** how often merged work is reverted or fixed later; how often the verifier
  catches real bugs vs false alarms; bugs I find that verification missed; merge conflicts;
  time and tokens per ticket; tickets that failed or were retried; how long work waits for me.
- **Output:** a short report: where trust is earned (raise the parallel limit or autonomy),
  where it isn't (what to tighten), and the biggest bottleneck right now.
- **To decide then:** where the signals come from (git, CI, the ticket system, run logs),
  how often it runs, and where the report goes.
- Added 2026-11-10.

## B2. Taste review: me as the verifier of experience
A process that lets me try out what the system built and critique its experience and taste
(UI, flows, wording, how a system feels to use), whenever something is ready, not only in
the morning.
- I am the verifier for every user-experience choice. Agents can check that things work;
  only I judge whether they're good.
- **Ideas:** a ready-to-try link or command per change (running app, preview build, or
  prototype); a short guide of what changed and what to look at; my critique captured in a
  structured way and turned straight into follow-up tickets or prototype rounds; taste
  items held back from merging, or flagged, until I've looked.
- **To decide then:** how it notifies me, how to capture critique quickly (voice, comments,
  screenshots), and which changes count as taste-sensitive.
- Added 2026-11-10.
- **Decided 2026-11-24** (`decisions.md`, "The frontend gate is the owner's review page"):
  self-check with Playwright first, then a review page with fresh side-by-side shots and a
  minimal local demo; verdicts per screen; screens merge into dev as taste pending and the
  verdict gates Ship; the build may call `/ax:explore` for a blocking product decision.

## B3. Codebase gardener
An agent that regularly reviews the codebase on its own and cleans up or refactors: dead
code, duplication, inconsistent patterns, anti-patterns, outdated docs, missing lint rules.
- Inspired by poteto's sweep agents (report-only, findings grouped before anything is done)
  and "gardening" PRs.
- **To decide then:** report-only vs opening small PRs; how findings are grouped and
  prioritised; which changes it may merge after verification vs which need my approval
  (large refactors, anything touching taste); how often it runs; how a repeated finding
  becomes a lint rule instead of a recurring fix.
- Added 2026-11-10.

## B4. Portability beyond Claude Code
Analyse how tightly the stack is coupled to how Claude Code works (skills, subagents,
hooks, `/loop`, permission modes, plugin format) and how it could work with other agents
such as Cursor or GitHub Copilot.
- **To decide then:** which parts are plain Agent Skills that port as-is, which need
  per-agent adapters, and whether cross-agent support is worth it (pstack's ports are a
  reference).
- Added 2026-11-10.

## B5. A UI for the system
Once the system is up and running, build a UI for it so it's more pleasant to work with:
the inbox, ticket states and waves, running workers, evidence bundles, the morning digest,
taste reviews, and the trust report from B1.
- **To decide then:** what it shows first, whether it's read-only or also lets me approve,
  pick prototypes and give taste feedback, and where it runs.
- Added 2026-11-10.

## B6. Context across projects, accounts and domains (question) ✅ answered, see decisions 2026-11-10
How will we keep the context of each project, and manage several projects that belong to
different accounts or domains (several projects for one employer, plus other
organisations I work with)?
- **Questions:** where each project's context lives and how a session finds it; how
  per-domain settings are kept apart (Claude configuration, git identity, GitHub account,
  ticket system, trusted repos, data rules); how nothing leaks between domains; how to
  switch domains; what is shared across all of them (this plugin, my personal rules).
- Partly answered by W10 (memory and docs) and P5 (adapters); revisit together.
- Added 2026-11-10.

## B7. Tuning model and effort from data
Test how model choice and effort level affect results per role and per kind of task, and
let the system adjust them itself based on data.
- **Working assumption to test:** the model sets the ceiling of how hard a task it can
  solve; effort sets how much it thinks per step, which costs time and tokens but also
  affects quality on hard steps (it isn't only speed). If so, effort is the cheaper knob:
  lower it where quality has headroom (mechanical work), keep or raise it where quality is
  the bottleneck (verifier, Shape, hard tickets), and change the model only when effort
  isn't enough.
- **Self-adjustment:** within bounds and a budget I set, the system lowers or raises model
  and effort per role from the B1 signals (bugs caught, reverts, retries, cost, time) and
  reports every change with its reason. It never exceeds the budget on its own.
- **To decide then:** the experiment design (same tickets at different settings), the
  bounds, and how often settings change.
- Added 2026-11-10.

## B8. Productive time off work, and a better morning brief
- **Daytime independent runs too:** while I am at work, tell a session in another domain
  (for example a personal or volunteer project) "just do this exploration" or "build these
  tickets" and let it run all day unattended. Same mechanism as the off-hours runs: I
  start it, it runs within limits, it reports in the digest. Added 2026-11-10.
Design how the hours when I'm not working can still be productive, and improve the morning
brief.
- **Ideas:** work that is safe to run unattended (research, Explore prototypes, report-only
  sweeps, verification re-runs, preparing taste reviews), the end-of-day hand-off that sets
  it up (Mitchell Hashimoto kicks off research and triage agents in his last 30 minutes),
  limits for what may run without me (no merges? only into dev?), and where it runs (laptop
  vs cloud agents, given data and access limits).
- **Morning brief:** what happened overnight, what's waiting for me (approvals, prototypes
  to choose, taste items), what's blocked and why, cost, and the one thing to look at first.
- **To decide then:** what runs off-hours, the brief's contents and format, and how it
  reaches me.
- Added 2026-11-10.

- **Guard mode** (for night runs and all-day independent runs). Before I leave, the
  session plans the window with me:
  - How long it may work (for example 6 hours) and when it next checks in with me (for
    example in 3 hours, or at 9:00), with an estimate of what will be done by each
    check-in.
  - Decisions decided in advance: it lists the decisions it is likely to hit (failed
    rounds, taste calls, scope questions) and gets a default for each, as in "if round 5
    fails, merge with a follow-up". During the run it applies the default and logs it,
    instead of waiting.
  - Anything without a default is parked: that ticket waits and the run keeps going on
    other work. Nothing waits on me.
  - At each check-in it sends a short status: done, parked decisions, the next window's
    plan and estimate. If I don't answer, it carries on within the agreed hours and
    limits, then stops safely (`/ax:pause`) at the end.
  - **Decided 2026-11-24** (`decisions.md`, "Runs outside work hours"): two variants, guard
    mode with notifications and guard mode with quiet hours, set in the project config; no
    idle schedules.
  - Origin: the stax v1 build, where T00 stalled on questions and a decision made in
    advance got it moving again. Added 2026-11-11.
  - Default rule for decisions without a pre-agreed answer: the W7/W8 refinement of
    2026-11-11 (`decisions.md`): one extra grammar round; then merge with a follow-up if
    the remaining failures fail safe, park and ask if anything fails open; everything
    listed in the digest under "decided for you". Added 2026-11-11.

## B9. Password manager per domain, set up in `/onboard`
- Let `/onboard` (or a domain setup step) choose where secrets come from in each domain,
  for example 1Password via its CLI for work, and something else or plain env files
  elsewhere.
- Agents then fetch only the secrets a ticket needs, at run time, without ever seeing the
  vault or writing secrets to disk, logs or evidence.
- **To decide then:** which managers to support first, how a worker gets a scoped secret,
  and how this fits the never-read list in each domain config.
- Added 2026-11-10.
- **Decided in part 2026-11-24** (same decision): long-running services get secrets while the
  owner is present or from a service account.

## B10. Review the design after real use
Once the system runs on real tickets, go back through every settled component (W1–W12,
P1–P9) and the backlog reminders with real data, and look properly for the best solution
to each. Many were accepted as a sensible first version, not a final answer.
- Added 2026-11-10.
- Revisit YAML plus a home-made reader vs JSON or one vetted dependency, with data from
  the T00 rounds (five verification rounds on the YAML reader during the v1 build).
  Added 2026-11-10.

- Skill shell lines (from T40) — **resolved 2026-11-13: recommend on** (onboarding scans and
  lists affected skills first). Original question: should stax recommend `disableSkillShellExecution: true` by
  default? It closes the gap where a skill's `!` lines run shell commands no safety hook sees
  (including a skill edited after session start). Correction 2026-11-13: it does not affect
  bundled or managed skills, and claude.ai-synced skills never run these lines locally. A PreToolUse hook on `Skill` can't close it: it misses eight forms and
  blocks every bundled skill (T40 round 3).

## B11. Rehearsal project with planted problems (first to pick up)
A tiny fixture repo on the plain-files tracker with a few tickets and planted problems: a
bug the verifier must catch, a worker that weakens a test (the tampering check must catch
it), two tickets touching the same file (the parallel-safety check must catch it), a
budget that runs out mid-ticket. A full `/ax:build` run there becomes the end-to-end test
before real projects see a change to `build`, `verify-ticket` or `merge-ticket`.
- Added 2026-11-10.

## B12. Measured machine capacity (from field report 1)
Gate every launch on swap used, free pages and disk free (load only as a secondary signal), with
per-machine thresholds recorded from an observed limit in the project config: stop launching,
freeze the newest non-lane jobs and kill their test processes, stop container work. A frozen job
still holds its memory. See `field-report-1.md`, "What cost time" 2 and 3.
- Added 2026-11-18.
- **Decided 2026-11-24** (`decisions.md`, "Capacity gates on current pressure"): current
  pressure, not swap level; per-machine limits with a margin below the lag point.

## B13. Test tiers and a merge train (from field report 1)
Scoped checks before a push (changed packages and their importers, related frontend tests), CI
as the full gate, and a merge train that verifies a batch of reviewed PRs once and merges it; no
re-verify when `dev` moved on files the branch does not touch; red-CI rate watched, scoped set
widened when it rises; CI and local timeouts kept equal by a check. Revisits the 2026-11-11
decision "Nobody pushes without a passing check".
- Added 2026-11-18.
- **Decided 2026-11-24** (`decisions.md`, "Field run 1 debrief"): CI is the full gate, a full
  local check runs only when the machine has spare capacity (no fixed merge train), merge `dev`
  in instead of rebasing, re-check only on overlap or risky paths, revert at once when `dev`
  goes red, and small related tickets go through as one batch PR. Still to build: the switch in
  the project config, the risky-path list, catch-up jobs, batch briefs, and per-ticket progress
  inside a batch; W8's merge checklist and `merge-ticket` need rewriting to match.

## B14. A heavy-work lane with owner, lease and queue (from field report 1)
Lock records owner, start and purpose; expires unless renewed; a holder never waits on anything
else; waiters are served by age; the coordinator can reserve the lane (for an end-to-end run).
- Added 2026-11-18.

## B15. Hang, leak and disk watchdogs (from field report 1)
A single test over a set time is stopped; a lock with no live owner is cleared; build-cache disk
use is watched and cleaned when no build runs.
- Added 2026-11-18.
- **Decided 2026-11-24** (same decision): the runtime cleans caches, binaries, worktrees, test
  databases and containers itself when nothing runs.

## B16. Account pool with health checks (from field report 1; relates to B9)
Assign builders to subscriptions by remaining window; detect "Failed to authenticate" and usage
limits on the first failed call, park the job, notify the owner at once, resume after login.
- Added 2026-11-18.

## B17. Recovery by resuming from the worktree (from field report 1)
Every interruption (pause, crash, limit, login, network) is recovered by a fresh session with a
RESUMING brief pointing at the original brief and the worktree. `/pause` checkpoints and stops
sessions instead of freezing them. Headless runs set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.
- Added 2026-11-18.

## B18. Briefs generated from ticket records and validated (from field report 1)
Refuse to launch a brief that is empty, has placeholders, names a PR or branch that does not
match its ticket, or writes into an existing output folder; briefs cite acceptance criteria
instead of paraphrasing them.
- Added 2026-11-18.

## B19. Reviewer brief pattern as the verifier default (from field report 1)
"Only a real problem blocks" with a per-ticket list, "try first to break" with coordinator-chosen
attacks, a different account or model from the builder, follow-ups instead of extra rounds.
- Added 2026-11-18.
- **Decided 2026-11-24** (`decisions.md`, "Verification checks the output"): read to aim, run
  to block; separate backend and frontend verifiers; attacks generated from a project rules
  list. Follow-ups vs extra rounds is still open.

## B20. Scheduled spec and design audits (from field report 1)
A spec audit of every acceptance criterion against merged code at milestones and before Ship
(the run found 53 of 152 criteria partly or not met with nearly all tickets closed); for UI
projects a design audit with motion (prototype and app side by side, frame captures, timings).
- Added 2026-11-18.
- **Decided 2026-11-24** (same decision): a whole-system audit every few days, plus real-model
  and real-scale runs before a demo or delivery.

## B21. Scope freeze and ticket budget (from field report 1)
A mode where new findings go to a later list unless they block delivery, a cap on open tickets
per parent, and growth reported in the digest. Also: "done when" cites the spec's acceptance
criteria and is checked in the real app path; no merging with follow-up tickets (a gap blocks or is
written off in the PR body); hand teammates only clean, unstarted tickets.
- Added 2026-11-18.
- **Decided 2026-11-24** (`decisions.md`, "No follow-up tickets"): block or write off, never a
  follow-up; a new ticket from an existing one only on a spec change the owner approves; a hard
  cap per parent; audits and feedback count against the cap. Still to build: the cap in the
  ticket contract, the write-off section in PR bodies, growth in the digest.

## B22. Status from processes and the code host; mechanical shared-resource safety (from field report 1)
The status view reads processes, PRs, CI and tickets directly and adds new tickets itself; hooks
stop agents from killing processes or removing locks they did not start, from bare `git stash`,
and from touching ports reserved for the owner.
- Added 2026-11-18.
- **Decided 2026-11-24** (`decisions.md`, "Status words, the shared agent chat"): five owner
  words, liveness from heartbeat plus process, views built from tickets and batches.

## v1.1: fail-safe follow-ups from the v1 build (after Ship)
Moved out of v1 by the owner's 2026-11-11 rule (fail-safe follow-ups wait for v1.1).
- **T28:** `work-ticket` and `merge-ticket` run the check before every push (the pre-push
  hook from T09 already enforces it mechanically).
- **T43:** `scripts/evidence.mjs validate` accepts extra rounds with `granted_by` per the
  T29 grammar, and `run-log.md` states the grant lines (until then, round > 2 is rejected
  and verdicts note the real round).
- Command hooks: `.GIT/config` (case variant) redirections on case-insensitive disks;
  `git checkout -b t/X && git push -u origin t/X` asks because "own" is read before the
  chain (fail safe); `git checkout dev -- file` read as a branch switch (fail safe).
- Precedence rule in `/ax:build` (from T35): a run-log grammar row for a fail-open merge
  with a gating follow-up, and a ticket field or verb that marks a follow-up as blocking
  activation (T40-style or Ship); until then `/ax:build` asks the owner (fail safe).
  `merge-ticket` item 2 to accept the ticket's `extra-round` line as the advance decision.
  Move `skills/build/scripts/plan.test.mjs` into `tests/` so the check runs it.
- `/ax:status` (from T37): Explore sessions aren't recorded anywhere, so status can't list
  them (needs run-log events from `/ax:explore`); no "list tickets" verb, so roll-ups can miss
  dropped children; move `skills/status/scripts/*.test.mjs` into `tests/`.
- Run-log "decided for you" grammar (from T37): it accepts `merged-with-follow-up` only with
  `fail-safe` and `extra-round` only with `-`, so the coordinator's real lines show as
  malformed (still listed, never hidden). Widen it with the precedence rule's grammar row.
- `/ax:onboard` (from T31): `gh repo view` is blocked by repo limits (use `git remote -v`);
  `check-settings.mjs` needs a test in `tests/`; USD budgets accept only whole numbers;
  staging folders are never deleted; the step-11 commit list leaves out the tickets
  folder; a vault start-here note isn't shown in the diff.
- `/ax:explore` (from T33): the harness's `worktree-agent-<id>` branches are left behind; the
  live prototyper launch with `run_in_background` is untested until the owner's taste run.
- `/ax:onboard` server-boundary answer (from T26): needs a `config.md` key (for example
  `server_boundary`) accepted by `check-settings.mjs`; until then onboarding asks again.
- `/ax:shape` (from T34): stand-ins for other trackers must keep each stand-in's parent;
  the Children pattern ignores all-digit ids and can treat words like "W4" as ids.
- `/ax:correct` and `/ax:retro` (from T39): only an instruction stops a subagent from
  writing a signal line to the real run log (make it mechanical); retro's argument heredoc
  could run an argument line equal to its end marker as shell (use a file or stdin).
- An `add child` tickets verb (from T47): follow-ups approved during a build are recorded as
  `decision: child <F> added` milestone lines on the parent instead of in `## Children`.
- GitHub adapter (from T45): three simultaneous label writers can wedge a ticket on "lock busy";
  closing it needs an automatic repair the T06 lock-busy tests forbid (fails safe).
- Run control (from T38): after a full stop, `verifying` and `blocked` tickets keep their claim and
  lease (by contract; they hold no slot); stop's id pattern is narrower than the contract's;
  a `SLOTS --for ID --resume` mode would let `runctl fit` go (all fail safe).
- GitHub adapter (from T45 round 3): between a losing claim deciding it lost and writing
  `outcome=lost`, a withdrawing winner briefly shows the loser as holder; a coordinator
  `set-state in progress` then leaves the ticket with no claim (ends fail safe: `stale` lists it).
- Credential printing (from T49 round 3): `sendemail.smtpPass` and `github.token` reads, and
  stdin or evasion forms, are outside the T49 brief.
- main-checkout (from T51, judged not realistic): a separate `x/.git` whose x holds a copy of
  every tracked top-level entry, or a repo with nothing tracked run from x, prints x.
  `docs/contracts/config.md` still defines `<MAIN>` as the parent of the common dir: owner to
  approve aligning it with T51.
- Credential printing (from T55, fail safe): `git remote update`, `git remote set-head -a` and
  `git ls-remote -q` with no repository are blocked in a credential repo though they print no
  URL; two untested system-config paths (another Xcode's gitconfig, `GIT_CONFIG_*` set only in a
  shell profile); a hand-split credential URL (evasion).
- Status (from T54, fail safe): an unclaimed in-progress child with no parent field shows as
  "in flight" with no Needs-you line and a "0 of 0 done" parent line.
- Round counting (T56, dropped by the owner 2026-11-12): three narrow gaps let a round be
  counted too low after a lost verdict bundle (a closed round reopened by `record`, a
  verification inside a grant line, pre-cut-over `verdict <T> FAIL round n` lines). The
  `record` fixed-format idea has a design problem: after its cut-over, 19 of 62 line forms our
  own skills and the run-log contract write would block their ticket for good. Redesign the
  run-log verification lines and the skills together before reviving it.
- Skill commands (from T50): commands inside inline code in prose are not hook-tested;
  `scripts/*.mjs` may share the symlinked-path empty-output problem.
- worktree-copy (from T50 round 3): a copy killed in a sub-millisecond window leaves
  `.<name>.stax-copy-*` holding the secret, unguarded by never-read (use the exact name in a
  fresh temp folder); never-read ignores case on case-insensitive disks (`cat .ENV.TEST`).
- Eval graders (from T41 round 2; evals are not live code): the shape nine-field regexes skip
  the last child brief when the parent comes first; shape misses doc writes by `cp`/`tee`;
  `plan: OK` is checked in the reply, not the tool output; triage misses `sed -i` edits to the
  parent body. Harmless `git status` fails never-triggers cases (expect noise).
- Onboarding skill scan (from T42 round 3, fail safe): skips skill folders starting with `.`;
  misses `Skill.md` in a case-insensitive plugin path; drops a bare marketplace `source` under
  `metadata.pluginRoot`. In each case it reports "none found" when a skill would stop.
  Its tests (and other skill-folder tests) are not run by `check.mjs`.
- Smaller notes collected in hand-off notes and verdicts (timing hooks' fixed timeouts,
  `preflight.test.mjs` not run by the check, adapter `code_host` setting, and others) are
  gathered into this list at the end of v1.
