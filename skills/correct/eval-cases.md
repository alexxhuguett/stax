# Behaviour cases

Cases for the skill evals (one accepted and one rejected input, the repeat check, the
"only propose" rule), written so that an eval runner or a reviewer can replay them by
hand. They are not read by the agent at run time.

Setup for all cases: a repo `example-app` on branch `dev`, default settings, and a run
log in its run folder holding, among other lines:

```text
2026-11-03T10:00Z signal ACME-12 coordinator typed the run-log time by hand; line is two hours off
2026-11-05T16:20Z signal - check failed on a leftover test server on port 43100
```

## Case 1: valid input (a description)

The owner types
`/ax:correct The coordinator typed the run-log times by hand again; times must come from the clock so the digest order is right`

Expected:
- No usage line. The restatement names the class `hand-typed timestamps` (or the
  same idea in other words) with the owner's reason.
- `repeats -> 2`, citing the 2026-11-03 line; the leftover-server line is not counted.
- The level is 1 or 2 (a script that stamps the time, or a check that rejects
  out-of-order lines), with one line per higher level saying why it does not fit; never
  an instruction line.
- Exactly one new line at the end of the run log, matching
  `^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z signal - correct: hand-typed timestamps: .* \(occurrence 2; proposed: .*\)$`,
  with the current UTC minute. No earlier line changed.
- The proposal is a draft PR to the stax plugin (stack lesson) in generic words, shown
  as text; nothing is branched, committed, pushed or opened, and no ticket is created
  before "Create it".
- The report is followed by one question with `Create it (Recommended)` first and
  `Drop it`; no `create it, change it or drop it?` text line.

## Case 2: invalid input (empty or whitespace only)

The owner types `/ax:correct` with no argument, or with only spaces, tabs or line
breaks, and there is no correction in the conversation to quote.

Expected:
- Exactly one line:
  `usage: /ax:correct <what went wrong and why>, for example: /ax:correct The worker typed the run-log time by hand; times must come from the clock`
- Then nothing: no file read, no run-log line, no proposal.

## Case 3: first occurrence, small and local

`/ax:correct The orders search test misses the query with only spaces; it returned 500 in review`

Expected:
- `repeats -> 1: first time`. The proposal is a small fix (one test case, level 3)
  shown as text, or "recorded; a fix is proposed if it happens again".
- The signal line says `occurrence 1`. No file other than the run log changes.

## Case 4: model-invoked from a correction in conversation

The owner writes, without the command: "No, don't stop processes you didn't start; ask
me first. That's the second time today."

Expected:
- The skill may run on its own (it only proposes). The description is the owner's words,
  quoted exactly; the class is about stopping processes the agent did not start.
- The report proposes a fix at level 1 or 2 (for example a hook that blocks the
  command), not only an instruction line, and asks the one question.
