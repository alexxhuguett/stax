---
name: write-docs
description: 'The single-writer rules for project docs inside an active /ax:build run: which agent may write which note, the start-here note format and size limit, the decision entry format, and how the coordinator applies a merged ticket''s hand-off note to the shared docs in one write per note, re-read afterwards. Use when a stax coordinator or worker agent in a build run is about to write a doc, add a decision, update the start-here status after a merge, or apply the "Docs to update" of a hand-off note. Not for doc edits the owner asks for in the main session.'
user-invocable: false
---

# Write docs

Who writes which project doc, in what shape, and how (W10). Shared notes have one writer,
the coordinator, so two agents never overwrite each other's edits in a synced or shared
docs location. Everything else here exists so that the next session can trust what it
reads first.

Docs are reached only through the docs verbs (`read start-here`, `write note`, `add
decision`), routed to the project's adapter by the `tickets` skill. Never call a docs
tool or edit a shared note by another route, otherwise the adapter's re-read check is
skipped and a lost edit goes unnoticed.

The shell commands for the settings, the guard and the hand-off check are in
[commands.md](commands.md). The start-here format is in [start-here.md](start-here.md).
The hand-off sections this skill accepts are in [handoff-input.md](handoff-input.md).

## Who writes what

| Who | May write | Never writes |
|---|---|---|
| Worker | its own hand-off note `<docs.handoffs>/<ID>.md`; docs inside the folders its ticket `owns`; both on its ticket branch, in the same PR as the code | start-here, the decision log, architecture or any doc outside `owns` |
| Coordinator | shared notes: start-here (status and the rest), the decision log, architecture and other shared docs, after a merge or a decision | a ticket's code or a worker's hand-off note |
| Owner | anything | - |

A worker that finds a shared doc out of date names it in its hand-off note under
`## Docs to update` instead of editing it, so the change lands only after the code it
describes is merged.

## Names

- `ID`: the ticket id. `INT`: `branches.integration` from the project settings.
- `MAIN`: the main checkout; with `docs.location: repo`, shared docs are written there.
- `RUN`: the project's run folder, where `run-log.md` lives (see [commands.md](commands.md)).
- `NOTE`: the hand-off note being applied, `<docs.handoffs>/<ID>.md`.

**Reading a note other than start-here:** with `docs.location: repo`, read the file in
`MAIN`. The docs verbs have no read for other notes, so with any other docs location stop
and report `write-docs: no verb to read <note> in <location>` instead of reaching the
docs tool directly, which would skip the adapter.

## Steps

Do steps 1 and 2 every time, then only the task you were loaded for (A to D).

1. **Guard: active build run.** Run the "Settings" block, then the "Guard" block, of
   [commands.md](commands.md); Settings applies `run_folder` and `project`. Guard
   reads `RUN/run-log.md`; the last run-level line must be `run-start` or `resumed`. If
   not, stop with this message and write nothing, so a misfired load never edits a doc:
   `write-docs: no active build run; shared docs are written inside a build run or by the owner`
2. **Know your role and the target.** As a worker, the target must be your own
   hand-off note or sit inside a path your ticket `owns`; anything else goes into your
   note's `## Docs to update` (task D) and you stop here. As the coordinator, go on.

### A. Apply a merged ticket's hand-off note (coordinator)

Run this only after the ticket's merge is on `INT`, so docs never describe unmerged code.

1. **Read `NOTE` from `INT`** (with `docs.location: repo`, the file in `MAIN` after the
   merge). If it is missing, stop and report `write-docs: no hand-off note for ID`, since
   the worker's account of what changed is the only input.
2. **Check it against the accepted input.** Run the "Hand-off check" block of
   [commands.md](commands.md). It accepts only items that name a shared doc on the
   allow-list in [handoff-input.md](handoff-input.md) (the start-here note, the
   decision log, `.md` files under `docs.path`), ignoring letter case and with no
   symlink below the docs root, so a note can never steer a write at code, `.git` or
   another worker's note. On any problem, stop, report each problem
   line as it was printed and write nothing. Never guess what a malformed note meant, otherwise a
   wrong doc change looks as authoritative as a right one.
3. **Group the changes by note.** From the check's output, gather every item that names
   the same doc into one list, so each doc gets exactly one write for this hand-off.
4. **Add the status change.** Add the start-here note to the list with one status
   update for `ID` (start-here.md, "Status"), even if the hand-off doesn't name it, so
   the status moves on once per merged ticket.
5. **For each doc, one write.** Read its current content, make all its changes, and call
   `write note` once with the whole new content. Keep everything you were not asked to
   change byte for byte, otherwise an unrelated edit slips in under a ticket's name.
6. **Check the re-read.** `write note` returns the note as re-read. If it differs from
   what you wrote, the write was lost: write once more; if it differs again, stop and
   report the doc, so two writers are found instead of fought.
7. **Check the start-here size** after its write (start-here.md, "Size limit"). Over the
   limit, move detail into a linked doc in the same write, never by a second write.
8. **Report back** to the caller: the docs written (paths), anything in the note's
   `## Follow-ups` and `## Decisions that can't be built as written`, unchanged. Those
   are tickets and owner questions, not docs, so the caller records them with the
   tickets verbs and the run log. With `docs.location: repo`, the caller stages and
   commits the written paths by name on `INT`.

### B. Add a decision (coordinator)

1. **Make sure it is decided.** Only the owner's answer or a decision made with the
   owner goes in the log; a proposal goes to the run log as `needs-decision`, so the
   log never records something nobody agreed to.
2. **Call `add decision`** with today's date (in the project's `timezone`), a title, the
   decision and the why. The entry it appends has exactly this shape:

   ```markdown
   ## 2026-11-10: Search filters run on the server
   Filtering happens in the orders API, not in the browser.
   **Why:** the table is paged; client-side search would miss orders.
   ```

   The title is short and says the outcome, not the question. The body is one or more
   lines or a list. The last line starts with `**Why:**`. Never edit or reorder an older
   entry; a reversal is a new entry that names the one it replaces, so the history stays
   readable.
3. **Check what came back.** The returned entry must start with `## YYYY-MM-DD: `, have
   a body and end with a `**Why:**` line. If not, stop and report it, since a malformed
   entry breaks every later reader of the log.

### C. Write the start-here note (coordinator)

1. **Read it** with `read start-here`. If it is missing, stop: onboarding creates it,
   not this skill, so its pointer in the project's agent instructions is set up too.
2. **Keep the format** in [start-here.md](start-here.md): the five sections in order,
   within the size limit, linking to detail instead of copying it.
3. **One `write note`** with the whole note, then check the re-read as in A.6.

### D. Name a stale doc in your hand-off note (worker)

1. Under `## Docs to update`, add one item per doc in the form
   ``- `<path>`: <what is out of date and what to change>``, as
   [handoff-input.md](handoff-input.md) defines. Any other form is rejected at merge
   time and your change is not applied.
2. Write `None.` when no shared doc is out of date, so the coordinator can tell "none"
   from "forgot".

## Example

The coordinator applies `ACME-12` after its merge. The check prints one item,
`` docs/architecture.md: the orders API now takes a `q` query parameter ``. It reads
`docs/architecture.md`, adds the parameter to the orders API section and calls
`write note` once; then reads start-here, adds `ACME-12 search box merged` to Status,
calls `write note` once; both re-reads match. It reports the two paths and the note's
one follow-up (the table flicker) back to the merge step.
