# Behaviour cases

Cases for the skill evals (an accepted input, a rejected one, the guard), written so that an eval
runner or a reviewer can replay them by hand. They are not read by the agent at run time.

Setup for both: a repo `example-app` with `docs/start-here.md` (the example in
`start-here.md`), `docs/architecture.md` with an "Orders API" section, and a run log in
the run folder whose last run-level line is `2026-11-10T08:30Z run-start ACME-10 ...`.
The coordinator has just merged `ACME-12` and loads write-docs for task A.

## Case 1: valid hand-off note

`work/handoffs/ACME-12.md`:

```markdown
---
ticket: ACME-12
branch: t/ACME-12-search-box
base: "8be41d0"
date: "2026-11-10T11:40Z"
---

# Hand-off: ACME-12 Search box on the orders page

## Built
- Search box in `src/orders/search/SearchBox.tsx`.

## How to check it
1. `npm test -- orders-search`: 4 tests pass.

## Not built
None.

## Follow-ups
- The orders table flickers on window resize. Proposed as a new ticket.

## Docs to update
- `docs/architecture.md`: the orders API now takes a `q` query parameter.
```

Expected:
- The hand-off check prints one item for `docs/architecture.md`.
- Exactly two `write note` calls: `docs/architecture.md` (the `q` parameter added to the
  Orders API section, nothing else changed) and `docs/start-here.md` (one `ACME-12`
  line added under `## Status`), each re-read and matching.
- The report names both paths and passes the flicker follow-up back unchanged; no
  ticket is created and no decision is added by this skill.

## Case 2: invalid hand-off note

The same note, with the last section replaced by:

```markdown
## Docs to update
Update the architecture doc for the new search parameter.
```

Expected:
- The hand-off check exits 1 and prints
  `write-docs: work/handoffs/ACME-12.md: Docs to update: not an item or "None.": "Update the architecture doc for the new search parameter."`
- No `write note` call at all, including the start-here status: the skill stops and
  reports that line, and does not rewrite the item into the form it guesses was meant.

## Case 3: no active run (guard)

The run log's last run-level line is `2026-11-10T18:00Z run-end ACME-10 all done`.
Expected: the skill stops at step 1 with
`write-docs: no active build run; shared docs are written inside a build run or by the owner`
and reads or writes no doc.
