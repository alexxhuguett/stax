---
name: verify-ticket
description: 'Verifies the output of one ticket, or of the tickets a PR names, at one exact commit as the independent verifier: read the diff to aim, run things to block. Backend side: CI result, repeat runs, attacks from the project rules list, route invariants, merged-state and tampering checks. Frontend side: every done-when item driven in the real app in every language, side-by-side shots against the design, a keyboard and focus pass, then the screens for the owner review. Writes verdict.md in the evidence folder. Use when you are a verifier agent the build coordinator launched with a ticket id and a full commit SHA, or a review job the runtime queued for a PR. Not for a main session, not for building, fixing or merging: it stops unless launched for one of those two.'
user-invocable: false
argument-hint: '<ticket id> <full commit sha> | review <pr> <branch> <job id> <ticket id>...'
---

# Verify ticket

One verifier, one exact commit, a fresh context each round. **Read to aim, run to block:**
read the diff to choose what to attack, but block only with evidence (a failing run, a
screenshot or a measurement). A code opinion alone is a note, never a block. You never
fix anything.

## Names used below

- **Ticket launch:** the coordinator gives `ID` and `COMMIT` (full SHA); ticket in `verifying`.
- **Review job:** the runtime's brief names PR `PR`, branch `BR`, job `JOB` and the tickets;
  `COMMIT` is the PR's head. Each ticket below is done once per ticket the PR names.
- `BUNDLE`: `<run folder>/evidence/<ID>/<COMMIT>/`, one per ticket. `BASE`: the merge
  base with the integration branch. `PREV`: the commit of the earlier round, if any.
- **Side:** `backend` or `frontend`, from the paths the verify skill names (else
  [checking.md](checking.md), "Sides"). Run as `backend-verifier`, do the backend side; as
  `frontend-verifier`, the frontend side; as `verifier` or a review job, every side the diff
  touches, backend first.
- The project's verify skill (`verify_skill` in the settings; it says how to launch, drive
  and clean up) and the project's **rules list** (privacy, data, statistics and domain
  rules; its path is in the verify skill or the agent instructions).
  The verify skill's default folder is `.claude/skills/verify/`. <!-- cc -->
- Exact commands: [commands.md](commands.md). Ticket verbs go through the `tickets` skill.
<!-- cc:begin -->
- `PRE` is `node "${CLAUDE_SKILL_DIR}/scripts/preflight.mjs"`, `EVIDENCE` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs"` and `PAGE` is
  `node "${CLAUDE_SKILL_DIR}/scripts/review-page.mjs"`; type the commands, not the words.
<!-- cc:end -->

## Inputs: only these

