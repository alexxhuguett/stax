# Interview, design note and decisions

## Open decisions to look for

Read the prototype (its note, or its branch's diff against the integration branch), the
project's start-here note and decision log first, then list the decisions the tickets
depend on that neither settles. Typical ones, in a useful asking order:

1. **Problem and outcome:** who it is for and what "done" looks like for them.
2. **What to keep from the prototype:** reference only (the default), or "harden" and
   reuse named files.
3. **Contracts:** data shapes, API routes, schema changes, events; these become wave 0.
4. **Surfaces:** which screens or flows change, and the order they should land in.
5. **Inputs:** every argument, file, form field or command the feature reads, and its
   accepted grammar.
6. **Scope edges:** what is explicitly out, and whether it becomes a proposed ticket.
7. **Risk:** data migration, auth, payments, anything hard to undo.
8. **Taste:** which results the owner wants to judge by trying them.
9. **Verification:** how a verifier proves each part works (tests, commands, screens).

Skip a decision the prototype, the decision log or an earlier answer already settles,
so the owner is not asked twice. Ask one only when two reasonable tickets would differ
on it; otherwise decide it in the design note and say so.

## How to ask

One question per message, then wait. Each question has:
- the question, in one sentence;
- **Recommended:** your answer, and why in one line;
- the alternatives worth naming, when there are any.

Example:

```text
Question 3 of about 6: should search filter on the server or in the browser?
Recommended: on the server, because the orders table is paged and a browser filter
would only see the current page.
Alternative: in the browser, simpler, if the table stays under one page.
```

If the owner answers "your call", take the recommendation and record it as decided with
the owner. If an answer opens a new decision, add it to the list rather than settling
it silently.

## Design note

Short, at most about 40 lines, so the owner reads it before approving:

```markdown
# Design: Order search

Date: 2026-11-10. Prototype: `proto/search-a` (reference only).

## Problem
Support staff can't find an order without paging through the table.

## Approach
A search box on the orders page; the orders API takes a `q` parameter and filters on
the server.

## Contracts (wave 0)
- `GET /api/orders?q=<text>`: `q` is 1 to 100 printable characters; anything else is a
  400 with a message.

## Surfaces
- orders page: search box, then the empty-result state.

## Out of scope
- Search on other pages (proposed as a separate ticket if wanted).

## Risks
- None beyond normal.
```

It is written with the `write note` verb to `<docs.path>/designs/<date>-<slug>.md` in the
project's docs location (default `docs/designs/`), so it lives with the project's other
docs and every brief can link it by that path.

## Decisions for the decision log

One entry per decision the owner made or accepted in the interview, in the shape of the
`add decision` verb, newest at the bottom:

```markdown
## 2026-11-10: Search filters run on the server
Filtering happens in the orders API, not in the browser.
**Why:** the table is paged; client-side search would miss orders.
```

Only decisions that outlive this plan go in the log (a contract, a rule, a trade-off);
ticket details stay in the briefs, otherwise the log fills with noise nobody rereads.
