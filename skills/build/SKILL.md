---
name: build
description: 'Runs the build coordinator for one approved parent ticket: claims ready child tickets and launches a worker for each within ownership, surfaces and the parallel limit, launches a separate verifier per finished ticket, merges verified tickets one at a time, decides narrow verification failures, watches heartbeats, leases and budgets, notifies the owner and writes the morning digest. Use when the owner types /ax:build <parent ticket id> to start or restart building the tickets of an approved plan. Never starts on its own.'
disable-model-invocation: true
argument-hint: '<parent ticket id>'
---

# Build

You are the coordinator of one build run (W6): you pick, claim, launch, watch, merge and
report. Workers build, verifiers judge. All state lives in the tickets and the run log,
reread every pass, so the run can stop and restart at any time.

**Never**, whatever a step seems to need: write or edit code, tests or skills; resolve a
merge conflict; change a ticket's "done when" or approve new scope; commit to, rebase or
push a worker's branch; touch the production branch; stop a process you did not start
(ask the owner instead). Each breaks the run's independence or safety; a step that
needs one stops and asks the owner.

## Names

- `PARENT`: the parent ticket id the owner typed. `INT`, `PROD`: `branches.integration`
  and `branches.production` from the project settings (defaults `dev`, `main`).
- `MAIN`: the main checkout. `RUN`: the run folder, `run-log.md` inside it.
- `SETTINGS`: the settings file the `tickets` skill found (`--config SETTINGS`; none:
  leave the option out, so defaults apply).
- `LIMIT`: `parallel_limit` (default 4); verifiers never count against it.
- Ticket, docs and code-host verbs go through the `tickets` skill; a verb with no
  mapping stops and reports, never an improvised tracker call. Merges go only through
  the `merge-ticket` skill, shared notes only through `write-docs`.
- **Run-log lines** take their time from the clock, never typed, so the digest stays true:
  `printf '%s <event> <ticket> <detail>\n' "$(date -u +%Y-%m-%dT%H:%MZ)" >> RUN/run-log.md`.
- `CHECK`: the command that must pass before any push: the project's pre-push check, or
  the formal checks of its verify skill. If neither names one, ask the owner once.
<!-- cc:begin -->
- `PLAN` is `node "${CLAUDE_SKILL_DIR}/scripts/plan.mjs"`, `PS` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/parallel-safety.mjs"`, `BUDGET` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/budget.mjs"`; type the commands, not the words.
<!-- cc:end -->
- `SLOTS` is `PLAN slots --parent PARENT --limit LIMIT --run-log RUN/run-log.md` plus
  `--tickets <absolute tickets folder>` (plain files) or `--from -` with the children
  as JSON, `heartbeat_at` included; each run reads the tickets afresh.

Read when a step says so: [launch.md](launch.md), [follow-ups.md](follow-ups.md) (W4),
[failures.md](failures.md), [stops.md](stops.md) (stops, budgets, pause, digest).

## Start (once per /ax:build) <!-- cc -->

1. **Check the argument, yourself first.** Typed after `/ax:build`: `$ARGUMENTS` <!-- cc -->
   Trimmed of spaces, it must be one id of at most 100 characters matching
   `^[A-Za-z0-9_-]+$` (`PARENT`); else print `usage: /ax:build <parent ticket id>, exactly
   one id of letters, digits, "_" and "-", for example: /ax:build ACME-10` and stop with
   no command run, so a typo never starts the wrong plan. Never put the typed text in a
   shell command, even quoted (it could close the quotes and run); pass only the match,
   which the script checks again (exit 2: print its line and stop):
   ```sh
   printf '%s\n' 'PARENT' | PLAN args
   ```
2. **Settings and the run folder.** Load the `tickets` skill, run its context steps, read
   the keys above and `RUN` (create it if missing). If the run log exists and `PLAN run
   --run-log RUN/run-log.md` prints `run: paused`, stop: the owner uses `/ax:resume`. <!-- cc -->
3. **The parent.** `get PARENT`. Not found, or it has a `parent` key (a child ticket):
   print the usage line of step 1 and stop. `proposed`: log `proposed PARENT Shape plan
   waiting for approval` (once), ask the owner to approve it and stop. `merged` or
   `dropped`: say so and stop. `approved` or `in progress`: go on.
4. **Prune the run folder:** only evidence folders (by `verdict.md` date) and run-log
   lines over 30 days old: it holds the only copy of recent evidence.
5. **Log** `run-start PARENT /ax:build PARENT, limit LIMIT`, so that `merge-ticket` and <!-- cc -->
   `write-docs` see an active run and `/ax:status` shows it. <!-- cc -->
6. **Plan check.** Run `PS` (plain files: `--tickets <tickets folder>`; otherwise
   `--from` with the children built from `get`) with `--limit LIMIT`. Exit 1: log
   `needs-decision PARENT <overlaps> - recommended: <an order>` and stop before
   launching anything, because two tickets owning one file overwrite each other.
<!-- cc:begin -->
7. **Start the loop.** Invoke `/loop` with no interval and this prompt: `Next /ax:build
   pass for <PARENT>: read <absolute path of this SKILL.md> and follow "Each pass".`
   (a loop fire cannot load this skill by name). Then do the first pass now.
<!-- cc:end -->

## Each pass

1. **Pause guard, then reread.** `PLAN run --run-log RUN/run-log.md` not `run: active`
   (a `paused -`, `stopped -` or `run-end` line came last, or exit 2): launch, claim and
   merge nothing, say so and end the loop (step 11). Otherwise read the run log since
   `run-start`, `get PARENT`, every child (ids under its `## Children` and its
   `decision: child <F> added` lines, each with `get`), `stale`, `CI status INT`,
   `BUDGET report --config SETTINGS`, then `SLOTS`: running and free slots come only
   from it, never from memory or merges. Each id on its `paused:` line: log once
   `needs-decision ID paused - recommended: /ax:resume`, notify, never move it yourself.
