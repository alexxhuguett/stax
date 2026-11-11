# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The argument grammar is also covered by
`scripts/runctl.test.mjs` (`node --test skills/pause/scripts/runctl.test.mjs`).

Setup: a repo `example-app` on `dev` with a remote; plain-files tickets: `ACME-10` a
parent `in progress`, `ACME-11` and `ACME-12` its children, each claimed by its
`t/<id>-<slug>` branch with a heartbeat under 10 minutes old and a worker agent of this
session; a run log whose last run-level line is `run-start ACME-10 ...`.

## Case 1: valid input

`/ax:pause`

- `CTL args pause` prints `args: ok`; `CTL state` prints `run: active`.
- The loop is ended before any message is sent.
- Each worker gets the checkpoint message; each reports a `WIP:` commit, pushed only
  after a passing check. A worker whose push fails reports "local only".
- Both tickets move to `paused`; `stale` at any later time lists neither.
- The run log gains one `paused - <why>; queue: <queue>` line stamped by the script,
  with one continuation line per ticket: branch, short SHA, what was in progress,
  pushed or local only.
- No worktree or branch is removed; nothing is merged.

## Case 2: invalid input

`/ax:pause now`, `/ax:pause ACME-11`

- `CTL args pause` exits 2 with `pause: it takes no arguments, got "...". usage:
  /ax:pause, with no arguments`.
- The skill prints that line and stops: no message to any agent, no ticket write, no
  run-log line, the loop untouched.

## Case 3: claimed, not running

`ACME-12`'s heartbeat is 25 minutes old and no agent of this session is on it.

- `CTL inflight` lists it as `claimed-not-running`; the report never calls it running.
- It is still moved to `paused`, and its note line says `claimed, not running`.
