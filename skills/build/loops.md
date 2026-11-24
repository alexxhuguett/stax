# The runner and the autopilot loop

Start step 7 and "Each pass" steps 1 and 2. `LOOPS` and `RTM` are those of SKILL.md.

## What runs where

| Loop | Started by | Does | State |
|---|---|---|---|
| runner | `LOOPS ensure` (`RTM runner`) | every 20 s: reaps ended jobs, requeues those that did not end normally with a RESUMING brief, appends `RUN/runtime/heartbeats.jsonl` for running jobs, checks capacity, accounts and the schedule, launches the highest-priority job that fits | `RUN/runtime/runner.pid`, log `RUN/loops/runner.log` |
| autopilot | `LOOPS ensure` (`RTM autopilot --loop`, a pass a minute) | for each open, non-draft PR of the build: green CI and no review: queue a review with `ax:backend-verifier`, or `ax:frontend-verifier` for files under `runtime.frontend_paths` (both, backend first, when a PR touches both); review says fix first: queue a fix round (at most two); reviewed, green, integration CI green and no overlap: merge (one per pass) and append the PR's tickets to `RUN/runtime/to-close.txt`; behind with overlap, a conflict or a risky path: queue a catch-up; a red PR, red integration CI, a ticket in `blocked.txt`: an alert. While the runtime is paused it only alerts | `RUN/runtime/autopilot.pid`, log `RUN/loops/autopilot.log` |
| you | the pass loop (SKILL.md, Start step 8) | judgment: planning, exceptions, closing tickets, owner messages | the run log, the tickets, `RTM event` |

Both loops are the runtime's own and run detached from your session, so they keep going
when it ends; any session that reads this run folder can take over. Never run a second
runner or autopilot by hand (`RTM runner`, `RTM autopilot --loop`, or `RTM autopilot` in a
loop of your own): two of either launch or merge the same thing twice. `LOOPS ensure`
checks the pid **and** its command line, because pids are reused, and each loop refuses to
start while its pid file names a live one.

## Before the first `LOOPS ensure`

1. `RTM autopilot --dry-run` once. Exit 2 naming the build identity: the autopilot only
   handles PRs opened by the build's code-host login, so ask the owner for
   `identity.github` in the project settings and start no loop until it is set; without
   it no PR would ever be reviewed or merged.
2. Read its output: it lists what the first pass would do. A merge you did not expect (an
   old PR of the same login) is a question for the owner before the loop starts.

## The autopilot is the routine; you do not repeat it

- Never queue a review, a fix round or a catch-up for a PR yourself while the autopilot
  runs: it would queue the same job and two jobs would write one branch. The exception is
  a red PR ([exceptions.md](exceptions.md)): the autopilot only alerts on red CI.
- Never merge a PR the autopilot would merge, not even a fix-forward PR: you write its
  number into `RUN/runtime/fix-forward` and the autopilot merges it while integration CI is
  red ([exceptions.md](exceptions.md)).
- **Blocked tickets:** while a ticket is `blocked`, its id is a line of
  `RUN/runtime/blocked.txt`, so the autopilot alerts once and leaves its PR alone instead of
  reviewing or merging work the owner must decide on. Remove the line when it is unblocked.
- A draft PR is never touched: a batch stays a draft until its worker marks it ready.

## Pause and stop

- A pause (`paused -` in the run log): `RTM pause`. Running jobs finish their current work;
  nothing new launches, and the autopilot only alerts (no reviews, fix rounds, catch-ups or
  merges) until `RTM unpause`.
- Resume (`resumed` or a new `run-start`): `RTM unpause`, then `LOOPS ensure`.
- Run end: `LOOPS stop-autopilot` once no job of the run is queued or running. Leave the
  runner: other commands (`/ax:explore`, `/ax:shape`, `/ax:ship`) queue through it too. <!-- cc -->
