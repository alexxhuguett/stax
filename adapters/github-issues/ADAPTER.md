# Adapter: GitHub Issues

Maps every generic verb (`docs/contracts/verbs.md`) to GitHub through the `gh` CLI. It
is one of the two built-in tracker adapters (decision P5); `adapters/TEMPLATE.md` is the
skeleton for any other. A verb not in this file stops and reports; it is never improvised.

## Settings
- Project settings (`docs/contracts/config.md`): `tracker.adapter: github-issues` and
  `tracker.space: <owner>/<repo>`, e.g. `example-org/example-repo`. Every call passes
  `--repo <tracker.space>`, so the current folder never decides which repo is written.
- `identity.github` from `domain.yml` is the **trusted login**, passed as `--trust`.
  Only comments by trusted logins count as claims, heartbeats and milestones, so nobody
  else can claim a ticket by posting a comment. Several logins: `--trust a,b`.
- Requirements: `gh` logged in (`gh auth login`) with access to the repo, issues turned
  on, and a `gh` that knows sub-issues and issue dependencies (`gh issue edit --parent`,
  `--add-blocked-by`; the connection test checks it). Written against `gh` 2.96.

## Scripts
All in this folder, Node built-ins only, JSON on stdout, one line on stderr and exit 1
on failure, exit 2 on bad usage. Tests: `tests/github-issues/`, against a fake `gh`.
- `tickets-gh.mjs`: every ticket verb, the connection test and the label setup.
  Run it as `node "${CLAUDE_PLUGIN_ROOT}/adapters/github-issues/tickets-gh.mjs" <verb>
  --repo <owner/repo> --trust <login> ...` (header of the file lists every verb).
- `ci-status.mjs`: the `CI status` verb.
- `model.mjs`: the pure rules (labels, metadata block, event comments, claim replay,
  transitions, readiness), shared by the two scripts above.

## How a ticket lives on an issue

| Ticket field (`tickets.md`) | On GitHub |
|---|---|
| `id` | the issue number, as a string (`"34"`) |
| `title` | the issue title |
| `state` | exactly one label `ax:<state>`, spaces as hyphens (`ax:in-progress`, `ax:taste-pending`); `merged` and `dropped` also close the issue (reason `completed` / `not planned`). Zero or two state labels, or an open/closed status that disagrees with the label, is malformed and fails loudly. |
| `parent` | the native parent issue (sub-issues). A ticket with no parent issue is a parent ticket. |
| `blocked_by` | the native "blocked by" issue dependencies, same repo only |
| `wave`, `owns`, `size`, `risk`, `taste`, `surface` | a metadata block at the top of the issue body, in the stax YAML subset, hidden in an HTML comment: `<!-- ax:meta` ... `-->` |
| body (brief sections) | the issue body after the metadata block |
| `claimed_by`, `claimed_at`, `heartbeat_at`, `lease_until` | computed by replaying the event comments (Claims, below) |
| `blocked_reason` | the detail of the latest `blocked` state comment |
| `pr` | the latest `pr` event comment |
| milestone log | the event comments, oldest first: `- <comment time> <milestone>[: <detail>][ (by <actor>)]` |

**Event comments.** Every write the adapter makes is one issue comment: a marker line,
then the milestone as people read it.
```text
<!-- ax:event kind=state to=verifying actor=t/ACME-12-search-box -->
verifying (by t/ACME-12-search-box)
```
Kinds: `claim`, `heartbeat` (not shown in the milestone log), `milestone`, `state`,
`pr`, `evidence`. Comments without a marker, or by untrusted logins, are discussion and
are ignored. Times are GitHub's `created_at`, never the local clock, so workers on
machines with skewed clocks agree.

## Claims (W3): assign, then re-read
GitHub has no compare-and-set on an issue, and every agent usually runs as the same
GitHub login, so the assignee can't tell two workers apart and last-writer-wins edits
can't decide a race. The claim is emulated with the comment order, which GitHub fixes:

