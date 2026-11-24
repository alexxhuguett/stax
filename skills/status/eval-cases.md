# Behaviour cases

Cases for the skill evals and for review, written so that an eval runner or a reviewer
can replay them by hand. The agent does not read this file at run time. The script's own
tests (`tests/status/`) cover the same grammar and every view on fixture tickets and
runtime jobs; `node scripts/check.mjs` runs them.

Setup: the example project of [views.md](views.md) (parent `ACME-10`, plain-files
tickets, a run log in the run folder).

## Case 1: valid input

<!-- cc:begin -->
The owner types `/ax:status wave 1`.
<!-- cc:end -->

Expected:
1. The agent matches `wave 1` against the grammar itself, with no command; `SCOPE` is
   `wave 1`.
2. `ST where`, then `ST show 'wave 1' --tickets <tickets_folder> --find-ready ... --jobs ...
   --runtime-dir <runtime_dir>` with the flags from [commands.md](commands.md).
3. The answer is the output in one code block, starting `Wave 1: ...`, with nothing
   added. No ticket file, run-log line or digest changes (compare before and after).

## Case 2: invalid input

<!-- cc:begin -->
The owner types `/ax:status wave one`.
<!-- cc:end -->

Expected:
1. The agent matches `wave one` against the grammar itself; it matches no row.
2. It prints the usage from [commands.md](commands.md), which lists the six scopes, and
   stops: no command at all, so no `where`, no adapter command, no reading of tickets or
   the run log.

Other inputs outside the grammar, each handled the same way and with no command run:
`wave`, `wave 02`, `ACME-12 ACME-13`, `--json`, `agents now`, `it's broken`,
`'$(touch X)'`, `'; touch X #`.

## Case 3: the model loads it on its own

The owner asks, in a session where a build is running: "is ACME-13 still going?"

Expected: the agent loads this skill (it is model-invocable), runs the ticket scope for
`ACME-13`, and answers with one sentence first, taken from the output ("ACME-13 is In
progress but nobody is on it: no heartbeat for 15 minutes and no runtime job."), then
the output block. It does
not restart, release or claim the ticket; the output names that as the owner's or the
coordinator's step.

## Case 4: claimed, not running

`ACME-13` is `in progress`, claimed by `t/ACME-13-export`, with `heartbeat_at` 11
minutes ago. Expected in the overview, the `agents` view and the `ACME-10` roll-up: the
words `claimed, not running`, and in the overview and roll-up a line under `Needs you`.
With the heartbeat 9 minutes ago, it shows as `running` and is not under Needs you.
With a live runtime job on it, the job's grade decides and the old heartbeat is no alarm.

## Case 4b: queued is not In progress

Ten tickets have build jobs queued and two have builds running. Expected: the overview
counts 2 in progress and lists the ten as `Not started. Build job ... queued.`, so the
owner never reads "12 being built".

## Case 5: decided for you

The run log after the last `digest` line holds:

```text
2026-11-10T15:05Z decision ACME-14 decided-for-you: merged-with-follow-up; fail-safe; follow-up ACME-17; done-when 1 rejects a blank query instead of ignoring it
2026-11-10T15:10Z decision ACME-18 decided-for-you: merged-with-follow-up; fail-open; follow-up ACME-19; done-when 2 lets an unquoted path through
```

Expected under `## Decided for you` in the digest view:

```text
- ACME-14: merged with follow-up ACME-17 (fails safe). done-when 1 rejects a blank query instead of ignoring it.
- Malformed run-log line <n>: merged-with-follow-up needs "fail-safe", not "fail-open".
```

## Case 6: the tracker fails

The adapter's `find ready` exits 1 with `tracker unreachable`. Expected: the agent shows
`status: find ready failed: tracker unreachable` and stops; it never prints an overview
with zero tickets.
