# Contract: run log

**Purpose:** one line per event, so the coordinator, `/ax:status`, `/ax:resume`, the
digest and `/ax:retro` can rebuild what happened without a transcript. **Implements:** W3
(milestones), W6 (external state reread every pass, pause and resume notes, stop
conditions), W11 (status and digest read it; three stop levels), W1 and W12 (permission
granted in conversation is logged), W9 (signals for `/ax:retro`).

## Location
`run-log.md` in the project's run folder (`run-folder.md`). Append only; the coordinator
is its only writer. Lines older than 30 days are pruned (`run-folder.md`).

## Line format
```text
<timestamp> <event> <ticket> <detail>
```
- `timestamp`: UTC, `YYYY-MM-DDTHH:MMZ` (seconds optional).
- `event`: one word from the table below.
- `ticket`: the ticket id, or `-` when the event concerns the whole run.
- `detail`: free text to the end of the line; may be empty. No secrets, no personal data.
- Fields are separated by single spaces. Lines are in time order.
- **Continuation lines** start with two spaces and belong to the event line above them
  (used for resume notes). Blank lines and lines starting with `#` are ignored.

Parse with: `^(\S+) (\S+) (\S+)(?: (.*))?$` on event lines.

## Events

| Event | Ticket | Detail |
|---|---|---|
| `approved` | id | a ticket or plan approved, and by whom (owner, or coordinator for a W4 follow-up) |
| `started` | id | who was launched (`worker launched`) |
| `built` | id | the worker finished and pushed: commit |
| `verifying` | id | verifier launched: round and commit |
| `verified` | id | `pass`, round and commit; evidence pointer |
| `failed` | id | verification failed: round, commit, failing items |
| `merged` | id | merge commit; `taste pending` when flagged |
| `blocked` | id | the reason or the question for the owner |
| `dropped` | id | the ticket was dropped, and by whom |
| `needs-decision` | id or `-` | the question, with the recommended answer |
| `decision` | id or `-` | the owner's answer to a question, or a decision made with the owner |
| `signal` | id or `-` | a W9 learning signal (a repeated mistake, a correction) for `/ax:retro` |
| `proposed` | id | a new proposed ticket and its source |
| `granted` | id or `-` | a permission the owner gave in conversation, and its scope |
| `paused` | `-` or id | resume note follows as continuation lines |
| `resumed` | `-` or id | what continues |
| `stopped` | `-` or id | `stop` or "stop <ticket>"; what was mid-flight follows |
| `budget-hit` | id or `-` | which budget, spent vs cap |
| `dev-broken` | `-` | failing check and the suspected merge |
| `dev-fixed` | `-` or id | fix ticket merged or merge reverted |
| `digest` | `-` | digest written; its path in the docs location |
| `run-start` | parent id | `/ax:build` started or restarted |
| `run-end` | parent id | why it stopped (all done, budget, workday end, dev broken, owner) |

Ticket milestones (`tickets.md`, Milestone log) map to these events: `approved`,
`claimed` (logged as `started` when the coordinator launches the worker), `built`,
`verifying`, `verdict` (`verified` or `failed`), `merged` (taste pending in the detail),
`blocked`, `paused`, `resumed`, `dropped`, `proposed`. `approved`, `built` and
`verifying` are the ones this repo's own build already writes.

Unknown events are kept and shown as is, never dropped.

## Resume notes
`paused` and `stopped` lines are followed by one continuation line per ticket that was
running: `  <ticket> <branch> <last commit> <what was in progress>`. `/ax:resume`
reads the latest note and continues each ticket from its branch.

## Example
```text
2026-11-10T08:30Z run-start ACME-10 /ax:build ACME-10, limit 4
2026-11-10T08:31Z started ACME-12 worker launched
2026-11-10T08:31Z started ACME-13 worker launched
2026-11-10T09:10Z granted - force-push to t/ACME-13-export allowed by the owner
2026-11-10T09:40Z blocked ACME-13 needs a decision: CSV or XLSX export?
2026-11-10T11:15Z approved ACME-14 follow-up for ACME-12, approved by the coordinator (W4)
2026-11-10T11:20Z started ACME-14 worker launched
2026-11-10T11:40Z built ACME-12 commit 3f2a9c1
2026-11-10T11:41Z verifying ACME-12 verifier launched, round 1 on 3f2a9c1
2026-11-10T12:10Z failed ACME-14 round 1 on 9d81c22: done-when 1 fails on empty query
2026-11-10T12:30Z verified ACME-12 pass, round 1, 3f2a9c1; evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/
2026-11-10T12:45Z merged ACME-12 a71be04, taste pending
2026-11-10T13:05Z proposed ACME-15 verifier finding: orders table flickers on resize
2026-11-10T13:30Z paused - owner leaving
  ACME-14 t/ACME-14-filters 5c0d2e7 filter chips half done, WIP pushed
2026-11-10T14:10Z resumed - ACME-14 continues from 5c0d2e7
2026-11-10T18:30Z run-end ACME-10 workday end
2026-11-10T18:31Z digest - docs/digests/2026-11-10.md
```
Lines already written in this repo's own build have the same shape and stay valid:
```text
2026-11-10T15:20Z started T00 worker launched
2026-11-10T15:40Z built T01 commit 9f1eb5a
2026-11-10T15:40Z verifying T01 verifier launched on 9f1eb5a
```
