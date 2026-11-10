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
Every YAML block, frontmatter and example file here uses only this subset (the parser is
`scripts/lib/yaml.mjs`):
- Spaces only; `#` comments.
- Block mappings with keys `[A-Za-z0-9_-]+`, no duplicate keys.
- Block sequences of scalars or of mappings.
- Scalars: plain, single- or double-quoted, integers, `true`/`false`, `null`/`~`. Plain
  strings such as dates, timestamps and versions stay strings.
- One-line flow sequences of scalars (`[a, b]`) and empty `[]` / `{}`.
- Not allowed: anchors and aliases, tags, block scalars (`|`, `>`), multiple documents,
  flow mappings with content, multi-line flow sequences, complex keys.
