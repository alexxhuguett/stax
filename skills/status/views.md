# Views

What each scope prints, on one example: parent `ACME-10` with seven children, at
2026-11-10T12:00Z. `ACME-12` has a live build job (`build-acme-12`, working) and sent a
heartbeat 5 minutes ago; `ACME-13` is claimed but last sent a heartbeat 15 minutes ago and
has no job; `ACME-14` is blocked before it started; `ACME-15` is proposed; `ACME-17` has a
build job queued; an `audit-weekly` job names no ticket. These are real outputs of the
script on the fixtures in `tests/status/`. Read them to explain a line; never retype or
reorder them in an answer, since the owner relies on the same shape every time.

Every view has the same order: the outcome in the first line, then **Needs you**, then
the detail, then (for views that read the run log) the lines it could not read.

## Rows

Each ticket row is `- <id> <title>: <Word>[, <marks>]. <Where>.`

| Word | When (docs/contracts/tickets.md, "What the owner sees") |
|---|---|
| Not started | `proposed` or `approved` (a queued build job does not change that) |
| In progress | being built for the first time: nothing pushed yet, or a live build or batch job |
| Built | pushed (a `built` or `pr` milestone, a PR, or a build job that ended ok), no live build job, no review started; stored `in progress` or `verifying` |
| In review | a review job started or finished, a verifier launched (run log), or a fix round (a fix or catch-up job, or `in progress` after a failed verdict) |
| Done | `merged`, or `taste pending` with the mark |

Marks: `taste pending`, `blocked`, `paused`, `dropped`, and `stalled` (a live job with no
activity for 45 minutes or more) or `stopped` (a job that ended without a report). A
blocked or paused ticket gets the word of where its work is.

"Where" is the job doing it (kind, id, PR, grade, when it started), else what it waits
on: ready, a blocker (`waits for ACME-13 (in progress)`), approval, the owner's taste
review, the owner's choice between prototypes, or the old heartbeat text (`running (t/x)`,
`claimed, not running: no heartbeat for 15 min`). A live job's process is checked by the
runtime, so a missing heartbeat on a ticket with a live job is no alarm.

## Overview (no argument)

One line per active parent, then what needs the owner, the rows by word, taste to try,
the next ready tickets (five, then a pointer to the roll-up), rows merged in the last 30
minutes, and runtime jobs that name no ticket read (so new work cannot fall off).

```text
Status at 12:00Z
ACME-10 Orders search: 1 of 7 done, 2 in progress, 0 in review, 0 built, 4 not started, 1 blocked.

Needs you
- ACME-13 Export: claimed, not running. No heartbeat for 15 min from t/x; restart or release it.
- ACME-14 Filters: blocked. CSV or XLSX export?
- ACME-15 Table flicker: proposed, waiting for approval, since 2026-11-09.

In progress (2)
- ACME-12 Search box: In progress. Build job build-acme-12 working, started 25 min ago.
- ACME-13 Export: In progress. Claimed, not running: no heartbeat for 15 min (t/x).

Next up (1 ready)
- ACME-17 Sorting

Other jobs (1)
- Audit job audit-weekly queued.

Run log: 2 lines not read (not in the contract's format; nothing guessed):
- timestamp is not YYYY-MM-DDTHH:MMZ (UTC): line 9
- ticket field names no ticket in the tracker: line 7
- read, but dated after now (12:00Z): line 11
```

"Done" counts `merged` and `taste pending`; the total leaves out `dropped` and adds every
listed child with no readable ticket ("unreadable"). When nothing is queued or running
and no ticket is in progress or in review, a line under the counts says `Idle: nothing is
queued or running.`, pointing at Needs you when something there would unblock work. When
launches are paused, a line says so. With a tracker other than plain files (read through
`get`, with no list verb) the overview and roll-ups end with one more line: "Counts may
be short: ...".

## One ticket (`ACME-13`)

```text
ACME-13 Export: In progress. Claimed, not running: no heartbeat for 15 min (t/x).
Stored state: in progress.
Needs you: no heartbeat for 15 min from t/x; restart or release it.

Worker: t/x, claimed 09:00Z, last heartbeat 15 min ago, lease until 13:00Z.
Parent ACME-10, wave 1. Size M, taste: no.
Evidence: none yet.

Last milestones (1 of 1)
- 2026-11-09 approved

Run log (last 1)
- 11:00Z verifying verifier launched

Runtime jobs (0)
- None.
```

Evidence is the last `evidence/<id>/<full sha>/` pointer in the milestone log, inside the
run folder. A verifying ticket also gets a `Verifier:` line. "Runtime jobs" lists every
job naming the ticket, in any state.

## Roll-up (`ACME-10`, or `wave 1`)

