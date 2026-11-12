---
name: pause
description: 'Pauses a running build at a safe checkpoint: starts no new work, has every running worker commit its work in progress to its own branch and push only after the check passes, stops verifiers without a verdict, marks the tickets paused so no lease goes stale, ends the coordinator loop and writes a resume note to the run log. Use when the owner types /ax:pause in the session running /ax:build, because they are leaving the laptop or about to lose the network. Takes no arguments. Never starts on its own.'
disable-model-invocation: true
---

# Pause

The owner is leaving or about to lose the network (W6, W11). Bring the build run to a
state that a later `/ax:resume`, possibly in a new session, can continue from the run log
and the tickets alone. Nothing is merged, deleted or thrown away.

**Never**, whatever a step seems to need: remove a worker's worktree or branch (an
unmerged worktree may hold the only copy of its commits); push anything whose check has
not passed; stop an agent with uncommitted work before it has reported its checkpoint;
type a timestamp into the run log (only the script stamps lines, so the log stays in time
order); call anything "running" that the heartbeats do not show running.

## Names

- `MAIN`, `INT`, `RUN`, `SETTINGS`, `CHECK`, `PARENT`: as `/ax:build` defines them (main <!-- cc -->
  checkout, integration branch, run folder, project settings, the command that must pass
  before any push, the parent ticket of the run). `LOG` is `RUN/run-log.md`.
- Ticket verbs (`get`, `set state`) go through the `tickets` skill, with actor
  `coordinator`; a verb with no mapping stops and reports, never an improvised call.
<!-- cc:begin -->
- `CTL` is `node "${CLAUDE_SKILL_DIR}/scripts/runctl.mjs"`; type the command, not the word.
<!-- cc:end -->

Read [checkpoint.md](checkpoint.md) before step 5: the messages to send, what goes in
the note, and the cases that need the owner.

## Steps

1. **Check the argument, with no command.** Pause takes no argument. What was typed
   after `/ax:pause`: `$ARGUMENTS` <!-- cc -->
   If that is anything but empty or spaces, print `usage: /ax:pause, with no arguments`
   and stop, changing nothing, so a stray word never pauses a run the owner meant to talk
   about. Never put the typed text in a shell command, not even quoted: the text could
   close the quotes and run.
2. **Is there a run to pause?** Load the `tickets` skill and run its context steps; find
   `RUN`. Run `CTL state --run-log LOG`. Only `run: active` goes on; `paused`: say it is
   already paused and that `/ax:resume` continues it; anything else: say there is no <!-- cc -->
   build run to pause and stop. `PARENT` is the `parent:` it prints.
3. **Start nothing new.** End the coordinator loop now, before anything else, so that no
   pass launches a worker, verifier, fix round or merge while you pause:
   call `ScheduleWakeup` with `stop: true`. From here on, launch nothing. <!-- cc -->
4. **Who is in flight, from heartbeats.** Run `CTL inflight --parent PARENT` with
   `--tickets <tickets folder>` (plain files) or `--from -` and the children from `get`
   as JSON. Each row is `running`, `claimed-not-running`, `verifying`, `paused` or
   `blocked`. Match the rows against the agents you launched in this session. Report
   only what the script says: a ticket with no fresh heartbeat is never "running", even
   if you remember launching it.
5. **Send the checkpoint messages** of [checkpoint.md](checkpoint.md), all at once:
   each worker of yours to commit and push after `CHECK`; each verifier of yours to stop
   without a verdict. A ticket with a fresh heartbeat but no agent of yours is another
   session's worker: leave it alone and tell the owner, since you cannot reach it.
6. **Wait for every report.** Do not stop an agent that has not reported; uncommitted
   edits in its worktree are lost to the next session. If the owner cannot wait, say
   which agents are still checkpointing and that `/ax:stop` ends them at once. <!-- cc -->
7. **Record each worker's checkpoint.** For each ticket whose worker reported: read the
   branch's last commit (`git rev-parse --short BRANCH` in `MAIN`) and whether it is on
   the remote (`git ls-remote origin refs/heads/BRANCH`, as its own command). Then
   `set state ID paused`, so the lease never goes stale while nobody works on it. Leave
   `verifying` tickets as they are: they never go stale, and the next pass re-runs
   their verifier. A `claimed-not-running` ticket with no agent: `set state ID paused`
   too, so resume relaunches it from its branch instead of losing it to a takeover.
8. **Write the resume note** with the script, never by hand:
   ```sh
   CTL log --run-log LOG paused - "<why>; queue: <queue>" --item "<ticket> <branch> <commit> <what>"
   ```
   One `--item` per in-flight ticket (every row of step 4), in the shape and wording of
   [checkpoint.md](checkpoint.md). The queue says what was waiting: merges with a pass
   verdict, verifiers to re-run, the next ready tickets (or `none`).
9. **Bookkeeping.** If ticket files changed (plain files), commit them in `MAIN` on
   `INT` by name. Run `CHECK` as its own command and read its exit code; push only if it
   passed. Offline or failing: keep the commit local and say so; `/ax:resume` pushes it
   after a passing `CHECK`.
10. **Report** to the owner, outcome first, at most 10 lines: paused; per ticket its last
    commit and pushed or local only; what needs them (another session's worker, a
    failing check); `/ax:resume` to continue. <!-- cc -->

## Example

```text
no argument, no command        -> go on
CTL state --run-log LOG           -> run: active, parent: ACME-10
CTL inflight --parent ACME-10     -> ACME-14 running, ACME-13 verifying
loop ended; checkpoint messages to the ACME-14 worker and ACME-13 verifier; both report
ACME-14: 5c0d2e7 pushed; set state ACME-14 paused
CTL log ... paused - "owner leaving; queue: re-run verifier ACME-13, then start ACME-15" \
  --item "ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed" \
  --item "ACME-13 t/ACME-13-export 9d81c22 verifier stopped without a verdict, re-run on resume"
```