1. **Pre-check.** Read the ticket. Refuse a parent ticket, a ticket that is not ready,
   and a live claim by another holder (lease not expired by the local clock).
2. **Write.** Post a `claim` comment naming the holder.
3. **Re-read.** List all comments and replay them in GitHub's order (`created_at`, then
   comment id). A `claim` counts only when nobody holds the ticket, when it is the
   current holder renewing, or when the current lease had expired at the comment's
   time (a takeover). Any other claim comment lost and is ignored forever.
4. **Decide.** If the replay's holder is not us, the claim **failed**: exit 1 with
   "lost the claim to <holder>", change nothing else, and stop. If it is us, move the
   label `ax:approved` to `ax:in-progress`, assign the trusted login (a visible signal
   only), and return the lease.

Two claimers who both pass the pre-check both post; whatever the interleaving, both
re-read the same ordered list, so exactly one sees itself as holder and the other loses.
Tested in `tests/github-issues/tickets-gh.test.mjs` ("claim race"): two processes held
at a barrier until both have passed the pre-check, then one wins and one fails. The
losing comment stays on the issue as a record; the replay keeps ignoring it.

Heartbeats are `heartbeat` comments: the replay renews the lease only for the current
holder (also after `lease_until`, until someone takes over), so a worker that lost the
claim sees its heartbeat fail and stops. A `milestone` renews the holder's lease; a
`state` comment to `approved`, `merged`, `taste pending` or `dropped` clears the claim;
a `state` comment back to `in progress` renews it (resume).

## Tickets

Every command below is `tickets-gh.mjs <verb> --repo <space> --trust <login> ...`
(`check`, `setup-labels` and `create` need no `--trust`).

| Verb | Command | gh underneath | Notes |
|---|---|---|---|
| `find ready` | `find-ready [--parent <id>]` | `issue list --state open --label ax:approved --json ...`, then `issue view` of each blocker | Children only, ready per `tickets.md` (merged blockers; `taste pending` counts except on the same `surface`), sorted by wave then number. Fails above 1000 approved tickets rather than return part of them. |
| `get` | `get <id>` | `issue view --json ...`, `api repos/<space>/issues/<id>/comments --paginate --slurp` | The full record: fields above, `body`, `milestones`, `url`. |
| `create` | `create --input <ticket.json>` | `issue create --label ax:proposed [--parent <id>] [--blocked-by <ids>] --body-file -`, then `issue view` | The JSON has `title, wave, parent (id or null), owns, blocked_by, size, risk, taste, body` and optional `surface`; the body needs `## Goal` and `## Done when`. Re-reads the links and fails if GitHub did not record them. |
| `claim` | `claim <id> <holder>` | `issue comment`, comments re-read, `issue edit --add-label --remove-label --add-assignee @me` | Claims, above. |
| `heartbeat` | `heartbeat <id> <holder>` | `issue comment`, comments re-read | Fails when the holder is not the claimant before or after the write. |
| `set state` | `set-state <id> <state> <actor> [--reason <text>]` | `issue comment`, `issue edit --add-label --remove-label`, `issue close` for `merged`/`dropped`, `issue edit --remove-assignee @me` on release, then `issue view` | Child or parent table by whether the issue has a parent. `approved` -> `in progress` of a child only through `claim`. Reason required for `blocked`. |
| `log milestone` | `log <id> <milestone> <actor> [--detail <text>]` | `issue comment`, comments re-read | Milestone names from `tickets.md`; renews the holder's lease. Returns the line as re-read. |
| `attach evidence` | `attach-evidence <id> <bundle dir> <summary file>` | `issue comment` | Checks the summary (1 to 15 lines) and the bundle's `verdict.md` (ticket, full SHA, round, verdict), then posts `verdict: <pass/fail>, round <n>; bundle evidence/<id>/<sha>/` with the summary indented below. |
| `link PR` | `link-pr <id> <PR URL or branch> <actor>` | `issue comment`, re-read | Never put `Closes #<id>` in the PR body: GitHub would close the issue on merge without moving its label, and the ticket would then read as malformed. The ticket closes through `close`. |
| `close` | `close <id> <merged/dropped> <actor>` | as `set state` | Final state; closes the issue. |
| `stale` | `stale [--at <UTC timestamp>]` | `issue list --state open --label ax:in-progress`, comments of each | In-progress children whose lease expired at `--at` (default now): id, `claimed_by`, `heartbeat_at`, `lease_until`. Reads only. |

