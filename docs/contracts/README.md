# Contracts

Short specs every ticket builds against, so parallel work agrees on formats. Each names
the decisions in `docs/decisions.md` it implements; when they disagree, the decisions win.

- [tickets.md](tickets.md): ticket file format, states, transitions, claims and leases; the plain-files adapter spec.
- [verbs.md](verbs.md): the generic ticket, docs and code-host verbs skills use, with inputs, outputs and failures.
- [config.md](config.md): `domain.yml` and project settings, lookup order, how a session knows its domain and project ([examples/domain.yml](examples/domain.yml), [examples/config.yml](examples/config.yml)).
- [run-folder.md](run-folder.md): where machine state lives outside the repo, its layout and retention.
- [evidence.md](evidence.md): the evidence bundle, `verdict.md` and the ≤15-line summary.
- [handoff.md](handoff.md): the worker's hand-off note.
- [run-log.md](run-log.md): one line per run event, plus resume notes.
- [digest.md](digest.md): the morning digest's sections, order and data sources.

## The stax YAML subset
Every YAML block, frontmatter and example file here uses only the stax YAML subset, read
by `scripts/lib/yaml.mjs`. Its grammar is defined once, in
[`docs/conventions.md`](../conventions.md#the-stax-yaml-subset); that file and the parser
are the reference, and this summary never overrides them. In short (decisions 2026-11-10
"The stax YAML subset is a block-only allow-list grammar", "Typed scalars in the stax YAML
subset" and "Plain values are classified by first character"):
- Block style only: block mappings and block sequences, spaces only, `#` comments. The
  only flow form is the exact token `[]`, an empty list; write every other list as a block
  sequence.
- The only typed plain scalars are plain integers, `true`, `false` and `null` (exact
  lowercase). `~` is not null and must be quoted, like every other spelling a YAML reader
  would type as a number, bool or null.
- Plain values are classified by their first character. Dates (`2026-11-10`) and suffixed
  versions (`0.1.0-dev`) stay plain strings; timestamps, bare versions and anything else
  starting with a digit, `+` or `-` must be quoted.
- **Ids and commit SHAs are always strings.** Quote any ticket id or SHA that the grammar
  would not read as a plain string: all-digit ids (`"34"`, a GitHub issue number), and
  every SHA that starts with a digit (`"8be41d0"`, `"3f2a9c1e..."`). Writers quote every
  SHA, whatever its first character, so the rule needs no thinking; readers reject an id
  or SHA that parsed as anything but a string, never coerce it.
