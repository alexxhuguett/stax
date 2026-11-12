---
name: merge-ticket
description: 'The coordinator''s merge step inside an active /ax:build run: merges one verified ticket into the integration branch by checking the merge checklist, rebasing the verified commit in a scratch worktree, re-running the checks and fast-forwarding, then records the state, applies the hand-off note and deletes the ticket branch and worktrees; conflicts go back to the worker. Use when the build coordinator has a ticket in verifying with a verifier verdict on its exact commit. Not for merging by hand outside a build run.'
user-invocable: false
argument-hint: '<ticket id>'
---

# Merge ticket

The coordinator's merge of **one** verified ticket into the integration branch (W8), one
ticket at a time, so each rebase starts from a base no other merge is about to change.

**Never**, whatever the step says: resolve a conflict or edit code (the worker does);
commit to, rebase or push the worker's branch; force-push, reset or rewrite the
integration branch (fixes are new commits or reverts, because other workers build on it);
touch the production branch (only Ship reaches it). A step that seems to need one of these
stops and reports instead.

In Claude Code, Ship is `/ax:ship` and the build run is `/ax:build`. <!-- cc -->

Tickets, docs and the code host are reached only through the generic verbs; git is used
directly for the local steps, with the exact commands in [commands.md](commands.md).

## Names

- `ID`: the ticket id. `INT`: `branches.integration` in the project settings (`dev`).
- `BR`: the ticket branch, the ticket's `claimed_by` (still set while it is `verifying`).
- `MAIN`: the main checkout; tickets (plain files) and shared docs are committed there.
- `REMOTE`: `origin`. A repo with no remote is a "local merge": skip every push, every
  `git ls-remote` and `CI status`.
<!-- cc:begin -->
- `RUN`: the run folder (`<claude config dir>/stax/runs/<project>/`, or `run_folder` in
  the project settings), where the run log and the evidence bundles live.
<!-- cc:end -->
- `C`: the full 40-character SHA of the head of `BR`, the commit the worker handed off.
- `BASE`: the head of `INT` the rebase starts from. `R`: the rebased commit that lands.

## Steps

1. **Active build run, then dev green.** Read `RUN/run-log.md`. Of its run-level lines
   (`run-start`, `run-end`, and `paused`, `resumed`, `stopped` with ticket `-`), the
   last must be `run-start` or `resumed`. If the file is missing or the last is another
   one, stop with `merge-ticket: no active build run; merges happen only inside a
   build run`, so a misfired load never merges anything. Then call `CI status` on `INT`;
   `pass` or `none` goes on. On `fail`, or when the run log's last `dev-broken` line has
   no later `dev-fixed`, follow [dev-broken.md](dev-broken.md) and merge only its fix
   ticket, otherwise a second merge lands on a broken base. On `pending`, stop and
   retry on the next pass, so that a break is pinned to one merge.
2. **Read the ticket.** `get ID`. Its state must be `verifying`; anything else means it
   is mid fix round, blocked or already merged, so stop and say which.
3. **Pin the commit.** Fetch, then set `C` to the head of `BR` on the remote. Read
   `RUN/evidence/ID/C/verdict.md`. If it is missing, the worker pushed after the verdict
   or no verifier ran on `C`: stop and start a verifier on `C`, never merge an
   unverified commit.
4. **Merge checklist.** Go through every item of [checklist.md](checklist.md) and note
   pass or the reason it stops. Any stop ends the run with the ticket left in
   `verifying` and a run-log line saying why, so the next pass doesn't retry blindly.
   The checklist also decides the outcome: `merged` or `taste pending`.
5. **Evidence on the ticket.** If the ticket has no `verdict` milestone naming `C` (short
   or full SHA), call `attach evidence ID` with the bundle path and the summary built from
   `verdict.md` (format in [checklist.md](checklist.md)), so the ticket says what was
   verified before it says merged.
6. **Sync `INT` in `MAIN`.** `MAIN` must have `INT` checked out and no uncommitted
   changes outside the tickets folder; otherwise stop, because the fast-forward in step
   9 could fail halfway. Fast-forward `MAIN`'s `INT` to the remote's; if they have
   diverged, stop and report (never reset). Set `BASE` to `MAIN`'s `INT` head.
7. **Rebase in a scratch worktree.** Remove any leftover `stax-merge-` worktree from an
   interrupted run (it is scratch and detached). Add one detached at `C`, copy in the
   `worktree.copy` files with the helper and rebase onto `BASE`. Never check out `BR`
   there: the worker's branch stays as verified. On a conflict go to **Conflicts** below.
8. **Re-run the checks** in the scratch worktree: the commands the verifier's
   `## Formal checks` section names, else the formal-checks step of the project's
   verify skill. If neither names a command, stop and ask the owner; never guess one.
   If a check fails, run the same check on `BASE` in a second scratch worktree: failing
   there too means dev is broken ([dev-broken.md](dev-broken.md)); passing there means
   the ticket breaks on the new base, so treat it like a conflict (send the output back).
