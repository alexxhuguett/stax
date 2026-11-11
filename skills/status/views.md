# Views

What each scope prints, on one example: parent `ACME-10` with seven children, at
2026-11-10T12:00Z. `ACME-12` sent a heartbeat 5 minutes ago; `ACME-13` is claimed but
last sent one 15 minutes ago; `ACME-14` is blocked; `ACME-15` is proposed. These are
real outputs of the script on the fixture in `scripts/status.test.mjs`. Read them to
explain a line; never retype or reorder them in an answer, since the owner relies on
the same shape every time.

Every view has the same order: the outcome in the first line, then **Needs you**, then
the detail, then (for views that read the run log) the lines it could not read.

## Overview (no argument)

One line per active parent, then what needs the owner, what is in flight, taste to try
and the next ready tickets (five, then a pointer to the roll-up).

```text
Status at 12:00Z
ACME-10 Orders search: 1 of 7 done, 2 in flight, 1 blocked, 3 left.

Needs you
- ACME-13 Export: claimed, not running. No heartbeat for 15 min from t/x; restart or release it.
- ACME-14 Filters: blocked. CSV or XLSX export?
- ACME-15 Table flicker: proposed, waiting for approval, since 2026-11-09.

In flight
- ACME-12 Search box: running (t/x), heartbeat 5 min ago.
- ACME-13 Export: claimed, not running. No heartbeat for 15 min (t/x).

Next up (1 ready)
- ACME-17 Sorting

Counts may be short: with no list verb, a ticket that no Children list, blocker, run-log line or find ready names is not seen.

Run log: 2 lines not read (not in the contract's format; nothing guessed):
- timestamp is not YYYY-MM-DDTHH:MMZ (UTC): line 9
- ticket field names no ticket in the tracker: line 7
- read, but dated after now (12:00Z): line 11
```

"Done" counts `merged` and `taste pending`; the total leaves out `dropped`.

## One ticket (`ACME-13`)

```text
ACME-13 Export: in progress, claimed, not running.
Needs you: no heartbeat for 15 min from t/x; restart or release it.

Worker: t/x, claimed 09:00Z, last heartbeat 15 min ago, lease until 13:00Z.
Parent ACME-10, wave 1. Size M, taste: no.
Evidence: none yet.

Last milestones (1 of 1)
- 2026-11-09 approved

Run log (last 1)
- 11:00Z verifying verifier launched
```

Evidence is the last `evidence/<id>/<full sha>/` pointer in the milestone log, inside the
run folder. A verifying ticket also gets a `Verifier:` line.

## Roll-up (`ACME-10`, or `wave 1`)

```text
ACME-10 Orders search (in progress): 1 of 7 done, 2 in flight, 1 blocked, 3 left.

Needs you
- ACME-13 Export: claimed, not running. No heartbeat for 15 min from t/x; restart or release it.
- ACME-14 Filters: blocked. CSV or XLSX export?
- ACME-15 Table flicker: proposed, waiting for approval, since 2026-11-09.

In flight
- ACME-12 Search box: running (t/x), heartbeat 5 min ago.
- ACME-13 Export: claimed, not running. No heartbeat for 15 min (t/x).

Left (3)
- ACME-17 Sorting: ready.
- ACME-15 Table flicker: proposed, not approved yet.
- ACME-16 Paging: waits for ACME-13 (in progress).

Done (1): ACME-11
Pace: 3 left (3 M), 2 in flight; a ticket took a median 59 min from start to merge (1 merged).
Counts may be short: with no list verb, a ticket that no Children list, blocker, run-log line or find ready names is not seen.
```

"Pace" is the estimate W11 asks for, given as its inputs rather than a promised time:
what is left by size, and the median from a ticket's first `started` to its first
`merged` line in the run log. `wave <n>` prints the same for the children in that wave,
under the heading `Wave <n>`.

## Agents

```text
Agents at 12:00Z: 1 worker running, 1 claimed, not running, 0 tickets verifying.

Workers
- ACME-12 Search box: running (t/x), on it 3 h, heartbeat 5 min ago, 1.2M tokens, $3.10 of $25.
- ACME-13 Export: claimed, not running. No heartbeat for 15 min (t/x), no budget records.

Verifiers
- None.

Running means a heartbeat in the last 10 minutes. Verifiers send none; their time comes from the run log.
```

Budget is the sum of the ticket's records in `budget.jsonl` (`run-folder.md`), against
`budgets.per_ticket_usd` (or `per_ticket_tokens`) when set. A malformed record stops the
view with its line number, as that contract requires of every reader.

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
