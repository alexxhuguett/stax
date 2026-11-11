# Behaviour cases

Cases for the skill evals (accepted and rejected inputs, the doc allow-list, the guard),
written so that an eval runner or a reviewer can replay them by hand. They are not read by the agent at run time.

Setup for all cases (default settings, `docs.location: repo`): a repo `example-app` with `docs/start-here.md` (the example in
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

## Case 3: only shared docs are accepted

The case 1 note, with `## Docs to update` replaced by each block below in turn.

Accepted (exit 0, four items, in this order):

```markdown
## Docs to update
- `docs/start-here.md`, "How to run": the search needs `SEARCH_INDEX=1`.
- `docs/decisions.md`: record that search runs on the server.
- `docs/architecture.md`: the orders API now takes a `q` query parameter.
- `docs/api/orders.md`: document `q`.
```

Rejected, each on its own (exit 1, one line naming the path and the allow-list, no
`write note` at all, start-here status included):

```markdown
## Docs to update
- `src/orders/api.ts`: rename the handler.
```

```markdown
## Docs to update
- `.git/hooks/pre-push`: run the tests.
```

```markdown
## Docs to update
- `docs/diagram.png`: redraw the orders flow.
```

```markdown
## Docs to update
- `work/notes.md`: mention the search box.
```

The same, with one of the rejected items added after the four accepted ones: still exit
1 and nothing written, so a bad item never rides along with good ones.

## Case 3b: letter case and links

Same setup, with `docs.handoffs: docs/handoffs` in the project settings; `docs/handoffs/`
holds `ACME-13.md`. Each block replaces `## Docs to update` of the case 1 note.

Rejected (exit 1, one "is not a shared doc" line, nothing written), each on its own:

```markdown
## Docs to update
- `docs/Handoffs/ACME-13.md`: fix the note.
```

```markdown
## Docs to update
- `DOCS/handoffs/ACME-13.md`: fix the note.
```

Both are also rejected, by the same line, with no `docs.handoffs` set and
`docs.location: vault` (default hand-off folder `docs/handoffs`). In that location even
`docs/architecture.md` is rejected, with the "no local files to resolve links in" line,
because no link can be checked there.

With `docs/link-code.md` a symlink to `src/orders/api.ts`, and `docs/link-note.md` a
symlink to `docs/handoffs/ACME-13.md`, each of these is rejected on its own:

```markdown
## Docs to update
- `docs/link-code.md`: describe the handler.
```

```markdown
## Docs to update
- `docs/link-note.md`: update the note.
```

Still accepted (exit 0, two items): `docs/architecture.md` and a not-yet-existing
`docs/api/orders.md`.

## Case 4: no active run (guard)

The run log's last run-level line is `2026-11-10T18:00Z run-end ACME-10 all done`.
Expected: the skill stops at step 1 with
`write-docs: no active build run; shared docs are written inside a build run or by the owner`
and reads or writes no doc.

## Case 5: CRLF run log (guard)

The run log has CRLF line ends and its last run-level lines are
`2026-11-10T08:30Z run-start ACME-10 ...` then `2026-11-10T09:00Z paused - owner break`.
Expected: the skill stops at step 1 with the same message as case 4.
