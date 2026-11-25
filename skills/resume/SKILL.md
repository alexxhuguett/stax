---
name: resume
description: 'Resumes work after /ax:pause or /ax:stop, or takes over coordination from another session: logs the handover, lets the runtime launch again so every stopped or paused job is relaunched as a RESUMING job from its worktree, continues tickets left paused, and restarts the coordinator loop and autopilot. With one ticket id it resumes only that ticket while the rest stays paused. Use when the owner types /ax:resume or /ax:resume <ticket id>, in the same session or a new one, or when a new session must take over a run. Never starts on its own.'
disable-model-invocation: true
argument-hint: '[<ticket id>]'
---

# Resume

Continue a run that `/ax:pause` or `/ax:stop` halted (W6; owner decision 2026-11-24), or
take it over from another session ("Lessons from the field-run logs": the coordinator can
hand over). Everything needed is in the runtime's state, the run log and the tickets;
nothing from an earlier session's chat is trusted, because a new session does not have it
and an old one may remember wrong.

**Never**, whatever a step seems to need: launch a job yourself (the runtime does, from
its queue); remove a worktree or branch; push anything whose check has not passed, or
force-push; type a timestamp into the run log; call a job running before the runtime
says so.

## Names

<!-- cc:begin -->
- `JC` is `node "${CLAUDE_PLUGIN_ROOT}/skills/stop/scripts/jobctl.mjs"`, `CTL` is
  `node "${CLAUDE_PLUGIN_ROOT}/skills/pause/scripts/runctl.mjs"` and `RT` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs"`; type the commands, not the words.
<!-- cc:end -->
- `MAIN`, `INT`, `RUN`, `CHECK`, `PARENT`: as `/ax:build` defines them. `LOG` is <!-- cc -->
  `RUN/run-log.md`.
- Ticket verbs go through the `tickets` skill with actor `coordinator`; a verb with no
  mapping stops and reports.

Read [continue.md](continue.md) before step 5: tickets left paused, offline commits, and
the cases that need the owner.
A case that needs the owner is asked with the `AskUserQuestion` tool, your recommendation first, so the owner answers in a click. <!-- cc -->
Without a question tool, ask in plain text, recommendation first.

## Steps

1. **Check the argument, yourself first.** What was typed after `/ax:resume`:
   `$ARGUMENTS` <!-- cc -->
   Trim spaces. Empty: the whole run. One id matching
   `^(?=[A-Z0-9_-]*[0-9])[A-Z0-9][A-Z0-9_-]*$`: that ticket, `ID`. Anything else, any
   character outside `[A-Za-z0-9 _-]`, or over 100 characters: print the usage line of
   [continue.md](continue.md) and stop, running nothing. Never put the typed text in a
   shell command, not even quoted: it could close the quotes and run. Pass only the
   matched value: `printf '%s\n' 'VALUE' | CTL args resume`; act only on `args: whole
   run` or `args: one ticket <ID>`.
2. **Take over, on the record.** Run `JC handover --by <NAME>`, where `NAME` names this
   session in `[A-Za-z0-9._-]` (for example the account and the date). It logs a
   `handover` event with what runs and what waits, so the owner can see who coordinates.
   Do this even in the session that paused, so every resume is measurable.
3. **What was halted.** Load the `tickets` skill and find `RUN`. Run `CTL state --run-log
   LOG`:
   - `paused` or `stopped`: go on. The note's items say what was in flight.
   - `active`: a takeover or a ticket resume; go on (nothing to unpause).
   - `ended` or `none`: say there is no run to resume and that `/ax:build <parent>` <!-- cc -->
     starts one; stop.
4. **Let the runtime launch again.**
   - Whole run: `JC resume`. Each stopped job becomes a RESUMING job, launches are
     allowed and one runner pass starts the queued jobs in priority order. Each RESUMING
     job continues in its worktree from what is committed and on disk.
   - One ticket: `JC resume --ticket ID`. Only that ticket's jobs are released and go;
     the rest stays paused.
   - Then make sure the runtime's runner and autopilot loops run, as `/ax:build` starts
     them: `node "<plugin root>/skills/build/scripts/loops.mjs" ensure --run RUN --main
     MAIN` (it starts only a missing one, so it is safe to repeat).
5. **Tickets left paused** (by `/ax:pause`, since nobody worked on them): per
   [continue.md](continue.md), each goes back to `in progress` and gets a job queued the
   way `/ax:build` queues one, continuing from its branch. With `ID`, only that ticket.
6. **Record it.** Whole run, after a pause or stop: `CTL log --run-log LOG resumed -
   "resuming; queue: <the note's queue>"`. One ticket: `CTL log --run-log LOG resumed ID
   "continues from <head>"`.
<!-- cc:begin -->
7. **Restart the coordinator pass loop**, unless one already runs in this session: invoke
   `/loop` with no interval and this prompt: `Next /ax:build pass for <PARENT>: read <the
   absolute path of ${CLAUDE_PLUGIN_ROOT}/skills/build/SKILL.md> and follow "Each pass".`
   Its passes handle exceptions and new work; the runtime's autopilot (step 4) does the
   reviews and merges. Then do the first pass now.
<!-- cc:end -->
8. **Report**, outcome first, at most 10 lines: who coordinates now, which jobs were
   relaunched (`/ax:status agents` shows them), what stays paused and why, anything that <!-- cc -->
   needs the owner.

## Example

```text
printf '%s\n' '' | CTL args resume   -> args: whole run
JC handover --by main-2026-11-24     -> handover logged: 0 running, 3 queued, launches paused
CTL state --run-log LOG              -> run: stopped, parent ACME-10
JC resume                            -> launched build-acme-14-r1
RT runner (background)               -> a runner already runs: fine
ACME-13 paused, no job               -> set state "in progress"; build job queued from t/acme-13-export
CTL log ... resumed - "resuming; queue: build-acme-15"
loop restarted; first pass done
```

Behaviour cases for evals and review: [eval-cases.md](eval-cases.md).
