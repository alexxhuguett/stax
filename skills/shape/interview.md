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

Ask with the `AskUserQuestion` tool. Decisions that don't depend on each other go in one <!-- cc -->
call, up to 4; a decision whose options depend on an earlier answer waits for the next
call, so no question is asked on a premise the owner is about to change. Each question has:
- a `header` of at most 12 characters (`Filtering`, `Empty state`);
- the question, in one sentence;
- 2 to 4 options: your recommendation first, its label ending in ` (Recommended)` and its
  description saying why in one line, then the alternatives worth naming, each with its
  trade-off. Never an "Other" option: the tool adds one for typed answers.

Example:

```text
header:   Filtering
question: Should search filter on the server or in the browser?
options:  On the server (Recommended): the table is paged; a browser filter sees one page
          In the browser: simpler, if the table stays under one page
```

A contract or code shape is easier to judge seen than described: put it in each option's
`preview` (the two `GET` signatures, two empty-state mockups). A typed answer that means
"your call" takes the recommendation, recorded as decided with the owner. If an answer
opens a new decision, add it to the list rather than settling it silently.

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
