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
5. **No symlink below the docs root** (`docs.location: repo`). The trusted roots are the
   configured docs folder `docs.path` and, for a start-here note or decision log set
   outside it, the main checkout. Each may itself be a symlink (for example `docs/`
   linking to a synced folder); it is resolved once with realpath and trusted. Below
   that root, each existing part of the path (every folder, and the file when it
   exists) is checked with lstat. Any symlink is rejected, whether its target exists,
   is missing (dangling), points to itself, or is a folder or an existing doc. Parts
   that don't exist yet are new and are created by the write. Without this rule, a link
   under `docs/` could make the write create or overwrite code, a hand-off note, or a
   file outside the checkout.
6. **One spelling per doc.** An accepted path is printed with the spelling found on
   disk for its existing parts. Items naming the same doc in different letter cases
   print the first item's spelling, so the doc gets exactly one write.

Other docs locations have no local files to check, so after rules 1 to 4 a note with
any item is rejected there (`docs location "<name>" has no local files to check for
symlinks`); `None.` still passes.

With the default settings and `docs.location: repo`:

| `PATH` | Result |
|---|---|
| `docs/start-here.md`, `docs/decisions.md`, `docs/architecture.md`, `docs/api/orders.md` | accepted |
| `src/orders/api.ts` | rejected: code, not under `docs/` and not `.md` |
| `.git/hooks/pre-push` | rejected: hidden folder, not `.md` |
| `docs/diagram.png` | rejected: not `.md` |
| `README.md`, `work/notes.md` | rejected: not under `docs/` and not the start-here note or decision log |
| `/home/example/docs/notes.md`, `../docs/x.md`, `~/docs/x.md` | rejected: not a relative path of plain names |
| `Docs/Architecture.md`, `DOCS/start-here.md` | accepted, printed as `docs/architecture.md`, `docs/start-here.md` (spelling on disk) |
| `docs/Handoffs/ACME-13.md`, `DOCS/handoffs/ACME-13.md` with `docs.handoffs: docs/handoffs` (or any non-repo location) | rejected: the hand-off folder, whatever the case |
| `docs/notes.md` that is a symlink, to anything (code, a hand-off note, a missing file, itself, another doc) | rejected: symlink below the docs root |
| `docs/linked/x.md` where `docs/linked` is a symlink to a folder | rejected: symlink below the docs root |
| any accepted path, when `docs/` itself (or the main checkout) is a symlink to a real folder | accepted: the root is resolved once and trusted |

The rejection line names the path and the allow-list, and nothing is written for any
item of that note:

```text
write-docs: <note>: Docs to update: "src/orders/api.ts" is not a shared doc (not on the allow-list; allowed: docs/start-here.md, docs/decisions.md, or a .md file under docs/ outside work/handoffs/, with no symlink below the docs root); nothing written
write-docs: <note>: Docs to update: "docs/notes.md" is not a shared doc ("docs/notes.md" is a symlink; allowed: ...); nothing written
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
write-docs: work/handoffs/ACME-12.md: Docs to update: "/home/example/docs/notes.md" is not a shared doc (not on the allow-list; allowed: docs/start-here.md, docs/decisions.md, or a .md file under docs/ outside work/handoffs/, with no symlink below the docs root); nothing written
```

A note whose sections are missing, renamed or out of order is rejected by the validator
the same way, before `## Docs to update` is read.
