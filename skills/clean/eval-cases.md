# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The runtime side is covered by `tests/stop/jobctl.test.mjs` and
the argument grammar by `tests/pause/runctl.test.mjs`.

Setup: a run for parent `ACME-10` stopped with `/ax:stop`; the stopped jobs of `ACME-14`
(worktree with uncommitted files) and `ACME-15` (clean worktree) wait; launches are
paused.

## Case 1: valid input

`/ax:clean`

- `CTL state` prints `run: stopped`; `JC clean` cancels both jobs and lists both
  worktrees, `ACME-14`'s as dirty.
- Both tickets move to `approved`, claims cleared.
- The owner is asked about the worktrees before anything is removed, with
  `Remove clean ones (Recommended)` first; on that option, only `acme-15` goes; `acme-14` and every branch and PR stay.
- Launches are allowed again; the run log ends with `run-end ACME-10 owner clean`.

## Case 2: invalid input

`/ax:clean now`, `/ax:clean ACME-14`

- Step 1 prints `usage: /ax:clean, with no arguments` and runs no command.

## Case 3: a running run

The run is `active` and jobs run.

- Step 2 says `/ax:clean` is for a paused or stopped run and stops; `JC clean` would
  refuse too. Nothing is cancelled.
