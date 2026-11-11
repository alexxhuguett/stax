# Accepted hand-off input

What the write-docs skill accepts from a hand-off note, and nothing else. The note's
format is the hand-off contract (`handoff.md` in the stax contracts); this file states
the part this skill reads, as an allow-list. Anything outside it is reported with the
problem line and nothing is written, so a note is never half-applied on a guess.

## The note as a whole

Checked by the plugin's hand-off validator (the "Hand-off check" block in `commands.md`):

- A frontmatter in the stax YAML subset with exactly the keys `ticket`, `branch`, `base`
  and `date`: `ticket` equal to the ticket being applied, `base` a quoted short SHA,
  `date` a quoted UTC timestamp such as `"2026-11-10T11:40Z"`.
- Exactly these `## ` sections, in this order, each non-empty (`None.` when there is
  nothing to say): `Built`, `How to check it`, `Not built`, `Follow-ups`,
  `Docs to update`, then optionally `Decisions that can't be built as written`.
  Headings inside code fences don't count.

## `## Docs to update`

The only section this skill turns into writes. Its non-blank lines are either exactly:

```text
None.
```

or a list in which every line is one of:

```text
ITEM          = "- `" PATH "`" ( ":" | "," ) " " TEXT
CONTINUATION  = "  " TEXT          # two spaces, then text; belongs to the item above
PATH          = one or more characters, no space and no backtick; relative, not
                starting with "/" or "~", with no ".." segment
TEXT          = a non-space character, then anything to the end of the line
```

`PATH` is the doc to change, relative to the docs location's root; `TEXT` (with its
continuation lines) is what to change. Several items may name the same doc; they are
applied together in one write.

## Sections passed on, not applied

`## Follow-ups` and `## Decisions that can't be built as written` are returned to the
caller as written. They become proposed tickets and owner questions through the tickets
verbs and the run log, which are not docs verbs.

## Examples

Accepted: two items, one with a continuation line, the second separated by a comma.

```markdown
## Docs to update
- `docs/architecture.md`: the orders API now takes a `q` query parameter.
- `docs/start-here.md`, "How to run": the search needs `SEARCH_INDEX=1`
  in the local environment.
```

Rejected, with one problem line each and nothing written:

```markdown
## Docs to update
Update the architecture doc for the new search parameter.
- `/home/example/docs/notes.md`: add the search box.
```

```text
write-docs: work/handoffs/ACME-12.md: Docs to update: not an item or "None.": "Update the architecture doc for the new search parameter."
write-docs: work/handoffs/ACME-12.md: Docs to update: "/home/example/docs/notes.md" must be a relative path inside the docs location
```

A note whose sections are missing, renamed or out of order is rejected by the validator
the same way, before `## Docs to update` is read.
