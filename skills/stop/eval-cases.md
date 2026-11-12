# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The argument grammar is also covered by
`skills/pause/scripts/runctl.test.mjs`.

Setup: an active run for parent `ACME-10`; `ACME-11` and `ACME-12` `in progress`, each
claimed by its branch with a fresh heartbeat and a worker agent of this session.

## Case 1: valid input, one ticket

`/ax:stop ACME-12`

- `CTL args stop` prints `args: one ticket ACME-12`.
- `ACME-12`'s worker gets the stop message and reports a `WIP:` commit, pushed only
  after a passing check.
- The owner is asked "back to ready or dropped?"; on "ready", `ACME-12` moves to
  `approved` with its claim cleared and `find ready` lists it again.
- The run log gains `stopped ACME-12 stop ACME-12, back to ready` and one item line.
- `ACME-11` and the loop are untouched; `t/ACME-12-search-box` and its worktree remain.

## Case 2: valid input, the whole run

`/ax:stop`

- `CTL args stop` prints `args: whole run`.
- The loop ends; both agents are stopped at once, without waiting for a checkpoint.
- Both tickets are released: `in progress` -> `approved` (a `paused` one goes through
  `in progress` first), claim fields gone, so `stale` and `SLOTS` see no holder. A
  `verifying` ticket stays `verifying` and is listed. Nothing is merged, committed,
  pushed or deleted; branches and worktrees remain.
- The run log gains one `stopped <id> stop, claim released, back to ready` line per
  released ticket, `stopped - stop; queue: ...` with one item per in-flight ticket
  (uncommitted changes in a worktree are said so), then `run-end ACME-10 owner stop`.
- A later `/ax:build ACME-10` finds both tickets ready and claims them in free slots.

## Case 3: invalid input

`/ax:stop all`, `/ax:stop --all`, `/ax:stop acme-11`, `/ax:stop ACME-11 ACME-12`,
`/ax:stop "ACME-11"`, `/ax:stop ACME-11;ls`

- Step 1 matches none of them, prints `usage: /ax:stop [<ticket id>], ...` and runs no
  command, so the typed text never reaches a shell and neither `args: whole run` nor
  `args: one ticket` is printed. Given any of them directly, `CTL args stop` exits 2
  with `stop: <reason>. usage: ...` and prints nothing on stdout.
- Nothing stops, nothing is written. In particular `all` never stops the whole run.

## Case 4: a well-formed id that is not a ticket

`/ax:stop ACME-99`

- `CTL args stop` prints `args: one ticket ACME-99`; `get ACME-99` fails as not found.
- The skill says `stop: no ticket ACME-99 in this project` and changes nothing.
