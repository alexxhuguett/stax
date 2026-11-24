# Contract: hand-off note

**Purpose:** what a worker leaves behind for the coordinator and the next session: what
exists now, how to check it, what is missing, and which shared docs are out of date.
**Implements:** W5 (hand-off contents, docs location, the after-merge step), W10 (workers
write only their own note; the coordinator applies what it flags after the merge;
freshness: notes name the docs that are now stale), P4 (no finish without a note in this
format).

## Where
`<docs.handoffs>/<id>.md`, where `docs.handoffs` comes from project settings
(`config.md`) and is read relative to the root of the docs location:
- `docs.location: repo` (the default): default `work/handoffs`, so
  `<repo>/work/handoffs/ACME-12.md`.
- Any other docs location (vault, wiki): default `<docs.path>/handoffs`, so with the
  default `docs.path` the note is `docs/handoffs/ACME-12.md` inside that location.
- An explicit `docs.handoffs` always wins over both defaults.

## When and by whom
- **Written by the ticket's worker only** (W10), **before it stops and hands off to
  verification:** the note is the last thing the worker writes before `set state
  verifying`. With `docs.location: repo` it is committed on the ticket branch, so it
  merges with the code; otherwise the worker writes it through `write note` before
  `set state verifying`. A worker never finishes without a note in this format (P4, "no
  finish without evidence"; the hook checks it).
- **After the merge, the coordinator applies what the note flags** (W10): it updates the
  shared docs named in `## Docs to update` and records follow-ups, one write per note.
- **W5's "after merge: hand-off note, delete branch and worktree"** step is that
  application plus deleting the ticket branch and worktree; the note itself already
  exists, written by the worker before verification.

## Format
A frontmatter in the stax YAML subset, then five required sections with these exact
headings, in this order, and one optional sixth. A section with nothing to say contains
`None.`

| Frontmatter key | Value |
|---|---|
| `ticket` | ticket id |
| `branch` | the ticket branch |
| `base` | the latest integration-branch commit the branch contains: where it started, or the last one merged in (short SHA, quoted) |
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
