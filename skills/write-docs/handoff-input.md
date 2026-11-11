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
TEXT          = a non-space character, then anything to the end of the line
```

`TEXT` (with its continuation lines) is what to change. Several items may name the same
doc; they are applied together in one write. `PATH` is the doc to change, relative to the
docs location's root, and must be a **shared doc**: all of these hold, otherwise the item
is rejected.

1. **Shape:** `SEG ( "/" SEG )* ".md"`, where `SEG` is a letter, digit or `_`, then
   letters, digits, `.`, `_` or `-`. So no absolute path, no `~`, no `..`, no space, no
   hidden file or folder such as `.git/...` or `.stax/...`, and Markdown only.
2. **Place:** it is exactly the start-here note (`docs.start_here`, default
   `<docs.path>/start-here.md`), exactly the decision log (`docs.decisions`, default
   `<docs.path>/decisions.md`), or a file under the docs folder `docs.path/` (default
   `docs/`), which holds the architecture notes and the other shared docs.
3. **Not a hand-off note:** it is not under `docs.handoffs/`, since each note belongs to
   its worker.
4. **Letter case is ignored** in every comparison of rules 2 and 3 (docs folder,
   start-here note, decision log, hand-off folder). On a case-insensitive disk
   `docs/Handoffs/ACME-13.md` *is* `docs/handoffs/ACME-13.md`, so a case-sensitive test
   would let a note overwrite another worker's note.
5. **Links are resolved** (`docs.location: repo`): the path is joined to the main
   checkout and resolved through every symlink (for a file that doesn't exist yet,
   through its nearest existing parent). The resolved path must still be inside the
   main checkout and pass rules 1 to 4, and must not be inside the resolved hand-off
   folder. Otherwise `docs/notes.md` linking to `src/app.ts` or to a hand-off note
   would pass on its name alone. Other docs locations have no local files to resolve,
   so after rules 1 to 4 a note with any item is rejected there (`docs location "<name>"
   has no local files to resolve links in`); `None.` still passes.

With the default settings and `docs.location: repo`:

| `PATH` | Result |
|---|---|
| `docs/start-here.md`, `docs/decisions.md`, `docs/architecture.md`, `docs/api/orders.md` | accepted |
| `src/orders/api.ts` | rejected: code, not under `docs/` and not `.md` |
| `.git/hooks/pre-push` | rejected: hidden folder, not `.md` |
| `docs/diagram.png` | rejected: not `.md` |
| `README.md`, `work/notes.md` | rejected: not under `docs/` and not the start-here note or decision log |
| `/home/example/docs/notes.md`, `../docs/x.md`, `~/docs/x.md` | rejected: not a relative path of plain names |
| `Docs/Architecture.md`, `DOCS/start-here.md` | accepted: case is ignored, same docs |
| `docs/Handoffs/ACME-13.md`, `DOCS/handoffs/ACME-13.md` with `docs.handoffs: docs/handoffs` (or any non-repo location) | rejected: the hand-off folder, whatever the case |
| `docs/notes.md` that is a symlink to `src/app.ts` or to `work/handoffs/ACME-13.md` | rejected: its resolved path is not a shared doc |

The rejection line names the path and the allow-list, and nothing is written for any
item of that note:

```text
write-docs: <note>: Docs to update: "src/orders/api.ts" is not a shared doc (allowed: docs/start-here.md, docs/decisions.md, or a .md file under docs/ outside work/handoffs/); nothing written
```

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
write-docs: work/handoffs/ACME-12.md: Docs to update: "/home/example/docs/notes.md" is not a shared doc (allowed: docs/start-here.md, docs/decisions.md, or a .md file under docs/ outside work/handoffs/); nothing written
```

A note whose sections are missing, renamed or out of order is rejected by the validator
the same way, before `## Docs to update` is read.
