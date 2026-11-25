# The comparison

The same text goes in the chat message and in `comparison.md` in the notes folder, so
what the owner picked from is what Shape and later sessions read.

## Layout

In this order, outcome first, because the owner decides from the first lines:

1. **Title and outcome:** how many prototypes were built (and any that failed), and your
   pick with the reason in one sentence.
2. **The table:** one column per prototype, these rows in this order, every cell one
   short line. Add rows for the judging criteria the owner gave in the interview.
   - **What it is**
   - **Try it** (the one command or URL)
   - **Best at**
   - **Worst at** (never empty)
   - **Size of change** (files touched, from `git diff --stat`)
   - **To ship** (S, M or L, and the main missing piece)
   - one row per judging criterion from the interview
3. **Assumed:** answers settled from the code without asking the owner, so they can be revisited.
4. **Notes:** the path of each prototype's note.
5. **One question** (below): pick, combine, another round, or stop.

A failed prototype keeps its column, with "failed: <reason>" in "What it is" and "-" in
the other cells, so a missing result is never hidden by a narrower table.

## Example

```markdown
# Explore: How should support staff find an order?

Three prototypes built. My pick is **b, search page**: fewest clicks from an email (2),
and it doesn't change the orders table other screens share.

| | a. List search | b. Search page | c. Command palette |
|---|---|---|---|
| What it is | Box above the orders table, filters on the server | One field on its own page, results grouped by customer | Ctrl+K anywhere, jumps to an order |
| Try it | `npm run dev`, open /orders | `npm run dev`, open /search | `npm run dev`, press Ctrl+K |
| Best at | Nothing new to learn | Finding by email or name | Speed for frequent users |
| Worst at | Shares the table's paging and filters | One more page to maintain | Hidden; new staff won't find it |
| Size of change | 4 files | 6 files | 9 files, one new library |
| To ship | S: debounce, empty state | M: grouping rules, empty state | M: keyboard handling on every page |
| Clicks from an email | 3 | 2 | 2 |

Assumed (not asked, read from the code): results limited to the last 12 months.

Notes: `docs/explore/2026-11-11-order-search/a-list-search.md`, `b-search-page.md`,
`c-palette.md`.

```

## The question

Asked after the comparison is shown, with the `AskUserQuestion` tool: <!-- cc -->

```text
header:   Prototype
question: Which way forward? Or type "combine ..." or "another round: ...".
options:  Pick b (Recommended): fewest clicks from an email, doesn't touch the shared table
          Pick a: nothing new to learn
          Pick c: speed for frequent users
          Stop: keep the branches, build nothing
```

The options are your pick first, the other prototypes, then "Stop" (at most 3
prototypes, so it fits the tool's 4 options). Each pick's `preview` holds that
prototype's column of the table, so the owner compares them side by side. The question
text says that combine and another round are typed ("combine b's page with c's shortcut",
"another round: no new pages"), which the tool's "Other" takes.
A typed answer you can't read as pick, combine, another round or stop gets one line
saying so and the same question again.

Your pick is a recommendation, never a decision: nothing is shaped, merged or deleted
until the owner answers.
