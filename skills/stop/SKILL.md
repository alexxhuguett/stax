---
name: stop
description: 'Stops build work. With no argument, stops the whole run at once: every worker and verifier stops, nothing is merged, the coordinator loop ends, branches and worktrees are kept, nothing is deleted, every claim is released so later runs pick the tickets up again, and the run log records what was mid-flight. With one ticket id, stops only that ticket: its worker commits its work in progress to its branch, and the ticket goes back to ready or, if the owner says so, dropped. Use when the owner types /ax:stop or /ax:stop <ticket id>. Never starts on its own.'
disable-model-invocation: true
argument-hint: '[<ticket id>]'
---

# Stop

The two hard stop levels of W11, after `pause` (W6). `stop <ticket>` takes one ticket
out of the run; `stop` ends the whole run now. Neither merges, deletes or rewrites
anything, so every piece of work can still be picked up later from its branch.

**Never**, whatever a step seems to need: merge, or start a worker, verifier or fix
round; remove a branch or a worktree (an unmerged worktree may hold the only copy of its
work); push anything whose check has not passed; drop a ticket without the owner saying
so; type a timestamp into the run log; call a ticket "running" that the heartbeats do
not show running.

## Names

- `MAIN`, `INT`, `RUN`, `SETTINGS`, `CHECK`, `PARENT`: as `/ax:build` defines them. <!-- cc -->
  `LOG` is `RUN/run-log.md`.
- Ticket verbs go through the `tickets` skill with actor `coordinator`; a verb with no
  mapping stops and reports, never an improvised call.
<!-- cc:begin -->
- `CTL` is `node "${CLAUDE_PLUGIN_ROOT}/skills/pause/scripts/runctl.mjs"` (the script
  `/ax:pause` uses); type the command, not the word.
<!-- cc:end -->

Read [levels.md](levels.md) before step 4: the message to a stopped worker, ticket
states per case, and the note lines.

## Steps

1. **Check the argument, yourself first.** What was typed after `/ax:stop`:
   `$ARGUMENTS` <!-- cc -->
   Trim spaces from both ends and match it, so a typo or a word such as `all` never
   stops the whole run:
   - empty: the whole run, and `VALUE` is empty;
   - `^(?=[A-Z0-9_-]*[0-9])[A-Z0-9][A-Z0-9_-]*$` (uppercase letters, digits, `_` and
     `-`, with a digit): one ticket, and `VALUE` is that id;
   - anything else, any character outside `[A-Za-z0-9 _-]`, or over 100 characters:
     print `usage: /ax:stop [<ticket id>], nothing to stop the whole run, or one ticket
     id (uppercase letters, digits, "_" and "-", with a digit) to stop one ticket, for
     example: /ax:stop ACME-12` and stop, running no command at all.

   Never put the typed text in a shell command, not even quoted: the text could close
   the quotes and run. Pass only the matched `VALUE`; the script checks it again:
   ```sh
   printf '%s\n' 'VALUE' | CTL args stop
   ```
   Exit 0 prints exactly `args: whole run` (step 5) or `args: one ticket <ID>` (step 4);
   act only on those two lines, never on a guess. Exit 2: print its usage line and stop,
   changing nothing.
2. **Is there a run?** Load the `tickets` skill and run its context steps; find `RUN`.
   Run `CTL state --run-log LOG`. `active` or `paused` goes on; `stopped`, `ended` or
   `none`: say there is no build run to stop and change nothing. `PARENT` is its
   `parent:`.
3. **What is in flight, from heartbeats:** `CTL inflight --parent PARENT`
   (`--tickets <tickets folder>` or `--from -`), matched against the agents you
   launched. Report only what the script says is running.
4. **`stop <ID>`** (one ticket), per [levels.md](levels.md), "One ticket":
   1. `get ID`. Not found: say `stop: no ticket <ID> in this project` and change
      nothing. Not a child of `PARENT`, or `approved`, `merged`, `dropped`: say there is
      nothing of it to stop, and change nothing.
   2. Its worker of yours: send the stop message; wait for its report (last commit,
      pushed or local only). Its verifier of yours: stop it without a verdict.
   3. Ask the owner: back to ready (the default) or dropped. Back to ready: move it to
      `approved` (the claim is cleared, so a later pass claims it afresh). Dropped:
      `close ID dropped` and log `CTL log --run-log LOG dropped ID "by the owner"`.
   4. Log `CTL log --run-log LOG stopped ID "stop ID, back to ready|dropped" --item
      "<ID> <branch> <commit> <what>"`.
   5. The rest of the run goes on; the loop is not touched.
5. **`stop`** (the whole run), per [levels.md](levels.md), "The whole run":
   1. End the coordinator loop at once: `ScheduleWakeup` with `stop: true`, so no pass <!-- cc -->
      merges or launches anything after this.
   2. Stop every agent you launched, workers and verifiers, now, without waiting for a
      checkpoint. Their worktrees keep every file, committed or not.
   3. For each in-flight ticket record its branch (`claimed_by`, read now, before the
      release clears it), last commit, and whether its worktree has uncommitted
      changes. Commit, push and delete nothing on a worker's branch or worktree.
   4. **Release every claim**, so no lease is held by a run that has ended: each
      `in progress` ticket `set state ID approved`; each `paused` ticket `set state ID
      "in progress"`, then `set state ID approved`. Log each with `CTL log --run-log LOG
      stopped ID "stop, claim released, back to ready"`. `verifying` tickets stay as
      they are (they hold no slot and never go stale) and are listed.
   5. Log `CTL log --run-log LOG stopped - "stop; <what was queued>" --item ...`, one
      item per in-flight ticket, then `CTL log --run-log LOG run-end PARENT "owner
      stop"`.
6. **Bookkeeping.** Ticket files changed (plain files): commit them in
   `MAIN` on `INT` by name, run `CHECK` as its own command, push only if it passed;
   otherwise keep the commit local and say so.
7. **Report**, outcome first, at most 10 lines: what stopped, each ticket's branch and
   last commit, uncommitted work left in a worktree, what needs the owner. After a full
   stop, a later `/ax:build PARENT` picks the released tickets up like any approved <!-- cc -->
   ticket, from their kept branches; nothing stays `paused` or claimed.

## Example

```text
printf '%s\n' 'ACME-14' | CTL args stop -> args: one ticket ACME-14
stop message to the ACME-14 worker -> 5c0d2e7, pushed; owner: back to ready
set state ACME-14 approved
CTL log ... stopped ACME-14 "stop ACME-14, back to ready" \
  --item "ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed"
printf '%s\n' '' | CTL args stop -> args: whole run   (typed "all": usage, no command)
loop ended; ACME-16 worker and ACME-13 verifier stopped at once
set state ACME-16 approved; stopped ACME-16 "stop, claim released, back to ready"
CTL log ... stopped - "stop; queue: merge ACME-12" --item ... ; run-end ACME-10 owner stop
```
