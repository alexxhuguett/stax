---
name: shape
description: 'Turns a chosen prototype into an approved ticket set: interviews the owner in a few screens of questions, each with a recommended answer, writes a short design note and the decisions for the project''s decision log, plans tickets in waves with exclusive file ownership, surfaces and every brief field, checks the plan for parallel safety, and asks the owner to approve the whole set at once. Use when the owner types "shape", "shape this prototype", "turn the prototype into tickets" or "plan the tickets", after Explore picked a prototype.'
argument-hint: '[<prototype branch> | <path/to/prototype-note.md>]'
disable-model-invocation: true
---

# Shape

Shape mode (decisions W2, W4): from the prototype the owner chose to a parent ticket and
its children, every brief complete and the plan checked, approved in one go. Shape plans;
it never writes product code and never starts a build.

Read before the steps that use them: [commands.md](commands.md) (every command, the
staging folder, the checks), [interview.md](interview.md) (what to ask, the design note,
decision entries) and [brief-template.md](brief-template.md) (the brief every ticket is
written from, and its rules).

## Accepted input

`/ax:shape [<prototype branch> | <path to the prototype note, ending in .md>]` <!-- cc -->
- none: the prototype chosen earlier in this conversation;
- a branch: an existing local or remote-tracking branch, its code the reference;
- a note: an existing `.md` file, Explore's one-page note for that prototype.

Anything else, including two arguments, prints one usage line and stops with nothing
done. You check the form (step 1) and the script checks that the note or branch exists,
so a near miss is never guessed into a reference.

## Steps

1. **Check the input, yourself first.** What was typed after `/ax:shape`: `$ARGUMENTS` <!-- cc -->
   Trim spaces from both ends. It must be empty, or one word of at most 200 characters
   matching `^[A-Za-z0-9_./-]+$` (a branch name or a note path); that is `VALUE`.
   Anything else (two words, quotes, spaces or any other character): print the usage
   line of commands.md, "Input", and stop, running no command. Never put the typed text
   in a shell command, not even quoted: the text could close the quotes and run. Then
   run `node "$SHAPE" input 'VALUE'` (commands.md, "Input"), which checks that the note
   or branch exists. On exit 2 show its one line and stop, so that a typo never becomes
   a plan for the wrong prototype.
2. **Fix the starting point.** Branch or note: that is the prototype. None: use the
   prototype the owner picked earlier in this conversation; if there is none, ask once
   for a branch or note and check the answer as in step 1. Without a prototype, say the
   route is Explore first (W2) and stop, so that tickets are never shaped from a guess.
3. **Read the context.** The prototype (its note, or `git diff <integration
   branch>...<branch>` and the files it touches), the start-here note (`read
   start-here`), the decision log, and the project settings through the internal
   `tickets` skill's steps 1 to 4 (tracker, tickets folder, docs location). Stop on its
   messages: a project with no tracker set up needs onboarding first. Facts from outside
   the repo (a library, an API) come from a `research` job queued in the runtime
   (commands.md, "Research"), never from a guess.
4. **List the open decisions** (interview.md, "Open decisions to look for"). Leave out
   whatever the prototype, the decision log or the settings already settle, so the
   owner is never asked twice.
5. **Interview** (interview.md, "How to ask"): independent decisions batched, dependent
   ones in a later call, so no question rests on a premise the owner is about to change.
