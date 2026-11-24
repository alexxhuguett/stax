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

Pass only the value SKILL.md step 1 matched (`^[A-Za-z0-9_./-]+$`, so it is safe in
single quotes), or nothing at all when it is empty; never the typed text itself. The
script then checks that the note exists or the branch resolves:

```sh
node "$SHAPE" input 'proto/search-a'
```

When step 1 matches nothing, print this and run no command:

```text
usage: /ax:shape [<prototype branch> | <path to the prototype note, ending in .md>], for example: /ax:shape proto/search-a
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

**Copy the project's tickets in first,** before any draft, so every check sees the
open work the new plan must not collide with; a plan checked alone passes even when it
overlaps an approved ticket of another plan, and the coordinator then starts both:

```sh
cp "$DIR"/*.md "$STAGE"/   # plain files: every ticket, closed ones too, so blockers resolve
```

`DIR` is the project's tickets folder from the `tickets` skill's lookup. Never change a
copied ticket: they are read-only context. With another tracker, list the project's open
tickets (every state except `merged` and `dropped`) with the listing the adapter
documents, and create a stand-in for each in `$STAGE` with the same id, state-relevant
fields (wave, owns, surface) and `blocked_by` limited to the other stand-ins. If the
adapter documents no listing, stop and report it: never shape without seeing open work.
The plan check treats every copied ticket that is not `merged` or `dropped` as open work.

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
blocker outside the plan is one of the copied tickets, so `create` finds it.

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
   numbered, Owns and Blocked by matching the frontmatter, the parent's `Children`
   naming exactly its children, every child waiting for every earlier wave, and
   overlapping files or an equal surface ordered by `blocked_by` in any wave, both
   among the drafts and **against every open copied ticket**. It must end
   `plan: OK, ...`.
3. Parallel-safety must end `plan: OK` (exit 0): no overlap or surface conflict inside a
   wave, drafts and copied tickets together. A same-wave overlap with a `merged` ticket
   is also flagged; list that ticket in `blocked_by` (it counts as done, so nothing
   waits) rather than leave the check failing.

Resolve each overlap with an existing open ticket by adding it to the draft's
`blocked_by` (the draft waits for it) or by changing the draft's `owns`; never by
editing the existing ticket, which may have a worker on it.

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
Then, still before any state change, run both plan checks on the project's real
tickets, because open work may have landed since staging, and parallel-safety compares
tickets only within one wave:

```sh
node "$SHAPE" plan "$DIR" --parent ACME-20
node "$PS" --tickets "$DIR"
```

They must end `plan: OK, ...` and `plan: OK`. On any finding (a `plan:` problem line,
`OVERLAPS FOUND`, a conflict, or a non-zero exit), stop: leave the new tickets
`proposed`, show the lines and say "Shape stopped: the new plan overlaps open work;
nothing was approved", so the coordinator never gets a colliding ticket as ready. With
another tracker, list the open tickets again as for staging, put stand-ins for them and
for the new tickets (real ids) in a fresh folder, and run both checks there. Only when
both are clean set the states.

## Ticket cap

Set once, when the owner approves the set (tickets.md, "Hard cap per parent"): the
approved children plus `tickets.cap_extra_pct` percent (project settings, default 10),
the extra rounded up. Count the children the `plan` line names (`plan: OK, parent
ACME-20, 3 children ...`):

```sh
node "$SHAPE" cap 3 --extra-pct 10
```

It prints `cap 4: 3 approved + 10%`. Record exactly that line on the parent:

```sh
node "$TP" log ACME-20 decision "cap 4: 3 approved + 10%" --actor coordinator --dir "$DIR"
```

At the cap the coordinator creates no new child and asks the owner instead; only the
owner raises it, as a newer `cap` line. With another tracker, use its `log milestone` row.

## Research

When the plan depends on facts outside the repo, queue one `research` job as `/ax:explore`
does (its commands.md, "Research job"): the question, the scope and "a source for every
claim", profile `light`, then read its result once it finished `ok`. A failed job is
said as failed; never fill in its answer yourself.

With a tracker that assigns ids: keep a table staged id -> real id; before each create,
replace staged ids in `blocked_by` and in the `## Blocked by` section with the real ones.
The parent is created first, so its `## Children` names the children by wave and title
and says their ids are the parent's children in the tracker.
