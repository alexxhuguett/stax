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
- `resumed - resuming; queue: none` is logged before any merge or launch.
- For each ticket, one at a time: a fresh `SLOTS --json`, `CTL fit <id>` -> `fit: ok`,
  `set state "in progress"`, `SLOTS --for <id>` -> `launch: ok`, then the launch; the
  old worktree is detached only when `git status --porcelain` is empty, never removed.
- The run log gains `resumed <id> continues from <sha>` per ticket and `started <id>
  worker launched` for each new worker; `CTL state` prints `run: active`, and
  `CTL inflight` lists both tickets as `running`.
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

## Case 4: no slot for every paused ticket

As case 1, but `parallel_limit` was lowered to 1 while paused.

- `ACME-11` continues (`fit: ok`, `launch: ok`). For `ACME-12`, `CTL fit` prints
  `fit: wait ACME-12: no free slot: 1 of 1 held by ACME-11`: it stays `paused`, no
  agent is launched for it, and the run log gains one `needs-decision - paused, no
  slot: ACME-12 - recommended: /ax:resume when a slot is free` line.
- A later `/ax:resume` in the now active run continues `ACME-12` once a slot is free.

## Case 5: a queued merge

The pause note's queue is `merge ACME-13`, whose head has a pass verdict.

- `resumed - ...` is written first, so `merge-ticket`'s active-run check accepts the
  merge; then `merge-ticket ACME-13` runs, before any ticket is continued.
