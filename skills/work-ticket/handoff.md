# Hand-off note and report

## Hand-off note

Path: `<docs.handoffs>/<ID>.md`. `docs.handoffs` defaults to `work/handoffs` when
`docs.location` is `repo`, else `<docs.path>/handoffs` inside the docs location. Write it
after the rebase (step 11), so that `base` names the commit you really built on.

Frontmatter in the stax YAML subset (quote SHAs and timestamps, which are rejected
plain), then five required sections with these exact headings, in this order, and one
optional sixth. A section with nothing to say contains `None.`

```markdown
---
ticket: ACME-12
branch: t/ACME-12-search-box
base: "8be41d0"
date: "2026-11-10T11:40Z"
---

# Hand-off: ACME-12 Search box on the orders page

## Built
- Search box in `src/orders/search/SearchBox.tsx`, filtering on the server.
- End-to-end test `orders-search` in `tests/orders/search/`.

## How to check it
1. `npm test -- orders-search`: 4 tests pass.
2. Start the app, open /orders, type `10042`: only order 10042 is listed.

## Not built
None.

## Follow-ups
- The orders table flickers on window resize (not caused by this ticket).

## Docs to update
- `docs/architecture.md`: the orders API now takes a `q` query parameter.

## Decisions that can't be built as written
None.
```

- `base`: `git rev-parse --short origin/<INTEGRATION>` right after the rebase.
- `date`: UTC, `date -u +%Y-%m-%dT%H:%MZ`.
- **Not built** says plainly what is missing and why; an honest gap costs less than a
  verifier finding it.
- **Follow-ups** are proposals only; you never build them in this ticket.
- **Docs to update** names shared docs that are now out of date. You never edit them
  yourself: the coordinator applies them after the merge, as the single writer.
- Keep it under about 60 lines; link to files instead of repeating them.

## PR summary (≤15 lines)

```text
<ID>: <title>
Built: <one line per main change, with paths>
Tests: <new or changed test names>
Self-check: L0 <pass|fail>, L1 <pass|fail>, L2 <pass|not needed>
Not built: None. | <item>: <why>
Hand-off: <docs.handoffs>/<ID>.md
```

## Report (≤15 lines)

The final message of the session, read by the coordinator. Outcome first:
```text
<full commit SHA of BRANCH after the last push>
<ID> <verifying | blocked | paused>: <one-line outcome>
Branch: <BRANCH>, rebased on <base>
Self-check: L0 <pass|fail>, L1 <pass|fail>, L2 <pass|not needed>
Not done: None. | <item>: <why>        (one line each)
Needs the owner: <question, recommended answer>   (only when blocked)
```
Say anything not done or not verified plainly; a report that sounds finished when it is
not leads to a merge of unfinished work.
