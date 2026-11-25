# Stop levels

Steps 2 and 3 of SKILL.md. Names (`ID`, `MAIN`, `LOG`, `CTL`, `JC`) are those of SKILL.md.
`JC` calls the runtime's own `stop`, `stop --ticket`, `kill` and `cancel`, and takes the
runtime folder from `runtime.mjs status --json`, so it needs no lookup first; pass
`--runtime-dir <dir>` only to point it elsewhere.

## What `JC` prints

`JC stop-all`:

```json
{ "paused": true,
  "stopped": [ { "id": "build-acme-14", "pid": 4012, "state": "stopped", "tickets": ["ACME-14"],
                 "branch": "t/acme-14-filters", "worktree": "/src/app-wt/acme-14", "pr": null, ... } ],
  "not_stopped": [ { "id": "review-31", "pid": 4100, "state": "running", ... } ] }
```

`JC stop-ticket ID`: `kills` and `cancelled` (job ids), `batch` (jobs shared with other
tickets, left alone), and the ticket's own `worktrees`, `branches` and `prs`, plus
`shared_prs` (batch PRs, which stay open). Exit 1 or 2: show the message and stop.

- The runtime ends each job's process group with `SIGTERM`, then `SIGKILL` after 10
  seconds, and only when the recorded pid's command line is still the agent.
- `not_stopped` lists running jobs the stop did not signal: their process had already
  ended (the runner reads their report) or the pid now belongs to another program. A
  reused pid is never killed, because it is someone else's process.
- Stopped jobs keep their worktree and branch. `/ax:resume` turns each into a RESUMING
  job; `/ax:stop ID` or `/ax:clean` cancels them.

## The note (whole run)

One `--item` per stopped job: `<ticket> <branch> <commit> <what>`, where `<commit>` is the
branch's last commit (`git rev-parse --short <branch>` in `MAIN`, or `none`) and `<what>`
says `killed, resumable` and, when `git status --porcelain` in its worktree is not empty,
`uncommitted files kept in its worktree`. A job with several tickets gets one item per
ticket. Run each git command as its own command, never inside `$(...)`.

```text
2026-11-10T16:05Z stopped - stop; resumable
  ACME-14 t/acme-14-filters 5c0d2e7 killed, resumable, uncommitted files kept in its worktree
  ACME-13 t/acme-13-export 9d81c22 review killed, resumable
```

## One ticket

**Back to ready**, by the ticket's state (the transitions of the tickets contract; a move
to `approved` clears the claim):

| State | Writes |
|---|---|
| `in progress`, `blocked` | `set state ID approved` |
| `verifying`, `paused` | `set state ID "in progress"`, then `set state ID approved` |
| `approved` | nothing; its jobs were cancelled |
| `merged`, `dropped`, `proposed` | nothing to stop; say so (the kill and cancel still ran, harmlessly) |

**Its own work** (only what `JC` lists under `worktrees`, `branches`, `prs`, never
`shared_prs`):

```sh
git -C <MAIN> worktree remove --force <worktree>
git -C <MAIN> branch -D <branch>
gh pr close <number> --comment "stopped by the owner; will be rebuilt from scratch"
```

`branch -D` and the PR close ask for the owner's OK (the always-stop hook asks before
them, since a force-deleted branch may be unmerged and a closed PR is seen by others);
the owner typed `/ax:stop ID` for exactly this, so answer the prompt with that. The PR
line is the GitHub form; with another code host use its adapter's close row. Never
pass `--delete-branch` and never push: the remote branch stays as it is.

**A shared batch.** Killing a batch job stops every ticket in it, so `JC` leaves it alone
and lists it under `batch`. Ask the owner, after the kill of `ID`'s own jobs:

```text
header:   Batch
question: ID is part of batch <job> with <tickets>. Kill the batch job too?
options:  Leave it running (Recommended): the other tickets keep building; ID is dropped from the batch
          Kill the batch too: every ticket in it stops now
```

Only on "Kill the batch too", `JC stop-ticket ID --kill-batch`. Either way, edit the
batch PR's body to add a line under its tickets: `ID: dropped from this batch by the owner;
it will be rebuilt on its own.` The shared worktree, branch and PR stay.

**Not found:** `get ID` fails as not found: say `stop: no ticket ID in this project`.
