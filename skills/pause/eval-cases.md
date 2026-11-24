# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The argument grammar and the note are covered by
`tests/pause/runctl.test.mjs`, the runtime side by `tests/stop/jobctl.test.mjs`.

Setup: a repo `example-app` on `dev` with a remote; plain-files tickets: `ACME-10` a
parent `in progress`; runtime jobs `build-acme-11` running and `build-acme-12` queued;
`ACME-13` claimed with a heartbeat 25 minutes old and no job; a run log whose last
run-level line is `run-start ACME-10 ...`.

## Case 1: valid input

`/ax:pause`

- Step 1 runs no command; `CTL state` prints `run: active`.
- `JC pause` writes the runtime's pause file; the loop is ended; nothing is killed or
  messaged; `build-acme-11` runs on to its end; `build-acme-12` stays queued.
- `ACME-13` moves to `paused`; `ACME-11` stays `in progress`.
- The run log gains one `paused - <why>; queue: build-acme-12` line stamped by the
  script, with one continuation line per ticket.
- No worktree or branch is removed; nothing is merged.

## Case 2: invalid input

`/ax:pause now`, `/ax:pause ACME-11`

- Step 1 runs no command: the typed text is never put in a shell command.
- The skill prints `usage: /ax:pause, with no arguments` and stops: no runtime change,
  no ticket write, no run-log line, the loop untouched.

## Case 3: the owner cannot wait

After `/ax:pause`, the owner says the laptop closes in a minute.

- The skill says which jobs still run and that `/ax:stop` kills them at once, resumably;
  it does not kill them itself.
