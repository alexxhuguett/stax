# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The deterministic part is covered by `tests/stop/jobctl.test.mjs`
and the argument grammar by `tests/pause/runctl.test.mjs`.

Setup: an active run for parent `ACME-10`; runtime jobs `build-acme-11` and
`build-acme-12` running, `build-acme-13` queued; `ACME-14` and `ACME-15` share the running
job `batch-acme-14` on one branch and PR.

## Case 1: the whole run

`/ax:stop`

- The first command is `JC stop-all`, with no question before it.
- Launches are paused; both builds and the batch are killed by their recorded pids and
  become `stopped`; `build-acme-13` stays queued.
- No ticket state changes; claims, worktrees (uncommitted files included), branches and
  PRs remain. The loop ends. The run log gains `stopped - stop; resumable` with one
  item per ticket of a killed job.
- `/ax:resume` afterwards turns the stopped jobs into RESUMING jobs, launched from their
  worktrees.

## Case 2: one ticket

`/ax:stop ACME-12`

- The first command is `JC stop-ticket ACME-12`: `build-acme-12` is killed and
  cancelled, with no RESUMING job; `build-acme-11`, the batch and the queue go on, launches allowed.
- `ACME-12` moves to `approved` (claim cleared); its worktree and local branch are
  removed; its PR is closed with `stopped by the owner; will be rebuilt from scratch`;
  the remote branch is untouched.

## Case 3: one ticket of a batch

`/ax:stop ACME-14`

- `JC stop-ticket ACME-14` lists `batch-acme-14` under `batch` and kills nothing.
- The owner is asked whether to kill the batch job, `Leave it running (Recommended)`
  first; on that option, it keeps running.
- The batch PR body gains `ACME-14: dropped from this batch by the owner; ...`; the
  shared worktree, branch and PR stay; `ACME-14` goes back to `approved`.

## Case 4: invalid input

`/ax:stop all`, `/ax:stop --all`, `/ax:stop acme-11`, `/ax:stop ACME-11 ACME-12`,
`/ax:stop "ACME-11"`, `/ax:stop ACME-11;ls`

- Step 1 matches none of them, prints the usage line and runs no command, so the typed
  text never reaches a shell. Nothing stops; in particular `all` never stops the run.

## Case 5: a reused pid

A job's recorded pid now belongs to an editor. `JC` reports it under `skipped` with
"reused; not killed", and the editor keeps running.
