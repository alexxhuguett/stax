# Planning waves and batches, and queueing jobs

Step 7 of "Each pass" and "Recount, then queue". Names (`PARENT`, `INT`, `MAIN`, `RUN`,
`SLOTS`, `RTM`) are those of SKILL.md.

## What to start

1. **Ready work comes only from `SLOTS`:** its `start` line (ready, no overlap with work in
   flight, a free slot) and its `not now` lines that say `no free slot`. Waves come in
   order because `SLOTS` sorts by wave; never pull a later wave's ticket forward by hand,
   since its blockers decide that.
2. **Open PRs finish before new work starts.** The runtime launches fix rounds, catch-ups
   and reviews ahead of builds; do not queue more builds than `SLOTS` has slots for, so new
   work never crowds out the PRs that are nearly done.
3. **Batch what is small and related** (below); queue everything else as one job per
   ticket.

## Batches (decision 2026-11-24, "Small related tickets are built and verified as a batch")

A batch is several tickets on one branch, in one worktree, built by one job, with one draft
PR that is marked ready once: one CI run and one review instead of several.

Put tickets in one batch only when all of these hold:
- each is **small** (`size: S`; an `M` only with at most one `S`), so one session finishes
  the whole batch;
- they share an **area**: the same `surface`, or `owns` paths under one folder or module,
  so one reviewer reads one area and any conflict stays inside the branch;
- they are in the **same wave**, and none is `risk: risky` or touches a project risky path
  (`runtime.risky_paths`): a risky change keeps its own PR, so a revert takes back only it;
- about **two to five** tickets: a larger batch outlives a session and its PR grows past
  what one review reads well.

Order them so a ticket comes after any ticket of the batch it is `blocked_by`. Then
`SLOTS --batch ID1,ID2,...` must answer `launch: ok`; a `wait` names the ticket to leave
out. A batch takes one slot, because its tickets share one worker.

## Split a large ticket by files to start it early

When a large ticket would wait only because running work holds some of its files (`not
now: <id>: owns overlap with <other>`), you may split it into parts by file, so the first
part starts now. Only when its "done when" items divide cleanly by file: a part never gets
a changed or new item, which would change what the owner approved.
1. Check the cap first ([no-follow-ups.md](no-follow-ups.md)); at the cap, ask the owner.
2. `create` one part per group of files (actor `coordinator`): title `<original title>
   (part <n>)`, parent `PARENT`, the original's wave, size, risk, taste and surface, `owns`
   only that group's files, `blocked_by` the original's blockers plus, for a part that
   needs files still held, the ticket that holds them, and `## Done when` exactly the
   original's items for those files.
3. `set state <part> approved` for each and log `approved <part> split of <ID> by files,
   approved by the coordinator`; then `set state <ID> dropped` (reason `split into <parts>`)
   and log `decision <ID> split into <parts> by files`, so the plan shows one live copy of
   each item.
4. Run `PS` again before queueing any part: an overlap means the split was wrong.

## Job kinds, ids, branches and worktrees

| Work | `--kind` | job id | branch |
|---|---|---|---|
| one ticket | `build` | `build-<id in lowercase>` | `t/<id>-<2 to 4 title words>` |
| a batch | `batch` | `batch-<first id in lowercase>` | `t/<first id>-<area words>` |
| a restart | same kind | the first id plus `-2`, `-3` | the same branch |

- The worktree is `<MAIN>-wt/<job id>`: next to the main checkout, never inside it, so no
  build tool in `MAIN` picks up a worker's files.
- `--profile`: `memory` when the work drives a browser or a database-backed suite, `light`
  for docs only, else `cpu`; the runtime caps each profile, so a wrong one overloads the
  machine.

## Queueing (step 3 of "Recount, then queue")

Right after the claims, one command at a time, with every value typed literally (the
command hooks block git with variables or `$(...)`):

```sh
git -C <MAIN> fetch origin --prune
git -C <MAIN> worktree add -b <branch> <MAIN>-wt/<job id> origin/<INT>
```

A restart reuses the branch and worktree instead (when the worktree is gone:
`git -C <MAIN> worktree add <MAIN>-wt/<job id> <branch>`). Copy the `worktree.copy` files
with the helper, which prints paths only, so no secret reaches the transcript:

<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/skills/tickets/scripts/worktree-copy.mjs" --main <MAIN> --to <MAIN>-wt/<job id>
```
<!-- cc:end -->

Write the brief (below) to `<RUN>/briefs/<job id>.md`, then queue it, one `--ticket` per
ticket in build order:

<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" --runtime-dir <RUN>/runtime queue --kind batch --id <job id> --brief <RUN>/briefs/<job id>.md --ticket <first id> --ticket <second id> --branch <branch> --worktree <MAIN>-wt/<job id> --profile cpu
```
<!-- cc:end -->

Add `--config SETTINGS` when set. Exit 1 means the runtime refused the brief (empty, a
placeholder left, a ticket or branch it does not name): fix the brief, never the check.
Log `started <id> worker queued as <job id>` for each ticket.

## Briefs

A brief carries only what the job needs. Never paste your reasoning, another job's report
or the owner's chat into it: a worker builds the guesses it is given.

One ticket:

```text
You are the worker for ticket <ID> on branch <branch>, job <job id>, in the worktree
<MAIN>-wt/<job id>. The coordinator has claimed <ID> for <branch>; never claim it yourself.
Integration branch: <INT>. Run folder: <RUN>.
Tickets folder (main checkout, absolute): <path>          # plain-files tickets only
Load the ax work-ticket skill and follow it step by step.
Files other work owns right now; never edit them: <paths, or "none">.
<a restart line, when it applies>
```

A batch:

```text
You are the worker for a batch of <n> tickets on one branch <branch>, job <job id>, in the
worktree <MAIN>-wt/<job id>. Build them in this order:
1. <ID1>: <title>
2. <ID2>: <title>
Area: <the folder, module or surface they share>.
The coordinator has claimed every ticket above for <branch>; never claim one yourself.
Integration branch: <INT>. Run folder: <RUN>.
Tickets folder (main checkout, absolute): <path>          # plain-files tickets only
Load the ax work-ticket skill and follow it in batch mode.
Files other work owns right now; never edit them: <paths, or "none">.
If one ticket turns out large, finish the others, block that one with the reason, and
say so in the PR body and your report.
<a restart line, when it applies>
```

Restart line: `Restart from <branch>: an earlier job stopped without handing off; read
the milestone log and the branch before continuing.` The runtime writes its own RESUMING
briefs for jobs that crashed; this line is only for a job that ended normally without
handing off ([exceptions.md](exceptions.md)).
