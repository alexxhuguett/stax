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
| `create` | title, wave, parent id **or** parent-ticket, owns, blocked_by, size, risk, taste, surface?, brief body, actor? | new id; state is always `proposed` | a W2 brief field is missing; neither or both of parent id and parent-ticket; a parent brief without `## Children`; the parent id or a blocker has no ticket; the id exists; actor malformed |
| `claim` | `id`, holder | the lease: holder, claimed_at, lease_until | not ready and lease not expired; a parent ticket; live claim by another holder; lock busy after retry |
| `heartbeat` | `id`, holder | new `lease_until` | holder is not the current claimant (the worker has lost the claim and stops); ticket not `in progress`; lock busy after retry |
| `set state` | `id`, state, actor, reason (required for `blocked`) | new state | transition not allowed by `tickets.md` (the child table, or the parent table for a ticket with no `parent`); a move to `in progress` on a ticket with no claim fields; actor missing or malformed; lock busy after retry |
| `log milestone` | `id`, milestone, detail, actor | the appended line | milestone not in the `tickets.md` list; detail over one line; actor missing or malformed; lock busy after retry |
| `attach evidence` | `id`, verdict (`pass`/`fail`), path to `verdict.md`, bundle pointer, actor | the pointer as stored | validator missing; `verdict.md` invalid; summary over 15 lines; verdict, ticket or commit disagree with `verdict.md`; ticket not `verifying`; actor missing or malformed; lock busy after retry |
| `link PR` | `id`, PR URL or branch, actor | stored link | ticket not found; actor missing or malformed; lock busy after retry |
| `close` | `id`, outcome (`merged` or `dropped`), actor | final state | transition not allowed; actor missing or malformed; lock busy after retry |
| `stale` | ticket folder or tracker; time to evaluate at (UTC timestamp, default now) | every child ticket in `in progress` whose lease has expired at that time: id, holder (`claimed_by`), `heartbeat_at`, `lease_until`; an empty list when there are none; separately, `no_claim`: the ids of `in progress` children with no claim fields | tracker or folder unreachable; a ticket is malformed; the time is not a valid UTC timestamp |

Notes:
- **Actor** (W3, P5): `set state`, `log milestone`, `attach evidence`, `link PR` and
  `close` require the actor making the write; on `create` it is optional and recorded
  when given. The actor is given in the holder format of `tickets.md` (a worker's branch,
  `coordinator` or `owner`). It is used for the lock file and recorded on the milestone
  line the write appends (`tickets.md`, Actors). The adapter enforces the allowed
  transitions, not identity: the "Who" column of `tickets.md` is a rule for agents,
  checked by the verifier and the coordinator, not authentication.