6. **Make the staging folder and draft the design note there** (commands.md, "Staging
   folder"; interview.md, "Design note"), not yet in the docs, so nothing is published
   before approval.
7. **Draft the decision entries** (interview.md, "Decisions for the decision log"), one
   per decision made or accepted in the interview, next to the note.
8. **Plan the tickets** from [brief-template.md](brief-template.md):
   - waves: 0 foundations (contracts, shared types, schema, shared UI parts), 1
     parallel work against them, 2 one integration and polish ticket;
   - exclusive ownership: every file or folder in one ticket per wave; shared hot files
     only in wave 0 or the integration ticket, so parallel workers never edit one file;
   - `blocked_by`: every earlier wave, every earlier ticket whose files it takes over,
     and the earlier ticket on the same surface, because the coordinator starts by
     readiness, not by wave;
   - a `surface` on every UI ticket; one ticket at a time per surface;
   - every brief field, each "done when" item checkable or a taste item, and an
     accepted-grammar item on any ticket that parses or matches input;
   - size `S`, `M` or `L`; split anything bigger, or it ends half done.
9. **Stage the plan** as plain-files tickets in the staging folder (commands.md,
   "Staging folder"): first copy in the project's tickets, so the checks see every open
   ticket the plan could collide with; then the parent with the parent-ticket option, then each child
   after its blockers. Never hand-write a ticket file: the script writes the
   frontmatter, quoting titles with commas, colons or quotes.
10. **Run the three checks** (commands.md, "Checks") on the drafts and the copied
    tickets together: `get` on every staged ticket, the plan check, and
    `parallel-safety.mjs`. Fix and re-stage until all three are clean; an overlap with
    an existing open ticket is fixed in the draft (`blocked_by` on it, or other
    `owns`). A plan shown with an overlap gets approved with it.
11. **Review what no script checks** against "Rules for the fields" in
    brief-template.md: grammar items stated as the accepted set (never a list of bad
    cases), checkable "done when", out of scope naming each owner, no secrets.
12. **Show the whole set in one message:** the design note, the decision entries, a
    table of waves (id, title, owns, blocked by, surface, size, risk, taste), every
    brief in full, and the last lines of the three checks. Then ask: **Approve all
    (Recommended)**, **Save as proposed**, **Drop**, or a change typed in "Other".
13. **On change:** apply it, then repeat steps 9 to 12 and show the whole set again, so
    the owner approves exactly what will be created.
14. **On approve:**
    1. `write note` the design note to `<docs.path>/designs/<date>-<slug>.md`;
    2. `add decision` once per entry;
    3. `create` the parent (parent-ticket option), then every child, blockers first,
       with the staged inputs and actor `owner` (commands.md, "After approval");
    4. `get` each new ticket and compare it with the staged one; stop on a difference;
    5. run `shape.mjs plan` (for the new parent) and `parallel-safety.mjs` on the
       project's real tickets, since open work may have landed since staging and
       parallel-safety alone misses overlaps across waves; on any finding stop, leave
       the tickets `proposed` and show the lines, so a colliding ticket never becomes
       ready;
    6. `set state` each ticket to `approved`, actor `owner`, the parent first;
    7. **set the parent's ticket cap:** `node "$SHAPE" cap <children approved>
       [--extra-pct <tickets.cap_extra_pct>]` and record its line on the parent with
       `log milestone <parent> decision "<line>"`, actor `coordinator` (commands.md, "Ticket
       cap"), so no follow-up, finding or audit grows the plan past it unseen.
    Every write goes through the `tickets` skill's adapter rows, never a raw tracker or
    docs call, so the lock, re-read and actor rules hold.
15. **On save as proposed:** steps 14.1 to 14.5 only (the cap is set at approval); the tickets stay `proposed` and
    show up as a Shape plan waiting for approval. **On drop:** write nothing and give
    the staging folder path.
16. **Report** in at most 10 lines: the parent id, children per wave, the note's path,
    decisions added, states, the ticket cap, and the next command (below). Do not commit; with plain
    files and a repo docs location, name the changed files so the owner or the build
    run commits them together.

The next command after approval is `/ax:build <parent id>`. <!-- cc -->

## Rules

- **Ask with the `AskUserQuestion` tool**, recommended option first ending in " (Recommended)", up to 4 independent questions per call, so the owner answers in clicks, not a chat protocol. <!-- cc -->
- Without a question tool, ask in plain text, one question at a time, recommendation first.

- **Nothing reaches the tracker or the docs before approval.** Drafts live in the
  staging folder only, so a dropped plan leaves no trace to clean up.
- **The owner approves the set, not single tickets.** Never approve or create part of a
  plan; a partial set has blockers that point nowhere.
- **Generic verbs only** (`read start-here`, `write note`, `add decision`, `create`,
  `get`, `set state`), through the `tickets` skill, so Shape works with any tracker.
- **Shape never builds.** No product code and no prototype code merged; "harden" in a
  brief is the worker's job, so the plan stays reviewable.
- **Never edit another plan's tickets.** Overlap with existing work is a blocker on
  the existing ticket, so running work is never changed under a worker.

## Example

Owner: `/ax:shape proto/search-a`, plain files, prefix `ACME` (output trimmed): <!-- cc -->

```text
input     -> input: branch proto/search-a 9f3c2e1...
interview -> 4 questions (server filter, q grammar, empty state, harden or not)
stage     -> ACME-20 parent; ACME-21 (w0 API), ACME-22 (w1 search box, surface
             orders page), ACME-23 (w1 empty state, surface orders page, blocked by 22)
checks    -> get: 4 ok; plan: OK, parent ACME-20, 3 children in waves 0, 1;
             parallel-safety: plan: OK
owner     -> Approve all
write     -> docs/designs/2026-11-10-order-search.md; 2 decisions; 4 tickets approved
```
