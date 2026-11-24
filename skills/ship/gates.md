# The tickets gate: what blocks

Step 5.1 of SKILL.md. `SHIP gates` reads every ticket; unknown is never read as done, so
each of these blocks too, each named in its output, so the owner fixes it at the source:

- any folder entry that is not a regular file named exactly `<id>.md` (`C2.MD`, stray
  files, folders, lock files);
- an unreadable or missing ticket, or a `parent` naming no ticket;
- a cycle, a root with no children, no tickets at all;
- any heading-like line (`#` after spaces or marks, `<h1>`-`<h6>`, setext, also in a quote
  or list) that is not exactly a top-level heading of the ticket contract; a title that is
  not the first heading; any heading twice; `## Children` out of place;
- a line ending other than LF or CRLF (lone CR, U+2028, U+2029, NEL, VT, FF);
- a tickets folder that can't be listed;
- a `## Children` line outside the grammar below, with its line number;
- exit 2.

The fix goes in the ticket, never in Ship. The gate passes only on exit 0 with the first
line exactly `gates: clear`; anything else, empty output included, fails it.

## `## Children` accepted grammar

Each line is blank, or a list of waves, or a plain list:

```text
wave-line = wave ( " " wave )*      wave  = "Wave " N ": " list "."  (last "." optional)
list-line = list [ "." ]            list  = entry ( ", " entry )*
entry     = ID | ID "–" ID          range: en dash, no spaces
ID        = [A-Za-z0-9_-]+          the ticket id pattern; N = 0 | [1-9][0-9]*
```

A range's ends have the same prefix and the same digit width (at most 15 digits), start
<= end, at most 500 ids. Example: `Wave 0: T00, T01. Wave 1: T10–T25.` Anything else
blocks: an em dash, `C10 to C12`, `C1–C010`, prose, bullets, or trailing spaces, so a
child the script cannot read never ships unchecked.
