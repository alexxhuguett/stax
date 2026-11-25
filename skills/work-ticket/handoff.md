# Hand-off note and report

## Hand-off note

Path: `<docs.handoffs>/<ID>.md`. `docs.handoffs` defaults to `work/handoffs` when
`docs.location` is `repo`, else `<docs.path>/handoffs` inside the docs location. Write it
after any catch-up merge (step 11), so that `base` names the commit you really built on.
In a batch, one note per ticket.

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
None.

## Docs to update
- `docs/architecture.md`: the orders API now takes a `q` query parameter.

## Decisions that can't be built as written
None.
```

- `base`: `git rev-parse --short origin/<INTEGRATION>` as last fetched (after a catch-up
  merge, the commit you merged in).
- `date`: UTC, `date -u +%Y-%m-%dT%H:%MZ`.
- **Not built** says plainly what is missing and why; an honest gap costs less than a
  verifier finding it.
- **Follow-ups** is always `None.`: a gap is fixed in the PR or written off in the PR
  body's `## Written off` section (and under "Not built"), never left for a new ticket.
- **Docs to update** names shared docs that are now out of date. You never edit them
  yourself: the coordinator applies them after the merge, as the single writer.
- Keep it under about 60 lines; link to files instead of repeating them.

## PR title and body

The title starts with the ticket id (a batch: every id, `ACME-11, ACME-12: <area>`) and
the body's first line is `Tickets: <ids>`: the autopilot reads the tickets from those two
places and closes them when the PR merges. A body of at most about 20 lines:

```text
Tickets: <ID> [<ID> ...]
Built: <one line per main change, with paths>
Tests: <new or changed test names>
Checked locally: <targeted commands> <pass|fail>; app driven: <pass|not needed>
Not built: None. | <item>: <why>
Hand-off: <docs.handoffs>/<ID>.md

## Written off
None. | <ID>: <gap>: <why it does not block>   (one line each)
```

Only fail-safe gaps may be written off; one that lets through what it should stop is
fixed in the PR.

## Report (≤15 lines)

The final message of the session, read by the coordinator. Outcome first:
```text
<full commit SHA of BRANCH after the last push>
<ID> <verifying | blocked | paused>: <one-line outcome>     (one line per ticket in a batch)
Branch: <BRANCH>, base <base>; PR <url>, CI <pass|fail|none>
Checked locally: <targeted commands> <pass|fail>; app driven: <pass|not needed>
Not done: None. | <item>: <why>        (one line each)
Needs the owner: <question> | <recommended answer> | <alternative> [| <alternative>]   (only when blocked)
```
Say anything not done or not verified plainly; a report that sounds finished when it is
not leads to a merge of unfinished work.

"Needs the owner" lists 2 to 4 answers, separated by ` | `, your recommendation first,
each a few words (`use the server filter`), so the coordinator can put them to the owner
as the options of one question unchanged. You run headless: never ask the owner directly,
since no one can answer and the job would hang.

**A fix round or catch-up** ends its report with one more line, the very last:
`Pushed: <full SHA of the head you pushed>` or `Pushed: none`. The runtime credits the round
only with that head, and only while it is still the branch head on origin; without the line,
or with another head, the PR is reviewed again.
