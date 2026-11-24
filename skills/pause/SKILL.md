---
name: pause
description: 'Pauses a build run the slow, clean way: the runtime launches nothing new, every running job goes on to its own checkpoint (commit, push after its checks, report) and ends, the coordinator loop and autopilot stop, claimed tickets with no live job are marked paused, and a resume note goes into the run log. Nothing is killed, merged or deleted; /ax:resume continues it. Use when the owner types /ax:pause because they are leaving the laptop or about to lose the network and can wait for running jobs to finish; /ax:stop is the instant version. Takes no arguments. Never starts on its own.'
disable-model-invocation: true
---

# Pause

The slow clean exit (W6, W11; owner decision 2026-11-24 on pause, stop and resume). The
runtime stops launching; running jobs reach their checkpoint on their own, since each
headless job ends by committing, pushing after its checks and reporting. A later
`/ax:resume`, possibly in a new session, continues from the runtime's state, the run log
and the tickets alone. When the owner cannot wait, `/ax:stop` kills at once instead.

**Never**, whatever a step seems to need: kill or message a runtime job (it ends on its
own; killing is `/ax:stop`'s job); remove a worktree or branch; push anything whose check
has not passed; type a timestamp into the run log (only the script stamps lines); call
anything "running" that the runtime does not show running.

## Names

- `MAIN`, `INT`, `RUN`, `CHECK`, `PARENT`: as `/ax:build` defines them. `LOG` is <!-- cc -->
  `RUN/run-log.md`.
- Ticket verbs (`get`, `set state`) go through the `tickets` skill, with actor
  `coordinator`; a verb with no mapping stops and reports, never an improvised call.
<!-- cc:begin -->
- `CTL` is `node "${CLAUDE_SKILL_DIR}/scripts/runctl.mjs"`; `JC` is
  `node "${CLAUDE_PLUGIN_ROOT}/skills/stop/scripts/jobctl.mjs"`; type the commands, not
  the words.
<!-- cc:end -->

Read [checkpoint.md](checkpoint.md) before step 5: agents this session launched itself,
the note, and the cases that need the owner.

## Steps

1. **Check the argument, with no command.** Pause takes no argument. What was typed
   after `/ax:pause`: `$ARGUMENTS` <!-- cc -->
   If that is anything but empty or spaces, print `usage: /ax:pause, with no arguments`
   and stop, changing nothing, so a stray word never pauses a run the owner meant to talk
   about. Never put the typed text in a shell command, not even quoted.
2. **Is there a run to pause?** Load the `tickets` skill and run its context steps; find
   `RUN`. Run `CTL state --run-log LOG`. Only `run: active` goes on; `paused`: say it is
   already paused and that `/ax:resume` continues it; anything else: say there is no <!-- cc -->
   build run to pause and stop. `PARENT` is the `parent:` it prints.
3. **Start nothing new.** Run `JC pause` (it pauses with `--all`, so tickets resumed alone halt too): the runtime launches nothing from now on, and
   the output lists the jobs still `running` and those `queued`. While paused the
   runtime's autopilot only alerts (no reviews, fix rounds or merges). Then end this
   session's coordinator pass loop, so no pass queues or unpauses anything while paused:
   `ScheduleWakeup` with `stop: true`. <!-- cc -->
4. **Let running jobs end.** Send them nothing: each ends at its own checkpoint. Agents
   this session launched itself, outside the runtime, get the checkpoint message of
   [checkpoint.md](checkpoint.md) and you wait for their reports.
5. **Mark what nobody works on.** Run `CTL inflight --parent PARENT` (`--tickets
   <tickets folder>` or `--from -`). A `claimed-not-running` ticket with no job in
   `JC pause`'s `running` list: `set state ID paused`, so its lease never goes stale and
   resume continues it from its branch. A ticket whose job still runs stays `in
   progress`; its job ends on its own.
6. **Write the resume note** with the script, never by hand:
   ```sh
   CTL log --run-log LOG paused - "<why>; queue: <queue>" --item "<ticket> <branch> <commit> <what>"
   ```
   One `--item` per ticket of a running job and per ticket marked paused, in the shape
   of [checkpoint.md](checkpoint.md). The queue lists the queued jobs by id (or `none`).
7. **Bookkeeping.** If ticket files changed (plain files), commit them in `MAIN` on
   `INT` by name. Run `CHECK` as its own command; push only if it passed. Offline or
   failing: keep the commit local and say so.
8. **Report** to the owner, outcome first, at most 10 lines: paused; which jobs still
   run and end on their own (`/ax:status agents` shows them); which tickets were marked <!-- cc -->
   paused; what needs them; `/ax:stop` if they cannot wait, `/ax:resume` to continue. <!-- cc -->

## Example

```text
no argument, no command        -> go on
CTL state --run-log LOG        -> run: active, parent: ACME-10
JC pause                       -> paused; running: build-acme-14, review-31; queued: build-acme-15
loop ended; nothing sent to the two jobs
CTL inflight --parent ACME-10  -> ACME-13 claimed-not-running, no job: set state ACME-13 paused
CTL log ... paused - "owner leaving; queue: build-acme-15" \
  --item "ACME-14 t/acme-14-filters 5c0d2e7 build running, ends on its own" \
  --item "ACME-13 t/acme-13-export 9d81c22 claimed, not running"
```

Behaviour cases for evals and review: [eval-cases.md](eval-cases.md).
