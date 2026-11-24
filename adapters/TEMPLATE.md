# Adapter template

The skeleton `/ax:onboard` fills in to connect stax to a tracker, docs location or code
host that has no built-in adapter (decisions P5, P6). Copy this file to
`<config dir>/stax/adapters/<name>/ADAPTER.md` for a company backend (never into this
repo, which stays generic), replace every `<...>`, and delete these instructions. A
filled-in example is [`github-issues/ADAPTER.md`](github-issues/ADAPTER.md); the plain-files
adapter is specified by `docs/contracts/tickets.md`.

Rules for whoever fills it in:
- **Every verb gets a row.** A verb the backend can't do is mapped to its emulation, or
  to "stop and report"; it is never left blank, because skills improvise around a
  missing row. The verbs are those of `docs/contracts/verbs.md`.
- **Name exact calls.** An MCP tool name with its arguments, or a CLI command with its
  flags, checked against the backend's current docs, never guessed.
- **Fail loudly.** Say how each verb notices failure (exit code, error field, missing
  result) and turn it into a non-zero result naming the ticket. An unreachable backend is
  never an empty answer.
- **Fiddly parts are scripts with tests** (claims, state mapping, parent links) in the
  adapter folder, tested against a fake backend, never the real one.

---

# Adapter: <backend name>

<One line: what the backend is and which verb groups this adapter covers: tickets,
docs, code host.>

## Settings
- Project settings: `tracker.adapter: <name>`, `tracker.space: <the project, board or
  repo key, e.g. ACME>` (and/or `docs.location: <name>`).
- Identity used to write: <account, token source; tokens never in the repo>.
- Requirements: <CLI version or MCP server, permissions or scopes>.

## How a ticket lives in the backend
Every field and state of `docs/contracts/tickets.md` has a home, or an emulation.

| Ticket field | In the backend |
|---|---|
| `id` | <native key, e.g. ACME-12> |
| `title` | <field> |
| `state` (all nine stored states) | <status field, column, or labels; how each state maps; what counts as malformed> |
| `wave`, `owns`, `size`, `risk`, `taste`, `surface` | <custom fields, or a metadata block in the description> |
| `parent` | <native parent/epic link, or emulation> |
| `blocked_by` | <native dependency link, or emulation> |
| `claimed_by`, `claimed_at`, `heartbeat_at`, `lease_until` | <where the claim and lease live> |
| `blocked_reason`, `pr` | <field or comment> |
| milestone log | <comments, history, or a log field; append-only> |

## Tickets

| Verb | Backend call | Emulation and notes | Fails when |
|---|---|---|---|
| `find ready` | <call> | <ready = approved and every blocker merged (or taste pending on another surface); children only; ordered by wave then id> | <...> |
| `get` | <call> | <how the full record is assembled> | <not found; malformed> |
| `create` | <call> | <always `proposed`; how parent and blockers are linked and re-read> | <a W2 field missing> |
| `claim` | <call> | <atomic update, or write then re-read; see "Emulating missing features"> | <not ready; parent; live claim by another; lost the race> |
| `heartbeat` | <call> | <renews lease_until to now + 1 hour for the current holder only> | <holder is not the claimant> |
| `set state` | <call> | <enforces the child and parent tables of `tickets.md`; records the actor> | <transition not allowed; actor missing or malformed> |
| `log milestone` | <call> | <appends one line with the actor; renews the holder's lease> | <unknown milestone; actor missing or malformed> |
| `attach evidence` | <call> | <summary of at most 15 lines plus bundle pointer; screenshots only if the backend takes attachments> | <summary too long; no valid `verdict.md`> |
| `link PR` | <call> | <stores the link; records the actor> | <not found; actor missing or malformed> |
| `close` | <call> | <`merged` or `dropped`; clears the claim> | <transition not allowed> |
| `stale` | <call> | <in-progress children whose lease expired at the given time; reads only> | <backend unreachable; malformed ticket; bad time> |

## Docs

| Verb | Backend call | Emulation and notes | Fails when |
|---|---|---|---|
| `read start-here` | <call> | <...> | <missing: point to `/ax:onboard`> |
| `write note` | <call> | <one whole write, then re-read and compare> | <re-read differs> |
| `add decision` | <call> | <append, newest at the bottom, in the `verbs.md` shape> | <log missing> |

## Code host

| Verb | Backend call | Emulation and notes | Fails when |
|---|---|---|---|
| `open PR` | <call> | <base defaults to the integration branch; never production outside `/ax:ship`; `draft: true` opens a draft (CI and review skip it), or says how a host without drafts emulates it> | <branch not pushed> |
| `mark PR ready` | <call> | <turns the draft into a PR ready for review, once, at the end of a batch; already ready is success> | <PR not found; base is production outside `/ax:ship`> |
| `CI status` | <call> | <maps to pending, pass, fail or none, plus failing names> | <host unreachable> |
| `merge` | <call> | <the host's merge commit of the PR, pinned to the reviewed head commit, then the branch deleted; never squash, rebase or force; one at a time; the caller has checked review, CI, overlap and risky paths; returns the merge commit SHA> | <head moved since the review; draft or closed PR; base is not the target; conflict; host refuses> |

## Emulating missing features
Pick the emulation for each feature the backend lacks, and say which you chose.
- **Atomic claim.** Best: the backend's own compare-and-set (a version or `updated_at`
  precondition; a stale write is refused). Without it: write the claim to an
  append-only, server-ordered log (comments, history) and re-read; the first valid claim
  in server order wins, and every claimer reads the same order, so exactly one wins.
  Last-writer-wins fields (assignee, a text field) alone can't decide a race: two
  claimers can each read back their own write before the other's lands.
- **Lease.** Store `heartbeat_at` and `lease_until`, or derive them from server times of
  claim and heartbeat entries. Use server time over the local clock when you can.
- **States.** A status field with exactly these nine values, or one label per state.
  Exactly one state per ticket; anything else is malformed and fails loudly.
- **Brief fields.** Custom fields, or a metadata block in the stax YAML subset at the top
  of the description, read with `scripts/lib/yaml.mjs`.
- **Parent and blockers.** Native links when the backend has them; otherwise ids in the
  metadata block. Read them back after writing.
- **Milestone log.** Append-only comments, one per write, with the actor.
- **Evidence.** Attach key screenshots when the backend takes attachments; otherwise
  only the summary and the bundle pointer.
- **No way at all.** The row says "stop and report: <what is missing>", and onboarding
  tells the owner before the adapter is used.

## Connection test
Run by `/ax:onboard` before the adapter is saved, and safe to re-run any time. It only
reads, except an explicit setup step the owner approves.
1. Authenticated: <call>, and what success looks like.
2. The space exists and is reachable: <call>.
3. Every state, label or custom field the mapping needs exists: <call>; a missing one
   is named, with the setup step that creates it.
4. Each verb group answers one harmless read: <list, view, PR list>.
Any failure stops onboarding with the exact error; the adapter is not saved half-working.

## Untracked files to copy into ticket worktrees
Files the adapter needs inside a ticket worktree that git does not track (for example a
local token file the backend's CLI reads from the repo folder). Each goes into
`worktree.copy` in project settings, so it is copied, never committed.
- <repo-relative path, and why>, or "None" with the reason (e.g. the CLI keeps its login
  in the user's home folder).

## Limits
<Page sizes, rate limits, maximum links, fields that can be edited by hand and how a
hand edit is read back.>
