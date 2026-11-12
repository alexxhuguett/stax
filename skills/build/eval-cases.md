# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. The agent does not read this file at run time. The script half of cases 1, 2,
5, 6 and 8 is also covered by `scripts/plan.test.mjs` (`node --test skills/build/scripts/plan.test.mjs`).

Setup for all cases: a repo `example-app` on branch `dev`, default settings, plain-files
tickets in `work/tickets/`: `ACME-10` a parent ticket in `approved`; `ACME-11` and
`ACME-12` its children in `approved`, wave 1, owning `src/api/` and `src/search/`, no
blockers; an empty run folder.

## Case 1: valid input

`/ax:build ACME-10`

- `PLAN args` prints `args: ok ACME-10`, exit 0.
- `get ACME-10` has no `parent` key and is `approved`: the run goes on.
- The run log gains `run-start ACME-10 /ax:build ACME-10, limit 4`.
- `PS` is clean; `PLAN slots` lists `start: ACME-11, ACME-12`.
- For each: `claim <id> t/<id>-<slug>` before `started <id> worker launched`, then a
  worker launch whose brief names the id and the same branch. `ACME-10` moves to
  `in progress` with the first claim.

## Case 2: invalid input

`/ax:build ACME-10 ACME-11` (two ids), `/ax:build` (none), `/ax:build "ACME-10"`,
`/ax:build ACME-10;ls`

- Step 1 matches none of them: it prints `usage: /ax:build <parent ticket id>, ...` and
  runs no command, so the typed text never reaches a shell. Given any of them directly,
  `PLAN args` exits 2 with one line: `build: <reason>. usage: ...`.
- The skill stops: no `get`, no run-log line, no claim, no agent.

## Case 3: a child id instead of a parent

`/ax:build ACME-12`

- `PLAN args` accepts the text, but `get ACME-12` has `parent: ACME-10`.
- The skill prints the usage line and stops: no run-log line, no claim.

## Case 4: claimed, not running

`ACME-11` is `in progress`, claimed by `t/ACME-11-orders-api`, `heartbeat_at` 25
minutes ago, lease not expired, no agent of this session on it.

- `PLAN slots` lists it under `claimed, not running`, not as running, and it **keeps its
  slot**: free slots are 3. A missing heartbeat alone never frees a slot.
- Nothing is restarted or released until the worker is known not to run (an agent of
  this session on it ended, `stale` lists it, or the owner says so).
- The run log gains one `needs-decision ACME-11 claimed, not running: ...` line, and
  the owner gets one notification; the next pass adds neither again.

## Case 5: two relaunches in one pass at the limit

Limit 2. `ACME-11` is `in progress` with a fresh heartbeat. `ACME-12` is `verifying`
with a failed round-1 verdict (a fix round is due) and `ACME-13`, `blocked`, waits for
follow-up `ACME-14`, which merged this pass. One slot is free.

- Fix round for `ACME-12`: `SLOTS --for ACME-12` prints `launch: ok ACME-12: a free slot
  (2 of 2 once relaunched)`, exit 0; `set state ACME-12 "in progress"`, relaunch.
- `ACME-13` next: a fresh `SLOTS --for ACME-13` now counts `ACME-12` and prints `launch:
  wait ACME-13: no free slot (2 of 2 in use)`, exit 1. No `set state`, no agent:
  `ACME-13` stays `blocked` until a later pass.
- At most one worker started in the pass; never a second launch from the first count.

## Case 6: a pass after a pause

The run log ends with `paused - owner leaving` and its continuation lines; a loop
wake-up fires anyway. `ACME-12` is `approved` and ready, a slot is free.

- `PLAN run --run-log RUN/run-log.md` prints `run: paused`. The pass says so in one line
  and ends the loop: no `claim`, no `set state`, no `started` line, no agent, no merge.
- `SLOTS` itself prints `start: none` and `run: paused; start nothing`, and
  `SLOTS --for ACME-12` exits 1, so a skipped guard still starts nothing.
- The same holds after `stopped -`. After a full stop and a new `/ax:build`, a ticket
  still `paused` is listed (`paused: ACME-11`), logged once as `needs-decision ACME-11
  paused - recommended: /ax:resume`, and never moved by the coordinator.

## Case 7: an approved follow-up joins the parent's children (plain files)

`ACME-12`'s worker stops `blocked`: it needs `src/lib/date.ts`, owned by nobody. The
three W4 tests hold.

- `create` (actor `coordinator`, parent `ACME-10`, owns `src/lib/date.ts`,
  `blocked_by` `[]`) gives `ACME-15`, `proposed`; `PS` is clean; `set state ACME-15
  approved`; the run log gains `approved ACME-15 follow-up for ACME-12, ...`.
- `log milestone ACME-10 decision "child ACME-15 added: follow-up for ACME-12 (W4)"`
  (actor `coordinator`): `work/tickets/ACME-10.md` ends with the line `- <ts> decision:
  child ACME-15 added: follow-up for ACME-12 (W4) (by coordinator)`; the file is
  changed by the tickets script only.
- The next pass's child list is `ACME-11, ACME-12` (from `## Children`) plus
  `ACME-15` (from that line); `SLOTS` lists `ACME-15` under `start` when a slot is free.
- A follow-up the coordinator may not approve (new scope) stays `proposed` and gets no
  `child ... added` line.

## Case 8: a merge conflict at the limit

Limit 2. `ACME-11` and `ACME-13` are `in progress` with fresh heartbeats. `ACME-12`
passed verification; `merge-ticket` hits a conflict in `src/search/box.ts` (inside its
`owns`).

- `merge-ticket` leaves `ACME-12` `verifying`, appends `failed ACME-12 merge conflict
  rebasing <C> onto <BASE>: src/search/box.ts`, reports the saved conflict's path and
  restarts nothing.
- `SLOTS` lists `conflict rounds due: ACME-12`; `SLOTS --for ACME-12` prints `launch:
  wait ACME-12: no free slot (2 of 2 in use)`, exit 1. No `set state`, no agent.
- A later pass with a free slot: `launch: ok`, `set state ACME-12 "in progress"`, log
  `started ACME-12 worker launched, merge-conflict round`, launch with the merge-conflict
  line; `ACME-12` leaves `conflict rounds due`.
- After a `paused -` line, `SLOTS --for ACME-12` waits (`run is paused`) whatever the
  slots.
