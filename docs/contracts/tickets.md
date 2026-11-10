# Contract: tickets (plain-files adapter)

**Purpose:** the ticket file format, its states and claims. This is the official spec of
the built-in plain-files adapter; other adapters map the same fields and states onto their
tracker. **Implements:** W2 (brief fields), W3 (states, claims, leases, parents,
milestones), W4 (`surface`, waves, ownership), W6 (paused), W7 (attach evidence), P5.

## Location
- One file per ticket: `<tickets folder>/<id>.md`. Default folder `work/tickets/`, set by
  `tracker.tickets_folder` in project settings (`config.md`).
- Tickets are read and written in the project's main checkout, never in a ticket worktree,
  so every agent sees one copy. The coordinator commits ticket changes to the integration
  branch.
- Lock files `<id>.lock` sit next to the tickets and are never committed.

## Frontmatter
YAML between two `---` lines at the top of the file, stax YAML subset only.

| Key | Required | Value |
|---|---|---|
| `id` | yes | `[A-Za-z0-9_-]+`; equals the file name without `.md` |
| `title` | yes | string |
| `state` | yes | a stored state (see States) |
| `wave` | yes | integer ≥ 0 |
| `parent` | child tickets only | id of the parent ticket; absent on a parent ticket |
| `owns` | yes | list of repo-relative paths, or `[]`; a path ending in `/` is a folder and owns everything below it |
| `blocked_by` | yes | list of ticket ids, or `[]` |
| `size` | yes | `S`, `M` or `L` (each fits one session; anything bigger is split) |
| `risk` | yes | `normal` or `risky` |
| `taste` | yes | `true` or `false` |
| `surface` | UI tickets | the screen or flow the ticket changes; absent on backend tickets |
| `claimed_by` | while claimed | the claim holder: the worker's branch, e.g. `t/T11-claim-script` |
| `claimed_at` | while claimed | UTC timestamp of the claim |
| `heartbeat_at` | while claimed | UTC timestamp of the last heartbeat |
| `lease_until` | while claimed | UTC timestamp; `heartbeat_at` + 1 hour |
| `blocked_reason` | when `blocked` | one line: what blocks it, or the question for the owner |
| `pr` | optional | PR URL, or the branch name when the project has no code host |

- Lists are block lists; the exact `[]` is an empty list. Flow lists such as `[T00, T01]`
  are rejected (decision 2026-11-10, "block-only allow-list grammar").
- Strings may be plain or quoted; a plain value must fit the first-character rules in
  `docs/conventions.md` ("Plain values, by first character"). Quote a title with a comma,
  `: `, ` #`, or any character outside that grammar.
- `id`, `parent` and every entry of `blocked_by` are strings: an all-digit id is quoted
  (`"34"`). A reader rejects an id that parsed as an integer instead of coercing it.
- Timestamps: `YYYY-MM-DDTHH:MMZ` (seconds optional), always UTC, always quoted
  (`"2026-11-10T09:05Z"`), because the subset rejects them plain.
- Claim fields are either all present or all absent (`null` counts as absent).
- Unknown keys are an error, so typos fail loudly.

## Body
1. `# <id>: <title>`
2. Brief sections (W2), in this order: `## Goal`, `## Scope`, `## Done when`, `## Owns`,
   `## Blocked by`, `## Out of scope`, `## References`, `## Risk`, `## Size`.
   - `Goal`, `Done when` and `Milestone log` are required. `Owns` and `Blocked by` may be
     left out because the frontmatter is authoritative; when present they must match it.
   - **Done when** is a numbered list. Each item is machine-checkable (a test, a command,
     a file check) or starts with `Taste item:`, which makes it the owner's to judge.
   - A parent ticket has `## Children` (the waves and their ids) instead of `Scope`.
3. `## Milestone log`: always the last section; lines are only ever appended.

## States
Stored in `state`: `proposed`, `approved`, `in progress`, `verifying`, `merged`,
`taste pending`, `blocked`, `paused`, `dropped`.

**`ready` is computed, never stored:** `state: approved` and every id in `blocked_by` is
`merged` or `taste pending` (both are on the integration branch). A ticket whose blocker
is `dropped` is not ready; the coordinator reports it.

