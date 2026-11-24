# Merge checklist

Step 5 of the skill. Go through the items in order; the first one that stops ends the
merge. Every stop leaves the PR open and appends one run-log line, `<ts> blocked <id> merge
stopped: <item>: <reason>` when the owner must act, or `<ts> needs-decision <id>
<question> - recommended: <answer>` when it is a question, so the next pass knows why
nothing landed.

## 1. The PR names its tickets, and each is ready to close
- The PR's title or the first line of its body names every ticket it closes; each one
  exists, is a child of the run's parent and is `verifying`.
- A named ticket that is `blocked` stops: the worker left it out of a batch, so the PR must
  stop naming it before it merges, or its closing would mark unfinished work done.

## 2. Only the tickets' own files are touched
- List the changed paths ([commands.md](commands.md), "Overlap": the three-dot diff).
- Every path is inside the `owns` of one of the PR's tickets (a path ending in `/` owns
  everything below it), or is one of their hand-off notes.
- With plain-files tickets, no path is in the tickets folder: workers never commit ticket
  files, and one there would overwrite the coordinator's copy.
- A path outside stops, because another ticket may own that file and be changing it now.

## 3. The hand-off notes exist
- With `docs.location: repo`, `<docs.handoffs>/<id>.md` exists at `H` for every ticket
  (`git cat-file -e <H>:<path>`); otherwise each exists in the docs location (`read` it).
- Missing stops: the closing step applies its `## Docs to update`, and nobody else knows
  which shared docs the change made stale.

## 4. No gap is left for later
- The PR body's `## Written off` section lists each gap the review or the worker found and
  did not fix, **with the reason**. A gap that "will be a follow-up", or a new ticket opened for one,
  stops: nothing merges with a follow-up (decision 2026-11-24, "No follow-up tickets").
- A review finding that fails open (lets through what it should stop) is never written
  off: the fix round fixes it, or the merge stops.

## 5. Outcome: merged or taste pending
- `taste pending` for a ticket with `taste: true`: its code reaches `INT`, but Ship waits
  for the owner's verdict on the review page.
- `merged` otherwise.
