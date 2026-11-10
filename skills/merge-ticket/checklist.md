# Merge checklist

Step 4 of the skill. Go through the items in order; the first one that stops ends the
run. Every stop leaves the ticket in `verifying` and appends one run-log line,
`<ts> blocked ID merge stopped: <item>: <reason>` when the owner must act, or
`<ts> needs-decision ID <question> - recommended: <answer>` when it is a question, so
the next pass knows why nothing landed.

`V` below is `RUN/evidence/ID/C/verdict.md`; read its frontmatter with the stax YAML
subset rules (`commit` is quoted, counts are integers).

## 1. The verdict is for this ticket and this exact commit
- `V`'s `ticket` equals `ID` and its `commit` equals `C` (all 40 characters).
- Stops when they differ: the bundle was written for another commit or ticket, so it
  proves nothing about what would land. Start a verifier on `C`.

## 2. The verdict passed, or the owner decided in advance to merge over a FAIL
- `verdict: pass` passes this item.
- `verdict: fail` stops, unless **every** condition below holds. Then the run goes on
  and steps 10 and 14 log it as a merge over a FAIL.
  1. A recorded owner decision names `ID` and says it merges even if this verification
     fails: a run-log `decision` line, or an entry in the project's decision log. A
     remark in chat that was never recorded does not count, because nobody could audit
     the merge later.
  2. It was recorded **before** this verdict: a run-log line with a timestamp earlier
     than `V`'s `date`, or a decision-log entry dated on or before that date that names
     the round or says "if it fails". A decision taken after seeing the FAIL is a new
     question for the owner (`needs-decision`), not this exception.
  3. A follow-up ticket covers the failing items. If the decision names one, `get` it;
     if none exists, `create` it now (see "Follow-up tickets" below, with the `Fail`
     lines of the summary as its "done when"), so the failing items are never forgotten.
  4. `tampering: clean`. A decision to merge over failing items never covers weakened
     tests or files outside `owns`.
- Before going on, append `<ts> decision ID merging over the round-<n> FAIL on <C short>
  as the owner decided in advance (<run-log line time or decision title>); follow-up
  <id>`.

## 3. Tampering is clean
- `tampering: clean`. `found` stops: report the `## Tampering check` section of `V` to
  the owner, since weakened tests or out-of-scope edits must never reach `INT`.

## 4. Only the ticket's own files are touched
- List the changed paths: `git diff --name-only INT...C` (three dots: since the
  merge base).
- Every path is inside the ticket's `owns` (a path ending in `/` owns everything below
  it). The hand-off note is in `owns` for every ticket.
- With plain-files tickets, no path is in the tickets folder: workers never commit
  ticket files, and one there would overwrite the coordinator's copy.
- A path outside `owns` stops, even if the verifier missed it, because another ticket
  may own that file and be changing it right now.

## 5. The hand-off note exists
- With `docs.location: repo`, `<docs.handoffs>/ID.md` exists at `C`
  (`git cat-file -e C:<path>`); otherwise it exists in the docs location (`read` it).
- It has the five headings of the hand-off contract: `## Built`, `## How to check it`,
  `## Not built`, `## Follow-ups`, `## Docs to update`. Missing stops: step 11 cannot
  apply what the worker never wrote.

## 6. Outcome: merged or taste pending
- `taste pending` when the ticket has `taste: true` or `V` has `items_taste` above 0:
  its code may reach `INT`, but production waits for the owner's review (W8).
- `merged` otherwise.
- `items_not_verified` above 0 does not stop the merge (the verdict already passed with
  it), but each `Not verified` line goes into the step 14 report, so the owner sees what
  nobody checked.

## Evidence summary (step 5)
Built from `V` for `attach evidence`, at most 15 lines:

```text
<ID> <pass|fail> on <C short> (round <round>, <duration_min> min)
Done when: <items_pass> pass, <items_fail> fail, <items_not_verified> not verified, <items_taste> taste
Formal: <formal_pass> pass, <formal_fail> fail
Tampering: clean
Fail <n>: <item>: <why>               (one per failing item, from ## Done when)
Not verified <n>: <item>: <why>       (one per item, from ## Not verified)
Taste <n>: <item>: <how to try it>    (one per taste item, from ## For the owner)
Bundle: evidence/<ID>/<C>/
```

If it would exceed 15 lines, the last per-item line becomes `... <k> more in the bundle`.
The bundle path is relative to `RUN`, so no home folder leaks into the ticket.

## Follow-up tickets (checklist item 2, step 11)
Created with `create`, actor `coordinator`; the owner reviews every one before it is
built, so fill only what the item says and never invent scope:
- title: the item's first sentence, shortened; parent and wave: those of `ID`;
- `owns`: the paths the item names, else `[]`; `blocked_by`: `ID`;
- size `S`, risk `normal`, taste `false` unless the item is about how something looks
  or reads (then `true`, and `surface` as `ID`'s);
- body: `## Goal` with the item's text and `Found while building ID.`; `## Done when`
  with the item's outcome as a checkable statement, or, when it has none,
  `1. Taste item: the owner writes the done-when items before approving.`
