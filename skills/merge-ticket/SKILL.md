---
name: merge-ticket
description: 'The merge rules of an active /ax:build run and the coordinator''s manual merge path: merge the integration branch into a ticket branch, never rebase; catch up only on overlap, a conflict or a risky path; CI is the gate; one merge at a time; after a merge watch integration CI, and when it goes red stop merging and fix forward or revert. Use when the build coordinator must merge one reviewed PR by hand (a fix-forward PR while the integration branch is red, or a project with no code host) or revert a breaking merge. The autopilot does routine merges. Not for merging by hand outside a build run.'
user-invocable: false
argument-hint: '<PR number or ticket id>'
---

# Merge ticket

The rules every merge into the integration branch follows (decision 2026-11-24, "Field
run 1 debrief: merging, the push gate and batches"), and the coordinator's manual path.
The autopilot (`runtime.mjs autopilot`, kept running by `/ax:build`) does the routine with <!-- cc -->
the same rules: review on green CI, fix rounds, catch-ups and merges. You use this skill
only for what it holds back: a fix-forward PR while the integration branch is red, a
revert, or a project with no code host.

**Never**, whatever the step says: resolve a conflict or edit code (a worker does);
rebase, force-push, reset or rewrite any branch (fixes are new commits or reverts,
because other work builds on them); merge an unreviewed PR or one with red CI; touch the
production branch (only Ship reaches it). A step that seems to need one stops and reports.

Tickets, docs and the code host are reached through the generic verbs; git is used
directly for the local steps, with the exact commands in [commands.md](commands.md).

## The rules

1. **Merge the integration branch in, never rebase.** A branch that must catch up gets a
   merge commit of `origin/INT`, pushed without force, so a review stays valid for its
   commits and nobody's history is rewritten.
2. **Catch up only when needed.** A branch catches up only when its files overlap what is
   new on `INT`, or the code host reports a conflict. A branch that shares no file with
   the new `INT` commits merges as it is, with no re-check.
3. **Risky paths are the exception.** When the branch or the new `INT` commits touch a
   path in `runtime.risky_paths` (CI config, migrations, the storage layer), the branch
   must contain `INT` and pass CI on that before it merges: two PRs that were each green
   once broke `INT` together this way (a new table, and a new CI job running database tests).
4. **CI is the gate.** PR CI green on the exact head, and integration CI green and
   finished, before a merge. Nobody re-runs the full suite locally to merge.
5. **One merge at a time;** a second may follow while integration CI runs only when the
   two share no files.
6. **Watch integration CI after every merge.** Red: merging stops at once, then fix
   forward or revert ([red-integration.md](red-integration.md)).

## Names

- `INT`: `branches.integration` in the project settings (`dev`). `MAIN`: the main checkout.
- `RUN`: the run folder. `RTM` is `node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" --runtime-dir RUN/runtime`. <!-- cc -->
- `N`: the PR number; `BR`: its branch; `H`: its head commit (full SHA). Its tickets are
  the ids on the PR's title or the first line of its body (a batch names several).
- No code host (a "local merge"): `BR` is the ticket branch, the ticket's `claimed_by`.

## Steps (a manual merge)

1. **Active build run.** Read `RUN/run-log.md`; of its run-level lines (`run-start`,
   `run-end`, and `paused`, `resumed`, `stopped` with ticket `-`), the last must be
   `run-start` or `resumed`; else stop with `merge-ticket: no active build run; merges
   happen only inside a build run`, so a misfired load merges nothing.
2. **Integration CI.** `CI status` on `INT`: `pass` or `none` goes on. `fail`: only the
   fix-forward PR may merge: the number in `RUN/runtime/fix-forward`, written after an
   open `fix-forward` run-log line ([red-integration.md](red-integration.md)).
   `pending`: wait and retry, so a break is pinned to one merge.
3. **The PR.** Read it: not a draft, base `INT`, `H` pinned now. A draft is still being
   built; a different base is not this run's.
4. **Reviewed.** In the `jobs` of `RTM status --json`, the latest review job of `N`
   finished `ok` with verdict `merge` (and its `head` is `H`), or with `fix` and a `fix`
   job for `N` finished `ok` after it. None:
   stop; never merge unreviewed work (the autopilot queues the review on green CI).
5. **Checklist.** Every item of [checklist.md](checklist.md); any stop leaves the PR open
   and logs why, so the next pass does not retry blindly.
6. **Overlap and risky paths** (rules 2 and 3; [commands.md](commands.md), "Overlap"). A
   needed catch-up: stop; the autopilot queues one when the PR is otherwise ready, and for
   a fix-forward PR you queue a `catchup` job for `N` yourself.
7. **Merge with a merge commit.** On a code host, merge the PR with a merge commit at the
   head you checked and delete its branch (the adapter's `merge` verb; on GitHub `gh pr
   merge N --merge --match-head-commit H --delete-branch`, refused if the head moved since
   step 3; the always-stop hook asks the owner first, by design). Never squash or
   rebase-merge: a revert needs one merge commit to take back. No code host:
   [commands.md](commands.md), "Local merge".
8. **Watch integration CI** on the new `INT` head until `pass` or `fail` (rule 6). Only
   after `pass`, close each ticket and log `merged <id> #N on INT` (adding `, taste
   pending` when flagged): `set state <id> "taste pending"` (actor `coordinator`, reason
   `merged into INT as #N, waiting for the owner`) when it has `taste: true`, else `set
   state <id> merged` (reason `merged as #N`). A closed ticket cannot be reopened by a revert.
9. **Clean up.** The runtime frees merged worktrees (`RTM cleanup`); a local merge also
   deletes the branch ([commands.md](commands.md), "Clean up").
10. **Report** in at most 5 lines: what merged as which commit, integration CI, tickets
    closed (or taste pending), anything skipped and why.

## Example

```text
run active; dev CI fail; fix-forward line open, RUN/runtime/fix-forward holds 52 -> it may merge
#52: ready, base dev, head 9c1e...; review-52 finished ok, verdict merge; checklist pass
changed: tests/db/orders.test.ts only; no overlap with new dev commits; no risky path
merge #52 with a merge commit (hook asks; owner yes) -> dev CI pass -> dev-fixed; close ACME-31
```
