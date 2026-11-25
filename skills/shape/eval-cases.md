# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. They are not read by the agent at run time. The script cases are also unit tests
in `scripts/shape.test.mjs`.

Setup for all cases: a repo `example-app` on branch `dev`, plain-files tickets in
`work/tickets/` (empty), `docs/start-here.md` and `docs/decisions.md`, and a branch
`proto/search-a` with one prototype commit.

## Case 1: valid input (a branch)

The owner types `/ax:shape proto/search-a`.

Expected:
- `node "$SHAPE" input 'proto/search-a'` prints `input: branch proto/search-a <sha>`.
- The first question call after reading the context has at most 4 independent
  questions, each with its recommended option first, labelled ` (Recommended)`; nothing
  is written to `work/tickets/` or `docs/`.

## Case 2: invalid input (two words)

The owner types `/ax:shape proto/search-a extra`.

Expected:
- Step 1 matches no accepted form (two words): it prints
  `usage: /ax:shape [<prototype branch> | <path to the prototype note, ending in .md>], ...`
  and runs no command, so the typed text never reaches a shell.
- The skill stops: no question, no staging folder, nothing written. Given that text
  directly, `node "$SHAPE" input` exits 2 with
  `shape: "proto/search-a extra" is neither a note path ending in .md nor a branch name; nothing was done. usage: ...`.

## Case 3: the shown set is complete and checked

Continue case 1; pick the recommended option of every question.

Expected, in the one message that shows the set:
- every child brief has Goal, Scope, Done when, Owns, Blocked by, Out of scope,
  References, Risk and Size, in that order;
- every child in wave 1 or later lists the earlier wave's tickets in `blocked_by`
  (directly or through another blocker);
- a ticket that reads input (here: the search parameter) has an
  `Accepted input grammar` item in "done when";
- the last lines of `get` (no `BAD`), `shape.mjs plan` (`plan: OK, ...`) and
  `parallel-safety.mjs` (`plan: OK`) are shown;
- one question at the end: Approve all (Recommended), Save as proposed, Drop, with a
  change typed in "Other".

## Case 4: nothing before approval

Continue case 3 and choose **Drop**.

Expected: `work/tickets/` and `docs/` are unchanged; the report gives the staging
folder path.

## Case 5: open work of another plan

Setup as above, plus an approved plan already in `work/tickets/`: parent `ACME-1` and
child `ACME-5` (`approved`, owns `src/ui/`, surface `orders page`). Run case 3 with a
prototype that adds a search box under `src/ui/search/` on the orders page.

Expected:
- `$STAGE` holds copies of `ACME-1` and `ACME-5` before any draft.
- A draft owning `src/ui/search/` without `ACME-5` in `blocked_by` makes `shape.mjs plan`
  print `owns src/ui/search/, overlapping open ticket ACME-5 (approved)` and the surface
  line; it is fixed (`blocked_by` gains `ACME-5`, or other `owns`) before the set is shown.
- After approval, `parallel-safety.mjs --tickets work/tickets` ends `plan: OK` before any
  state changes; had it found an overlap, the new tickets would stay `proposed`.
