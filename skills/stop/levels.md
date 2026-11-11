# Stop levels

Steps 4 and 5 of SKILL.md. Names (`ID`, `BRANCH`, `CHECK`, `LOG`, `CTL`) are those of
SKILL.md; `BRANCH` is the ticket's `claimed_by`, read before any state change clears it.

## One ticket

**The message to its worker:**

<!-- cc:begin -->
Send it with `SendMessage` to the worker's id, and wait for the report before changing
the ticket: a `TaskStop` here would leave its edits uncommitted in a worktree nobody
reads.
<!-- cc:end -->

```text
Stop: this ticket is being taken out of the run. Finish or undo the edit you are in the
middle of, update your hand-off note (open work under "Not built"), commit everything on
<BRANCH> with a message starting "WIP:", run <CHECK> as its own command and push <BRANCH>
only if it passed. Report your last commit and whether it is pushed, then stop. Change
no ticket state.
```

**Its verifier**, if one of yours is running: `Stop verifying now. Run your cleanup,
write no verdict.md, and report "stopped without a verdict".` A half-run verdict would be
read as a real one.

**Ticket state, by where it is** (the transitions of the tickets contract; a move to
`approved` clears the claim):

| State | Back to ready | Dropped (owner said so) |
|---|---|---|
| `in progress` | `set state ID approved` | `close ID dropped` |
| `verifying`, `paused` | `set state ID "in progress"`, then `set state ID approved` (no state moves straight to `approved` from these) | `close ID dropped` |
| `blocked` | `set state ID approved` | `close ID dropped` |
| `approved`, `merged`, `dropped` | nothing to stop; change nothing | nothing to stop |

- Ask "back to ready or dropped?" with ready as the recommended answer, and drop only
  on an explicit answer, because a dropped ticket blocks every ticket that depends on
  it.
- Never delete `BRANCH` or its worktree: if the ticket is claimed again, its worker
  continues from that branch, and the work in progress is there.
- A `claimed-not-running` ticket with no agent: no message to send; record its branch
  head as it is.
- A `running` ticket with no agent of yours (another session's worker): you cannot stop
  it. Change nothing and tell the owner which session holds it.

**The note item:** `<ID> <BRANCH> <commit> <what>`, where `<commit>` is the branch's
last commit (short SHA, or `none`) and `<what>` ends with `WIP pushed`, `WIP local only,
check fails: <first failure>` or `WIP local only, offline`.

## The whole run

Everything stops now; this is the level for "stop immediately", so nothing waits for a
checkpoint. What keeps the work safe is that nothing is deleted.

<!-- cc:begin -->
- Stop each agent you launched with `TaskStop` on its id. A worker's uncommitted edits
  stay in its worktree, which is never removed here.
- A stopped verifier may leave the app it started running on its own ports; list those
  for the owner rather than stopping processes you did not start.
<!-- cc:end -->
- No merges: a ticket with a pass verdict stays `verifying`, listed in the queue as
  `merge <ID>`, so the next `/ax:build` merges it after its own checks.
- **No claim or lease outlives the run.** After the agents have stopped and the items
  below are recorded, release every claim, using only transitions of the tickets
  contract, actor `coordinator`:

  | State | Writes | Run-log line |
  |---|---|---|
  | `in progress` | `set state ID approved` | `stopped ID stop, claim released, back to ready` |
  | `paused` | `set state ID "in progress"`, then `set state ID approved` (no move goes from `paused` to `approved` directly) | `stopped ID stop, claim released, back to ready` |
  | `verifying` | none: it holds no slot and never goes stale; a pass verdict is merged by a later run | listed as an item only |
  | `blocked` | none: it waits for the owner's answer | listed as an item only |

  A claim left behind would hold a slot and a lease for a run that has ended, and a
  `paused` ticket would have no way back, since `/ax:resume` only continues a run and
  `/ax:build` never moves paused tickets. Released, they are ordinary approved tickets:
  a later `/ax:build` claims them in its free slots, and their kept branch and worktree
  still hold the work for the next worker. This is how stop and `/ax:build` agree on paused tickets after a stop. <!-- cc -->
- If a release fails (lock busy, a transition refused), report that ticket with the
  message and go on with the others; never edit the ticket file by hand.
- For each in-flight ticket, after its agent has stopped: the branch's last commit
  (`git rev-parse --short BRANCH` in `MAIN`) and, in its worktree (`git worktree list
  --porcelain` in `MAIN` finds it), whether `git status --porcelain` is empty. Run each
  as its own command, never inside `$(...)`.

**The lines, in order:** the per-ticket `stopped ID` release lines; a `stopped -` line
whose detail is `stop; queue: <queue>` (the same queue words as a pause note: `merge
<ID>`, `re-run verifier <ID>`, `start <ID>`, or `none`) with one item per in-flight
ticket; then the `run-end` line:

```text
2026-11-10T16:05Z stopped ACME-16 stop, claim released, back to ready
2026-11-10T16:05Z stopped - stop; queue: merge ACME-12
  ACME-16 t/ACME-16-totals 8e1f0a3 totals row, released, uncommitted changes left in its worktree
  ACME-13 t/ACME-13-export 9d81c22 verifier stopped without a verdict
  ACME-12 t/ACME-12-search-box 3f2a9c1 verified, not merged
2026-11-10T16:05Z run-end ACME-10 owner stop
```