The `actor` on `set state`, `log milestone`, `link PR` and `close`, and the `stale` verb,
come from the T04 contract additions; the actor is recorded on the milestone line as
` (by <actor>)` and checked for format only, never authenticated.

## Docs
This adapter does not hold docs. The docs verbs go to the docs location in project
settings (`docs.location`); with the default `repo` they are plain file operations:

| Verb | Mapping with `docs.location: repo` |
|---|---|
| `read start-here` | read `<docs.start_here>`; missing: tell the user to run `/ax:onboard` |
| `write note` | write the whole file once, read it back, fail if it differs |
| `add decision` | append the entry to `<docs.decisions>`, newest at the bottom; missing file fails |

## Code host
`gh` is the code host for a GitHub tracker too. `<space>` is `tracker.space`.

| Verb | Mapping |
|---|---|
| `open PR` | `git ls-remote --exit-code --heads origin <branch>` (exit 2 means not pushed: fail); refuse a base equal to `branches.production` outside `/ax:ship`; then `gh pr create --repo <space> --head <branch> --base <base> --title <title> --body-file -` with the summary on stdin. Prints the PR URL. |
| `CI status` | `node ci-status.mjs --repo <space> <PR or branch>`, or `--commit <sha>`. Uses `gh pr checks --json name,bucket` (exit 8 means pending) or `gh api repos/<space>/commits/<sha>/check-runs`. Returns `pending`, `pass`, `fail` or `none` plus failing names; an unreachable host fails, never `none`. |
| `merge` | `gh pr view <pr> --repo <space> --json baseRefName,headRefOid,mergeStateStatus`: fail when the base is not the target, `mergeStateStatus` is `BEHIND` (not rebased) or `DIRTY` (conflicts); `CI status` must be `pass`; then `gh pr merge <pr> --repo <space> --merge --match-head-commit <headRefOid>`; then `gh pr view <pr> --repo <space> --json mergeCommit` for the merge commit SHA. |

Text sent to GitHub (bodies, comments, PR summaries) passes the secret scrub and the
no-AI-attribution rule before these commands run (`verbs.md`, Common rules).

## Emulated features
- **Atomic claim:** comment order plus re-read (Claims).
- **States:** labels, because GitHub has only open and closed.
- **Lease and staleness:** replayed from event comments; `stale` evaluates them.
- **Brief fields:** the metadata block in the body.
- **Milestone log:** event comments.
- **Evidence screenshots:** not uploaded. `gh` and the REST API have no way to attach
  an image to an issue comment, so the ticket gets the summary and the bundle pointer
  only, as with plain files.

## Connection test
`tickets-gh.mjs check --repo <space>` runs, in order: `gh auth status`; `gh repo view
<space> --json nameWithOwner,hasIssuesEnabled`; `gh label list --search ax:` and fails
naming any missing state label; `gh issue list --limit 1 --json number,parent,blockedBy`,
which fails on a `gh` without sub-issues and dependencies. First-time setup:
`tickets-gh.mjs setup-labels --repo <space>` (creates or updates the nine `ax:` labels;
safe to re-run), then `check` again.

## Untracked files to copy into ticket worktrees
None. `gh` keeps its login in the user's own `gh` config, outside the repo, so
`worktree.copy` needs no entry for this adapter.

## Limits
- One repo per project: parents and blockers in another repo fail loudly.
- `gh` returns at most 50 blockers and 100 sub-issues per issue; a ticket over that fails
  instead of being read partly.
- Heartbeats add a comment each (about four an hour during long steps).
- Labels or bodies edited by hand are read back strictly: anything the rules above don't
  allow fails loudly, naming the ticket.
