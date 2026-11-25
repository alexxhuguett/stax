# Stops, budgets, guard mode, idle and the digest

"Each pass" steps 6, 7 and 9, the owner messages every step sends, and the end of the run.
Names are those of SKILL.md. Run-log timestamps come from the clock, never typed.

## Stop conditions

The run stops queueing new builds when any of these holds; queued and running jobs
finish, and the autopilot's reviews, fix rounds and merges go on (they finish open PRs)
unless the owner said `stop`. Check them in this order every pass:

| Condition | How you know | Run-log line |
|---|---|---|
| The owner said `stop` | the owner's message, or a `stopped -` line | written by the stop command; end now |
| Integration branch red, not fixed | a `dev-broken` line with no later `dev-fixed` | `dev-broken` ([exceptions.md](exceptions.md)) |
| Daily budget reached | `BUDGET report`: the day's status is `over` (or `unknown` on a USD cap) | `budget-hit - per_day_usd <spent> of <cap>` |
| Workday end, when the project sets one | `workday_end` is set and now, in `timezone`, is past it | none until the run ends |
| Every child is done | `SLOTS` lists no `open_children` | none until the run ends |

With no `workday_end`, the run goes on outside working hours: that is guard mode (below).

**The run ends** when a condition holds and no job of the run is queued or running (or at
once on `stop`): log `run-end PARENT <why>`, `LOOPS stop-autopilot`, write the digest,
notify "run finished" and end the loop. Ending earlier leaves open PRs with nobody to
close their tickets.

## Budgets

- **Per ticket:** `BUDGET report --config SETTINGS --ticket ID` exits 1 (`over`, or
  `unknown` on a USD cap): queue nothing more for it, and when its job ends, `set state ID
  blocked` (reason `budget: <spent> of <cap>`), log `budget-hit ID <budget> <spent> of
  <cap>` and notify. A job still running over its cap: ask the owner whether to stop it (options
  `Stop it now` and `Let it finish`, your recommendation first; [exceptions.md](exceptions.md), "Owner questions");
  only on their word, `RTM kill <job id>`.
- **Per day:** queue no new build; log and notify once per day.
- A budget report that fails (exit 2) stops new builds too, with its message: an
  unreadable budget is not "under".

## Guard mode and quiet hours (decision 2026-11-24, "Runs outside work hours")

- The machinery (runner, autopilot, your passes) works at any hour in both modes.
- `LOOPS inbox` ends with `owner messages: send` or `owner messages: hold (quiet hours
  <window>)`, from `runtime.guard`. On `hold`, send the owner nothing: every event is
  already a run-log line, and the first pass after the window writes a digest (below),
  so the owner reads it all at once in the morning.
- Scheduled checks that only report to the owner wait for the window to end.

## Notifications

One short message, outcome first, then what you need, for: a ticket blocked; the
integration branch red, and green again; a budget reached; an account needing a login; a
stalled job; taste items ready; the run finished; the machine idle and waiting on input.
Send each event once, not every pass, so every message is read.
<!-- cc:begin -->
Use the `PushNotification` tool; where it is not available, say it in the session
instead and add it to the digest.
<!-- cc:end -->

## Idle: input is the limit (decision 2026-11-24, "When the machine idles")

Idle means nothing queued or running (`RTM status` says `(idle)`) and no open PR of the
build waiting on CI or review.
1. **Say so, and ask for what unblocks work** ([exceptions.md](exceptions.md), "Owner
   questions"): list the blocked tickets with their questions, proposed tickets waiting for approval, taste pending tickets to review,
   decisions waiting, and the cap if it is reached. A machine idling with work waiting on
   the owner is the run's real limit.
2. **Slow down:** passes every `idle_interval_min` (default 60), not every 20 minutes, so
   an idle run does not republish the same state for hours.
3. **Clean up:** `RTM cleanup` lists merged worktrees, old outputs and oversized caches;
   `RTM cleanup --apply` removes them (it removes nothing while a job runs).
4. **Optional work** only of kinds the owner approved in advance, recorded as a `granted -
   idle work: <kinds>` line (for example an audit or a report-only sweep), queued like any
   job; nothing else, since idle time is not a licence for new scope.
5. With `runtime.full_local_check: idle`, a full local check of `INT` may run now in a
   test slot; CI stays the gate either way.

## The owner pauses mid-run

The pause command writes `paused -`. Your next pass sees it (SKILL.md "Each pass" step 1):
`RTM pause`, so nothing launches and the autopilot only alerts (no merges); running jobs
reach their own end and push. A ticket left `paused` is never moved by this skill; it continues
only through `/ax:resume`. After `resumed`, "Each pass" step 2 unpauses the runtime. <!-- cc -->

## The digest

Written by you alone through `write note` at `<docs.digests>/<YYYY-MM-DD>.md` (date in the
project's `timezone`; a second one that day gets `-2`, then `-3`), then log `digest -
<path>`. Written at the run's end, and at the first pass after a quiet window in which
messages were held.

**Scope: only run-log lines after the last `digest` line** (the whole log when there is
none): `grep -n ' digest - ' RUN/run-log.md | tail -n 1` gives its line number. Reading
further back lists the same events in every digest.

A title line `# Digest <date> (<PARENT>, <start>–<end>)`, then these six headings in this
order; an empty section says `Nothing.`; one line per item, two at most:

1. `## Needs you`: each `blocked`, `needs-decision`, `budget-hit` and open `dev-broken`
   line in scope, with your recommended answer; accounts needing a login; stalled jobs;
   proposed tickets waiting for approval; the cap if reached.
2. `## Decided for you`: each `revert`, `fix-forward`, `written-off` and `handover` line,
   each ticket split or confirmed finding you approved, and each `decision` line whose
   detail starts with `decided-for-you`, in run-log order (`/ax:status digest` renders
   them, malformed lines included).
3. `## Taste to try`: each `merged ... taste pending` line in scope, with the review page.
4. `## Merged`: one line per `merged` line in scope: id, title, PR.
5. `## Proposed`: each `proposed` line in scope, with its source.
6. `## Numbers`: done (merged, taste pending apart); PRs reviewed and how many needed a
   fix round; reverts and fix-forwards; cost from `BUDGET report` against the daily cap;
   children against the cap and what was added.

Keep it readable in 5 minutes (about 60 lines); past that, cut the longest section to its
first items plus `... <k> more: /ax:status <PARENT>`. No secrets or personal data. <!-- cc -->
