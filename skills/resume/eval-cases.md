# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The argument grammar is covered by `tests/pause/runctl.test.mjs`,
the runtime side by `tests/stop/jobctl.test.mjs`.

Setup: a run for parent `ACME-10` stopped with `/ax:stop`: `build-acme-14` and
`review-31` were killed and are `stopped`; launches are paused; `ACME-13` is `paused` with no job (from an earlier pause).

## Case 1: the whole run

`/ax:resume`

- `CTL args resume` prints `args: whole run`; `JC handover --by ...` logs a `handover`
  event before anything changes.
- `JC resume` turns both into RESUMING jobs (`build-acme-14-r1`, `review-31-r1`) and
  allows launches; the runner launches them in priority order; each continues in its
  worktree.
- `ACME-13` goes back to `in progress` with a build job queued from its branch.
- The run log gains `resumed - resuming; queue: ...`; the loop restarts.

## Case 2: one ticket

`/ax:resume ACME-14`

- `CTL args resume` prints `args: one ticket ACME-14`.
- Only `build-acme-14-r1` is queued and launches; `review-31` stays `stopped` and the
  run stays paused.

## Case 3: a takeover

Another session coordinated the run and crashed; nothing is paused. A new session runs
`/ax:resume`.

- `CTL state` prints `run: active`; `JC handover` logs the takeover; `JC resume` allows
  launches (they already were) and runs one pass; the loop starts in this session.

## Case 4: invalid input

`/ax:resume later`, `/ax:resume acme-14`, `/ax:resume ACME-1 ACME-2`

- Step 1 matches none of them, prints the usage line and runs no command.
