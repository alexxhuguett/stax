# Contract: generic verbs

**Purpose:** the only operations skills use to reach tickets, docs and the code host.
Each adapter maps every verb to its backend (MCP tools, CLI, scripts) and says how it
emulates what the backend lacks. A verb with no mapping stops and reports; it is never
improvised. **Implements:** P5 (verbs, adapters), W3 (claims, leases, staleness, milestones), W7
(attach evidence), W8 (merge), W10 (single writer, one write and re-read).

## Common rules
- Every verb either returns its output or **fails loudly**: a non-zero result with a
  message naming the ticket, file or ref. A failure is never reported as an empty result
  (an unreachable tracker is not "no ready tickets").
- Ticket records use the field names and states of `tickets.md`, whatever the backend.
- Text sent to a tracker or code host passes the secret scrub and the no-AI-attribution
  rule first.

## Tickets

| Verb | Inputs | Output | Fails when |
|---|---|---|---|
| `find ready` | optional `parent` | ready children in order (`tickets.md`, States and Parents): id, title, wave, owns, surface; never a parent ticket | tracker unreachable; a ticket is malformed |
| `get` | `id` | the full ticket: frontmatter fields, body, milestone lines | not found; malformed |
| `create` | title, wave, parent, owns, blocked_by, size, risk, taste, surface?, brief body | new id; state is always `proposed` | a W2 brief field is missing |
| `claim` | `id`, holder | the lease: holder, claimed_at, lease_until | not ready and lease not expired; a parent ticket; live claim by another holder; lock busy after retry |
| `heartbeat` | `id`, holder | new `lease_until` | holder is not the current claimant (the worker has lost the claim and stops) |
| `set state` | `id`, state, actor, reason (required for `blocked`) | new state | transition not allowed by `tickets.md` (the child table, or the parent table for a ticket with no `parent`); actor missing or malformed |
| `log milestone` | `id`, milestone, detail, actor | the appended line | unknown milestone; actor missing or malformed |
| `attach evidence` | `id`, bundle path, summary (≤15 lines) | the pointer as stored | summary over 15 lines; bundle has no valid `verdict.md` |
| `link PR` | `id`, PR URL or branch, actor | stored link | ticket not found; actor missing or malformed |
| `close` | `id`, outcome (`merged` or `dropped`), actor | final state | transition not allowed; actor missing or malformed |
| `stale` | ticket folder or tracker; time to evaluate at (UTC timestamp, default now) | every child ticket in `in progress` whose lease has expired at that time: id, holder (`claimed_by`), `heartbeat_at`, `lease_until`; an empty list when there are none | tracker or folder unreachable; a ticket is malformed; the time is not a valid UTC timestamp |

Notes:
- **Actor** (W3, P5): `set state`, `log milestone`, `link PR` and `close` take the actor
  making the write, in the holder format of `tickets.md` (a worker's branch,
  `coordinator` or `owner`). It is used for the lock file and recorded on the milestone
  line the write appends (`tickets.md`, Actors). The adapter enforces the allowed
  transitions, not identity: the "Who" column of `tickets.md` is a rule for agents,
  checked by the verifier and the coordinator, not authentication.
- `log milestone` also renews the lease of the ticket's holder. After each push of the
  ticket branch the worker calls `heartbeat` (W3 counts pushes as heartbeats).
- `claim` re-run by the current holder renews the lease and succeeds.
- `set state` back to `in progress` (from `paused`, `blocked`, or `verifying` for a fix
  round) renews the lease in the same write, so `stale` never lists a ticket that has
  just resumed (W3, `tickets.md`, Claiming).
- `attach evidence` for plain files writes the summary under a `verdict` milestone line
  and points to the bundle in the run folder; the bundle and its screenshots are never
  committed. A tracker with attachments also gets the key screenshots (decision
  2026-11-10, "Plain-files tickets: evidence, readiness, location").
- `find ready` counts a `taste pending` blocker as merged, except for a dependent with the
  same `surface`; a dependent of a `dropped` blocker is not ready and the coordinator
  moves it to `blocked` (`tickets.md`, States).
- Plain files: every ticket verb runs through the tickets script against the main
  checkout's tickets folder, also when called from a ticket worktree; workers never
  commit ticket files on their own branches (`tickets.md`, Location).
- `claim` on an `in progress` ticket with an expired lease is a takeover; only the
  coordinator starts one, after deciding the old worker is not running (`tickets.md`,
  Staleness).
- `stale` decides only "lease expired" (`state: in progress` and the evaluation time is
  after `lease_until`); it never says a worker has stopped. The coordinator decides "not
  running" from its own view of the workers it launched, and only then starts a takeover
  (W3, `tickets.md`, Staleness). `stale` reads only; it changes no ticket and takes no
  lock. It never lists a parent, `paused`, `verifying` or `blocked` ticket.
- Emulating an atomic claim: a lock file (plain files) or assign-then-re-read (a tracker
  without atomic updates); if the re-read shows another holder, the claim failed.

## Docs
The docs location (repo folder, vault, wiki...) comes from project settings.

| Verb | Inputs | Output | Fails when |
|---|---|---|---|
| `read start-here` | none | the start-here note | missing: tells the user to run `/ax:onboard` |
| `write note` | note path, full content | the content as re-read | the re-read differs from what was written (a lost edit) |
| `add decision` | date, title, decision, why | the appended entry | decision log missing |

Notes:
- `write note` replaces the whole note in one write, then re-reads it. Only the
  coordinator writes shared notes (start-here status, decisions, architecture); workers
  write only their hand-off note and docs inside folders their ticket owns (W10).
- `add decision` appends, newest at the bottom, in this shape:
  ```markdown
  ## 2026-11-10: Search filters run on the server
  Filtering happens in the orders API, not in the browser.
  **Why:** the table is paged; client-side search would miss orders.
  ```

## Code host
`gh` first; a project without a code host uses local git ("local merge").

| Verb | Inputs | Output | Fails when |
|---|---|---|---|
| `open PR` | branch, base (default: integration branch), title, body (≤15-line summary) | PR URL or number | branch not pushed; base is the production branch outside `/ax:ship` |
| `CI status` | branch, commit or PR | `pending`, `pass`, `fail` or `none`, plus failing check names | host unreachable |
| `merge` | branch or PR, target (default: integration branch) | merge commit SHA on the target | not rebased on the latest target; CI not green; conflicts (reported to the worker with the conflict) |

Notes:
- Merges go one at a time, through the coordinator (W8).
- `merge` into the production branch only happens inside `/ax:ship`, after the owner's
  explicit approval; the always-stop hook asks for it anyway.

## Example
A worker's calls for one ticket, in order (plain-files adapter, `ACME-12`):
```text
get ACME-12
claim ACME-12 t/ACME-12-search-box          -> lease_until 2026-11-10T10:05Z
heartbeat ACME-12 t/ACME-12-search-box      -> lease_until 2026-11-10T10:20Z
log milestone ACME-12 built "pushed 3f2a9c1" t/ACME-12-search-box
open PR t/ACME-12-search-box dev "ACME-12: Search box on the orders page" <summary>
link PR ACME-12 https://github.com/example-org/example-app/pull/34 t/ACME-12-search-box
set state ACME-12 verifying t/ACME-12-search-box
```
