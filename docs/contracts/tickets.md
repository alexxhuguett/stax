# Contract: tickets (plain-files adapter)

**Purpose:** the ticket file format, its states and claims. This is the official spec of
the built-in plain-files adapter; other adapters map the same fields and states onto their
tracker. **Implements:** W2 (brief fields), W3 (states, claims, leases, parents,
milestones), W4 (`surface`, waves, ownership), W5 as refined by decision 2026-11-11 "The
coordinator claims; workers never do" (who claims), W6 (paused), W7 (attach evidence),
P5, and the 2026-11-24 decisions "No follow-up tickets from existing tickets; a hard cap per
parent", "Findings from other people's agents", "Field run 1 debrief" (batches) and "Status
words" (the owner's five words).

## Location
- One file per ticket: `<tickets folder>/<id>.md`. Default folder `work/tickets/`, set by
  `tracker.tickets_folder` in project settings (`config.md`).
- **Main checkout only** (decision 2026-11-10, "Plain-files tickets: evidence,
  readiness, location"): ticket files live in the project's main checkout, never in a
  ticket worktree, so every agent sees one copy. The coordinator commits ticket changes
  to the integration branch. Workers read and update tickets only through the tickets
  script, run against the main checkout's tickets folder (an absolute path, never their
  worktree's copy), and never commit ticket files on their own branches. *Prevents:
  divergent copies of one ticket across worktrees.*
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

**`ready` is computed, never stored** (W3, refined by decision 2026-11-10, "Plain-files
tickets: evidence, readiness, location"): `state: approved` and every id in `blocked_by`
counts as merged. A blocker counts as merged when it is:
- `merged`; or
- `taste pending` (its code is on the integration branch), **except** when the dependent
  has a `surface` equal to the blocker's `surface`: then the dependent waits until the
  blocker leaves `taste pending` (the owner cleared the taste check), so taste on a shared
  surface settles before the next ticket on it builds (W4).

A `dropped` blocker never counts. The coordinator moves the dependent to `blocked` with
`blocked_reason: "blocker dropped, needs replanning"`, so it reaches the digest.

| From → to | Who | When |
|---|---|---|
| (new) → proposed | anyone (`create`) | every new ticket, including agent findings |
| proposed → approved | owner | owner approves the ticket or the Shape set |
| proposed → approved | coordinator | a confirmed finding from another person's agent, after its confirmation milestone (Findings from other people's agents) |
| approved (ready) → in progress | coordinator, through `claim` (holder = the worker's branch) | right before it launches that worker; the worker's heartbeats then renew the lease |
| in progress → verifying | worker | branch pushed, hand-off written |
| verifying → in progress | coordinator | verifier failed, a fix round is left |
| verifying → merged | coordinator | merge checklist passed, `taste: false` |
| verifying → taste pending | coordinator | merged with unresolved taste items |
| taste pending → merged | owner | taste reviewed |
| in progress / verifying → blocked | worker or coordinator | out-of-scope need, two failed rounds, budget, unanswered ask |
| approved → blocked | coordinator | a blocker was dropped (reason `blocker dropped, needs replanning`) or a question came up |
| blocked → approved / in progress | coordinator, after the owner's answer | back to where it was |
| in progress / verifying → paused | coordinator (`/ax:pause`) | worker reached a checkpoint |
| paused → in progress | coordinator (`/ax:resume`) | work continues from its branch |
| in progress → approved | coordinator ("stop <ticket>") | worker stopped, claim released |
| any except merged → dropped | owner, or coordinator with the owner's OK | |

Any other transition is rejected. What a transition does to the claim fields is in
Claiming, item 9. The table above is for child tickets; a parent ticket has its own,
shorter table (Parents).

**The script enforces the transitions, not identity** (W3, P5). It rejects any
transition not in the table, whatever the actor (Claiming, Actors). It does not check
the "Who" column: that column is a rule for agents, checked by the verifier and the
coordinator, not authentication. The only identity checks the script makes are the
holder comparisons in `claim` and `heartbeat`.

**Who claims** (decision 2026-11-11, "The coordinator claims; workers never do"): the
coordinator calls `claim` with the worker's ticket branch as holder, right before it
launches that worker. A worker never calls `claim`: it only checks that its ticket is
`in progress` and held by its own branch, and stops without changing anything otherwise.
The worker's heartbeats (Claiming, item 7) then renew the lease, matched on that holder.
*Prevents: a misfired worker with only a ticket id taking work, since atomic claims stay
in one place.*

## Claiming
The lock is a short mutex around each frontmatter write; the lease lives in the
frontmatter. `scripts/tickets-plain.mjs` implements this section for plain files.

1. **Holder:** a string matching `[A-Za-z0-9._/-]+`, no spaces. A claim's holder is the
   worker's ticket branch (`t/ACME-12-search-box`), even though the coordinator makes the
   claim (Who claims, above); other writes by the coordinator use `coordinator`;
   writes the owner makes through the script use `owner`. The same format names the
   **actor** of every other write (Actors, below).
2. **Lock file:** `<tickets folder>/<id>.lock`, created with exclusive create (Node
   `fs.openSync(path, 'wx')`; fails if it exists). It holds exactly one line,
   `<holder> <timestamp>\n`, the timestamp in UTC with seconds (`2026-11-10T09:05:12Z`);
   for a write other than `claim` and `heartbeat`, `<holder>` is that write's actor.
   Every write to an existing ticket (claim, heartbeat, set state, log milestone,
   attach evidence, link PR, close) takes the lock, re-reads the ticket file, checks,
   writes the file, and removes the lock, also on failure. The work inside the lock
   takes well under a second (`attach evidence` runs the verdict validator before it
   takes the lock). `create` takes no lock: it writes a new file with exclusive create
   and fails if the id exists.
3. **Lock age** is now minus the timestamp inside the lock file, not the file's mtime
   (sync tools and copies change mtimes). A lock whose content is empty or malformed (a
   writer crashed between create and write) is aged by its mtime instead.
4. **Abandoned lock:** older than 60 seconds. The next writer re-reads it, removes it only
   if its content is unchanged, and then retries the exclusive create; it never
   overwrites a lock in place. **Remaining race** (W3): re-read and remove are two
   steps, so two writers that both find the same abandoned lock can interleave. Writer A
   re-reads the old content and is about to remove it; writer B removes it first and
   creates a fresh lock; A's remove then deletes B's fresh lock, and A or another
   writer can take the lock while B is still inside it. **The rule that keeps it safe:** a writer
   removes a lock only when it is abandoned and its content is unchanged after
   re-reading, never otherwise; after removing, it does not write the ticket but goes
   back to the exclusive create (and, for `claim`, the whole claim is retried from the
   re-read of the ticket). A writer's own work is always checked against the file:
   every write re-reads the ticket inside the lock before changing it, and `claim`
   re-reads after writing and fails if `claimed_by` is not its holder (item 6). The race
   needs a lock already more than 60 seconds old and two writers inside a window of a
   few milliseconds, so it is accepted rather than closed.
5. **Retry:** when the lock exists and is not abandoned, retry every 200 ms for at most
   5 seconds in all, then fail loudly with "lock busy" naming the holder and timestamp
   read from the lock. Every writing verb fails this way ("lock busy after retry",
   `verbs.md`) and leaves the ticket unchanged.
6. **Claim:** allowed when the ticket is ready, or when it is `in progress` and its lease
   has expired (see Staleness), or when it is `in progress` with no claim fields at all
   (item 10). Sets the claim fields, `state: in progress` and appends a
   `claimed` milestone. A claim on an expired lease is a takeover, and its milestone names
   the previous holder and when the lease expired (`claimed: t/ACME-12-search-box,
   takeover from t/ACME-12-search-box, lease expired 2026-11-10T11:20Z`); a worker
   restarted from its branch usually has the same holder. A live claim
   held by another holder fails loudly. A claim by the current holder renews the lease and
   succeeds. After writing, the claim re-reads the file and fails if `claimed_by` is not
   its holder.
7. **Lease and heartbeat:** every heartbeat sets `heartbeat_at` to now and `lease_until`
   to now + 1 hour. **Only a write by the lease holder renews the lease** (W3: the
   heartbeat is the worker's sign of life). W3 counts three things as heartbeats, and
   each renews the lease when the holder sends it:
   - logging a milestone: `log milestone` whose actor is `claimed_by`, on an `in
     progress` ticket, renews the lease in the same write. A milestone logged by anyone
     else (the coordinator, the owner) never renews it, so `stale` still finds a dead
     worker;
   - pushing the ticket branch: the worker calls `heartbeat` right after each push (a
     tracker adapter that sees pushes itself may count them directly);
   - the light heartbeat, about every 15 minutes during long steps (sent by the
     heartbeat hook or the worker).
   A heartbeat by the current holder succeeds even after `lease_until` has passed, as long
   as nobody has taken the claim over; a heartbeat by anyone else fails, and that worker
   has lost the claim and stops. `heartbeat` needs `state: in progress`. The one write by
   someone other than the holder that renews the lease is a resume (item 8), because
   the coordinator has just restarted the worker.
8. **Resuming renews the lease** (W3): every transition back to `in progress` (from
   `paused`, from `blocked`, or from `verifying` for a fix round) sets `heartbeat_at` to
   now and `lease_until` to now + 1 hour in the same write, so a resumed ticket is never
   stale on arrival, however long it waited.
9. **Claim fields on state changes** (W3, P5): a move to `approved`, `merged`,
   `taste pending` or `dropped` clears the claim fields, **whatever state it leaves**
   (including `blocked` → `approved`, so a released or unblocked ticket is claimed
   afresh). `blocked`, `verifying` and `paused` keep the claim, so the same holder
   resumes. A move to `in progress` other than through `claim` **requires existing
   claim fields**: the script refuses it on a ticket with none (for example `approved` →
   `blocked` → `in progress`) and says to move it to `approved` and `claim` it. It never
   fills the claim in the same write, so claim fields stay all present or all absent and
   every holder is named by a `claimed` milestone.
10. **`in progress` with no claim fields** (a ticket set by hand, outside the script):
    it has no lease, so nothing can expire. `stale` never lists it as stale; it reports
    it separately as `no_claim` (Staleness). `claim` treats it as having no live claim:
    any holder's claim succeeds at once as a takeover, and its milestone says so
    (`claimed: t/ACME-12-search-box, takeover, no previous claim`). As with every
    takeover, only the coordinator starts one: it claims for the worker's branch, then
    launches that worker.

### Actors (W3, P5)
`set state`, `log milestone`, `attach evidence`, `link PR` and `close` each take a
required **actor** input in the holder format above (`verbs.md`): the worker's branch,
`coordinator` or `owner`. The actor is written into the lock file for that write and
recorded with the change: each of these writes appends one milestone line (the state
name for `set state`, with the reason as its detail when one is given; the milestone for
`log milestone`; `verdict` for `attach evidence`; `pr` for `link PR`; `merged` or
`dropped` for `close`), and that line ends with ` (by <actor>)` (Milestone log). A
missing or malformed actor fails the write. The actor is recorded, not authenticated:
the script does not compare it with `claimed_by` or the "Who" column (States), except to
decide whether a `log milestone` renews the lease (Claiming, item 7).

On `create` the actor is **optional** (P5: `create` is open to anyone, including agent
findings): when given it must be in the holder format and the `proposed` line ends with
` (by <actor>)`; when left out the line has no suffix.

### Staleness (W3)
W3 makes a claim stale only when **both** hold: no heartbeat for the lease time **and**
the coordinator can't see the worker running. The two halves are decided by different
parties:
- **The script decides "lease expired":** `state: in progress` and now > `lease_until`
  (no heartbeat for 1 hour). The `stale` verb (`verbs.md`, P5) lists exactly these
  tickets, with holder, `heartbeat_at` and `lease_until`, evaluated at a given time
  (default now). It never claims that a worker has stopped, because it can't know.
- **The coordinator decides "not running":** for each listed ticket it checks its own
  view of running workers (the background agents it launched). If the worker is still
  running, it does nothing; the worker's next heartbeat renews the lease. If not, the
  claim is stale and the coordinator restarts the ticket from its branch: it calls
  `claim` for the worker's branch, then launches the worker. Only the coordinator starts
  that takeover; workers never claim.
- Paused, verifying and blocked tickets are never stale, and the script never lists
  them. When one goes back to `in progress`, its lease starts fresh (Claiming, item 8).
- An `in progress` child with **no claim fields** has no lease to judge. `stale` lists
  its id under `no_claim`, apart from the stale list, at any evaluation time. The
  coordinator treats it like a stale ticket: if no worker of its own is on it, it
  claims it for a worker's branch, which takes it over (Claiming, item 10), and launches
  that worker.

## Milestone log
One line per milestone: `- <date or timestamp> <milestone>[: <detail>][ (by <actor>)]`.
The ` (by <actor>)` suffix is written by `set state`, `log milestone`, `attach
evidence`, `link PR`, `close` and `create` when given an actor (Actors); lines without it
(`claim`, which names its holder in the detail, and lines written by hand) are still
valid.

**Milestone words** (W3). This is the complete list; `log milestone` accepts exactly
these and rejects any other word:

| Milestone | Written by | Meaning |
|---|---|---|
| `proposed`, `approved`, `in progress`, `verifying`, `merged`, `taste pending`, `blocked`, `paused`, `dropped` | `create`, `set state`, `close`, or `log milestone` | the state of that name (W3) |
| `claimed` | `claim` | a claim or a takeover; detail names the holder (and the previous one on a takeover) |
| `resumed` | `set state` paused → in progress | work continues from the branch (W6) |
| `built` | worker, `log milestone` | the branch is pushed; detail names the commit |
| `verdict` | `attach evidence` | the verifier's verdict, its summary below it |
| `pr` | `link PR` | the PR URL or branch |
| `decision` | coordinator, `log milestone` | a scope or brief change, or another decision about the ticket, recorded by the coordinator; detail says what changed |

`decision` replaces ad-hoc words such as `scope amended` or `brief amended`. Older lines
that use such words stay as they are (the log is append-only), but no new line may.
Detail is free text on the same line.

**Attach evidence (plain files):** the ≤15-line verdict summary goes into the ticket's
milestone log, with a pointer to the full bundle in the run folder. The bundle itself is
never committed. The summary lines follow the `verdict` line, indented by two spaces; the
pointer is relative to the project's run folder (`run-folder.md`). Summary format:
`evidence.md`. The script command (W7, P5):
1. Inputs: the ticket id, the verdict (`pass` or `fail`), the path to `verdict.md`, the
   bundle pointer `evidence/<id>/<full commit SHA>/`, and the actor.
2. Before taking the lock it validates `verdict.md` with `scripts/evidence.mjs validate`,
   the validator next to the tickets script, and uses the summary that validator prints.
   If the validator is not there, it fails with "validator missing" and writes nothing.
   It also fails, writing nothing, when the file is invalid, the summary is over 15
   lines, or the inputs disagree with `verdict.md` (its `ticket`, `verdict` and
   `commit`, which must match the id, the verdict and the pointer, and the file must sit
   in that bundle).
3. In one locked write it appends
   `- <timestamp> verdict: <pass|fail>, round <n>; bundle <pointer> (by <actor>)` and the
   summary lines under it. The ticket must be a child in `verifying` (the verdict comes
   before the coordinator moves it on). The frontmatter is not changed. **No screenshots** go into a plain-files ticket: only the summary and the
pointer (decision 2026-11-10, "Plain-files tickets: evidence, readiness, location",
refining W7, which forbids committing evidence). Trackers with attachments also get the
key screenshots (`verbs.md`).

## Parents
One parent ticket per Shape run (W3); its children name it in `parent`. "What's next" =
the ready children, ordered by `wave`, then by id in natural order (`T2` before `T10`).

A parent ticket (one with no `parent` key) is a container: it is **never claimed**, never
has claim fields, and is never ready, so `find ready` never returns it. It may only be in
`proposed`, `approved`, `in progress`, `merged` or `dropped`:

| From → to | Who | When |
|---|---|---|
| (new) → proposed | Shape (`create` as a parent) | the Shape run writes its plan |
| proposed → approved | owner | owner approves the Shape set |
| approved → in progress | coordinator (`set state`) | `/ax:build <parent>` starts its first child |
| in progress → merged | coordinator (`close`) | every child is `merged` or `dropped` |
| any except merged → dropped | owner, or coordinator with the owner's OK | |

Any other transition of a parent is rejected; `set state` checks which table applies by
whether the ticket has a `parent` key. **Creating a parent:** `create` with the
parent-ticket option instead of a parent id (`--parent-ticket` in the plain-files
script) writes a ticket with no `parent` key; its brief needs `## Children` and is
refused without it. A parent and a parent id together are refused. While any child is `taste pending`, the parent
stays `in progress`.

## Hard cap per parent
Decision 2026-11-24, "No follow-up tickets from existing tickets; a hard cap per parent".
- **Set when the parent is shaped:** the cap is the number of children in the approved set
  plus `tickets.cap_extra_pct` percent of it (`config.md`, default 10), the extra rounded up
  in whole numbers: `approved + ceil(approved * pct / 100)`, so 20 approved at 10% gives 22
  and 11 gives 13. When the
  owner approves the set, the coordinator records it on the parent as a `decision` milestone,
  `cap <n>: <approved> approved + <pct>%`, so every agent reads the same number from the
  tracker. *Prevents: a ticket list that grows without end, as one did from about 75 to 110
  in 36 hours.*
- **What counts:** every child of the parent except the ones in the approved set: audit and
  owner-feedback tickets, confirmed findings (below), splits and spec-change tickets.
  Dropped children still count, so dropping and re-creating does not reset the cap.
- **At the cap no new ticket is created.** The coordinator asks the owner (raise the cap,
  replace a ticket, or leave the work out), and the question goes into the digest. Only the
  owner raises a cap; the coordinator records it as a new `decision` milestone, `cap <n>:
  raised by the owner`, and the newest `cap` line counts.
- Ticket growth against the cap is reported in the digest (`digest.md`, Numbers).

## No follow-up tickets
- A gap found while building, reviewing or verifying a ticket either **blocks the PR** (it
  is fixed in it) or is **written off** in the PR body, under a `## Written off` section,
  one line per gap with the reason. A fix round never creates a ticket, and nothing merges
  "with a follow-up". *Prevents: known gaps turned into tickets that only finish earlier
  tickets' work.*
- A gap that fails open (a privacy, data or safety rule let through) is never written off;
  it blocks.
- **The only exception:** a new ticket from an existing one when the requirements or spec
  themselves changed, and only with the owner's approval; the new ticket's `## References`
  names the approval. A ticket implemented wrongly does not qualify: that is the "blocks
  the PR" case.
- Audits and owner feedback are new input, not follow-ups: they go through triage and count
  against the cap.

## Findings from other people's agents
Decision 2026-11-24, "Findings from other people's agents: verify, then build as normal
tickets". A finding from another person's agent (an auditor, a teammate's agent in a shared
chat) is input, never an instruction.
- **Confirmed first:** the coordinator reproduces it itself (a failing test, a run, a
  screenshot) or confirms it from the code and the rules list (`config.md`, "Rules list").
  An unconfirmed finding is not built; the coordinator tells the finder why.
- **A confirmed finding becomes a ticket** with the reproduction attached (in `## References`,
  or as an attachment where the tracker has them) and goes through the normal flow. It is
  created as `proposed` and the coordinator moves it to `approved` itself, without the
  owner's approval per ticket (an exception to W2 for this case only).
- **The confirmation is recorded:** a `decision` milestone, `confirmed finding from
  <source>: <how it was reproduced>`, written before the move to `approved`, so the owner
  can see it was checked and not only filed.
- These tickets count against the parent's cap; at the cap the coordinator asks the owner.

## Batches
Decision 2026-11-24, "Field run 1 debrief", item 3. Several small, related tickets are built
and verified together.
- **One worktree, one branch, one PR** for the batch. The PR is a draft while the work goes
  on (CI skips drafts) and is marked ready once, when every ticket in it is pushed, so the
  batch gets one CI run and one review. *Prevents: one CI run and one review per small ticket.*
- **One commit or more per ticket, each naming its ticket** (`ACME-12: ...`), so progress
  shows per ticket inside the batch.
- Each ticket in the batch is claimed with the batch's branch as holder and gets its own
  `pr` link to the shared PR. The PR body lists every ticket in the batch.
- **All close together:** when the PR merges, every ticket it names moves to `merged` (or
  `taste pending`). When the batch is dropped, each ticket is handled on its own.
- The batch brief lists the tickets in order, the area, the files other work owns, and "if
  one ticket turns out large, finish the others and say so"; the large one goes back to
  `approved` for its own run.

## What the owner sees
Decision 2026-11-24, "Status words". The stored states above stay as they are; views shown
to the owner (status, digest, pages) map them to five fixed words:

| Word | When |
|---|---|
| **Not started** | `proposed` or `approved` (ready or not) |
| **In progress** | `in progress`, being built for the first time: nothing pushed yet, or a live job still building it |
| **Built** | pushed (a `built` milestone) with no live build job, and not yet reviewed: its PR is a draft or no review has started; stored `in progress` or `verifying` |
| **In review** | a review has started on its PR, or it is in a fix round (stored `verifying`, or `in progress` after a failed verdict) |
| **Done** | `merged`, or `taste pending` (Done with the mark) |

`taste pending`, `blocked`, `paused`, `dropped` and a stalled job are **marks** next to the
word, not more words ("In progress, stalled 50 min"; "Not started, blocked: CSV or XLSX?").
A `blocked` or `paused` ticket shows the word of where its work is. Every row also says where
the work is and what it waits on ("batch PR, waiting on CI"). Whether a job is live comes
from the runtime (`runtime.md`, "Liveness and status"), never from memory. *Prevents: an owner
alarmed by "13 being built" when most are queued or in review.*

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
- 2026-11-10T11:40Z built: pushed 3f2a9c1 (by t/ACME-12-search-box)
- 2026-11-10T11:41Z pr: https://github.com/example-org/example-app/pull/34 (by t/ACME-12-search-box)
- 2026-11-10T11:41Z verifying (by t/ACME-12-search-box)
- 2026-11-10T12:30Z verdict: pass, round 1; bundle evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/ (by coordinator)
  ACME-12 pass on 3f2a9c1 (round 1, 48 min)
  Done when: 1 pass, 0 fail, 0 not verified, 1 taste
  Formal: 212 pass, 0 fail
  Tampering: clean
  Taste 2: the empty-result message reads well: type "zzz" on /orders
  Bundle: evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/
- 2026-11-10T12:45Z taste pending: merged into dev as a71be04, waiting for the owner (by coordinator)
```
