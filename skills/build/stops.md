# Stops, budgets, notifications and the digest

Step 4 of "Each pass", the notifications every step sends, and the end of the run.
Every run-log line here takes its timestamp from the clock
(`date -u +%Y-%m-%dT%H:%MZ`), never typed.

## Stop conditions (W6)

The run stops starting new work (new workers, fix rounds, extra rounds) when any of
these holds; running work finishes. Check them in this order every pass:

| Condition | How you know | Run-log line |
|---|---|---|
| The owner said `stop` | the owner's message, or a `stopped -` line | written by the stop command; end now, no merges |
| Dev broken and its fix failed | a `dev-broken` line with no later `dev-fixed`, and the fix ticket `blocked` or `dropped` | `dev-broken` (written by `merge-ticket`) |
| Daily budget reached | `BUDGET report`: the day's status is `over` (or `unknown` on a USD cap) | `budget-hit - per_day_usd <spent> of <cap>` |
| Workday end | now, in the project's `timezone`, is past `workday_end` | none until the run ends |
| Every child is done | `PLAN slots` lists no `open_children` | none until the run ends |

**The run ends** when a condition holds and no agent of yours is still running, or at
once on `stop`: log `run-end PARENT <why>`, write the digest (below), notify "run
finished", and end the loop. Ending with agents still running would leave their results
unread and their tickets in `verifying` with nobody to merge them.

## Budgets (W6, W12)

- **Per ticket:** `BUDGET report --config SETTINGS --ticket ID` exits 1 (`over`, or
  `unknown` on a USD cap): tell that ticket's worker to stop at a checkpoint (commit its
  work in progress, push after a passing `CHECK`), then `set state ID blocked` with
  reason `budget: <spent> of <cap>`, log `budget-hit ID <budget> <spent> of <cap>` and
  notify. A ticket over its cap left running spends money nobody approved.
- **Per day:** start nothing new; running workers finish their current step; log and
  notify once per day.
- A budget report that fails (exit 2, a malformed `budget.jsonl` line) stops new work
  too and is reported with its message, since an unreadable budget is not "under".
<!-- cc:begin -->
- Tell a running background agent something with `SendMessage` to its id; it stops at
  its next checkpoint. Never use `TaskStop` on a worker before it has committed, which
  loses its work.
<!-- cc:end -->

## Notifications

Notify the owner, one short message, outcome first, then what you need, for:
a ticket blocked; dev broken; a budget reached; the run finished; taste items ready to
try (after a `taste pending` merge); a ticket claimed, not running. Send each event
once, not every pass, so the owner reads every notification that arrives.
<!-- cc:begin -->
Use the `PushNotification` tool; where it is not available, say it in the session
instead and add it to the digest.
<!-- cc:end -->

## The owner pauses mid-run

When the owner asks for a pause: start nothing new; tell every running worker to reach
a safe checkpoint (finish or undo the current edit, commit work in progress on its own
branch, push only after `CHECK` passes); when each has reported, `set state ID paused`
(actor `coordinator`); log `paused - <why>` followed by one continuation line per
ticket, `  <ticket> <branch> <last commit> <what was in progress>`; end the loop. A
worker stopped without a checkpoint loses work, and a ticket left `in progress` goes
stale while nobody works on it.

After a `paused -` or `stopped -` line, a pass that still fires (a wake-up scheduled
earlier) starts, claims and merges nothing: SKILL.md step 1's guard reads the run state
before anything else. A ticket left `paused` (by a pause, or by a full stop) is never
moved by this skill: `SLOTS` lists it on its `paused:` line and `SLOTS --for` answers
`launch: wait`; it continues only through `/ax:resume`, which the owner runs.

## The digest (end of run)

Written once per run end, by you alone, through `write note` at
`<docs.digests>/<YYYY-MM-DD>.md` (date in the project's `timezone`; a second one that
day gets `-2`, then `-3`). Then log `digest - <path>`: that line marks where this
digest ended.

**Scope: only run-log lines after the last `digest` line** (the whole log when there is
none). Find its line number first, `grep -n ' digest - ' RUN/run-log.md | tail -n 1`,
and read only the lines after it for every section below, except where a section says
"whole run log". Reading further back lists the same decisions and merges again in every
digest while the log keeps them (30 days).

A title line `# Digest <date> (<PARENT>, <start>–<end>)`, then these six headings in
this order; an empty section says `Nothing.`; one line per item, two at most:

1. `## Needs you`: each `blocked`, `needs-decision`, `budget-hit` and `dev-broken` line
   in scope (with the ticket's `blocked_reason` and your recommended answer); each claimed, not
   running ticket; every ticket with a `proposed` line in the whole run log and no later
   `approved` or `dropped` line that `get` still shows `proposed` (a parent counts as a
   plan waiting for approval, with its child count; mark ones older than the last
   digest `(waiting since <date>)`).
2. `## Decided for you`: each `decision` line whose detail starts with `decided for
   you` in any spelling (`decided-for-you`, `Decided for you`, ...), in scope, in
   run-log order.
   An exact line of the shape in [failures.md](failures.md) becomes
   `- <ticket>: extra round granted. <note>`,
   `- <ticket>: merged with follow-up <F> (fails safe). <note>`, or
   `- <ticket>: blocked (fails open), see Needs you. <note>` (adding ` Follow-up <F>.`
   when it names one). Any other such line is listed after them as
   `- Malformed run-log line <n>: <first rule it breaks>.` (`<n>` counted from the top
   of `run-log.md`), never guessed at.
3. `## Taste to try`: each `merged` line in scope marked taste pending: what, how to launch it,
   screenshot paths, from the verdict's `## For the owner`.
4. `## Merged`: one line per `merged` line in scope: id, title, `evidence/<id>/<sha>/`.
5. `## Proposed`: each `proposed` line in scope, with its source.
6. `## Numbers`, from the lines in scope: done (merged, taste pending shown apart); verifier failure rate
   (`failed` / (`verified` + `failed`), with the counts); tokens and cost from
   `BUDGET report` against the daily cap; the slowest step (the longest gap between one
   ticket's `started`, `verified`/`failed` and `merged` lines).

Keep it readable in 5 minutes (about 60 lines); past that, cut the longest section to
its first items plus `... <k> more: /ax:status <PARENT>`. Links are relative to the run <!-- cc -->
folder; no secrets or personal data. The digest is how the owner learns what happened
without reading the run log, so nothing that needs them may be left out.
