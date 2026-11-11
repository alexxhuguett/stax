# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. The agent does not read this file at run time. The script half of cases 1 and
2 is also covered by `scripts/plan.test.mjs` (`node --test skills/build/scripts/plan.test.mjs`).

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

- `PLAN args` exits 2 with one line: `build: <reason>. usage: /ax:build <parent ticket
  id>, ...`.
- The skill prints that line and stops: no `get`, no run-log line, no claim, no agent.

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
