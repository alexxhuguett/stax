---
name: work-ticket
description: 'Builds one claimed ticket end to end as its worker: guard, brief checks, branch from the latest integration branch, baseline check, tests first, small commits, self-check, rebase, push, hand-off note and a short report. Use when you are the worker agent the coordinator launched for one ticket in its own worktree, including when it sends that ticket back for a fix round, a merge conflict or a resume. Not for a main session, and not for choosing, verifying or merging tickets: it stops unless a ticket is claimed by this worker.'
user-invocable: false
---

# Work ticket

One worker, one ticket, a fresh session, the ticket's own git worktree. You build and
self-check; an independent verifier decides whether it passes.

## Names used below

- `ID` and `BRANCH`: the ticket id and the branch (`t/<id>-<slug>`, for example
  `t/ACME-12-search-box`) named in your launch brief. The coordinator has already
  claimed the ticket with `BRANCH` as holder. Never make up either one: without both,
  step 1 stops. `BRANCH` is also your actor for every ticket write, otherwise your
  writes and heartbeats are refused as coming from someone else.
- `INTEGRATION`: `branches.integration` in the project settings (default `dev`).
- `MAIN`: the main checkout, the path that `node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs"` prints; type it literally in later commands, since the hooks block git with `$(...)`. <!-- cc -->
- Project settings: `.stax/config.yml` in the repo, else
  `<claude config dir>/stax/projects/<project>.yml`; a key that is not set has the default
  from the settings contract. Read them once at step 1, so that later steps never guess.
- Ticket verbs (`get`, `heartbeat`, `log milestone`, `set state`, `link PR`),
  docs verbs (`write note`) and code host verbs (`open PR`) go through the `tickets`
  skill and the project's adapter. A verb with no mapping: stop and report, never
  improvise a tracker call.

## Hard rules (read before step 1)

1. **Never edit, skip or delete a test, or change its expected value, to make it pass.**
   If you believe a test is wrong, stop and report it with the test name and why, so
   that the owner decides; otherwise the verifier's tampering check fails the ticket.
2. **No placeholders**: no `TODO`, stub, fake return value or "not implemented" in what
   you hand off, since the verifier counts every one as a failure.
3. **Stay inside `owns`.** Change only files under the ticket's `owns` paths (plus its
   hand-off note). Need anything else: stop and report (step 13), so that two parallel
   tickets never edit one file.
4. **Tickets only through ticket verbs.** Never edit, create or commit a ticket file in
   your worktree; plain-files tickets live in the main checkout only and the verbs run
   there. A ticket file in your diff makes a second, diverging copy.
5. **Never touch other branches.** Push only `BRANCH`; never push, merge, rebase or
   force-push `INTEGRATION`, the production branch or another ticket's branch. Merging
   belongs to the coordinator, one merge at a time.
6. **No AI attribution** in commits, PR text, code comments or docs, and no secrets or
   personal data in anything you write, since the repo or tracker may be public and a
   blocked commit costs a round.
7. **A decision you can't build as written** is never worked around in code: stop and
   report it with a recommended alternative (step 13), so that the owner decides.

## Steps

1. **Guard: only check, never claim.** This skill runs only as the worker of a ticket
   the coordinator claimed for you, so that a session that loaded it by mistake changes
   nothing. Stop if the launch brief does not name both `ID` and `BRANCH`. Otherwise
   `get ID` (read only) and go on only if all three hold: it has a `parent` (a child
   ticket), `state` is `in progress`, and `claimed_by` equals `BRANCH`. In every other
   case (ticket not found, `approved` and unclaimed, another holder, any other state)
   stop: write nothing, claim nothing, and tell the user, naming what was missing:
   "work-ticket runs only as the worker of a claimed ticket; nothing was changed.
   To build tickets, start a run with `/ax:build <parent ticket>`; <!-- cc -->
   to see a ticket's state and holder, use `/ax:status <ticket>`." <!-- cc -->
   Never claim or edit the ticket to get past this step: claims belong to the coordinator.
2. **Read the brief** returned by `get ID`. Read the project's agent instructions file
   (for example `CLAUDE.md` or `AGENTS.md`), its start-here note (`read start-here`; if
   the project has none, the reading order the instructions file gives) and every
   decision and doc the brief's References name, so that you build to what was decided,
   not to what seems likely.
3. **Check the brief** against [brief-checks.md](brief-checks.md). Any failed check:
   stop (step 13) with the gap as the reason, so that nobody builds an unverifiable
   ticket.
4. **Branch from the latest integration branch.** A worktree may start on the
   production branch or an old commit. Run `git fetch origin`. If `origin/BRANCH`
   exists, this is a restart: follow [interruptions.md](interruptions.md) instead.
   Otherwise `git checkout -b BRANCH origin/INTEGRATION`, and check that
   `git rev-parse HEAD` equals `git rev-parse origin/INTEGRATION`, so that you never
   build on stale code.
