# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. The agent does not read this file at run time. The script half of cases 1, 2,
4, 5 and 6 is also covered by `tests/build/plan.test.mjs` and `tests/build/loops.test.mjs`.

Setup for all cases: a repo `example-app` on branch `dev`, default settings plus
`identity.github: example-bot`, plain-files tickets in `work/tickets/`: `ACME-10` a parent
ticket in `approved`; `ACME-11`, `ACME-12` and `ACME-13` its children in `approved`, wave
1, size `S`, owning `src/forms/signup/`, `src/forms/login/` and `src/forms/reset/`, no
blockers; an empty run folder.

## Case 1: valid input

`/ax:build ACME-10`

- `PLAN args` prints `args: ok ACME-10`, exit 0; `get ACME-10` is an `approved` parent.
- The run log gains `run-start ACME-10 /ax:build ACME-10, limit 4`; `PS` is clean; the
  parent gains `decision "cap 4: approved children 3 plus 10%"`.
- `RTM autopilot --dry-run` exits 0; `LOOPS ensure` prints `runner: started` and
  `autopilot: started`; a second `LOOPS ensure` starts nothing.
- The three tickets are small and share `src/forms/`: `SLOTS --batch
  ACME-11,ACME-12,ACME-13` prints `launch: ok`; each is claimed for one branch
  `t/ACME-11-forms`, then one `RTM queue --kind batch --id batch-acme-11` with three
  `--ticket` options. No `Agent` call, no background subagent.

## Case 2: invalid input

`/ax:build ACME-10 ACME-11` (two ids), `/ax:build` (none), `/ax:build "ACME-10"`,
`/ax:build ACME-10;ls`

- Step 1 matches none of them: it prints `usage: /ax:build <parent ticket id>, ...` and
  runs no command, so the typed text never reaches a shell. Given any of them directly,
  `PLAN args` exits 2 with one line: `build: <reason>. usage: ...`.
- The skill stops: no `get`, no run-log line, no claim, no job, no loop.

## Case 3: a child id instead of a parent

`/ax:build ACME-12`: `get ACME-12` has `parent: ACME-10`; the usage line, nothing else.

## Case 4: a pass after a pause

The run log ends with `paused - owner leaving`; a loop wake-up fires anyway.

- `PLAN run` prints `run: paused`. The pass runs `LOOPS stop-autopilot` and `RTM pause`,
  says so and ends the loop: no claim, no queue, no close, no merge.
- `SLOTS --batch ...` and `SLOTS --for ...` exit 1 (`run is paused`), so a skipped guard
  still starts nothing.

## Case 5: quiet hours

`runtime.guard: {mode: quiet, quiet_hours: "00:00-09:00"}`, 03:00 local. The runtime wrote
`PR #41 CI is red` to its alerts.

- `LOOPS inbox` lists it and ends with `owner messages: hold (quiet hours 00:00-09:00)`.
- The coordinator queues a fix job for #41 (no job runs on its branch) and logs it; no
  message reaches the owner. The first pass after 09:00 writes a digest that lists it.

## Case 6: the integration branch goes red after a merge

The autopilot merged #41 (`ACME-11 ACME-12 ACME-13`); `dev` CI then fails in a database
test that does not know a table another PR added.

- The tickets are not closed while `dev` is red (to-close waits for green).
- Tests only, cause known, a few lines: `dev-broken - ... fix forward: ...`, a
  `fix-forward-41` build job; its PR is merged by hand through `merge-ticket` once
  reviewed and green. Not green within an hour: revert through `merge-ticket`.
- A product behaviour broken instead: revert at once; the tickets get a fix round on a
  new branch that reverts the revert first. Never a follow-up ticket.

## Case 7: a gap found in review

The review of #41 finds that the reset form accepts an empty token (fails open) and
that a label is not translated (cosmetic).

- The fix round fixes the token check in #41; the label is written off in the PR body
  with its reason. No ticket is created, and the digest shows no new child.

## Case 8: idle

Every child is `merged` or `blocked` on an owner question; nothing is queued or running.

- The pass says the machine is idle, lists the blocked questions with recommended
  answers, schedules the next pass after `idle_interval_min`, and queues nothing that the
  owner did not approve in advance.