9. **Land it.** Set `R` to the scratch head. Push `R` to `INT` on the remote as a plain
   push: git refuses anything but a fast-forward, which is exactly the guarantee wanted.
   If it is refused, fetch: when the remote `INT` moved, remove the scratch worktree and
   go back to step 6; when it still equals `BASE`, the host refuses direct pushes, so
   stop and report instead of retrying. Then fast-forward `MAIN`'s `INT` to `R`. With no
   remote, only the fast-forward.
10. **Record.** With actor `coordinator`:
    - outcome `merged`: `set state ID merged`, reason `<R short> on INT`;
    - outcome `taste pending`: `set state ID "taste pending"`, reason
      `merged into INT as <R short>, waiting for the owner`;
    - over an accepted FAIL, the reason adds `merged over the round-<n> FAIL as the owner
      decided in advance (<where recorded>); follow-up <id>`.
    Append the run-log line `<ts> merged ID <R short> on INT (base <BASE short>)`,
    adding `, taste pending` when flagged. The base is what a revert needs later.
11. **Apply the hand-off note** (`<docs.handoffs>/ID.md`, now on `INT`), so shared docs
    never drift from merged code (W10):
    - each doc in `## Docs to update`: read it, then one `write note` with the whole new
      content per note, gathering every change to that note from this hand-off first;
      if the re-read differs, the write was lost: write again once, then stop and report;
    - each item in `## Follow-ups`: `create` it as [checklist.md](checklist.md) says
      (state `proposed`), unless a ticket already covers it; log `proposed <new id>
      follow-up from ID`;
    - each item in `## Decisions that can't be built as written`: run-log
      `needs-decision ID <the decision> - recommended: <the note's alternative>`.
12. **Commit the bookkeeping** (plain-files tickets or repo docs only). In `MAIN`, stage
    by name only the ticket file, the files of tickets created in step 11 and the docs
    written in step 11 (never `git add -A`, which would sweep in locks and other
    tickets' half-written state), commit `Merge ID` and push `INT` (plain push).
13. **Clean up**, in this order, so nothing that still holds unmerged work is deleted:
    - remove the scratch worktree;
    - check that `INT` holds every commit of `C` (`git cherry` prints nothing or only
      `-` lines); if not, stop: the branch has work that did not land;
    - delete `BR` on the remote, then every worktree of the ticket (on `BR`, or detached
      at a commit that has a folder under `RUN/evidence/ID/`), then the local `BR`; a
      worktree locked by a running agent is left alone and reported.
14. **Report** in at most 5 lines: `ID merged as <R short>` (or taste pending, with the
    taste items to try), docs written, tickets proposed, anything skipped and why.
    A merge frees no worker slot (the worker stopped when it handed off); free slots
    come only from `/ax:build`'s `SLOTS`, never from merge events.

## Conflicts

The coordinator never resolves a conflict, because it never writes code (P3).

1. Before aborting, save the list of conflicting files and the conflict hunks to a file
   in a temporary folder outside the repo; then abort the rebase and remove the scratch
   worktree. Aborting first loses the conflict the worker needs to see.
2. **Every conflicting file is inside the ticket's `owns`:** leave `ID` in `verifying`
   (it holds no worker slot), append `failed ID merge conflict rebasing <C short> onto
   <BASE short>: <files>` (no conflict event exists; `failed` is the closest) and report
   the saved file's path. Never set state or restart the worker here: `/ax:build`
   relaunches it through its "Recount, then launch" (pause guard and `SLOTS --for ID`
   first, then `set state ID "in progress"`, reason `rebase conflict: <files>`), so a
   conflict never starts a worker over the limit or after a pause. A new verifier then
   runs on the new commit; the conflict does not count as a failed verification round.
3. **Any conflicting file is outside `owns`:** another ticket's change meets this one,
   and only the owner or a re-plan settles who owns it. `set state ID blocked` (reason
   `conflict with <other ticket> in <files>`) and append `needs-decision ID <files>
   conflict with <other ticket> - recommended: <which ticket should own the file>`.
4. A failing check from step 8 that passes on `BASE` takes route 2 with the failing
   check's output attached instead of the hunks, logged as `failed ID merge check fails
   rebasing <C short> onto <BASE short>: <check>`.

## Example

```text
get ACME-12                     -> verifying, claimed_by t/ACME-12-search-box
verdict RUN/evidence/ACME-12/3f2a9c1e.../verdict.md -> pass, tampering clean, 1 taste
rebase 3f2a9c1 onto dev 8be41d0 in stax-merge-ACME-12 -> clean; npm test -> pass
push a71be04 -> origin dev      (fast-forward)
set state ACME-12 "taste pending" coordinator "merged into dev as a71be04, waiting for the owner"
run log: 2026-11-10T12:45Z merged ACME-12 a71be04 on dev (base 8be41d0), taste pending
write note docs/architecture.md; create "Orders table flickers on resize"; commit "Merge ACME-12"; delete t/ACME-12-search-box
```
