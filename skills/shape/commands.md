# Commands

Shell variables do not carry over between commands, so start every shell with this
block; otherwise a script runs with an empty path:

<!-- cc:begin -->
```sh
SHAPE="${CLAUDE_SKILL_DIR}/scripts/shape.mjs"
TP="${CLAUDE_PLUGIN_ROOT}/scripts/tickets-plain.mjs"
PS="${CLAUDE_PLUGIN_ROOT}/scripts/parallel-safety.mjs"
```
<!-- cc:end -->

## Input

Pass the owner's argument as **one** shell argument, single-quoted (a `'` inside it
written `'\''`), or nothing at all when it is empty, so the script judges exactly what
was typed:

```sh
node "$SHAPE" input 'proto/search-a'
```

| Output | Meaning |
|---|---|
| `input: none` (exit 0) | no argument |
| `input: note <absolute path>` (exit 0) | a prototype note |
| `input: branch <name> <sha>` (exit 0) | a prototype branch and its commit |
| `shape: <reason>; nothing was done. usage: ...` (exit 2) | refused: show the line, stop |

## Staging folder

The draft plan is plain-files tickets in a new temporary folder outside the repo, whatever
tracker the project uses, so drafts never land in a commit or a tracker before approval.
Ticket bodies go in a sibling folder, because the checks read every `.md` in the
tickets folder:

```sh
WORK="$(mktemp -d)"; mkdir "$WORK/tickets" "$WORK/bodies"; echo "$WORK"
```

Write `$WORK` down and set `STAGE="$WORK/tickets"` in every later shell; a new
`mktemp` would start an empty plan. The design note draft is `$WORK/design.md` and the
decision entries `$WORK/decisions.md`, so everything shown to the owner sits in one place.

**Ids.** With plain files, stage with the ids the tickets will really get, so no id has
to be rewritten after approval: list the project's tickets folder, take the prefix most
ids use (`T` when there are none) and number on from the highest. With a tracker that
assigns its own ids, stage with `S0` (parent), `S1`, `S2`... and map them at creation.

**Create a staged ticket** (the parent first, then each child after its blockers):

```sh
node "$TP" create --id ACME-20 --parent-ticket --title "Order search" --wave 0 \
  --size L --risk normal --taste true --body-file "$WORK/bodies/ACME-20.md" --dir "$STAGE"
node "$TP" create --id ACME-21 --parent ACME-20 --title "Orders API: search parameter" \
  --wave 0 --size S --risk normal --taste false --owns src/api/orders/ \
  --owns tests/api/orders/ --body-file "$WORK/bodies/ACME-21.md" --dir "$STAGE"
```

`--owns` and `--blocked-by` repeat once per entry; `--surface` only on UI tickets. A
blocker outside the plan (an existing ticket): with plain files copy its file into
`$STAGE` first; with another tracker, create a stand-in there with the same id, owns and
surface, so the checks see it.

**Change a staged ticket:** delete its file in `$STAGE` and create it again with the new
inputs. Never edit a staged ticket by hand, and never delete anything outside `$WORK`.

## Checks (all three, every time the plan changes)

```sh
for f in "$STAGE"/*.md; do node "$TP" get "$(basename "$f" .md)" --dir "$STAGE" >/dev/null || echo "BAD $f"; done
node "$SHAPE" plan "$STAGE" --parent ACME-20
node "$PS" --tickets "$STAGE"
```

1. `get` parses each file as the tracker will: frontmatter grammar (quoted titles
   included), required keys, sections. No `BAD` line may appear.
2. `plan` checks what parallel-safety does not: every brief field in order, "done when"
   numbered, Owns and Blocked by matching the frontmatter, every child waiting for every
   earlier wave, and overlapping files or an equal surface ordered by `blocked_by` in
   any wave. It must end `plan: OK, ...`.
3. Parallel-safety must end `plan: OK` (exit 0): no overlap or surface conflict inside a
   wave. Its "may start now" list is empty while the tickets are `proposed`; that is
   expected.

## After approval

Run the verbs through the internal `tickets` skill: its steps 1 to 4 find the project's
adapter, and its rows give the exact calls. With plain files:

```sh
node "$TP" create --actor owner --id ACME-20 --parent-ticket ... --dir "$DIR"
node "$TP" get ACME-20 --dir "$DIR"
node "$TP" set-state ACME-20 approved --actor owner --dir "$DIR"
```

Same inputs and body files as staged, same order (parent, then blockers first). After
every `create`, `get` the ticket and compare its frontmatter and its body above
`## Milestone log` with the staged one (the `proposed` line differs by its time and
actor); any other difference means the tracker changed something, so stop and report.
Only then set the states.

With a tracker that assigns ids: keep a table staged id -> real id; before each create,
replace staged ids in `blocked_by` and in the `## Blocked by` section with the real ones.
The parent is created first, so its `## Children` names the children by wave and title
and says their ids are the parent's children in the tracker.
