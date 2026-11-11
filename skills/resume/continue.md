# Continuing a paused ticket

Step 7 of SKILL.md, for one ticket `ID` with branch `BRANCH` and note item commit `SHA`.
Names (`MAIN`, `INT`, `CHECK`, `LOG`, `CTL`, `SLOTS`) are those of SKILL.md.

## 1. Find the work

- `git rev-parse --short BRANCH` in `MAIN` gives the local head (branches are shared by
  every worktree of the repo). `git ls-remote origin refs/heads/BRANCH` gives the
  remote head. Run each as its own command, never inside `$(...)`, which the command
  hooks block.
- `git worktree list --porcelain` in `MAIN` shows which worktree has `BRANCH` checked
  out, if any. That worktree is the worker's; it stays until the ticket is merged.
- The local head differs from `SHA` in the note: someone committed after the pause;
  tell the owner and continue from the local head, never from the older one.

## 2. Push what was committed offline

Only when the local head is ahead of the remote head (or the remote branch is missing):

| Situation | Who pushes | How |
|---|---|---|
| You still have the paused agent's id | the worker itself | it runs `CHECK` and pushes as the first thing after your resume message (section 3) |
| No agent (new session, or the agent is gone) | you, from the worker's worktree | `CHECK` with that worktree as the working folder; only if it passed, `git push origin BRANCH` there |

- This is the one push of a worker's branch the coordinator makes, and it pushes only
  commits the worker already made: never commit, amend, rebase or force-push, so the
  worker's work reaches the remote unchanged.
- `CHECK` fails: do not push. Continue the ticket anyway; the worker's brief says the
  check fails on its last commit, so it fixes that first.
- The push is refused as not a fast-forward: stop for this ticket and ask the owner,
  since someone else pushed to `BRANCH`.
- The push fails for the network: report it, keep the commit local and continue; the
  worker pushes after its next passing check.

## 3. Continue the work

1. Only after SKILL.md step 7's recount said `fit: ok`, then `set state ID "in
   progress"` (actor `coordinator`, which renews the lease) and `SLOTS --for ID` said
   `launch: ok`. Continue at once after that, or the ticket shows as claimed, not
   running; a ticket that got `wait` stays `paused` and gets none of this.
2. **Old agent available** (this session paused it): send it, with `SendMessage`, <!-- cc -->
   ```text
   Resume <ID> on <BRANCH>: the ticket is in progress again and held by your branch.
   If <BRANCH> has commits not on the remote, run <CHECK> and push only if it passed.
   Then send a heartbeat and continue from the first unfinished step.
   ```
   It keeps its context and its worktree, which is the cheapest and safest way back.
3. **No agent:** launch a new worker exactly as `/ax:build` launches one, with the <!-- cc -->
   Restart round line, plus:
   ```text
   Resumed from a pause: continue from <BRANCH> at <head>. <If CHECK failed:> The check
   fails on that commit: <first failure>; fix it first.
   ```
   Before the launch, if the worker's old worktree still has `BRANCH` checked out and
   `git status --porcelain` there is empty, run `git switch --detach` in it so the new
   worktree can check out `BRANCH`. If it is not empty, do not touch it: ask the owner,
   because those are edits nobody committed. Never remove the old worktree.
4. Log `CTL log --run-log LOG resumed ID "continues from <head>"`; for a new worker also
   log `started ID worker launched`, so `/ax:status` shows who is on it. <!-- cc -->

## Verifying tickets in the note

A ticket the pause left in `verifying` needs nothing here: the next coordinator pass
launches a fresh verifier on the pinned head, because its stopped verifier wrote no
verdict. If an evidence folder for that commit exists without a `verdict.md`, the new
verifier replaces it.
