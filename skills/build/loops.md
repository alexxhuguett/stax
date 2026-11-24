# The runner and the autopilot loop

Start step 7 and "Each pass" steps 1 and 2. `LOOPS` and `RTM` are those of SKILL.md.

## What runs where

| Loop | Started by | Does | State |
|---|---|---|---|
| runner | `LOOPS ensure` (`RTM runner`) | every 20 s: reaps ended jobs, requeues those that did not end normally with a RESUMING brief, checks capacity, accounts and the schedule, launches the highest-priority job that fits | `RUN/runtime/runner.pid` |
| autopilot | `LOOPS ensure` (`RTM autopilot` once a minute) | for each open, non-draft PR of the build: green CI and no review: queue a review; review says fix first: queue one fix round; reviewed, green, integration CI green and no overlap: merge (one per pass) and append the PR's tickets to `RUN/runtime/to-close.txt`; behind with overlap, a conflict or a risky path: queue a catch-up; a red PR or red integration CI: an alert | `RUN/loops/autopilot.pid`, log `RUN/loops/autopilot.log` |
| you | `/loop` | judgment: planning, exceptions, closing tickets, owner messages | the run log and the tickets |

Both loops run detached from your session, so they keep going when it ends; any session
that reads this run folder can take over. Never run a second runner or autopilot by hand
(`RTM runner`, `RTM autopilot` in a loop of your own): two of either launch or merge the
same thing twice. `LOOPS ensure` checks the pid **and** its command line, because pids are
reused.

## Before the first `LOOPS ensure`

1. `RTM autopilot --dry-run` once. Exit 2 naming the build identity: the autopilot only
   handles PRs opened by the build's code-host login, so ask the owner for
   `identity.github` in the project settings and start no loop until it is set; without
   it no PR would ever be reviewed or merged.
2. Read its output: it lists what the first pass would do. A merge you did not expect (an
   old PR of the same login) is a question for the owner before the loop starts.

## The autopilot is the routine; you do not repeat it

- Never queue a review, a fix round or a catch-up for a PR yourself while the autopilot
  runs: it would queue the same job and two jobs would write one branch. The exceptions
  are a red PR after its fix round and the red integration branch ([exceptions.md](exceptions.md)).
- Never merge a PR the autopilot would merge. You merge by hand only a fix-forward PR while
  the integration branch is red, since the autopilot holds every merge then (the
  `merge-ticket` skill).
- A draft PR is never touched: a batch stays a draft until its worker marks it ready.

## Pause and stop

- A pause (`paused -` in the run log): `LOOPS stop-autopilot`, then `RTM pause`. Running
  jobs finish their current work; nothing new launches or merges.
- Resume (`resumed` or a new `run-start`): `RTM unpause`, then `LOOPS ensure`.
- Run end: `LOOPS stop-autopilot` once no job of the run is queued or running. Leave the
  runner: other commands (`/ax:explore`, `/ax:shape`, `/ax:ship`) queue through it too.
