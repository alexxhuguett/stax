---
name: resume
description: 'Resumes a paused build run: rereads the run log and the tickets, pushes anything committed while offline after the check passes, continues each paused ticket from its branch, takes the queue in order (pending merges, verifiers to re-run) and restarts the coordinator loop. Use when the owner types /ax:resume after /ax:pause, in the same session or a new one. Takes no arguments. Never starts on its own.'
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

- `MAIN`, `INT`, `RUN`, `SETTINGS`, `CHECK`, `LIMIT`, `PARENT`: as `/ax:build` defines <!-- cc -->
  them. `LOG` is `RUN/run-log.md`.
- Ticket verbs go through the `tickets` skill with actor `coordinator`; merges only
  through the `merge-ticket` skill. A verb with no mapping stops and reports.
<!-- cc:begin -->
- `CTL` is `node "${CLAUDE_PLUGIN_ROOT}/skills/pause/scripts/runctl.mjs"` (the script
  `/ax:pause` uses); type the command, not the word.
<!-- cc:end -->

Read [continue.md](continue.md) before step 5: pushing offline commits, continuing a
ticket with its old agent or a new one, and the cases that need the owner.

## Steps

1. **Check the argument.** Pass the argument text, unchanged, on stdin:
<!-- cc:begin -->
   ```sh
   CTL args resume <<'STAX_RESUME_ARGS_END'
   $ARGUMENTS
   STAX_RESUME_ARGS_END
   ```
<!-- cc:end -->
   Exit 2: print its usage line and stop, changing nothing. Exit 0 prints `args: ok`.
2. **Is the run paused?** Load the `tickets` skill and run its context steps; find
   `RUN`. Run `CTL state --run-log LOG`. Only `run: paused` goes on. `active`: say the
   run is not paused and change nothing, so a second resume never launches a second
   worker on a ticket. `stopped` or `ended`: say the run was stopped and that <!-- cc -->
   `/ax:build PARENT` starts it again. `none`: say there is no run to resume. <!-- cc -->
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
5. **Each paused ticket, one at a time,** per [continue.md](continue.md): push its
   offline commits only after a passing `CHECK`; `set state ID "in progress"` (this
   renews its lease); continue it from its branch, with its old agent if you still have
   it, otherwise a new worker; log `CTL log --run-log LOG resumed ID "continues from
   <sha>"`. Never exceed `LIMIT` running workers.
6. **The queue, in order.** `merge <ID>`: if `get ID` is still `verifying` and
   `RUN/evidence/ID/<full sha of the branch head>/verdict.md` says `pass`, follow
   `merge-ticket`, one ticket at a time. `re-run verifier <ID>` and `start <ID>`: leave
   them to the coordinator pass of step 8, which launches verifiers for heads with no
   verdict and starts ready tickets in free slots, so nothing is launched twice.
7. **Log the resume** once every paused ticket is continued:
   `CTL log --run-log LOG resumed - "<ids> continue; queue: <what is left>"`.
   This line makes the run active again for `merge-ticket` and `/ax:status`. <!-- cc -->
<!-- cc:begin -->
8. **Restart the loop.** Invoke `/loop` with no interval and this prompt: `Next /ax:build
   pass for <PARENT>: read <the absolute path of ${CLAUDE_PLUGIN_ROOT}/skills/build/SKILL.md>
   and follow "Each pass".` Then do the first pass now.
<!-- cc:end -->
9. **Report**, outcome first, at most 10 lines: what continues and from which commit,
   what was pushed, what is still local and why, anything that needs the owner.

## Example

```text
CTL args resume <<< ""     -> args: ok
CTL state --run-log LOG    -> run: paused, parent ACME-10
  note: paused - owner leaving; queue: merge ACME-12, re-run verifier ACME-13
    ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed
    ACME-16 t/ACME-16-totals 8e1f0a3 totals row done, WIP local only, offline
ACME-16: CHECK passes in its worktree -> push t/ACME-16-totals (fast-forward)
set state ACME-14 "in progress"; old agent continued; resumed ACME-14 continues from 5c0d2e7
set state ACME-16 "in progress"; new worker from t/ACME-16-totals; resumed ACME-16 ...
merge-ticket ACME-12; resumed - ACME-14 ACME-16 continue; queue: re-run verifier ACME-13
loop restarted; first pass launches the ACME-13 verifier
```
