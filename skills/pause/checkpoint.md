# Checkpoints and the resume note

Steps 5 to 8 of SKILL.md. Names (`ID`, `BRANCH`, `CHECK`, `LOG`, `CTL`) are those of
SKILL.md; `BRANCH` is the ticket's `claimed_by`.

## The messages

<!-- cc:begin -->
Send each one with `SendMessage` to the agent's id. Never use `TaskStop` on a worker
that has not reported: its uncommitted edits stay in the worktree but no later session
knows they are there.
<!-- cc:end -->

**To a worker** (the worker's own process has a "Pause" section that matches this):

```text
Pause: reach a safe checkpoint now, then stop.
1. Finish or undo the edit you are in the middle of, so the commit builds.
2. Update your hand-off note; put open work under "Not built".
3. Commit everything on <BRANCH> with a message starting "WIP:".
4. Run <CHECK> as its own command. Push <BRANCH> only if it passed. If it failed, or
   the push fails because the network is gone, leave the commit local and say so.
5. Report: last commit (short SHA), pushed or local only (and why), the step you were
   on, what is next. Change no ticket state; the coordinator marks it paused.
```

- Commit before anything else, so a laptop closed mid-pause loses nothing.
- Push only after a passing check, so a broken commit never lands on the remote where a
  verifier or a resumed session would build on it.

**To a verifier:**

```text
Pause: stop verifying now. Run your cleanup (stop every process you started), write no
verdict.md, and report "stopped without a verdict".
```

- No verdict, because a verdict from a half-run verification would be read as complete.
  The ticket stays `verifying`; on resume the next coordinator pass sees no verdict for
  the branch head and launches a fresh verifier on the same commit.

## Cases that need care

| What you see | What to do | Why |
|---|---|---|
| A worker reports a failing `CHECK` | Record "WIP local only, check fails: <first failure>"; pause the ticket as usual | Its commit is safe in the worktree; resume pushes it once the check passes |
| A worker reports the push failed (offline) | Record "WIP local only, offline" | Resume pushes it after a passing `CHECK` |
| A worker reports it lost its claim | Do not pause the ticket; record "lost claim, local commit <sha>"; tell the owner | Another holder owns the branch now; two writers overwrite each other |
| A row is `running` but no agent of yours is on it | Message nothing; leave the ticket `in progress`; record "another session's worker, not paused"; tell the owner | You cannot reach it, and pausing its ticket makes its next heartbeat fail, so it would stop without pushing |
| A row is `claimed-not-running` and no agent of yours is on it | `set state ID paused`; record "claimed, not running, branch head <sha>" (or `none` when the branch does not exist) | Resume relaunches it from the branch instead of it going stale |
| A ticket is `verifying` with a pass verdict on its head, not merged yet | Item "verified, merge queued"; queue "merge <ID>" | Resume merges it first; nothing was half done |
| A ticket finished (`verifying`) during the pause | Item "built, verifier not launched yet"; queue "re-run verifier <ID>" | The next pass launches its verifier |

## The note

The `paused` line's detail is `<why>; queue: <queue>`:
- `<why>`: the owner's reason in a few words, or `owner paused`.
- `<queue>`: comma-separated, in the order resume should take it: `merge <ID>` for each
  pass verdict not yet merged, `re-run verifier <ID>` for each stopped verifier, then
  `start <ID> ...` for the ready tickets the next pass would have started; `none` when
  empty.

One `--item` per in-flight ticket, `<ticket> <branch> <commit> <what>`:
- `<commit>`: the branch's last commit, short SHA, lowercase; `none` if the branch has
  no commit yet.
- `<what>`: what was in progress, then where the commit is: `WIP pushed`, `WIP local
  only, offline`, `WIP local only, check fails: <first failure>`, `verifier stopped
  without a verdict, re-run on resume`, `verified, merge queued`, `claimed, not
  running`, `another session's worker, not paused`, `blocked, nothing in progress`. One line, no secrets, no personal data (no home folder paths).

```text
2026-11-10T13:30Z paused - owner leaving; queue: merge ACME-12, re-run verifier ACME-13, start ACME-15
  ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed
  ACME-16 t/ACME-16-totals 8e1f0a3 totals row done, tests pending, WIP local only, offline
  ACME-13 t/ACME-13-export 9d81c22 verifier stopped without a verdict, re-run on resume
  ACME-12 t/ACME-12-search-box 3f2a9c1 verified, merge queued
```
