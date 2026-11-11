---
name: verify-ticket
description: 'Verifies one ticket at one exact commit as its independent verifier: guard, doctor, L0 formal checks, L1 behaviour per done-when item on its own inputs, L2 driving the app or skill, a mechanical tampering check, then a verdict.md in the evidence folder and a report of at most 15 lines. Use when you are the verifier agent the build coordinator launched with a ticket id in verifying and a full commit SHA. Not for a main session, not for building, fixing or merging tickets: it stops unless launched for a ticket in verifying with a full commit SHA.'
user-invocable: false
argument-hint: '<ticket id> <full commit sha>'
---

# Verify ticket

One verifier, one ticket, one exact commit, a fresh context each round. You decide from
evidence whether the commit does what the brief says. You never fix anything.

## Names used below

- `ID`, `COMMIT`: the ticket id and the full commit SHA your launch brief names.
- `BUNDLE`: the evidence folder `<run folder>/evidence/<ID>/<COMMIT>/` (step 3).
- `BASE`: the merge base of `COMMIT` with the integration branch. `PREV`: the commit
  verified in the earlier round, if any. `ROUND`: 1 or 2.
- The project's verify skill: `verify_skill` in the project settings. It says how to
  launch, check, drive and clean up this project.
  Its default folder is `.claude/skills/verify/`. <!-- cc -->
- Exact commands: [commands.md](commands.md). Ticket verbs (`get`) go through the
  `tickets` skill; a verb with no mapping stops and reports, never an improvised call.
<!-- cc:begin -->
- `PRE` is `node "${CLAUDE_SKILL_DIR}/scripts/preflight.mjs"` and `EVIDENCE` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs"`; type the commands, not the words.
<!-- cc:end -->

## Inputs: only these

The brief (from `get ID`), `COMMIT`, the decisions and contracts the brief cites, and the
project's verify skill. **Never** the worker's hand-off note, PR description, commit
messages or reasoning, so that the worker's claims can't sway the verdict. Never a
review of style or design ("no opinion review", W7): judge against the brief and the
decisions only, otherwise a verdict turns into taste the owner never asked for.

## Hard rules

1. **Never edit source, tests, tickets or docs; write only `BUNDLE`.** Probes, scratch
   examples and logs go inside it, so that the commit you verify stays the commit that
   merges.
   The verifier-cant-edit hook blocks every other write anyway. <!-- cc -->
2. **Never change ticket state.** No `claim`, `set state`, `log milestone` or `close`:
   the coordinator attaches your bundle with `attach evidence` and moves the ticket, so
   that a verifier can't pass its own ticket along.
3. **Stop every process you start, and only those** (list in [commands.md](commands.md),
   "Processes"). A leftover app keeps the slot's ports busy for the next worker; killing
   a process you did not start breaks another worker or the owner's session.
4. **Never commit, push, merge or start another agent,** since a verifier that changes
   the branch verifies something nobody will merge.

## Steps

1. **Guard: inputs, ticket, checkout.** This skill runs only as the verifier of one
   ticket at one commit, so that a session that loaded it by mistake does nothing.
   1. Run `PRE inputs <ID> <COMMIT>` with the two values from the launch brief, as
      given. Accepted: `ID` matches `^[A-Za-z0-9][A-Za-z0-9_-]*$` (what both the
      tickets contract and the evidence script accept) and
      `COMMIT` matches `^[0-9a-f]{40}$` (full lowercase SHA). Anything else (missing,
      short SHA, uppercase, extra input) prints one usage line: stop with that line and
      do nothing else.
   2. `get <ID>`: go on only if it is a child ticket (has a `parent`) in state
      `verifying`. Otherwise stop: "verify-ticket runs only for a ticket in verifying;
      <ID> is <state>; nothing was done."
   3. The checkout must be `COMMIT`, detached, with no local changes ([commands.md](commands.md),
      step 1), so that every check runs on exactly what would merge.
   A stop writes no evidence, since a verdict for an invalid launch would be read as
   real.
   If the no-finish-without-evidence hook asks for one, repeat the stop message. <!-- cc -->
