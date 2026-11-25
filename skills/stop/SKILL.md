---
name: stop
description: 'Stops work at once. With no argument it is instant and resumable: launches are paused and every running job''s process group is killed by its recorded pid, with no checkpoint, commit or merge; claims, worktrees with their uncommitted files, branches and PRs are all kept, and /ax:resume relaunches the stopped jobs from their worktrees. With one ticket id it is instant and final for that ticket only: its jobs are killed and cancelled, its claim released, the ticket back to ready, its worktree and local branch removed and its PR closed, while everything else keeps running. Use when the owner types /ax:stop or /ax:stop <ticket id>. Never starts on its own.'
disable-model-invocation: true
argument-hint: '[<ticket id>]'
---

# Stop

The hard stop (owner decision 2026-11-24, after `pause`). Speed first: the kill is the
first command, before any question, because a stop is typed when something must end now.
Kill, never freeze: a frozen process keeps its memory and dies with the laptop anyway.

**Never**, whatever a step seems to need: find a process by name or pattern (pids are
reused, and a pattern hits other sessions' work), only by the pid the runtime recorded;
merge; push; touch a remote branch's history; remove a worktree or branch shared with
other tickets; type a timestamp into the run log.

## Names

<!-- cc:begin -->
- `JC` is `node "${CLAUDE_SKILL_DIR}/scripts/jobctl.mjs"`; `CTL` is
  `node "${CLAUDE_PLUGIN_ROOT}/skills/pause/scripts/runctl.mjs"`; type the commands, not
  the words.
<!-- cc:end -->
- `MAIN`, `RUN`, `LOG` (`RUN/run-log.md`), `PARENT`: as `/ax:build` defines them. <!-- cc -->
- Ticket verbs go through the `tickets` skill with actor `coordinator`; PR verbs through
  the code host adapter. A verb with no mapping stops and reports.

What `JC` prints, the batch rule and the exact commands: [levels.md](levels.md).

The one question this skill may ask (the batch) uses the `AskUserQuestion` tool, safe option first. <!-- cc -->
Without a question tool, ask in plain text, recommendation first.

## Steps

1. **Check the argument, yourself, with no command.** What was typed after `/ax:stop`:
   `$ARGUMENTS` <!-- cc -->
   Trim spaces. Empty: the whole run. One id matching
   `^(?=[A-Z0-9_-]*[0-9])[A-Z0-9][A-Z0-9_-]*$`: that ticket, `ID`. Anything else, any
   character outside `[A-Za-z0-9 _-]`, or over 100 characters: print `usage: /ax:stop
   [<ticket id>], nothing to stop the whole run, or one ticket id (uppercase letters,
   digits, "_" and "-", with a digit) to stop one ticket, for example: /ax:stop ACME-12`
   and stop, running nothing. Never put the typed text in a shell command; only `ID`.
2. **Whole run: kill now.** Run `JC stop-all` at once, with no question first. Through
   the runtime's `stop` it pauses launches and ends every running job's process group by
   its recorded pid (TERM, then KILL after 10 seconds); each becomes `stopped`, resumable
   from its worktree. While paused, the autopilot only alerts: it merges nothing. Then:
   1. End this session's coordinator pass loop, so no pass queues or unpauses anything
      after this: `ScheduleWakeup` with `stop: true`. <!-- cc -->
   2. Stop any agent this session launched itself, outside the runtime, with `TaskStop`. <!-- cc -->
   3. Keep every claim, worktree, branch and PR as it is; change no ticket state, so
      `/ax:resume` continues exactly where the kill landed.
   4. Log `CTL log --run-log LOG stopped - "stop; resumable" --item ...`, one item per
      stopped job ([levels.md](levels.md), "The note").
   5. Report (step 4).
3. **One ticket: kill its jobs now.** Run `JC stop-ticket ID` at once. It ends the
   running jobs that name only `ID` and cancels its queued, parked and stopped jobs
   (RESUMING ones included), and leaves every other ticket running. Then, per
   [levels.md](levels.md), "One ticket":
   1. **A shared batch** (`batch` in the output is not empty): ask the owner whether to
      kill the batch job too (levels.md has the question); only on "Kill the batch too"
      run `JC stop-ticket ID --kill-batch`. Either
      way, drop `ID` from the batch: say so in the batch PR's body, and never remove
      the shared worktree, branch or PR.
   2. **Release and reset:** `get ID` (not found: say `stop: no ticket ID in this
      project`); move it back to `approved` with the transitions of levels.md, which
      clears its claim, so a later build starts it fresh from the integration branch.
   3. **Remove its own work:** each worktree in `worktrees` (`git worktree remove
      --force`), then each branch in `branches` (`git branch -D`), in `MAIN`. This is
      final: uncommitted files there are gone, which is what the owner asked for.
   4. **Close its PR** for each number in `prs`, with the comment `stopped by the owner;
      will be rebuilt from scratch`, keeping the remote branch's history.
   5. Log `CTL log --run-log LOG stopped ID "stop ID, final, back to ready"`.
4. **Report**, outcome first, at most 8 lines: what was killed (job, ticket, pid),
   anything in `not_stopped` and why (a reused pid is never killed), and the next step:
   after a whole-run stop, `/ax:resume` continues every job, `/ax:resume <ticket id>` <!-- cc -->
   one ticket, and `/ax:clean` abandons the run; after a ticket stop, nothing: it is <!-- cc -->
   final and the rest goes on.

## Example

```text
/ax:stop            -> JC stop-all: paused; build-acme-14 (pid 4012) and review-31
                       (pid 4100) stopped, resumable
                       loop ended; stopped - "stop; resumable" with 2 items
/ax:stop ACME-16    -> JC stop-ticket ACME-16: build-acme-16 killed, 1 cancelled
                       set state ACME-16 approved; worktree and t/acme-16 removed;
                       PR 44 closed with the comment; others keep running
```

Behaviour cases for evals and review: [eval-cases.md](eval-cases.md).