- **Who claims** (W5 refinement, decision 2026-11-11 "The coordinator claims; workers
  never do"): the coordinator calls `claim` with the worker's ticket branch as holder,
  right before it launches that worker. A worker never calls `claim`; it only checks
  that the ticket is `in progress` and held by its branch, then keeps the lease alive.
- **Who renews a lease** (W3): only a write by the lease holder. `claim` for the holder
  and `heartbeat` by the holder renew it, and so does `log milestone` when its actor is the holder and
  the ticket is `in progress`. A milestone logged by anyone else, such as the
  coordinator recording a `decision`, never renews it, so `stale` still finds a dead
  worker. The one exception is a resume (`set state` back to `in progress`, below).
  After each push of the ticket branch the worker calls `heartbeat` (W3 counts pushes
  as heartbeats).
- **Lock busy** (W3): every verb that writes a ticket (`claim`, `heartbeat`, `set
  state`, `log milestone`, `attach evidence`, `link PR`, `close`) waits for the
  ticket's lock and fails with "lock busy after retry", leaving the ticket unchanged,
  when the lock stays held (`tickets.md`, Claiming). `create` writes a new ticket and
  takes no lock.
- **Claim fields on state changes** (W3, P5): a move to `approved`, `merged`, `taste
  pending` or `dropped` clears the claim fields from any state; a move to `in progress`
  other than through `claim` needs existing claim fields and is refused without them
  (move to `approved` and `claim` instead) (`tickets.md`, Claiming, item 9).
- `create` with parent-ticket makes a parent ticket (no `parent`), following the
  Parents table of `tickets.md`.
- `claim` re-run by the current holder renews the lease and succeeds.
- `set state` back to `in progress` (from `paused`, `blocked`, or `verifying` for a fix
  round) renews the lease in the same write, so `stale` never lists a ticket that has
  just resumed (W3, `tickets.md`, Claiming).
- `attach evidence` validates `verdict.md` with the evidence validator
  (`scripts/evidence.mjs validate`; "validator missing" when it is absent), then for
  plain files writes the `verdict` milestone line and the validator's summary under it
  in one locked write, pointing to the bundle in the run folder; the bundle and its
  screenshots are never committed. A tracker with attachments also gets the key screenshots (decision
  2026-11-10, "Plain-files tickets: evidence, readiness, location").
- `find ready` counts a `taste pending` blocker as merged, except for a dependent with the
  same `surface`; a dependent of a `dropped` blocker is not ready and the coordinator
  moves it to `blocked` (`tickets.md`, States).
- Plain files: every ticket verb runs through the tickets script against the main
  checkout's tickets folder, also when called from a ticket worktree; workers never
  commit ticket files on their own branches (`tickets.md`, Location).
- `claim` on an `in progress` ticket with an expired lease, or with no claim fields at
  all, is a takeover; only the coordinator starts one, after deciding the old worker is
  not running (`tickets.md`, Staleness and Claiming, item 10).
- `stale` decides only "lease expired" (`state: in progress` and the evaluation time is
  after `lease_until`); it never says a worker has stopped. The coordinator decides "not
  running" from its own view of the workers it launched, and only then starts a takeover
  (W3, `tickets.md`, Staleness). `stale` reads only; it changes no ticket and takes no
  lock. It never lists a parent, `paused`, `verifying` or `blocked` ticket. An `in
  progress` child with no claim fields has no lease, so it is never in the stale list;
  `stale` reports it under `no_claim` for the coordinator to handle the same way.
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
| `merge` | ticket id; commit: the full 40-hex SHA of the verified commit, already rebased onto the target's head; target (default: integration branch) | the target's new head, equal to the given commit | input outside the grammar below (usage error, nothing done); ticket not `verifying` or a parent; the target's head is not an ancestor of the commit (not rebased on the latest target); the target moved during the merge; the host refuses the update; the commit is not in the local clone; target is the production branch outside `/ax:ship` |

Notes:
- **What `merge` is** (W8, P5): the last step of the coordinator's merge, not the whole
  of it. Before calling it, the coordinator has rebased the verified commit onto the
  target's current head in a detached scratch worktree and re-run the checks there (the
  merge procedure, internal skill `merge-ticket`). `merge` then moves the target to
  exactly that commit as a **fast-forward**: a plain, never forced, update of the target
  branch. It never rebases, merges, commits to, pushes or force-pushes the worker's
  branch, never makes a merge commit and never resolves a conflict. A conflict or a
  failing check is found before `merge`, in the scratch worktree, and goes back to the
  worker (W8).
- **Accepted input grammar** (W9): `merge <ticket id> <commit>` plus the target, where
  `<commit>` is exactly 40 lowercase hex characters (`[0-9a-f]{40}`) and `<ticket id>` is
  the backend's id format. Any other input (a short SHA, a branch or PR name in place of
  the commit, a missing or extra argument) is refused with a one-line usage message and
  no call to the host.
- **Not a fast-forward:** the adapter checks that the target's head is an ancestor of the
  commit before updating it, and that the target still points at the new commit after.
  If the target moved in between, the coordinator syncs it and rebases again; the target
  is never overwritten.
- **Hosts that require pull requests:** where the target refuses direct updates, an
  adapter may merge a PR whose head is exactly the commit (from a branch the
  coordinator owns, never the worker's), checking the head commit at merge time; the
  output is then the commit the host records on the target. An adapter without that path
  fails with "the host refused a direct push" and the coordinator stops and reports.
  Whether a project on a code host uses PRs at all is meant to be a project setting: a
  `code_host` key is proposed for `config.md` (`github` or `none`, "none" meaning local
  merge and no PRs even when the repo is on a host) and is not in that contract yet.
- Merges go one at a time, through the coordinator (W8).
- `merge` into the production branch only happens inside `/ax:ship`, after the owner's
  explicit approval; the always-stop hook asks for it anyway.

## Example
The calls for one ticket, in order (plain-files adapter, `ACME-12`). The coordinator
claims with the worker's branch as holder, right before it launches the worker; the
worker never claims, and its heartbeats and milestones renew the lease (decision
2026-11-11, "The coordinator claims; workers never do").
```text
# coordinator
get ACME-12
claim ACME-12 t/ACME-12-search-box          -> lease_until 2026-11-10T10:05Z
# worker on t/ACME-12-search-box
heartbeat ACME-12 t/ACME-12-search-box      -> lease_until 2026-11-10T10:20Z
log milestone ACME-12 built "pushed 3f2a9c1" t/ACME-12-search-box
open PR t/ACME-12-search-box dev "ACME-12: Search box on the orders page" <summary>
link PR ACME-12 https://github.com/example-org/example-app/pull/34 t/ACME-12-search-box
set state ACME-12 verifying t/ACME-12-search-box
```
