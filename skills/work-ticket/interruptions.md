# Interruptions and later rounds

Names (`ID`, `BRANCH`, `INTEGRATION`, `JOB`) are those of SKILL.md. Every case except a
lost claim ends the same way: work in progress committed on `BRANCH` and pushed, so that
a later job can continue from the branch alone.

## Restart or resume from the branch
The coordinator queued you again on tickets that already have a branch, or the runtime
gave you a RESUMING brief after a crash, a network error or a usage limit.
1. `get ID` and read its milestone log, the hand-off note on `BRANCH` if any,
   `git status` and `git log origin/INTEGRATION..HEAD`, so you continue instead of redoing.
2. `git fetch origin`, then bring the worktree level with `origin/BRANCH` without
   rewriting anything: `git merge --ff-only origin/BRANCH` (it fails when local commits
   were never pushed: push them first). Never claim: the coordinator renewed the claim.
3. Continue from the first unfinished step of SKILL.md, steps 6 to 12. A batch: continue
   with the first ticket whose commits are not all there.

## Fix round (after review)
The autopilot queued you because the independent review said "fix first"; your brief
names the review file.
1. Read it in full: the blocking findings first. You never get the reviewer's reasoning
   beyond it, and you don't need it.
2. For each blocking finding, add or tighten a test that reproduces it, see it fail,
   then fix the code. Never change an existing test's expectation to match your code;
   if you believe the reviewer misread an item, say so in the report instead.
3. Non-blocking findings: fix the one-liners; write off the rest in the PR body's
   `## Written off` section with the reason. Never create a ticket.
4. Catch up only on overlap or conflict ([checks.md](checks.md), "Overlap"), run the
   targeted checks, push, add a "Review fixes" section to the PR body, and watch CI to
   the end. Update the hand-off note rather than writing a second one.

## Red CI after hand-off
A check failed on your PR. Read its log, reproduce the failure with the targeted test in
a test slot, fix it with a new commit, push and watch CI again. A failure in a file
outside `owns`, or one that also fails on `origin/INTEGRATION`: SKILL.md step 13, since
it is not yours to fix.

## Catch-up
The autopilot queued you because the PR is reviewed and green but behind `INTEGRATION`
with overlapping files, a conflict or a risky path.
1. `git fetch origin`, then `git merge --no-edit origin/INTEGRATION`: a merge commit,
   never a rebase or a force-push, so the review stays valid for your commits.
2. Resolve conflicts only in files under `owns`, keeping both sides' behaviour. A
   conflict in another ticket's file: `git merge --abort`, then SKILL.md step 13.
3. Regenerate lockfiles and generated files with their tool; never merge them by hand.
4. Run the targeted tests for what the merge touched, push, watch CI to the end, and add
   a "Catch-up with INTEGRATION" line to the PR body saying what overlapped.

## Pause
The owner pauses the run: nothing new is launched, and you finish the step you are on.
If you must stop mid-work, finish or undo the current edit, update the hand-off note
("Not built" says what is open), commit with a message starting `WIP:` and push, so the
next job continues from the branch. You change no ticket state for a pause.

## Lost claim
`heartbeat` or any ticket write fails because you are not the holder: another worker has
taken the ticket over. Commit what you have locally but do not push, since the new
holder may be pushing `BRANCH`; report the local commit and stop at once. Never claim
again on your own, since two workers on one ticket overwrite each other.
