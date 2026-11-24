# Stop levels

Steps 2 and 3 of SKILL.md. Names (`ID`, `MAIN`, `LOG`, `CTL`, `JC`) are those of SKILL.md.
`JC` finds the runtime folder and settings file as `/ax:status` does, so it needs no
lookup first; pass `--runtime-dir <dir>` only to point it elsewhere.

## What `JC` prints

`JC stop-all`:

```json
{ "paused": true,
  "kills": [ { "id": "build-acme-14", "pid": 4012, "killed": "SIGTERM", "tickets": ["ACME-14"],
               "branch": "t/acme-14-filters", "worktree": "/src/app-wt/acme-14", "pr": null },
             { "id": "review-31", "pid": 4100, "skipped": "the pid now belongs to another program (reused); not killed", ... } ],
  "resuming": [ { "id": "build-acme-14-r1", "state": "queued", ... } ] }
```

`JC stop-ticket ID`: `kills`, `cancelled` (job ids), `batch` (jobs shared with other
tickets, left alone), and the ticket's own `worktrees`, `branches` and `prs`, plus
`shared_prs` (batch PRs, which stay open). Exit 1 or 2: show the message and stop.

- `killed` is the signal that ended it: `SIGTERM`, or `SIGKILL` after 10 seconds.
- `skipped` names why a job was not killed: no pid file (the runner reaps it), the
  process was already gone, or the pid now belongs to another program. A reused pid is
  never killed, because it is someone else's process.
- Killed jobs end without a result, so the runtime queues a RESUMING job for each (the
  `-r<n>` ids). While launches are paused they wait; `/ax:resume` lets them run, and
  `/ax:stop ID` or `/ax:clean` cancels them.

## The note (whole run)

One `--item` per killed job: `<ticket> <branch> <commit> <what>`, where `<commit>` is the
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
and lists it under `batch`. Ask the owner: "ID is part of batch <job> with <tickets>; kill
the batch job too?" Only on a yes, `JC stop-ticket ID --kill-batch`. Either way, edit the
batch PR's body to add a line under its tickets: `ID: dropped from this batch by the owner;
it will be rebuilt on its own.` The shared worktree, branch and PR stay.

**Not found:** `get ID` fails as not found: say `stop: no ticket ID in this project`.