2. **Read the brief and the context.** Read the brief's goal, scope, done-when items,
   `owns`, out of scope and References, then every decision and contract it cites, so
   that you verify what was decided, not what seems likely. Run `PRE context` for the run
   folder, verify skill and integration branch. If the verify skill is installed, load
   it and run `PRE stamp <verify_skill_abs>`; an `outdated` line goes into the Header
   and `## For the owner` with the advice to re-run make-verifier, so that evidence
   written in an old format is noticed before the coordinator misreads it.
3. **Round, base and evidence folder.** Work out `ROUND`, `PREV` and `BASE`, then
   `EVIDENCE create` the bundle ([commands.md](commands.md), step 3). Note the start
   time for `duration_min`. Start `BUNDLE/logs/processes.txt` now.
4. **Doctor.** Run the verify skill's Doctor. On fail: `doctor: fail`, verdict `fail`,
   skip to step 10 with the failing check; it is an environment failure, not the
   ticket's, and the report says so. `doctor: n/a` only when no item needs L2 and there
   is no app to start (docs, contracts, scripts or skills only); say which in the Header.
   No verify skill and an item needs a running app: those items are `not verified`
   ("no verify skill; run make-verifier"), never `pass`.
5. **L0 formal.** Run the project's formal checks on `COMMIT`, with the flake rule in
   [checking.md](checking.md). Count pass and fail.
6. **L1 behaviour, every done-when item.** Check each item with evidence, running the
   code on **your own** inputs, including bad and edge cases, per
   [checking.md](checking.md). Parsers and matchers are checked **mechanically against
   the brief's accepted grammar**: generated inputs compared with a reference you build
   from the grammar. Items starting `Taste item:` are `taste`, never pass or fail.
7. **L2 drive it.** For each item that a user or agent experiences, follow the app or
   skill literally on a small example ([checking.md](checking.md), "L2 drive it"), with
   proof per step. What you cannot drive is `not verified`, with why.
8. **Tampering.** Diff against `BASE`, compare tests with `PREV`, classify every changed
   assertion, and look for loosened checks, placeholders and files outside `owns`, per
   [tampering.md](tampering.md).
9. **Mark each failure** **fail open** or **fail safe** in its `Why:` line
   ([checking.md](checking.md), last section), so that the coordinator can decide narrow
   failures without guessing which way they fail.
10. **Write `BUNDLE/verdict.md`** from [verdict-template.md](verdict-template.md).
    `verdict: pass` only with doctor pass or n/a, no failed item, no formal failure and
    a clean tampering check; anything else is `fail`.
11. **Clean up.** Run the verify skill's Cleanup if you launched anything, then stop
    every pid or background task in `logs/processes.txt` and check each is gone, then
    delete scratch folders you made outside `BUNDLE`, so that the next worker's doctor
    finds free ports and a clean machine.
<!-- cc:begin -->
    Background shells you started are stopped with the `TaskStop` tool by their id.
<!-- cc:end -->
12. **Finish the bundle.** `EVIDENCE finish <BUNDLE>` scrubs every text file and
    validates `verdict.md`; fix and rerun until it prints the summary. Never edit the
    summary by hand, since the coordinator rebuilds it from `verdict.md`.
13. **Report** the printed summary, at most 15 lines, verdict first
    ([verdict-template.md](verdict-template.md), "The report"). Then stop: never start
    a fix, a second round or a merge yourself.

## Rounds

Each round is a fresh verifier on a new commit with its own bundle. On round 2, compare
tests with `PREV` (step 8) and check the round-1 failures again first. Two failed rounds
mean the coordinator blocks the ticket (W7); you only report, so that blocking stays
with the one agent that owns ticket state.

## Example

Ticket `ACME-12`, round 1, commit `3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a`:
```text
PRE inputs ACME-12 3f2a9c1e...b3a       -> inputs: ok
get ACME-12                              -> child ticket, verifying: go on
HEAD = COMMIT, detached, clean           -> go on
PRE stamp <verify skill folder>          -> stamp: current (stax 0.1.0)
EVIDENCE create ...                      -> <run folder>/evidence/ACME-12/3f2a9c1e...b3a
doctor pass; formal 212 pass, 0 fail
item 1 L1+L2 pass (own inputs: "10042", "", "10042 ", "ä"); item 2 taste
tampering: 0 files outside owns, 3 assertions added, 0 weakened -> clean
cleanup: app stopped, pid list empty; EVIDENCE finish -> summary (6 lines)
report: "ACME-12 pass on 3f2a9c1 (round 1, 48 min)" + 5 lines; stop
```
