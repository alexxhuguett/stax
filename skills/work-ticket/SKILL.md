---
name: work-ticket
description: 'Builds one claimed ticket, or a batch of small related tickets on one branch, end to end as its worker: guard, brief checks, tests first, small commits that name their ticket, targeted checks in a runtime test slot, push, a PR (a draft for a batch, marked ready once), CI as the full gate, hand-off note and a short report. Use when you are the worker job the build coordinator queued for a ticket or batch in its own worktree, including a restart, a fix round or a catch-up. Not for a main session, and not for choosing, verifying or merging tickets: it stops unless the tickets are claimed by this worker.'
user-invocable: false
---

# Work ticket

One worker job, one ticket or one batch, the job's own git worktree. You build and run
targeted checks; CI runs everything; an independent verifier decides whether it merges.

## Names used below

- `ID` (or, for a batch, the ids in order), `BRANCH`, `JOB` (the job id) and the worktree:
  from your brief. The coordinator has claimed each ticket with `BRANCH` as holder and
  created the worktree on `BRANCH`. Never make any of them up: without them step 1 stops.
  `BRANCH` is your actor for every ticket write, otherwise your writes are refused.
- `INTEGRATION`: `branches.integration` in the project settings (default `dev`). `RUN`:
  the run folder from your brief.
- `MAIN`: the main checkout, the path that `node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs"` prints; type it literally in later commands, since the hooks block git with `$(...)`. <!-- cc -->
- Project settings: `.stax/config.yml` in the repo, else
  `<claude config dir>/stax/projects/<project>.yml`; read them once at step 1.
- Ticket verbs (`get`, `heartbeat`, `log milestone`, `set state`, `link PR`), docs verbs
  (`write note`) and code-host verbs (`open PR`) go through the `tickets` skill and the
  project's adapter. A verb with no mapping: stop and report, never improvise.

## Hard rules (read before step 1)

1. **Never edit, skip or delete a test, or change its expected value, to make it pass.**
   A test you believe is wrong: stop and report it, so the owner decides; otherwise the
   verifier's tampering check fails the PR.
2. **No placeholders**: no `TODO`, stub, fake return value or "not implemented" in what
   you hand off, since the verifier counts every one as a failure.
3. **Stay inside `owns`** (of the batch's tickets together), plus the hand-off notes. Need
   anything else: stop and report (step 13), so that two jobs never edit one file.
4. **Tickets only through ticket verbs, and never a new ticket.** Never edit, create or
   commit a ticket file. A gap you find is fixed in this PR or written off in its
   `## Written off` section with the reason; a follow-up ticket is never the answer.
5. **Never touch other branches.** Push only `BRANCH`; never push, merge into, rebase or
   force-push `INTEGRATION`, the production branch or another branch. Never rebase
   `BRANCH` either: catching up is a merge of `origin/INTEGRATION` in. Merging PRs belongs
   to the autopilot and the coordinator.
6. **No AI attribution** in commits, PR text, code comments or docs, and no secrets or
   personal data in anything you write, since the repo or tracker may be public.
7. **A decision you can't build as written** is never worked around in code: stop and
   report it with a recommended alternative (step 13), so that the owner decides.

## Steps

1. **Guard: only check, never claim.** Stop if the brief does not name the tickets,
   `BRANCH` and `JOB`. `get` each ticket (read only); go on only if every one has a
   `parent`, is `in progress` and has `claimed_by` equal to `BRANCH`, and `git rev-parse
   --abbrev-ref HEAD` prints `BRANCH`. Otherwise write nothing and say: "work-ticket runs
   only as the worker of a claimed ticket; nothing was changed. To build tickets, start a
   run with `/ax:build <parent ticket>`." Never claim to get past this: claims belong to <!-- cc -->
   the coordinator.
2. **Read the brief** of each ticket (`get`), the project's agent instructions file (for
   example `AGENTS.md`), its start-here note (`read start-here`), its data rules and
   every decision and doc the brief's References name, so you build to what was decided.
3. **Check each brief** against [brief-checks.md](brief-checks.md). A failed check stops
   that ticket (step 13); in a batch, finish the others and say so.
4. **Start or continue.** `git fetch origin`. If `origin/BRANCH` exists, this is a
   restart: follow [interruptions.md](interruptions.md). Otherwise check `git merge-base
   --is-ancestor HEAD origin/INTEGRATION` exits 0, so you never build on stale code.
