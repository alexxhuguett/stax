---
name: clean
description: 'Ends a paused or stopped run that the owner will not continue: cancels every queued, parked and stopped job, releases every claim and puts the tickets back to ready, lists the worktrees that hold uncommitted work, and removes worktrees only after the owner confirms that list. Branches and PRs are kept. Use when the owner types /ax:clean after /ax:pause or /ax:stop, or says to abandon, drop or clear a halted run. Takes no arguments. Never starts on its own.'
disable-model-invocation: true
---

# Clean

The way out of a halted run (owner decision 2026-11-24): `/ax:resume` continues it,
`/ax:clean` drops it. After a clean nothing is queued, nothing is claimed, and a later
`/ax:build` starts the tickets fresh like any approved ticket. <!-- cc -->

**Never**, whatever a step seems to need: clean a run whose launches are allowed or whose
jobs still run (that is `/ax:pause` or `/ax:stop` first); remove a worktree the owner did
not confirm, or one holding uncommitted work they did not see listed; delete a branch,
close a PR or push; type a timestamp into the run log.

## Names

<!-- cc:begin -->
- `JC` is `node "${CLAUDE_PLUGIN_ROOT}/skills/stop/scripts/jobctl.mjs"`, `CTL` is
  `node "${CLAUDE_PLUGIN_ROOT}/skills/pause/scripts/runctl.mjs"` and `RT` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs"`; type the commands, not the words.
<!-- cc:end -->
- `MAIN`, `RUN`, `LOG` (`RUN/run-log.md`), `PARENT`: as `/ax:build` defines them. <!-- cc -->
- Ticket verbs go through the `tickets` skill with actor `coordinator`; a verb with no
  mapping stops and reports.

What `JC clean` prints and the ticket transitions: [reference.md](reference.md).

## Steps

1. **Check the argument, with no command.** What was typed after `/ax:clean`:
   `$ARGUMENTS` <!-- cc -->
   If that is anything but empty or spaces, print `usage: /ax:clean, with no arguments`
   and stop, changing nothing. Never put the typed text in a shell command.
2. **Is the run halted?** Load the `tickets` skill and find `RUN`. Run `CTL state
   --run-log LOG`: `paused` or `stopped` goes on; anything else: say `/ax:clean` is for a
   paused or stopped run, and stop. `PARENT` is its `parent:`.
3. **Cancel the jobs.** Run `JC clean`. It refuses while launches are allowed or a job
   runs (show the message and stop); otherwise it cancels every queued and parked job,
   the stopped jobs of a `/ax:stop` included, and prints the tickets those jobs named and the
   worktrees they used, each with `dirty` (uncommitted files) true or false.
4. **Release the tickets.** For every ticket in `tickets` and every ticket `CTL inflight
   --parent PARENT` lists, move it back to `approved` with the transitions of
   [reference.md](reference.md), which clears its claim. A `blocked` ticket keeps its
   question: leave it. A ticket another session's live job works on is not in this run;
   leave it and say so.
5. **Worktrees: list, then ask.** Show every worktree from `JC clean` with its branch,
   tickets and whether it holds uncommitted work, then ask one question with the
   `AskUserQuestion` tool ([reference.md](reference.md), "The question about worktrees"). <!-- cc -->
   Without a question tool, ask in plain text, recommendation first. Uncommitted files
   in a removed worktree are gone for good, so the list comes first and the answer is explicit.
6. **Remove only what was confirmed:** `git -C <MAIN> worktree remove --force <path>`
   for each, then `git -C <MAIN> worktree prune`. Branches and PRs stay; the runtime's
   cleanup frees merged ones later.
7. **Close the run.** `RT unpause` (the runtime finds its own folder from the repo),
   since nothing is queued now and the next build must be able to launch;
   then `CTL log --run-log LOG run-end PARENT "owner clean"`.
8. **Report**, outcome first, at most 8 lines: jobs cancelled, tickets back to ready,
   worktrees removed and kept (and which kept ones hold uncommitted work), and that
   `/ax:build PARENT` starts the tickets fresh. <!-- cc -->

## Example

```text
/ax:clean                 -> no argument, no command
CTL state --run-log LOG   -> run: stopped, parent: ACME-10
JC clean                  -> cancelled build-acme-14, build-acme-15; tickets ACME-14, ACME-15;
                             worktrees: acme-14 (dirty), acme-15 (clean)
set state ACME-14 approved; set state ACME-15 approved
owner: remove acme-15 only -> git worktree remove --force .../acme-15; acme-14 kept
RT unpause; run-end ACME-10 owner clean
```

Behaviour cases for evals and review: [eval-cases.md](eval-cases.md).
