# Clean: output and transitions

Steps 3 to 6 of SKILL.md. Names are those of SKILL.md.

## What `JC clean` prints

```json
{ "cancelled": ["build-acme-14", "build-acme-15"],
  "tickets": ["ACME-14", "ACME-15"],
  "worktrees": [
    { "path": "/src/app-wt/acme-14", "branch": "t/acme-14-filters", "tickets": ["ACME-14"], "exists": true, "dirty": true },
    { "path": "/src/app-wt/acme-15", "branch": "t/acme-15-totals", "tickets": ["ACME-15"], "exists": true, "dirty": false } ] }
```

- `cancelled`: every job that was queued, parked or stopped, now `cancelled` (the
  runtime's `clean`); the runtime never launches them.
- `tickets`: every ticket named by a job of the run that did not finish with a result.
- `worktrees`: the worktrees those jobs used. `dirty` is `true` when `git status
  --porcelain` there is not empty, `null` when it could not be read (treat as dirty), and
  absent work (`exists: false`) needs nothing.
- Exit 1 (refused): launches are allowed, or a job still runs. `/ax:pause` waits for jobs
  to end; `/ax:stop` ends them at once. Exit 2: bad usage; show it and stop.

`JC` takes the runtime folder from `runtime.mjs status --json`, as `/ax:status` does.

## Back to ready

The transitions of the tickets contract, actor `coordinator`; a move to `approved` clears
the claim:

| State | Writes |
|---|---|
| `in progress` | `set state ID approved` |
| `verifying`, `paused` | `set state ID "in progress"`, then `set state ID approved` |
| `approved`, `proposed` | nothing |
| `blocked` | nothing: it waits for the owner's answer |
| `merged`, `taste pending`, `dropped` | nothing |

If a write fails (lock busy, transition refused), report that ticket with the message and
go on; never edit a ticket file by hand.

## The question about worktrees

The list, printed first:

```text
These worktrees belong to the cleaned run:
- /src/app-wt/acme-14  t/acme-14-filters  ACME-14  uncommitted files
- /src/app-wt/acme-15  t/acme-15-totals   ACME-15  clean
```

Then the question:

```text
header:   Worktrees
question: Remove which worktrees? Uncommitted files in a removed worktree are lost. (Some: type their paths)
options:  Remove clean ones (Recommended): acme-15; acme-14 keeps its uncommitted files
          Remove all: acme-14's uncommitted files are lost
          Keep all: nothing is removed
```

When every worktree is clean, the options are `Remove all (Recommended)` and `Keep all`.
Only an option that removes, or typed paths naming listed worktrees, removes anything;
any other typed answer removes none, so a vague reply never deletes work.
