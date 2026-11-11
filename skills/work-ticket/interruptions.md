# Interruptions and later rounds

Names (`ID`, `BRANCH`, `INTEGRATION`) are those of SKILL.md. Every case except a lost
claim ends the same way: work in progress committed on `BRANCH` and pushed, so that a
later session can continue from the branch alone.

## Pause
The coordinator asks you to reach a safe checkpoint (the owner leaves or loses network).
1. Finish or undo the edit you are in the middle of, so that the commit builds.
2. Write or update the hand-off note (format as in SKILL.md step 12; open work under
   "Not built"), so that the next session knows where you stopped without this chat.
3. Commit everything on `BRANCH` with a message starting `WIP:`, then
   `git push -u origin BRANCH` if the network allows. A commit that exists only in this
   worktree is lost if the worktree is removed.
4. Report where you are: last commit, the step you were on, what is next. The
   coordinator marks the ticket `paused`; you change no ticket state yourself.
5. Stop.

## Lost claim
`heartbeat` or any ticket write fails because you are not the holder: another worker has
taken the ticket over. Commit what you have locally but do not push, since the new
holder may be pushing `BRANCH`; report the local commit and stop at once. Never claim
again on your own, since two workers on one ticket overwrite each other.

## Restart or resume from the branch
The coordinator relaunches you on a ticket that already has a branch.
1. `get ID` and read its milestone log, the hand-off note on `BRANCH` if any, and
   `git log origin/INTEGRATION..origin/BRANCH`, so that you continue instead of redoing.
2. `git fetch origin && git checkout BRANCH && git pull --ff-only`. Never claim: the
   coordinator renewed the claim before relaunching you, and step 1 has checked it.
3. Continue from the first unfinished step of SKILL.md, steps 6 to 12.

## Verification fix round
The ticket comes back `in progress` with a failing verdict (at most two fix rounds).
1. Read the verdict summary in the ticket's milestone log (`get ID`): the failing items
   and why. You never get the verifier's reasoning, and you don't need it.
2. For each failing item, add or tighten a test that reproduces the failure, see it
   fail, then fix the code. Never change an existing test's expectation to match your
   code; if you believe the verifier misread an item, say so in the report instead.
3. Repeat SKILL.md steps 9 to 12. Update the hand-off note (`base`, `date`, what
   changed) rather than writing a second one.

## Merge conflict sent back
The coordinator could not rebase your branch onto `INTEGRATION`.
1. `git fetch origin && git rebase origin/INTEGRATION`.
2. Resolve conflicts only in files under `owns`. A conflict in another ticket's file:
   `git rebase --abort`, then SKILL.md step 13, since the coordinator decides those.
3. Regenerate lockfiles and generated files with their tool; never merge them by hand.
4. Repeat SKILL.md steps 9 to 12; verification runs again on the new commit.
