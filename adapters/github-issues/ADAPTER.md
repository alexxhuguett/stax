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
on failure, exit 2 on bad usage. Tests: `tests/github-issues/`, against a fake `gh` (and a fake `git` for `merge`).
- `tickets-gh.mjs`: every ticket verb, the connection test and the label setup (and an
  earlier fast-forward `merge`, no longer the `merge` mapping; see Code host).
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
**Who claims** (decision 2026-11-11, "The coordinator claims; workers never do"): the
coordinator runs `claim` with the worker's ticket branch as holder, right before it
launches that worker. The worker never claims; it sends `heartbeat` (after each push and
from the heartbeat hook) and logs its milestones, which keep the lease alive.

GitHub has no compare-and-set on an issue, and every agent usually runs as the same
GitHub login, so the assignee can't tell two workers apart and last-writer-wins edits
can't decide a race. The claim is emulated with the comment order, which GitHub fixes:

1. **Pre-check.** Read the ticket (waiting while another write is in flight, below).
   Refuse a parent ticket, a ticket that is not ready, and a live claim by another
   holder (lease not expired by the local clock). An `in progress` issue with no claim
   is a takeover (`claimed: <holder>, takeover, no previous claim`), like an expired
   lease; only the coordinator starts one.
2. **Write.** Post a `claim` comment naming the holder.
3. **Re-read.** List all comments and replay them in GitHub's order (`created_at`, then
   comment id). A `claim` counts only when nobody holds the ticket, when it is the
   current holder renewing, or when the current lease had expired at the comment's
   time (a takeover). Any other claim comment lost and is ignored forever. Its writer
   also rewrites its marker to `outcome=lost`, so it never counts later, even if the
   winning claim is withdrawn.
4. **Decide.** If the replay's holder is not us, the claim **failed**: exit 1 with
   "lost the claim to <holder>", change nothing else, and stop. If it is us, move the
   label `ax:approved` to `ax:in-progress` (repairing two labels, below).