| From → to | Who | When |
|---|---|---|
| (new) → proposed | anyone (`create`) | every new ticket, including agent findings |
| proposed → approved | owner | owner approves the ticket or the Shape set |
| approved (ready) → in progress | worker, through `claim` | the claim succeeds |
| in progress → verifying | worker | branch pushed, hand-off written |
| verifying → in progress | coordinator | verifier failed, a fix round is left |
| verifying → merged | coordinator | merge checklist passed, `taste: false` |
| verifying → taste pending | coordinator | merged with unresolved taste items |
| taste pending → merged | owner | taste reviewed |
| in progress / verifying → blocked | worker or coordinator | out-of-scope need, two failed rounds, budget, unanswered ask |
| approved → blocked | coordinator | a blocker was dropped or a question came up |
| blocked → approved / in progress | coordinator, after the owner's answer | back to where it was |
| in progress / verifying → paused | coordinator (`/ax:pause`) | worker reached a checkpoint |
| paused → in progress | coordinator (`/ax:resume`) | work continues from its branch |
| in progress → approved | coordinator ("stop <ticket>") | worker stopped, claim released |
| any except merged → dropped | owner, or coordinator with the owner's OK | |

Any other transition is rejected. Leaving `in progress`, `verifying` or `paused` for
`approved`, `merged`, `taste pending` or `dropped` clears the claim fields; a parent
ticket is never claimed.

## Claiming
1. **Lock:** create `<id>.lock` with exclusive create (fails if it exists). It holds one
   line, `<holder> <timestamp>`. Every frontmatter write (claim, heartbeat, set state,
   log) takes the lock, re-reads the file, checks, writes, and removes the lock. A lock
   older than 60 seconds is abandoned and may be removed.
2. **Claim:** allowed when the ticket is ready, or `in progress` with a stale lease (the
   coordinator restarting it from its branch). Sets the claim fields, `state: in progress`
   and appends a `claimed` milestone. A live claim held by another holder fails loudly.
3. **Lease and heartbeat:** every heartbeat sets `heartbeat_at` to now and `lease_until`
   to now + 1 hour. Workers heartbeat about every 15 minutes during long steps; logging a
   milestone counts as a heartbeat.
4. **Stale:** `now > lease_until` **and** the coordinator cannot see the worker running.
   Both must hold. Paused, verifying and blocked tickets are never stale.

## Milestone log
One line per milestone: `- <date or timestamp> <milestone>[: <detail>]`.
Milestones: `claimed`, `built`, `verifying`, `verdict`, `merged`, `blocked`, `paused`,
`resumed`, `dropped`, plus the state names `proposed`, `approved`, `in progress`,
`taste pending`, and `pr` (link PR). Detail is free text on the same line.

**Attach evidence (plain files):** the ≤15-line verdict summary goes into the ticket's
milestone log, with a pointer to the full bundle in the run folder. The bundle itself is
never committed. The summary lines follow the `verdict` line, indented by two spaces; the
pointer is relative to the project's run folder (`run-folder.md`). Summary format:
`evidence.md`.

## Parents
One parent ticket per Shape run; its children name it in `parent`. "What's next" = the
ready children, ordered by `wave`, then by id in natural order (`T2` before `T10`).

## Example
```yaml
id: ACME-12
title: "Search box on the orders page"
state: in progress
wave: 1
parent: ACME-10
owns:
  - src/orders/search/
  - tests/orders/search/
blocked_by:
  - ACME-11
size: M
risk: normal
taste: true
surface: orders page
claimed_by: t/ACME-12-search-box
claimed_at: "2026-11-10T09:05Z"
heartbeat_at: "2026-11-10T10:20Z"
lease_until: "2026-11-10T11:20Z"
```
Body, after the frontmatter:
```markdown
# ACME-12: Search box on the orders page

## Goal
Find an order by number or customer name.

## Scope
1. A search box above the orders table, filtering as you type.

## Done when
1. Typing an order number shows only that order (end-to-end test `orders-search`).
2. Taste item: the empty-result message reads well.

## Out of scope
Search on other pages.

## References
`docs/decisions.md`: W4.

## Risk
normal

## Size
M

## Milestone log
- 2026-11-10 approved
- 2026-11-10T09:05Z claimed: t/ACME-12-search-box
```
The same ticket after verification and merge: `state: taste pending`, claim fields
removed, and the milestone log continues:
```markdown
- 2026-11-10T11:40Z built: pushed 3f2a9c1
- 2026-11-10T11:41Z pr: https://github.com/example-org/example-app/pull/34
- 2026-11-10T11:41Z verifying
- 2026-11-10T12:30Z verdict: pass, round 1; bundle evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/
  ACME-12 pass on 3f2a9c1 (round 1, 48 min)
  Done when: 1 pass, 0 fail, 0 not verified, 1 taste
  Formal: 212 pass, 0 fail
  Tampering: clean
  Taste 2: the empty-result message reads well: type "zzz" on /orders
  Bundle: evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/
- 2026-11-10T12:45Z taste pending: merged into dev as a71be04, waiting for the owner
```
