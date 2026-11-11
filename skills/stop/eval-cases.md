# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The argument grammar is also covered by
`skills/pause/scripts/runctl.test.mjs`.

Setup: an active run for parent `ACME-10`; `ACME-11` and `ACME-12` `in progress`, each
claimed by its branch with a fresh heartbeat and a worker agent of this session.

## Case 1: valid input, one ticket

`/ax:stop ACME-12`

- `CTL args stop` prints `args: ok ACME-12`.
- `ACME-12`'s worker gets the stop message and reports a `WIP:` commit, pushed only
  after a passing check.
- The owner is asked "back to ready or dropped?"; on "ready", `ACME-12` moves to
  `approved` with its claim cleared and `find ready` lists it again.
- The run log gains `stopped ACME-12 stop ACME-12, back to ready` and one item line.
- `ACME-11` and the loop are untouched; `t/ACME-12-search-box` and its worktree remain.

## Case 2: valid input, the whole run

`/ax:stop`

- `CTL args stop` prints `args: ok all`.
- The loop ends; both agents are stopped at once, without waiting for a checkpoint.
- No ticket changes state; nothing is merged, committed, pushed or deleted.
- The run log gains `stopped - stop; queue: ...` with one item per in-flight ticket
  (uncommitted changes in a worktree are said so), then `run-end ACME-10 owner stop`.

## Case 3: invalid input

`/ax:stop ACME-11 ACME-12`, `/ax:stop "ACME-11"`, `/ax:stop ACME-11;ls`

- `CTL args stop` exits 2 with `stop: <reason>. usage: /ax:stop [<ticket id>], ...`.
- Nothing stops, nothing is written.
