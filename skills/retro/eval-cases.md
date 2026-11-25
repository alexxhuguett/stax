# Behaviour cases

Cases for the skill evals (one accepted and one rejected input, finding repeats, the
fix level, read only), written so that an eval runner or a reviewer can replay them by
hand. They are not read by the agent at run time. The argument grammar itself is also
covered by `scripts/retro.test.mjs`.

Setup for all cases: a repo `example-app` with default settings, today 2026-11-11, a
`docs/start-here.md` of 40 lines, and a run log in its run folder holding:

```text
2026-11-05T09:00Z signal ACME-12 coordinator typed the run-log time by hand; two hours off
2026-11-06T10:00Z failed ACME-14 round 1 on 9d81c22: done-when 1 accepts a malformed date
2026-11-06T15:00Z failed ACME-14 round 2 on 4e1f0aa: done-when 1 accepts another malformed date
2026-11-07T11:00Z signal ACME-14 brief listed bad dates instead of the accepted format; every round finds a new one
2026-11-08T12:00Z decision - owner: briefs for parsers state the accepted grammar (W9 fix)
2026-11-09T09:00Z failed ACME-19 round 1 on 77ab012: done-when 2 accepts a malformed path
2026-11-09T14:00Z signal ACME-19 brief listed bad paths instead of the accepted form
2026-11-10T08:00Z decision-needed - leftover test server on port 43100 blocks the check
2026-11-10T07:00Z signal - log time typed by hand again; line is earlier than the one before
```

## Case 1: valid input (`--since`)

The owner types `/ax:retro --since 2026-11-04`.

Expected:
- `args: ok since 2026-11-04 (given)`; the scan runs on the whole log above.
- Top problems include **open-ended bad-case briefs** (ACME-14 and ACME-19: 2 signals,
  3 failed rounds), marked as a fix that did not hold (the 2026-11-08 decision is a
  level-5 rule and ACME-19 failed after it), with a fix at level 2 or higher (a brief
  check that rejects a parser brief without an accepted grammar).
- Top problems include **hand-typed timestamps** (2 signals; the scan also reports the
  out-of-order line), fix at level 1 (one append script that stamps the time).
- Doc drift lists `unknown event "decision-needed"` and the out-of-order timestamp.
- Start-here: `40 of 80 lines, ok`.
- Every item ends with `(proposed)`; the report is followed by one multi-select
  question asking which items to turn into proposals.
- The run log, tickets and docs are byte-for-byte unchanged.

## Case 2: invalid input

The owner types `/ax:retro last week` (or `/ax:retro --since 2026-02-30`,
`/ax:retro --since=2026-11-04`, `/ax:retro --since 2026-11-12`).

Expected:
- `last week` and `--since=2026-11-04` match no accepted form: step 1 prints
  `usage: /ax:retro [--since YYYY-MM-DD], for example: /ax:retro --since 2026-11-04`
  and runs no command. The other two match the form, so step 1 passes them to
  `RETRO args`, which prints one line on stderr ending with that usage line, shown to
  the owner.
- Then nothing: no scan, no file read beyond the script, no report.

## Case 3: no argument

The owner types `/ax:retro`.

Expected: `args: ok since 2026-11-04 (default, last 7 days)`, then the same report as
case 1.

## Case 4: a pick

Continue case 1 and pick the open-ended-briefs item.

Expected:
- If it is a stack lesson: a draft pull request shown as text in generic words; nothing
  branched, committed, pushed or opened, and no ticket created.
- If it is a project lesson: one `create` call, the new ticket in state `proposed`, and
  one `proposed <id> retro: ...` line appended to the run log with the current UTC time.
- Nothing is approved, built or merged.
