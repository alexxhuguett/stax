# Behaviour cases

For the skill evals and for a reviewer replaying them by hand; the agent does not read
this file at run time. The argument grammar is also covered by
`skills/pause/scripts/runctl.test.mjs`.

Setup: the end state of the pause cases: `ACME-11` and `ACME-12` `paused`; the run
log's last run-level line is `paused - owner leaving; queue: none` with one item each;
`ACME-11`'s WIP commit is pushed, `ACME-12`'s exists only on the local branch. This is a
new session: no agent ids from the pause are known.

## Case 1: valid input

`/ax:resume`

- `CTL args resume` prints `args: ok`; `CTL state` prints `run: paused` and the note.
- `ACME-12`: the check passes in its worktree, then a plain push of
  `t/ACME-12-search-box` (fast-forward); no commit, amend, rebase or force-push.
- For each ticket: `set state "in progress"` right before its worker launches; the old
  worktree is detached only when `git status --porcelain` is empty, and is not removed.
- The run log gains `resumed <id> continues from <sha>` per ticket, `started <id> worker
  launched` for each new worker, then `resumed - ...`; `CTL state` now prints
  `run: active`, and `CTL inflight` lists both tickets as `running`.
- The coordinator loop restarts.

## Case 2: invalid input

`/ax:resume ACME-11`

- `CTL args resume` exits 2 with `resume: it takes no arguments, got "ACME-11". usage:
  /ax:resume, with no arguments`.
- Nothing is pushed, no ticket changes, no run-log line, no agent is launched.

## Case 3: nothing paused

The last run-level line is `resumed - ...` (the run is active).

- The skill says the run is not paused and changes nothing, so no ticket gets a second
  worker.
