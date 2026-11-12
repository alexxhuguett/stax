---
name: resume
description: 'Resumes a paused build run: rereads the run log and the tickets, makes the run active again, merges what was queued, then continues each paused ticket from its branch only after the same pause guard and slot recount /ax:build uses, pushing anything committed while offline after the check passes, and restarts the coordinator loop. Tickets that get no slot stay paused and are listed. Use when the owner types /ax:resume after /ax:pause, in the same session or a new one, or again later for tickets still paused. Takes no arguments. Never starts on its own.'
disable-model-invocation: true
---

# Resume

Continue a run that `/ax:pause` stopped at a checkpoint (W6). Everything you need is in <!-- cc -->
the run log and the tickets; nothing from the paused session's chat is trusted, because
a new session does not have it and an old one may remember wrong.

**Never**, whatever a step seems to need: remove a worker's worktree or branch before
its ticket is merged (it may hold the only copy of its commits); push anything whose
check has not passed, or force-push anything; commit to or rebase a worker's branch;
type a timestamp into the run log; call a ticket "running" before its heartbeat says so.

## Names

- `MAIN`, `INT`, `RUN`, `SETTINGS`, `CHECK`, `LIMIT`, `PARENT`, `SLOTS`: as `/ax:build` <!-- cc -->
  defines them (`SLOTS` is its slot count with the pause guard, `--run-log` included).
  `LOG` is `RUN/run-log.md`. `TMP`: a new empty temp folder of yours.
- Ticket verbs go through the `tickets` skill with actor `coordinator`; merges only
  through the `merge-ticket` skill. A verb with no mapping stops and reports.
<!-- cc:begin -->
- `CTL` is `node "${CLAUDE_PLUGIN_ROOT}/skills/pause/scripts/runctl.mjs"` (the script
  `/ax:pause` uses), `PLAN` is `node "${CLAUDE_PLUGIN_ROOT}/skills/build/scripts/plan.mjs"`
  (the script behind `SLOTS`); type the commands, not the words.
<!-- cc:end -->

Read [continue.md](continue.md) before step 7: pushing offline commits, continuing a
ticket with its old agent or a new one, and the cases that need the owner.

## Steps

1. **Check the argument, with no command.** Resume takes no argument. What was typed
   after `/ax:resume`: `$ARGUMENTS` <!-- cc -->
   If that is anything but empty or spaces, print `usage: /ax:resume, with no arguments`
   and stop, changing nothing. Never put the typed text in a shell command, not even
   quoted: the text could close the quotes and run.
2. **Is anything paused?** Load the `tickets` skill and run its context steps; find
   `RUN`. Run `CTL state --run-log LOG`. `paused` goes on. `active` goes on only if
   `CTL inflight --parent PARENT` lists `paused` tickets (left paused by an earlier
   resume for lack of a slot); otherwise say nothing is paused and change nothing, so a
   second resume never launches a second worker on a ticket. `stopped` or `ended`: say <!-- cc -->
   the run was stopped (a stop releases every ticket) and `/ax:build PARENT` starts it. <!-- cc -->
   `none`: say there is no run to resume.
3. **Reread, never remember.** From the `note:` lines `CTL state` printed, take every
   item and the queue. Then `get PARENT`, `get` each item's ticket, and run
   `CTL inflight --parent PARENT` (`--tickets <tickets folder>` or `--from -`). Compare:
   - a `paused` ticket missing from the note: add it, branch from its `claimed_by`;
   - a note item whose ticket is no longer `paused` or `verifying` (someone changed
     it): skip it and tell the owner;
   - a row that is `running` with no agent of yours: another session's worker; leave it.
4. **Push the coordinator's own offline commits.** In `MAIN` on `INT`: if
   `git status -sb` shows it ahead of `origin/INT`, run `CHECK` as its own command and
   push only if it passed; a failure is reported and the commit stays local.
5. **Make the run active, before any merge or launch.** If the run was `paused`, log
   `CTL log --run-log LOG resumed - "resuming; queue: <the note's queue>"`. Without it,
   `merge-ticket` refuses every merge and the pause guard in `SLOTS` lets nothing start.
6. **Queued merges.** `merge <ID>`: if `get ID` is still `verifying` and
   `RUN/evidence/ID/<full sha of the branch head>/verdict.md` says `pass`, follow
   `merge-ticket`, one ticket at a time. `re-run verifier <ID>` and `start <ID>`: leave
   them to the coordinator pass of step 9, so nothing is launched twice.
7. **Each paused ticket, one at a time, in id order: recount, then continue**, per
   [continue.md](continue.md). Never continue a ticket on a count made earlier, since
   each continued ticket changes it:
   1. **Recount:** `SLOTS --json > TMP/slots.json` (a fresh run, as its own command),
      then `CTL fit ID --slots TMP/slots.json`. `fit: wait` (or any non-zero exit):
      `ID` stays `paused`; so do the rest, since none of them has a slot either. List
      them with the reason and go to step 8.
   2. **Take its slot:** push its offline commits only after a passing `CHECK`, then
      `set state ID "in progress"` (this renews its lease; the slot was already its own).
   3. **Recount, then launch, as `/ax:build` does:** `SLOTS --for ID`. Exit 1 or 2: <!-- cc -->
      `set state ID paused` again, list it with the `launch:` reason and go to step 8.
   4. **Continue at once** from its branch: its old agent if you still have it,
      otherwise a new worker. Log `CTL log --run-log LOG resumed ID "continues from
      <sha>"`.
8. **Still paused?** If any ticket stayed paused, log `CTL log --run-log LOG
   needs-decision - "paused, no slot: <ids> - recommended: /ax:resume when a slot is <!-- cc -->
   free"` once, and name them in the report. A later `/ax:resume` continues them.
<!-- cc:begin -->
9. **Restart the loop**, unless one is already running in this session (a run that was
   `active`). Invoke `/loop` with no interval and this prompt: `Next /ax:build pass for
   <PARENT>: read <the absolute path of ${CLAUDE_PLUGIN_ROOT}/skills/build/SKILL.md>
   and follow "Each pass".` Then do the first pass now.
<!-- cc:end -->
10. **Report**, outcome first, at most 10 lines: what continues and from which commit,
    what stayed paused and why, what was pushed, what is still local and why, anything
    that needs the owner.

## Example

```text
no argument, no command    -> go on
CTL state --run-log LOG    -> run: paused, parent ACME-10; limit lowered from 2 to 1
  note: paused - owner leaving; queue: merge ACME-12, re-run verifier ACME-13
    ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed
    ACME-16 t/ACME-16-totals 8e1f0a3 totals row done, WIP local only, offline
resumed - resuming; queue: merge ACME-12, re-run verifier ACME-13
merge-ticket ACME-12 -> merged
SLOTS --json; CTL fit ACME-14 -> fit: ok; set state ACME-14 "in progress"
SLOTS --for ACME-14 -> launch: ok; old agent continued; resumed ACME-14 continues from 5c0d2e7
SLOTS --json; CTL fit ACME-16 -> fit: wait ACME-16: no free slot: 1 of 1 held by ACME-14
needs-decision - paused, no slot: ACME-16 - recommended: /ax:resume when a slot is free
loop restarted; first pass launches the ACME-13 verifier
```