```text
ACME-10 Orders search (in progress): 1 of 7 done, 2 in progress, 0 in review, 0 built, 4 not started, 1 blocked.

Needs you
- ACME-13 Export: claimed, not running. No heartbeat for 15 min from t/x; restart or release it.
- ACME-14 Filters: blocked. CSV or XLSX export?
- ACME-15 Table flicker: proposed, waiting for approval, since 2026-11-09.

In progress (2)
- ACME-12 Search box: In progress. Build job build-acme-12 working, started 25 min ago.
- ACME-13 Export: In progress. Claimed, not running: no heartbeat for 15 min (t/x).

Not started (4)
- ACME-17 Sorting: Not started. Build job build-acme-17 queued.
- ACME-14 Filters: Not started, blocked. CSV or XLSX export?
- ACME-15 Table flicker: Not started. Proposed, not approved yet.
- ACME-16 Paging: Not started. Waits for ACME-13 (in progress).

Done (1): ACME-11
Pace: 4 not started (4 M), 2 in progress, in review or built; a ticket took a median 59 min from start to merge (1 merged).
```

A ticket merged in the last 30 minutes also gets a row under `Done in the last 30 min`;
after that it is only in the `Done (n)` summary. "Pace" is the estimate W11 asks for,
given as its inputs rather than a promised time: what is not started by size, and the
median from a ticket's first `started` to its first `merged` line in the run log.
`wave <n>` prints the same for the children in that wave, under the heading `Wave <n>`.

## Agents

The runtime first (its jobs with their grade, the queue in launch order, jobs that ended
in the last 30 minutes, the account pool's health, the capacity sample as the runtime
printed it, held lanes), then the ticket heartbeats as before.

```text
Agents at 12:00Z: 1 worker running, 1 claimed, not running, 0 tickets verifying.
Runtime: 1 job running (1 build), 2 queued. Launches allowed.

Jobs
- Build job build-acme-12 working, started 25 min ago for ACME-12, on main.

Queue (launch order)
- Audit job audit-weekly queued.
- Build job build-acme-17 queued for ACME-17.

Ended in the last 30 min
- PR #9, build job build-acme-11 finished (ok) 12 min ago for ACME-11, on main, $3.10.

Accounts
- main: healthy, 1 job running.
- spare: reserved by the owner; the runtime never uses it.

Capacity
- ok
- warning: swap used 7100 MB, over 6000

Lanes
- None held.

From ticket heartbeats

Workers
- ACME-12 Search box: running (t/x), on it 3 h, heartbeat 5 min ago.
- ACME-13 Export: claimed, not running. No heartbeat for 15 min (t/x).

Verifiers
- None.

Budget: no budget.jsonl in the run folder yet.

Running means a heartbeat in the last 10 minutes. Verifiers send none; their time comes from the run log.
```

The queue is in the runtime's launch order: fix rounds, catch-ups, reviews, builds, then
prototypes and research, oldest first. A parked job says until when, or that its account
waits for a login. With nothing queued or running the view says `Idle: nothing is queued
or running.` Budget is the sum of the ticket's records in `budget.jsonl`
(`run-folder.md`), against `budgets.per_ticket_usd` (or `per_ticket_tokens`) when set.

## Digest

The newest `<docs.digests>/<YYYY-MM-DD>[-n].md`, unchanged, then the "Decided for you"
section built from the run-log lines after the last `digest` event, in the format of
`digest.md`. With no digest file yet, it says so and covers the whole run log.

```text
Newest digest: digests/2026-11-10-2.md

# Digest 2026-11-10 (second)

## Needs you
Nothing.

Since this digest (run log after line 5): 5 events, 1 decided for you, 1 malformed decided-for-you line.

## Decided for you
- ACME-14: blocked (fails open), see Needs you. done-when 2 lets an unquoted path through.
- Malformed run-log line 8: does not match the decided-for-you pattern.
```

## What else a view flags

- **Claimed, not running:** `in progress`, claimed, and no heartbeat for over 10 minutes,
  a heartbeat missing or unreadable, or one more than 2 minutes in the future; unless a
  live runtime job works on the ticket. Under Needs you with the reason.
- **In progress with no claim:** set by hand outside the tickets script; nobody holds it.
- **The tree** (the same rules and messages as `/ax:ship`'s gate): every descendant at
  any depth, reached through `## Children` or `parent`, each once. Flagged under Needs
  you, never dropped: a folder entry that is not exactly `<id>.md`; a file that does not
  parse or has a line ending other than LF or CRLF; a listed child with no readable
  ticket (counted as "unreadable", never done); a `parent` naming no ticket or another
  ticket; a heading-like line outside the ticket contract; a `## Children` line outside
  its grammar; a parent with no children; a cycle.
- **Needs you** also lists blocked tickets with `blocked_reason`, proposed tickets and
  Shape plans waiting for approval, `needs-decision` lines with no later `decision`,
  `dev-broken` with no later `dev-fixed`, `budget-hit` since the last `run-start` or
  `resumed`, and tickets the adapter could not read.
- **Run-log footer:** lines not read (not in the line format, bad timestamp, ticket field
  not a ticket id or naming no ticket), then lines read with a warning.
- **Decided for you:** `decision` lines whose detail starts with `decided-for-you`,
  checked against the grammar in `run-log.md`. Old `merged-with-follow-up` lines are still
  listed as they are; that kind is no longer written (no follow-up tickets).
