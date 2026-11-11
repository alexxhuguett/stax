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
(ask the owner instead). Each one breaks the independence or the safety the run relies
on; a step that needs one stops and asks the owner.

## Names

- `PARENT`: the parent ticket id the owner typed. `INT`, `PROD`: `branches.integration`
  and `branches.production` from the project settings (defaults `dev`, `main`).
- `MAIN`: the main checkout. `RUN`: the run folder, `run-log.md` inside it.
- `SETTINGS`: the project settings file the `tickets` skill found (`--config SETTINGS`
  on the scripts; leave the option out when there is none, so defaults apply).
- `LIMIT`: `parallel_limit` (default 4). Verifiers never count against it.
- Ticket, docs and code-host verbs go through the `tickets` skill; a verb with no
  mapping stops and reports, never an improvised tracker call. Merges go only through
  the `merge-ticket` skill, shared notes only through `write-docs`.
- **Run-log lines** take their time from the clock, never typed:
  `printf '%s <event> <ticket> <detail>\n' "$(date -u +%Y-%m-%dT%H:%MZ)" >> RUN/run-log.md`,
  so the digest's order, "since the last digest" and the slowest step stay true.
- `CHECK`: the command that must pass before any push: the project's pre-push check, or
  the formal checks of its verify skill. If neither names one, ask the owner once.
<!-- cc:begin -->
- `PLAN` is `node "${CLAUDE_SKILL_DIR}/scripts/plan.mjs"`, `PS` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/parallel-safety.mjs"`, `BUDGET` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/budget.mjs"`; type the commands, not the words.
<!-- cc:end -->

Reference files, each read when its step says so:
[launch.md](launch.md) (worker and verifier briefs, branches, worktrees),
[follow-ups.md](follow-ups.md) (approving a strictly-needed follow-up, or proposing it),
[failures.md](failures.md) (failed rounds, "decided for you", what to ask),
[stops.md](stops.md) (stop conditions, budgets, notifications, pause, the digest).

## Start (once per /ax:build) <!-- cc -->

1. **Check the argument.** Pass the argument text, unchanged, on stdin:
<!-- cc:begin -->
   ```sh
   PLAN args <<'STAX_BUILD_ARGS_END'
   $ARGUMENTS
   STAX_BUILD_ARGS_END
   ```
<!-- cc:end -->
   Exit 2: print its usage line and stop, so a typo never starts a run on the wrong plan.
2. **Settings and the run folder.** Load the `tickets` skill, run its context steps, read
   the keys above and `RUN` (create it if missing). If the run log's last run-level line
   is `paused`, stop and tell the owner to use `/ax:resume`, so paused work is not lost. <!-- cc -->
3. **The parent.** `get PARENT`. Not found, or it has a `parent` key (a child ticket):
   print the usage line of step 1 and stop. `proposed`: log `proposed PARENT Shape plan
   waiting for approval` (once), ask the owner to approve it and stop, since only the
   owner approves plans. `merged` or `dropped`: say so and stop. `approved` or
   `in progress`: go on.
4. **Prune the run folder:** evidence folders whose `verdict.md` date and run-log lines
   over 30 days old; nothing else, since it holds the only copy of recent evidence.
5. **Log** `run-start PARENT /ax:build PARENT, limit LIMIT`, so that `merge-ticket` and <!-- cc -->
   `write-docs` see an active run and `/ax:status` shows it. <!-- cc -->
6. **Plan check.** Run `PS` (plain files: `--tickets <tickets folder>`; otherwise
   `--from` with the children built from `get`) with `--limit LIMIT`. Exit 1: log
   `needs-decision PARENT <overlaps> - recommended: <an order>` and stop before
   launching anything, because two tickets owning one file overwrite each other.
<!-- cc:begin -->
7. **Start the loop.** Invoke `/loop` with no interval and this prompt: `Next /ax:build
   pass for <PARENT>: read <absolute path of this SKILL.md> and follow "Each pass".`
   A loop fire cannot load this skill by name, so the prompt points at the file. Then
   do the first pass now.
<!-- cc:end -->

## Each pass

1. **Reread, never remember.** Read the run log since `run-start`, `get PARENT`, every
   child (the ids under the parent's `## Children`, each with `get`), `stale`,
   `CI status INT`, and `BUDGET report --config SETTINGS`. Then run `PLAN slots
   --parent PARENT --limit LIMIT` (plain files: `--tickets <absolute tickets folder>`;
   otherwise `--from -` with the children as JSON, `heartbeat_at` included). Report a
   ticket as running only when the script lists it as running, never from memory of a
   launch; free slots come from the script's slot holders, never from merges.
