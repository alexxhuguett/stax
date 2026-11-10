# Contract: generic verbs

**Purpose:** the only operations skills use to reach tickets, docs and the code host.
Each adapter maps every verb to its backend (MCP tools, CLI, scripts) and says how it
emulates what the backend lacks. A verb with no mapping stops and reports; it is never
improvised. **Implements:** P5 (verbs, adapters), W3 (claims, leases, milestones), W7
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
| `find ready` | optional `parent` | ready tickets in order (`tickets.md`, Parents): id, title, wave, owns, surface | tracker unreachable; a ticket is malformed |
| `get` | `id` | the full ticket: frontmatter fields, body, milestone lines | not found; malformed |
| `create` | title, wave, parent, owns, blocked_by, size, risk, taste, surface?, brief body | new id; state is always `proposed` | a W2 brief field is missing |
| `claim` | `id`, holder | the lease: holder, claimed_at, lease_until | not ready; live claim by another holder; lock busy after retry |
| `heartbeat` | `id`, holder | new `lease_until` | holder is not the current claimant (the worker has lost the claim and stops) |
| `set state` | `id`, state, reason (required for `blocked`) | new state | transition not allowed by `tickets.md` |
| `log milestone` | `id`, milestone, detail | the appended line | unknown milestone |
| `attach evidence` | `id`, bundle path, summary (≤15 lines) | the pointer as stored | summary over 15 lines; bundle has no valid `verdict.md` |
| `link PR` | `id`, PR URL or branch | stored link | ticket not found |
| `close` | `id`, outcome (`merged` or `dropped`) | final state | transition not allowed |

Notes:
- `log milestone` also renews the lease of the ticket's holder.
- `claim` re-run by the current holder renews the lease and succeeds.
- `attach evidence` for plain files writes the summary under a `verdict` milestone line
  and points to the bundle in the run folder; the bundle is never committed. A tracker
  with attachments also gets the key screenshots.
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
log milestone ACME-12 built "pushed 3f2a9c1"
open PR t/ACME-12-search-box dev "ACME-12: Search box on the orders page" <summary>
link PR ACME-12 https://github.com/example-org/example-app/pull/34
set state ACME-12 verifying
```
