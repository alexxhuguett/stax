# Contract: run log

**Purpose:** one line per event, so the coordinator, `/ax:status`, `/ax:resume`, the
digest and `/ax:retro` can rebuild what happened without a transcript. **Implements:** W3
(milestones), W6 (external state reread every pass, pause and resume notes, stop
conditions), W11 (status and digest read it; three stop levels), W1 and W12 (permission
granted in conversation is logged), W9 (signals for `/ax:retro`; accepted grammar for
the lines a reader matches), W7/W8 as refined by decision 2026-11-11 "The coordinator
decides narrow verification failures itself" (its decisions are logged for the digest),
and the 2026-11-24 decisions "No follow-up tickets from existing tickets" (written-off
gaps; `merged-with-follow-up` is legacy), "When `dev` goes red: revert or fix forward" and
"The coordinator can hand over" (both in "Lessons from the field-run logs").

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
| `approved` | id | a ticket or plan approved, and by whom (owner, or coordinator for a confirmed finding from another person's agent) |
| `started` | id | who was launched (`worker launched`) |
| `built` | id | the worker finished and pushed: commit |
| `verifying` | id | verifier launched: round and commit |
| `verified` | id | `pass`, round and commit; evidence pointer |
| `failed` | id | verification failed: round, commit, failing items |
| `merged` | id | merge commit; `taste pending` when flagged |
| `blocked` | id | the reason or the question for the owner |
| `dropped` | id | the ticket was dropped, and by whom |
| `needs-decision` | id or `-` | the question, with the recommended answer |
| `decision` | id or `-` | the owner's answer to a question, or a decision made with the owner; or, with the `decided-for-you:` prefix, a decision the coordinator took alone (Decided for you, below); or, with the `owner-grant:` prefix, extra rounds the owner granted (Owner grants, below) |
| `signal` | id or `-` | a W9 learning signal (a repeated mistake, a correction) for `/ax:retro` |
| `proposed` | id | a new proposed ticket and its source |
| `granted` | id or `-` | a permission the owner gave in conversation, and its scope |
| `paused` | `-` or id | resume note follows as continuation lines |
| `resumed` | `-` or id | what continues |
| `stopped` | `-` or id | `stop` or "stop <ticket>"; what was mid-flight follows |
| `budget-hit` | id or `-` | which budget, spent vs cap |
| `dev-broken` | `-` | failing check and the suspected merge |
| `revert` | `-` | the coordinator reverted a breaking merge (Merges and handovers, below) |
| `fix-forward` | `-` | the coordinator chose to fix the integration branch forward (Merges and handovers, below) |
| `dev-fixed` | `-` or id | fix-forward PR merged or merge reverted |
| `written-off` | id | a gap written off in a merged PR instead of fixed (Merges and handovers, below) |
| `handover` | `-` | another session took over coordination (Merges and handovers, below) |
| `digest` | `-` | digest written; its path in the docs location |
| `run-start` | parent id | `/ax:build` started or restarted |
| `run-end` | parent id | why it stopped (all done, budget, workday end, dev broken, owner) |

Ticket milestones (`tickets.md`, Milestone log) map to these events: `approved`,
`claimed` (logged as `started` when the coordinator launches the worker), `built`,
`verifying`, `verdict` (`verified` or `failed`), `merged` (taste pending in the detail),
`blocked`, `paused`, `resumed`, `dropped`, `proposed`. `approved`, `built` and
`verifying` are the ones this repo's own build already writes.

Unknown events are kept and shown as is, never dropped.

## Decided for you
Decision 2026-11-11, "The coordinator decides narrow verification failures itself", lets
the coordinator grant an extra grammar round, or block and ask, without asking the owner
first; every such decision goes into the digest under "Decided for you" (`digest.md`).
The coordinator logs each one as a `decision` event whose detail starts with
`decided-for-you:`. Its other decisions taken alone (a revert, a fix forward, a gap
written off, a handover) have their own events, in "Merges and handovers" below, and go
into the same digest section. This is the **accepted grammar** (W9) for the
`decided-for-you:` lines, matched against the whole line:

```text
^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) decided-for-you: (extra-round|merged-with-follow-up|blocked); (fail-safe|fail-open|-); follow-up ([A-Za-z0-9_-]+); (\S.*)$
```

Groups: 1 timestamp, 2 ticket, 3 outcome, 4 why, 5 follow-up, 6 note. The line is
accepted only when it matches **and** all of these hold:

| Outcome (3) | Why (4) | Follow-up (5) | Meaning |
|---|---|---|---|
| `extra-round` | `-` | `-` | one extra grammar round granted |
| `merged-with-follow-up` | `fail-safe` | a ticket id, not `-` | **legacy: read, never written.** Every remaining failure failed safe; merged, the rest went to the follow-up |
| `blocked` | `fail-open` | `-` or a ticket id | something fails open; blocked and asked to the owner |

- The ticket (2) is a ticket id, never `-`: these decisions are always about one ticket.
- The note (6) is one plain sentence: which "done when" items failed and how (for
  example `done-when 3 over-redacts paths`). No secrets, no personal data.
- **Per-ticket coordinator cap:** a ticket has **at most one** `extra-round` line,
  ever. Its first accepted `extra-round` line (in run-log order) is its one coordinator
  grant, `<ticket>-dfy`, and covers round 3 only (`evidence.md`, "Extra rounds"). Every
  later `extra-round` line for the same ticket is invalid, grants nothing and is reported
  as malformed. A round above 3 is never decided for you: only an owner grant (below)
  allows it.
- **Which lines are checked:** every `decision` line whose detail matches
  `/^decided[- ]for[- ]you/i` (so `Decided for you`, `decided-for-you` with no colon
  and other near misses are checked too), plus the near misses of "Near-miss check"
  below.
  A checked line that is not accepted is **not listed** as a decision; the digest
  reports it as malformed, with its line number in the run log and the first rule it
  breaks, and never guesses what it meant. *Prevents: a near-miss line silently
  dropped, or a garbled one shown as a decision the coordinator may not have taken.*
- Every other `decision` line (the owner's answers, decisions made with the owner) is
  not checked against this grammar and keeps working as before.
- Blocking also writes the usual `blocked` event; the `decision` line records why.
- **`merged-with-follow-up` is legacy** (decision 2026-11-24, "No follow-up tickets from
  existing tickets"): nothing merges with a follow-up any more; a fail-safe gap is fixed
  in the PR or written off (a `written-off` line, below). Readers still accept, check and
  list old lines of this outcome exactly as before, so an old run log reads the same; a
  writer never writes a new one, and the coordinator's skills give it no way to.

```text
2026-11-10T14:20Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 fails on empty query only
2026-11-10T15:05Z decision ACME-14 decided-for-you: merged-with-follow-up; fail-safe; follow-up ACME-17; done-when 1 rejects a blank query instead of ignoring it
2026-11-10T15:30Z decision ACME-18 decided-for-you: blocked; fail-open; follow-up -; done-when 2 lets an unquoted path through
2026-11-10T15:40Z decision - the owner chose CSV for ACME-13
```
The first three are accepted (the second is a legacy outcome, still read). The last is
an ordinary decision and is not checked. These
would be reported as malformed: `decided-for-you: merged; fail-safe; follow-up ACME-17;
...` (unknown outcome), `decided-for-you: merged-with-follow-up; fail-open; follow-up
ACME-17; ...` (merging needs `fail-safe`), `Decided for you: ACME-14 got another round`
(does not match the pattern), `decided-for-you: extra-round; fail-open; follow-up -;
...` (an extra round takes `-` as why), and a second `extra-round` line for ACME-14
(the per-ticket cap).

## Owner grants
A round above 3, or a round 3 the coordinator did not grant, exists only when the owner
grants it in conversation. The coordinator then writes one `decision` line whose detail
starts with `owner-grant:`, and only then: never for a refusal, never for a round the
owner did not grant, never as free text inside another line. This is the **accepted
grammar** (W9), matched against the whole line:

```text
^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) owner-grant: g([1-9][0-9]*); rounds ([1-9][0-9]*)(?:-([1-9][0-9]*))?; (\S.*)$
```

Groups: 1 timestamp, 2 ticket (never `-`), 3 grant number `<n>` (the ticket's grants
are numbered `g1`, `g2`, ... in order), 4 first round `<a>`, 5 last round `<b>` (absent
for one round), 6 note (one plain sentence: what the owner said and why). It is accepted
only when it matches, `<a>` is 3 or more and `<b>`, when present, is greater than `<a>`;
its id is `<ticket>-g<n>` and it covers round `<a>`, or rounds `<a>` to `<b>`. A line
whose id the ticket already has, or that covers a round an earlier accepted grant of the
ticket covers (the coordinator grant covers round 3), is invalid as a whole. An invalid
line grants nothing and is reported as malformed with its line number and the first rule
it breaks. The full rules and the `granted_by` that cites a grant are in `evidence.md`,
"Extra rounds".

```text
2026-11-10T16:00Z decision ACME-14 owner-grant: g1; rounds 4; the owner allowed one more round for the empty-query fix
2026-11-10T17:10Z decision ACME-19 owner-grant: g1; rounds 3-4; the owner allowed two more rounds for the date parser
```
Both are accepted. These are malformed: `owner-grant: g2; rounds 4, 5; ...` (a list),
`owner-grant: g2; rounds 5-4; ...` (not increasing), `owner-grant: g2; rounds 2; ...`
(below 3), `Owner grant: g2 for rounds 4-5` (does not match), and an ACME-19 `g2`
covering round 4 (overlaps `g1`). `extra grammar round granted to ACME-19 (round 5)` is
free text: it is not a grant and grants nothing.

## Merges and handovers
Decisions the coordinator takes alone under the 2026-11-24 rules, each with its own event
word and an **accepted grammar** (W9), matched against the whole line. Like the
`decided-for-you:` lines, they go into the digest under "Decided for you". `<ts>` is the
timestamp pattern above, `<id>` is a ticket id (`[A-Za-z0-9_-]+`, never `-`), `<ids>` is
one or more `<id>` joined by `,` with no spaces, `<pr>` is `#` and a PR number, or `-`
when the project has no code host, `<sha>` is 7 to 40 lowercase hex characters.

| Event | Line | Written when |
|---|---|---|
| `revert` | `<ts> revert - <pr> <sha>; tickets <ids>; <failing check>; <note>` | the integration branch went red and the coordinator reverted the breaking merge `<sha>` of PR `<pr>`, whose tickets get a fix round |
| `fix-forward` | `<ts> fix-forward - <pr> <sha>; tickets <ids>; fix <pr>; <note>` | it went red and the coordinator fixes forward instead: the break is in tests or CI alone, its cause is known and the fix is a few lines. `fix` names the fix PR (`-` until it is open); if the branch is not green within an hour, a `revert` line follows |
| `written-off` | `<ts> written-off <id> <pr>; <gap>; <reason>` | a PR merged with a gap of ticket `<id>` written off in its `## Written off` section instead of fixed: one line per gap, copied from the PR body when it merges. A gap that fails open is never written off; it blocks the PR |
| `handover` | `<ts> handover - from <who>; to <who>; <note>` | a session took over coordination from another (on the same or another account); `<who>` is one word, the session's account name from the runtime's pool or `owner` |

```text
^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) revert - (#[1-9][0-9]*|-) ([0-9a-f]{7,40}); tickets ([A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*); ([^;]+); (\S.*)$
^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) fix-forward - (#[1-9][0-9]*|-) ([0-9a-f]{7,40}); tickets ([A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*); fix (#[1-9][0-9]*|-); (\S.*)$
^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) written-off ([A-Za-z0-9_][A-Za-z0-9_-]*) (#[1-9][0-9]*|-); ([^;]+); (\S.*)$
^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) handover - from ([A-Za-z0-9_.-]+); to ([A-Za-z0-9_.-]+); (\S.*)$
```

- Notes and gaps are one plain sentence each, with no `;` inside a field that the grammar
  ends with `;`. No secrets, no personal data.
- **Order:** a `revert` or `fix-forward` line follows the `dev-broken` line it answers and
  comes before its `dev-fixed` line. A `fix-forward` that ran out of time is followed by a
  `revert` for the same merge; both stay in the log.
- **Malformed lines:** a line whose event is one of these four words and that does not
  match its grammar is not listed as a decision. Readers report it as malformed, with its
  line number and the first rule it breaks, as for `decided-for-you:` lines, and never
  guess what it meant.
- These events are never `decision` lines, so the round gate (`evidence.mjs rounds`) and
  the `decided-for-you:` check do not read them.

```text
2026-11-24T02:10Z dev-broken - db-tests fails after #52 (ACME-19)
2026-11-24T02:12Z fix-forward - #52 9c1e4b7; tickets ACME-19; fix -; two tests do not know the new orders table
2026-11-24T02:40Z dev-fixed - fix forward #53 merged
2026-11-24T03:05Z dev-broken - unit fails after #54 (ACME-20,ACME-21)
2026-11-24T03:07Z revert - #54 4d2a0e1; tickets ACME-20,ACME-21; unit; the export now drops the header row
2026-11-24T03:30Z dev-fixed - reverted #54
2026-11-24T09:15Z written-off ACME-11 #50; no index on the search column; the table holds under a thousand rows
2026-11-24T11:00Z handover - from pool-a; to pool-b; pool-a reached its usage limit
```
All are accepted. These are malformed: `revert - 54 4d2a0e1; ...` (the PR needs `#`),
`fix-forward - #52 9c1e4b7; tickets ACME-19; fix-forward: two tests` (no `fix <pr>;`),
`written-off - #50; ...` (a written-off gap names its ticket), and `handover - pool-b took
over` (no `from` and `to`).

## Verification records
The round gate (`evidence.mjs rounds`, `evidence.md` "Extra rounds") counts a ticket's
rounds from these lines; it never relies on memory. Write the round number every time:
`verifying <ticket> verifier launched, round <n> on <short sha>` (or `verifying <ticket>
round <n> on <short sha>`) when a verifier starts, and `verified <ticket> <pass|fail>
round <n> on <short sha>` or `failed <ticket> round <n> on <short sha>: <items>` when its
verdict is in. Forms already in this repo's own run log are read too:
- `verifying <T> round <n> ...`, `verifying <T> ...` with no round, and several tickets
  in one line (`verifying T24 round 3, T06 round 3`, `verifying T33, T35 round 2`,
  `verifying T20 T22 T25 T23`);
- a `; verifying <T> [round <n>]` segment of another line (`built T36 fix round 2 commit
  ad9742b; verifying T36 round 3`);
- `verified <T> PASS|pass|FAIL round <n> ...` and `verified <T> PASS on <sha>`;
- `failed <T> round <n> ...` (a `failed` line with no round, such as a merge check, is
  not a verification).

A record with no round number counts as one verification of an unknown round; it never
lowers the count. A line that names no ticket (`verifying all three`) counts for none,
so its verdicts have no record and the gate refuses them until a line naming the ticket
is appended.

## Near-miss check
A garbled grant must be seen, not skipped. A `decision` line is checked against the
`decided-for-you` grammar when its detail, or its ticket field and detail read together
(a line that left the ticket out), starts with `decided`, `for`, `you` in any case,
separated by spaces, tabs, `-`, `_` or nothing; and against the `owner-grant` grammar when
it starts that way with `owner`, `grant`. So `Decided_for_you:`, `decision decided for
you: ACME-14 ...` (no ticket), `ownergrant:` and `Owner grant:` are all checked and,
since none matches, reported as malformed. Any other `decision` line that speaks of a
grant or an extra round (`grant`, `granted`, `extra round`) is free text: the round
gate (`evidence.mjs rounds`) lists it on stderr as granting nothing, and it never
counts as a grant. Every reader of these lines (the round gate, the evidence validator,
the digest) applies this same check.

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
2026-11-10T11:15Z approved ACME-14 confirmed finding from the audit, approved by the coordinator
2026-11-10T11:20Z started ACME-14 worker launched
2026-11-10T11:40Z built ACME-12 commit 3f2a9c1
2026-11-10T11:41Z verifying ACME-12 verifier launched, round 1 on 3f2a9c1
2026-11-10T12:10Z failed ACME-14 round 1 on 9d81c22: done-when 1 fails on empty query
2026-11-10T12:30Z verified ACME-12 pass, round 1, 3f2a9c1; evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/
2026-11-10T12:45Z merged ACME-12 a71be04, taste pending
2026-11-10T13:05Z proposed ACME-15 verifier finding: orders table flickers on resize
2026-11-10T13:10Z started ACME-14 fix round 2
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
