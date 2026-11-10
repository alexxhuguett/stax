# Contract: hand-off note

**Purpose:** what a worker leaves behind for the coordinator and the next session: what
exists now, how to check it, what is missing, and which shared docs are out of date.
**Implements:** W5 (hand-off contents, docs location), W10 (workers write only their own
note; freshness: notes name the docs that are now stale), P4 (no finish without a note in
this format).

## Where
- Plain files: `work/handoffs/<id>.md` (`docs.handoffs` in project settings).
- Otherwise: `handoffs/<id>.md` in the project's docs location.
- Written by the ticket's worker only, committed on the ticket branch with the code (or
  written through `write note` when the docs location is outside the repo).

## Format
A frontmatter in the stax YAML subset, then five required sections with these exact
headings, in this order, and one optional sixth. A section with nothing to say contains
`None.`

| Frontmatter key | Value |
|---|---|
| `ticket` | ticket id |
| `branch` | the ticket branch |
| `base` | the integration-branch commit the branch is rebased on (short SHA, quoted) |
| `date` | UTC timestamp, quoted |

1. `## Built`: what exists now, as a short list with paths.
2. `## How to check it`: exact commands or steps, and what you should see.
3. `## Not built`: anything in the brief that was not done, said plainly, with why.
4. `## Follow-ups`: proposed work found along the way (each becomes a `proposed` ticket
   or is approved by the coordinator only when strictly needed, per W4).
5. `## Docs to update`: each shared doc that is now out of date and what to change. The
   coordinator applies these after the merge; the worker never edits shared docs.
6. `## Decisions that can't be built as written` (optional): the decision, why it can't
   be built as written, and a recommended alternative. Never worked around in the code.

Keep it under ~60 lines; link to files instead of repeating them.

## Example
```markdown
---
ticket: ACME-12
branch: t/ACME-12-search-box
base: "8be41d0"
date: "2026-11-10T11:40Z"
---

# Hand-off: ACME-12 Search box on the orders page

## Built
- Search box component in `src/orders/search/SearchBox.tsx`, filtering on the server.
- End-to-end test `orders-search` in `tests/orders/search/`.

## How to check it
1. `npm test -- orders-search`: 4 tests pass.
2. Start the app, open /orders, type `10042`: only order 10042 is listed.

## Not built
None.

## Follow-ups
- The orders table flickers on window resize (seen while testing; not caused by this
  ticket). Proposed as a new ticket.

## Docs to update
- `docs/architecture.md`: the orders API now takes a `q` query parameter.
```
