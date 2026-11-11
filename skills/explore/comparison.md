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
3. **Assumed:** answers the owner never saw (typed "go" early), so they can be revisited.
4. **Notes:** the path of each prototype's note.
5. **One question:** pick, combine, another round, or stop.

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

Assumed (you typed "go"): results limited to the last 12 months.

Notes: `docs/explore/2026-11-11-order-search/a-list-search.md`, `b-search-page.md`,
`c-palette.md`.

Pick one (a, b, c), combine (say what), another round (say what to change), or stop?
```

Your pick is a recommendation, never a decision: nothing is shaped, merged or deleted
until the owner answers.