5. **Copy untracked files** (`worktree.copy`) from `MAIN` with the helper, which prints
   paths only; never `cp`, read or `git add` them, since they may hold credentials:
   `node "${CLAUDE_PLUGIN_ROOT}/skills/tickets/scripts/worktree-copy.mjs" --main <MAIN> --to <your worktree>`; a non-zero exit stops you (step 13). <!-- cc -->
6. **Baseline check on clean code**, before any change: the Doctor and the fast formal
   checks from the project's verify skill (`verify_skill` in settings; for a repo
   without one, the check command its instructions file or README names; if neither names
   one, stop and report rather than invent a baseline). If it fails, stop
   (step 13) with the reason "integration branch broken: <failing check>", so that your
   work is not blamed for it and the coordinator starts a fix.
7. **Tests first.** For each machine-checkable "done when" item, write the test that
   proves it, run it and see it fail for the right reason, so that a test passing from
   the start can't hide a missing feature. Commit the tests.
8. **Build in small commits.** One logical change per commit, message in the imperative
   ("Add search box"), so that a reviewer and `git bisect` can follow it. Run the
   relevant tests after each change. During long steps send `heartbeat ID BRANCH` about
   every 15 minutes, otherwise your lease expires and the ticket looks abandoned.
9. **Self-check, L0 to L2.** L0: every formal check (types, lint, build, all tests).
   L1: every behaviour test for the done-when items. L2: drive the app per item with the
   project's verify skill, on your own ports and test database, when any item needs it
   (no verify skill: say so under "Not built"). Then run its cleanup, so that your ports
   and database are freed. Fix and repeat until all pass, so that the
   verifier's round is not spent on what you could have caught.
10. **Review your own diff** with `git diff origin/INTEGRATION...HEAD --stat` and then in
    full: only `owns` paths, no ticket files, no placeholders, no debug output, no
    weakened test, no secrets. This is the verifier's tampering check run early.
11. **Rebase.** `git fetch origin && git rebase origin/INTEGRATION`. Resolve conflicts
    only inside `owns`; a conflict in another ticket's file is step 13. Re-run the
    step 9 checks after the rebase, so that you hand off what will actually merge.
12. **Hand off**, in this order (formats in [handoff.md](handoff.md)):
    1. Write the hand-off note at `<docs.handoffs>/ID.md`. With `docs.location: repo`
       commit it on `BRANCH`; otherwise `write note`. A worker never finishes without it.
       The no-finish-without-evidence hook blocks a finish with no valid note. <!-- cc -->
    2. `git push -u origin BRANCH` (`--force-with-lease` after a rebase of an already
       pushed branch; never plain `--force`), then `heartbeat ID BRANCH`.
    3. `log milestone ID built "pushed <short sha>" BRANCH`.
    4. With a code host (the adapter maps `open PR`): `open PR` from `BRANCH` into
       `INTEGRATION` with the ≤15-line summary, then `link PR ID <url> BRANCH`. Without
       one, the branch is the link: `link PR ID BRANCH BRANCH` (link, then actor).
    5. `set state ID verifying BRANCH`. This is the last ticket write, so that the
       coordinator only starts the verifier on a finished, pushed branch.
    6. Send the report (format in [handoff.md](handoff.md)) and stop. Never start the
       verifier yourself or merge.
13. **Stop and report** when you meet an out-of-scope need, a decision you can't build
    as written, a wrong-looking test, a failed baseline or a failed brief check. Once
    `BRANCH` exists (step 4), write or update the hand-off note ("Not built" says what is
    open), commit it with your work in progress and push, so that the next session
    starts from the branch and the note, not from this chat. Then `set state ID blocked BRANCH` with a one-line reason (required)
    stating the question and your recommended answer, and send the report. Never widen
    the scope yourself:
    anything new becomes a proposed ticket for the owner.

## Interruptions and later rounds

Pause, lost claim, a verification fix round, a merge conflict sent back, or a restart
from your branch: follow [interruptions.md](interruptions.md). The short rule: commit
work in progress on `BRANCH` and push before you stop, so that nothing exists only in
this session.

## Example

Ticket `ACME-12`, holder `t/ACME-12-search-box`, integration branch `dev`:
```text
get ACME-12 -> child ticket, in progress, claimed_by t/ACME-12-search-box: go on
brief checks pass (2 done-when items, 1 taste)
git fetch origin && git checkout -b t/ACME-12-search-box origin/dev
baseline: doctor pass, formal checks pass
commit "Add orders-search tests" (fail as expected), "Add search box" (pass)
self-check L0-L2 pass; rebase on origin/dev; checks pass again
commit work/handoffs/ACME-12.md; push; heartbeat
log milestone ACME-12 built "pushed 3f2a9c1" t/ACME-12-search-box
open PR -> link PR ACME-12 <url> t/ACME-12-search-box
set state ACME-12 verifying t/ACME-12-search-box; report; stop
```