5. **Re-read the state.** If a state comment landed since our read (two coordinators,
   or a coordinator and the owner, changing the ticket at the same time: a
   `set-state blocked` or `close dropped` racing the claim), the claim was decided on
   stale data: delete the claim comment and exit 1 ("left approved while claiming ...;
   the claim was withdrawn"). Otherwise assign the trusted login (a visible signal only)
   and return the lease. Since the W5 refinement only the coordinator claims, so this
   race needs two writers acting on the same ticket at once.

Two claimers who both pass the pre-check both post; whatever the interleaving, both
re-read the same ordered list, so exactly one sees itself as holder and the other loses.
Tested in `tests/github-issues/tickets-gh.test.mjs` ("claim race"): two processes held
at a barrier until both have passed the pre-check, then one wins and one fails. The
losing comment stays on the issue as a record; the replay keeps ignoring it.

Heartbeats are `heartbeat` comments: the replay renews the lease only for the current
holder (also after `lease_until`, until someone takes over), so a worker that lost the
claim sees its heartbeat fail and stops. **Only the holder's writes renew the lease**
(`tickets.md`, Claiming item 7): a `milestone` renews it only when its actor is the
holder and the ticket is `in progress`, so a coordinator's `decision` line never keeps a
dead worker's lease alive; `evidence` and `pr` comments never renew it. A `state`
comment to `approved`, `merged`, `taste pending` or `dropped` clears the claim; a
`state` comment back to `in progress` renews it (resume, the one exception).

## One state label, always
A ticket issue has exactly one `ax:<state>` label: the one its **latest transition**
names. That is the latest state comment in GitHub's order, or a later fresh claim
following `approved` (which moves the label to `in progress` without a state comment).
One rule covers every label write: the repair done by every read (`get`, `find-ready`,
`stale` and the read inside each write) that finds two labels, every write's re-read after
its label edit (`claim`, `set state`, `close`), and a claim's withdrawal.
- **Re-read right before writing.** Each round re-reads the comments and labels just
  before its edit, so the target is the latest transition at that moment.
- **Write exactly the target.** The edit adds the target and removes every other `ax:`
  state label, whatever an earlier read showed. A stale edit can never leave no label.
- **Repeat until it holds.** The next round checks the labels against the latest
  transition again. A write overtaken by a newer one corrects itself and never stops on
  an older state. After 5 rounds it fails, naming the fix.
- A repair prints `tickets-gh: repaired ticket <id>: state labels <a>, <b> -> <kept> (the
  last state comment)` on stderr.
  - `get` also returns `repaired: { from, to }`, and `stale` returns
    `repaired: [{ id, from, to }]`.
  - `find-ready` lists a repaired ticket only if it is still `approved`.
- A `claim` that has to withdraw deletes its claim comment, then converges the labels the
  same way. It never puts `ax:approved` back over a rival's newer state.
- Two labels with no state comment are not guessed: the read fails, naming both labels and
  the `gh issue edit <id> --repo <space> --remove-label ...` fix.

Tested in `tests/github-issues/labels.test.mjs`, and with real parallel processes held at
exact `gh` calls in `tests/github-issues/races*.test.mjs`.

## Lock busy: the GitHub equivalent of the lock
There is no lock file, and a write is a comment plus label edits. Every writing verb
(`claim`, `heartbeat`, `set state`, `log milestone`, `attach evidence`, `link PR`,
`close`) instead:
1. **Waits for a write in flight.** If the latest `state` comment (since the latest
   fresh claim, which moves the label without one and counts as a complete transition;
   a renewal or takeover claim does not reset this) names a state the label does not
   show yet, or a fresh claim's comment is in while the label still says `approved`,
   another write is between its comment and its label edit:
   re-read every 200 ms.
2. **Withdraws a beaten write** (all of them except `claim` and `heartbeat`, which have
   their own re-read rules above). After posting, it re-reads the comments; if another
   trusted write (heartbeats aside) landed between what it read and its own comment, it
   decided on stale data, so it deletes its comment (`gh api -X DELETE
   repos/<space>/issues/comments/<id>`) and starts again from the read.
3. After 5 seconds of either, it fails with `<verb>: lock busy after retry: ticket <id>:
   <reason>; nothing was changed`, leaving the ticket as it found it (`tickets.md`,
   Claiming item 5). Tested in `tests/github-issues/tickets-gh-t05.test.mjs`.

## Tickets

Every command below is `tickets-gh.mjs <verb> --repo <space> --trust <login> ...`
(`check`, `setup-labels` and `create` need no `--trust`).

| Verb | Command | gh underneath | Notes |
|---|---|---|---|
| `find ready` | `find-ready [--parent <id>]` | `issue list --state open --label ax:approved --json ...`, then `issue view` of each blocker | Children only, ready per `tickets.md` (merged blockers; `taste pending` counts except on the same `surface`), sorted by wave then number. Fails above 1000 approved tickets rather than return part of them. |
| `get` | `get <id>` | `issue view --json ...`, `api repos/<space>/issues/<id>/comments --paginate --slurp` | The full record: fields above, `body`, `milestones`, `url`. |
| `create` | `create --input <ticket.json>` | `issue create --label ax:proposed [--parent <id>] [--blocked-by <ids>] --body-file -`, then `issue view` | The JSON has `title, wave, parent (id or null), owns, blocked_by, size, risk, taste, body` and optional `surface`; the body needs `## Goal` and `## Done when`. `parent: null` is the contract's parent-ticket create: an issue with no parent link, whose body also needs `## Children`. Re-reads the links and fails if GitHub did not record them. |
| `claim` | `claim <id> <holder>` | `issue comment`, comments re-read, `issue edit --add-label --remove-label --add-assignee @me` | Claims, above. |
| `heartbeat` | `heartbeat <id> <holder>` | `issue comment`, comments re-read | Fails when the ticket is not `in progress`, or the holder is not the claimant before or after the write. |
| `set state` | `set-state <id> <state> <actor> [--reason <text>]` | `issue comment`, `issue edit --add-label --remove-label`, `issue close` for `merged`/`dropped`, `issue edit --remove-assignee @me` on release, then `issue view` | Child or parent table by whether the issue has a parent. `approved` -> `in progress` of a child only through `claim`; any other move to `in progress` needs an existing claim (none: move to `approved` and `claim`). A move to `approved`, `merged`, `taste pending` or `dropped` clears the claim from any state. Reason required for `blocked`. |
| `log milestone` | `log <id> <milestone> <actor> [--detail <text>]` | `issue comment`, comments re-read | Exactly the milestone words of `tickets.md`, `decision` included; renews the lease only when the actor is the holder of an `in progress` ticket. Returns the line as re-read. |
| `attach evidence` | `attach-evidence <id> <pass\|fail> <verdict.md path> <bundle pointer> <actor>` | `issue comment`, comments re-read | Same rules as plain files: runs the plugin's validator `scripts/evidence.mjs validate` first ("validator missing" when it is absent), whose output is the summary (at most 15 lines, first line `<id> <verdict> ...`); checks that the verdict, ticket and commit agree with `verdict.md`, that the pointer is `evidence/<id>/<full sha>/` and the ticket a `verifying` child; then posts `verdict: <pass/fail>, round <n>; bundle <pointer> (by <actor>)` with the summary indented below, in one comment. |
| `link PR` | `link-pr <id> <PR URL or branch> <actor>` | `issue comment`, re-read | Never put `Closes #<id>` in the PR body: GitHub would close the issue on merge without moving its label, and the ticket would then read as malformed. The ticket closes through `close`. |
| `close` | `close <id> <merged/dropped> <actor>` | as `set state` | Final state; closes the issue. |
| `stale` | `stale [--at <UTC timestamp>]` | `issue list --state open --label ax:in-progress`, comments of each | `{ at, stale, no_claim }`: `stale` lists the in-progress children whose lease expired at `--at` (default now) with id, `claimed_by`, `heartbeat_at`, `lease_until`; `no_claim` lists the ids of in-progress children with no claim, never judged stale. Reads only. |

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
`gh` is the code host for a GitHub tracker too. `<space>` is `tracker.space`. Every value
is typed literally (no shell variables), so the command hooks can read the call.

| Verb | Mapping |
|---|---|
| `open PR` | `git ls-remote --exit-code --heads origin <branch>` (exit 2 means not pushed: fail); refuse a base equal to `branches.production` outside `/ax:ship`; then `gh pr create --repo <space> --head <branch> --base <base> --title <title> --body <summary>`, adding `--draft` when `draft` is `true`. The summary is passed as a quoted here-document (`--body "$(cat <<'EOF' ... EOF)"`), the one substitution the hooks accept. Prints the PR URL. Always name `--base`: without it `gh` uses the repository's default branch, and the always-stop hook asks. |
| `mark PR ready` | `gh pr ready <branch> --repo <space>` from the worker's own branch (or `gh pr ready <number> --repo <space>` when the job record names that PR); then `gh pr view <number or branch> --repo <space> --json url,isDraft,baseRefName`, which must show `isDraft: false` and a base that is not `branches.production` outside `/ax:ship`. Already ready: nothing to do, success. |
| `CI status` | `node ci-status.mjs --repo <space> <PR or branch>`, or `--commit <sha>`. Uses `gh pr checks --json name,bucket` (exit 8 means pending) or `gh api repos/<space>/commits/<sha>/check-runs`. Returns `pending`, `pass`, `fail` or `none` plus failing names; an unreachable host fails, never `none`. |
| `merge` | `gh pr view <PR> --repo <space> --json number,state,isDraft,baseRefName,headRefOid,mergeable`: fail on a draft, a PR that is not `OPEN`, a base other than the target, a `headRefOid` other than the given head, or `mergeable: CONFLICTING`. Then `gh pr merge <PR> --repo <space> --merge --match-head-commit <head> --delete-branch` (the host's merge commit, refused by GitHub if the head moved). Then `gh pr view <PR> --repo <space> --json state,mergeCommit` must show `MERGED`; the output is `mergeCommit.oid`. Never `--squash`, `--rebase`, `--admin` or `--auto`. |

`merge` (`verbs.md`, Code host; decision 2026-11-24, "Field run 1 debrief", which revises
W8): the caller (the autopilot, or the coordinator through `merge-ticket`) has already
decided the PR may merge: review says merge, PR CI green on the head, integration CI green,
and the branch contains the integration branch or shares no files with what is new on it
(no catch-up and no re-check then), unless a path in `runtime.risky_paths` is touched.
`merge` itself only pins the head and asks GitHub for a merge commit.
- **Accepted grammar**, every input:
  - `<PR>`: a PR number, `[1-9][0-9]{0,9}`, or `https://github.com/<space>/pull/<number>`;
  - `<head>`: exactly 40 lowercase hex characters;
  - target: a branch name (at most 200 characters, path segments of `[A-Za-z0-9._-]`
    starting with a letter, digit or `_`, no `..`, not ending in `.lock`);
  - `--repo <owner/repo>`: an owner of 1 to 39 `[A-Za-z0-9-]` starting with a letter or
    digit, `/`, a name of 1 to 100 `[A-Za-z0-9._-]`.

  Any other input (a short SHA, a branch in place of the head, a ticket id in place of the
  PR, an extra argument) stops with one line naming the grammar, before any `gh` call.
- **Who runs it:** the autopilot merges from its own script, which the command hooks never
  see. A coordinator's manual merge runs `gh pr merge` in its session, where the
  always-stop hook asks the owner first, by design.
- **Branch protection** that requires reviews or checks is fine: GitHub refuses the merge
  until they pass, and `merge` fails with GitHub's message. A protection rule that allows
  only squash or rebase merges makes `merge` fail; allow merge commits on the integration
  branch.
- **Earlier mapping, no longer used:** `tickets-gh.mjs merge <id> <commit> --target ...`
  fast-forwarded the target to a commit the coordinator had rebased (the W8 model before
  2026-11-24). The script still exists and is tested, but no skill may call it for
  `merge`: it rebases work and makes no merge commit.
- The production branch is the caller's guard: `merge` is called with it only inside
  `/ax:ship`, after the owner's approval.

Text sent to GitHub (bodies, comments, PR summaries) passes the secret scrub and the
no-AI-attribution rule before these commands run (`verbs.md`, Common rules).

## Emulated features
- **Atomic claim:** comment order plus re-read (Claims).
- **Lock busy:** wait for a write in flight, withdraw a beaten write (Lock busy).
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
- "Lock busy" narrows the race but does not close it: a write that edits labels just
  after another write's comment, before that comment is visible to it, can still
  interleave. The one-label invariant (below) repairs what it leaves.
- One repo per project: parents and blockers in another repo fail loudly.
- `gh` returns at most 50 blockers and 100 sub-issues per issue; a ticket over that fails
  instead of being read partly.
- Heartbeats add a comment each (about four an hour during long steps).
- Labels or bodies edited by hand are read back strictly: anything the rules above don't
  allow fails loudly, naming the ticket.