5. **Copy untracked files** (`worktree.copy`) from `MAIN` with the helper, which prints
   paths only; never `cp`, read or `git add` them, since they may hold credentials:
   `node "${CLAUDE_PLUGIN_ROOT}/skills/tickets/scripts/worktree-copy.mjs" --main <MAIN> --to <your worktree>`; a non-zero exit stops you (step 13). <!-- cc -->
6. **Baseline, targeted:** before any change, run the tests of the area you will change
   (inside a test slot, [checks.md](checks.md)). They fail on clean code: stop (step 13)
   with "integration branch broken: <failing test>", so your work is not blamed for it.
7. **Tests first.** For each machine-checkable "done when" item, write the test that
   proves it, run it and see it fail for the right reason, then commit the tests.
8. **Build in small commits.** One logical change per commit, message in the imperative
   and starting with its ticket id (`ACME-12: Add search box`), so progress shows per
   ticket and `git bisect` can follow it. During long steps send `heartbeat ID BRANCH`
   about every 15 minutes for the ticket you are on, otherwise the lease expires.
   **Batch mode** (several tickets): [batch.md](batch.md), which adds the draft PR after
   the first commit and the order of work.
9. **Targeted checks** per [checks.md](checks.md): format, lint or vet, and the tests of
   what you changed, inside a test slot; plus the app driven per item when an item needs
   it. Never the full suite locally unless the brief says the machine is idle: CI runs it.
10. **Review your own diff** with `git diff origin/INTEGRATION...HEAD --stat` and then in
    full: only `owns` paths, no ticket files, no placeholders, no debug output, no
    weakened test, no secrets. This is the verifier's tampering check run early.
11. **Catch up only when needed.** Merge `origin/INTEGRATION` in (never rebase) only when
    the code host reports a conflict or your files overlap its new commits
    ([checks.md](checks.md), "Overlap"); then re-run step 9's checks on what the merge touched.
12. **Hand off**, in this order (formats in [handoff.md](handoff.md)):
    1. Write the hand-off note at `<docs.handoffs>/ID.md` for each ticket. With
       `docs.location: repo` commit it on `BRANCH`; otherwise `write note`.
       The no-finish-without-evidence hook blocks a finish with no valid note. <!-- cc -->
    2. `git push -u origin BRANCH` (never `--force`), then `heartbeat ID BRANCH`.
    3. `log milestone ID built "pushed <short sha>" BRANCH` for each ticket.
    4. With a code host: `open PR` from `BRANCH` into `INTEGRATION` (a batch marks its
       draft ready instead, [batch.md](batch.md)), then `link PR ID <url> BRANCH` per
       ticket. Without one: `link PR ID BRANCH BRANCH`.
    5. **Watch the PR's CI to the end;** fix any red check with a new commit and push, so
       the autopilot sees green and queues the review. CI is the full gate.
    6. `set state ID verifying BRANCH` for each ticket: the last ticket write.
    7. Send the report ([handoff.md](handoff.md)) and stop. Never start a review or merge.
13. **Stop and report** on an out-of-scope need, a decision you can't build as written, a
    wrong-looking test, a failed baseline or a failed brief check. Once you have commits,
    write or update the hand-off note ("Not built" says what is open), commit it with
    your work in progress and push, so the next job starts from the branch and the note.
    Then `set state ID blocked BRANCH` with a one-line reason (required) stating the
    question and your recommended answer, and send the report, its "Needs the owner"
    line with 2 to 4 answers ([handoff.md](handoff.md)). Never widen the scope.

## Interruptions and later rounds

A restart, a fix round, a catch-up or a red CI after hand-off: follow
[interruptions.md](interruptions.md). The short rule: commit work in progress on
`BRANCH` and push before you stop, so that nothing exists only in this session.

## Example

Ticket `ACME-12`, branch `t/ACME-12-search-box`, job `build-acme-12`, integration branch `dev`:
```text
get ACME-12 -> child, in progress, claimed_by t/ACME-12-search-box; HEAD on that branch: go on
brief checks pass; area tests pass in slot test-cpu-1 (taken and released in one command)
commit "ACME-12: Add orders-search tests" (fail as expected), "ACME-12: Add search box"
targeted checks pass; no overlap with new dev commits: no merge
commit work/handoffs/ACME-12.md; push; open PR; CI green; set state verifying; report
```