2. **Collect finished agents.** For each agent you launched that has ended, read its
   report and the ticket's state:
   - worker, ticket `verifying`: queue a verifier (step 6);
   - worker, ticket `blocked`: log `blocked ID <reason>` and notify ([stops.md](stops.md));
     an out-of-scope need goes through [follow-ups.md](follow-ups.md) first;
   - worker, ticket still `in progress`: it ended without handing off; relaunch it once
     ([launch.md](launch.md), Restart), the second time block it, so it never loops;
   - verifier: step 5.
3. **Claimed, not running.** For each ticket the script lists there, log once (until it
   changes) `needs-decision ID claimed, not running: <why>, holder <h> - recommended:
   <relaunch from its branch>` and notify the owner. It **keeps its slot**: a quiet
   worker may still be running, and freeing its slot would start one worker too many.
   Act only once you know the worker is not running: an agent you launched on it has
   ended, or `stale` lists it (or `no_claim`) with no agent of yours on it, or the owner
   says so. Then restart it (`claim ID <its branch>`, relaunch per
   [launch.md](launch.md)) in the slot it holds, or, while a stop condition holds,
   `set state ID approved` (actor `coordinator`, reason `worker not running`).
4. **Stop conditions and budgets** per [stops.md](stops.md). While one holds, start no
   new worker and launch no new fix round; verifiers and merges of finished work go on
   unless the owner said `stop`.
5. **Verdicts.** For a finished verifier, read `RUN/evidence/ID/<commit>/verdict.md`.
   `pass`: queue the merge (step 7). `fail`: `attach evidence ID fail ...` with actor
   `coordinator`, then follow [failures.md](failures.md).
6. **Launch verifiers** for each `verifying` ticket whose remote branch head has no
   verdict and no verifier of yours: pin its full SHA (a moving head verifies nothing),
   log `verifying ID verifier launched, round <n> on <short sha>`, launch ([launch.md](launch.md)).
7. **Merge, one at a time.** For each queued ticket in turn, follow `merge-ticket` and
   wait for its report before the next, so each rebase starts from a base no other
   merge is changing. A conflict or broken base goes where `merge-ticket` sends it.
   Remove a worker's worktree only in `merge-ticket`'s clean-up after its merge: before
   that, it may hold the only copy of unpushed work.
8. **Tickets changed? Check again.** After a ticket is created or its brief changes, run
   `PS` again; on an overlap, log `needs-decision` and start neither until it is settled.
9. **Start workers** for each id in `start` of a fresh `PLAN slots` run, in order:
   1. name the branch `t/<id>-<slug>` (slug: 2 to 4 lowercase words from the title);
   2. `claim ID <branch>` (holder = the branch). A failed claim: skip it and log why;
   3. if `PARENT` is `approved`, `set state PARENT "in progress"` (actor `coordinator`);
   4. log `started ID worker launched`, then launch at once per [launch.md](launch.md),
      passing `ID` and the branch, so the worker's guard finds its claim.
   Claim right before the launch, never earlier: a claim with no worker is a slot lost.
10. **Bookkeeping.** If this pass changed ticket files (plain files) or shared docs,
    commit them in `MAIN` on `INT` by name, run `CHECK`, and push only when it passed.
    Run `CHECK` and the push as separate commands and read each exit code; never pipe
    them into `tail` or `grep`, which hides a failure. A failing `CHECK`: keep the
    commit local, log `needs-decision - CHECK fails: <first failure>` and notify.
11. **Report** only events (blocked, decided, merged, wave done), outcome first. Then:
<!-- cc:begin -->
    if the run goes on, schedule the next wake-up with `ScheduleWakeup` for 20 to 30
    minutes (a finished agent's notification also starts a pass); if it ended
    ([stops.md](stops.md)), call `ScheduleWakeup` with `stop: true` so the loop ends.
<!-- cc:end -->

## Example

```text
PLAN args <<< "ACME-10" -> args: ok ACME-10; get ACME-10 -> parent, approved
run-start; PS clean; PLAN slots -> free 4, start ACME-11 ACME-12
claim ACME-11 t/ACME-11-orders-api; set state ACME-10 "in progress"; started; launch
later: ACME-11 verifying -> verifier on its full SHA; pass -> merge-ticket
```