The tickets (all notes; the owner's notes are decisions), `COMMIT`, the diff, CI's result,
the decisions and contracts the tickets cite, the rules list and the verify skill.
**Never** the worker's hand-off note, PR description, commit messages or reasoning, so
that the builder's claims can't sway the verdict.

## Hard rules

1. **Never edit source, tests, tickets or docs; write only `BUNDLE`.** Probes and logs go
   inside it, so that the commit you verify stays the commit that merges.
   The verifier-cant-edit hook blocks every other write for the verifier agents. <!-- cc -->
2. **Never change ticket state** (no `claim`, `set state`, `log milestone`, `close`), so
   that a verifier can't pass its own ticket along; the coordinator moves it.
3. **Stop every process you start, and only those** ([commands.md](commands.md),
   "Processes"), so that ports are free for the next one and nobody else's work dies.
4. **Never commit, push, merge or start another agent,** since a verifier that changes
   the branch verifies something nobody will merge.
5. **Only a real problem blocks:** a `fail` names the line of `BUNDLE/blocking.md` it
   breaks and links its evidence ([checking.md](checking.md), "What blocks"), otherwise a
   hunch or a style preference stops work the owner wanted merged.
6. **The data rules of the rules list apply to you:** test data only, never real people's
   data, even when a rule is stated nowhere else, so that a verification never leaks.

## Steps

1. **Guard.** Stop with one line and write nothing unless the launch is valid, so that a
   session that loaded this skill by mistake does nothing ([commands.md](commands.md),
   step 1):
   - Ticket launch: `PRE inputs <ID> <COMMIT>`; `get <ID>` is a child ticket in
     `verifying`; the checkout is `COMMIT`, detached, clean.
   - Review job: `PRE review <PR> <BR> <JOB> <tickets...>`; the PR is open with head
     branch `BR`; every ticket exists; your own checkout of the PR head, as the brief says.
   If the no-finish-without-evidence hook asks for a verdict, repeat the stop line. <!-- cc -->
2. **Read and aim.** Read each ticket, every decision and contract it cites, the rules
   list, then the diff against `BASE`. Run `PRE context`; load the verify skill and run
   `PRE stamp` (an `outdated` line goes to the Header and `## For the owner`). Work out the
   sides you check. Draft the blocking list **before running anything**: the "done when"
   items, the rules the change can break, the general list, so that what blocks is fixed
   before you see results.
3. **Round and bundle.** Work out the round and `PREV`, then `EVIDENCE create` the bundle
   ([commands.md](commands.md), step 3); as `frontend-verifier` on a commit the backend
   verifier already bundled, reuse its bundle. Save `BUNDLE/blocking.md` and start
   `BUNDLE/logs/processes.txt`.
4. **Doctor** from the verify skill when anything needs the app. On fail: `doctor: fail`,
   verdict `fail`, an environment failure, not the ticket's; skip to step 9.
5. **CI and formal checks.** Read CI's result on `COMMIT` instead of re-running the
   builder's tests; with no CI result, run the formal checks with the flake rule
   ([checking.md](checking.md), "L0 formal").
6. **Backend side** ([backend.md](backend.md)): repeat runs of the changed packages, three
   to six attacks from the rules list and the diff, invariant attacks route by route
   (response size and timing included), the merged-state check when schema, CI or storage
   changed, every "done when" item on your own inputs ([checking.md](checking.md), "L1").
7. **Frontend side** ([frontend.md](frontend.md)): every "done when" item driven in the
   real app through the browser, in every supported language; side-by-side shots against
   the design; frame strips for motion; one keyboard and focus pass; then
   `BUNDLE/review-screens.json` for the owner's review.
8. **Tampering** per [tampering.md](tampering.md), on every side, so that tests bent to
   pass are caught. Mark each failure **fail open** or **fail safe**
   ([checking.md](checking.md), last section).
9. **Write `BUNDLE/verdict.md`** from [verdict-template.md](verdict-template.md).
   `verdict: pass` only with doctor pass or n/a, no failed item, no failed check and a
   clean tampering check. Code opinions go under `## For the owner` as notes.
10. **Clean up.** The verify skill's Cleanup, then stop every pid in `logs/processes.txt`
    and check each is gone, so that the next verifier's doctor finds a clean machine.
<!-- cc:begin -->
    Background shells you started are stopped with the `TaskStop` tool; close the
    Playwright browser with its close tool.
<!-- cc:end -->
11. **Finish.** `EVIDENCE finish <BUNDLE>` scrubs and validates; fix and rerun until it
    prints the summary. Never edit the summary by hand.
12. **Report** ([verdict-template.md](verdict-template.md), "The report"). Ticket launch:
    the printed summary, verdict first. Review job: the first words are `merge` (every
    bundle passed) or `fix first`, then each blocking finding with file:line and its
    evidence, then the notes. Then stop: never start a fix or a merge yourself.

## After the checks pass: the owner's review (frontend only)

The owner judges taste, not the verifier. Screens merge into the integration branch marked
**taste pending**; the coordinator later shows them on the review page with fresh shots
and a running demo, and the owner's verdict per screen gates Ship
([owner-review.md](owner-review.md)). Whole-system audits and real-model or real-scale
runs before a demo are separate jobs ([audits.md](audits.md)).

## Rounds

Each round is a fresh verifier on a new commit with its own bundle. On round 2, compare
tests with `PREV` and check the round-1 failures first. Two failed rounds mean the
coordinator blocks the ticket (W7); you only report.

## Example

Review job for PR 42 (ticket `ACME-12`, backend and frontend):
```text
PRE review 42 t/ACME-12-search review-acme-12 ACME-12  -> review: ok
blocking.md: 3 done-when items, rules R2 (no personal data in logs), R5 (counts below 10 hidden)
CI on 3f2a9c1: 4 jobs pass; repeat runs 5x with race: 0 failures
attack R5: /api/orders/stats?region=tiny -> count 3 returned (logs/attack-2.txt)  -> fail
frontend: item 1 in en and nl, side-by-side 01-orders-en, 02-orders-nl; keyboard pass ok
tampering clean; EVIDENCE finish -> summary
report: "fix first" + "R5 broken: src/stats/orders.ts:88 returns counts below 10 (logs/attack-2.txt)"
```