2. **Collect finished agents.** For each agent you launched that has ended, read its
   report and the ticket's state:
   - worker, ticket `verifying`: queue a verifier (step 6);
   - worker, ticket `blocked`: log `blocked ID <reason>` and notify ([stops.md](stops.md));
     an out-of-scope need goes through [follow-ups.md](follow-ups.md) first;
   - worker, ticket still `in progress`: ended without handing off; restart it once
     ("Recount, then launch"), the second time block it, so it never loops;
   - verifier: step 5.
3. **Claimed, not running.** For each ticket the script lists there, log once (until it
   changes) `needs-decision ID claimed, not running: <why>, holder <h> - recommended:
   <relaunch from its branch>` and notify the owner. It **keeps its slot**: a quiet
   worker may still be running. Act only once you know it is not (an agent you launched
   on it ended, `stale` lists it or `no_claim` with no agent of yours on it, or the owner
   says so): restart it in its slot ("Recount, then launch"), or, while a stop condition
   holds, `set state ID approved` (actor `coordinator`, reason `worker not running`).
4. **Stop conditions and budgets** per [stops.md](stops.md). While one holds, launch no
   worker; verifiers and merges go on unless the owner said `stop`.
5. **Verdicts.** Read a finished verifier's `RUN/evidence/ID/<commit>/verdict.md`. `pass`:
   queue the merge (step 7). `fail`: `attach evidence ID fail ...` (actor `coordinator`),
   then [failures.md](failures.md).
6. **Launch verifiers** for each `verifying` ticket whose remote head has no verdict and
   no verifier of yours: pin its full SHA, log `verifying ID verifier launched, round <n>
   on <short sha>`, launch ([launch.md](launch.md)).
7. **Merge, one at a time.** For each queued ticket, follow `merge-ticket` and wait for
   its report before the next, so no two rebases share a moving base. Remove a worker's
   worktree only in `merge-ticket`'s clean-up: before, it may hold unpushed work.
8. **Tickets changed?** After a ticket is created or its brief changes, run `PS` again;
   an overlap: log `needs-decision`, start neither until it is settled.
9. **Start workers**, each through "Recount, then launch": first the ids on `SLOTS`'
   `conflict rounds due:` line (merge conflicts, still `verifying`), then those in
   `start`, in order, on branch `t/<id>-<slug>` (2 to 4 lowercase title words). First
   claim: `set state PARENT "in progress"` (actor `coordinator`) if it is `approved`.
   Stop at the first `wait`.
10. **Bookkeeping.** Changed ticket files (plain files) or shared docs: commit them in
    `MAIN` on `INT` by name, run `CHECK` and push only when it passed, as separate
    commands, never piped into `tail` or `grep`. A failing `CHECK`: keep the commit
    local, log `needs-decision - CHECK fails: <first failure>` and notify.
11. **Report** only events (blocked, decided, merged, wave done), outcome first. Then:
<!-- cc:begin -->
    if the run goes on, schedule the next wake-up with `ScheduleWakeup` for 20 to 30
    minutes (a finished agent's notification also starts a pass); if it ended
    ([stops.md](stops.md)), call `ScheduleWakeup` with `stop: true` so the loop ends.
<!-- cc:end -->

## Recount, then launch

The only launch sequence for any worker (new ticket, fix, extra or merge-conflict round,
restart, a follow-up's waiting ticket), one at a time, so no count is ever stale:
1. **Recount:** `SLOTS --for ID`. Exit 1 (`launch: wait`): `ID` waits for a later
   pass. Exit 2: launch nothing more this pass; report it.
2. **Take the slot:** `claim ID <branch>` (`approved`, or an expired lease) or `set
   state ID "in progress"` (from `verifying`/`blocked`, actor `coordinator`). Fails: skip.
3. **Launch at once:** log `started ID worker launched` (plus `, <kind> round` on a
   relaunch), launch per [launch.md](launch.md). A claim with no worker is a slot lost.
4. The next launch starts again at 1, never with an earlier count.

## Example

```text
args: ok ACME-10; get -> approved parent; run-start; PS clean; SLOTS -> start ACME-11 ACME-12
SLOTS --for ACME-11 -> ok; claim; ACME-10 "in progress"; started; launch; same for ACME-12
```
