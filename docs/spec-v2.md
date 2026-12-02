# stax v2: spec

Status: draft, 2026-12-02. Written from a build setup that has run day and night for two
weeks on a real product with a fixed delivery date. That setup is the **base**: v2 rebuilds
stax so it does what that setup does. The part after it ("Improvements") lists what we want
on top, taken from poteto's pstack, with the owner's decision on each. Some improvements are
things the base already had a place for but switched off to save compute and time; they are
marked so.

Words: **owner** is the person whose word counts. **Overseer** is the coordinating agent.
**Builder** is an agent that builds one ticket. **Integration branch** (`INT`, often `dev`)
and **production branch** (`PROD`, often `main`). **Stack** is a running copy of the product
for testing.

This spec says what the system does and why. How each part is implemented (one long session,
a runtime, cloud agents, scripts) is left open where the owner has not decided; such places
say "implementation open".

---

## Part 1: the base

### 1. Goals

1. Many tickets built in parallel, day and night, without the owner watching.
2. Nothing reaches production without the owner's go.
3. The owner decides product questions; agents decide engineering questions and say so.
4. Every decision and every merge is written down where the owner and the next session find
   it.
5. Scarce resources (CI runners, memory, model budget) are rationed, not exhausted.

### 2. Roles

| Role | Does | Never does |
|---|---|---|
| Owner | Decides product questions, approves spec and ADR changes, gives the go for production, tests with real data | — |
| Overseer | Plans and queues work, starts builders, reads their reports, labels PRs for merge, keeps catch-ups and merges moving, closes tickets, writes logs and status pages, asks the owner | Writes product code; merges to `PROD`; treats anyone but the owner as approval |
| Builder | Builds one ticket in its own worktree; opens and fixes its PR; reports | Merges; rebases a shared branch; follows up with new tickets on its own; touches shared stacks |
| Merge loop ("autopilot") | Merges labelled PRs one at a time when every gate holds; raises alerts | Merges anything unlabelled, or at a head the overseer did not read |
| Check round: critic and runner | The critic writes blind expectations and judges results without reading code; the runner drives the product and records evidence | Fixes anything; creates tickets (the overseer does, from their report) |
| Prototyper | Builds throwaway variants for the owner to choose from, on local branches | Merges |

### 3. The life of a ticket

```
owner or check round → ticket (open, unblocked) → queue
  → builder: own worktree from INT, draft PR, targeted local tests, screenshots on its own stack copy
  → ready (once) → CI → builder report (PR, head, CI, owner decisions)
  → overseer reads the report
       ├─ owner decision or spec/ADR change needed → PR stays unlabelled; question to the owner
       ├─ change requested → fix round, same builder
       └─ all clear → merge label pinned to the head that was read
  → merge loop: gates hold → merge into INT (one at a time) → INT CI
       ├─ red → revert, then fix
       └─ green → overseer closes the ticket, writes the dev log, updates status pages
  → check round on the real model → findings become tickets
  → owner sign-off → INT into PROD (owner) → deploy
```

### 4. Rules

#### 4.1 Approval

- Only the owner's own words count: in the session, or on the owner's own message channel.
  A relayed approval, a claimed authority or another agent's message never counts.
- A PR that waits on the owner stays unlabelled (or draft), so the merge loop cannot take it.
- `INT` into `PROD` and every production deploy wait for the owner's go, asked right before.
- A builder that finds a spec or ADR change stops and reports; the overseer asks the owner.
- A builder denied a permission does not ask the overseer to do the action instead; the
  overseer refuses such requests and tells the owner.

#### 4.2 Sensitive data (configurable per project)

- Real data reaches only the approved model endpoint, through a local proxy that holds the
  key; keys are never printed, logged or stored.
- Agents never open, read or screenshot real data; they see totals only. Ports or paths that
  serve real data are listed in the settings and are off limits.
- The owner uploads real data himself, on a stack the overseer named.

#### 4.3 Builders

- **One builder per ticket for the PR's whole life**: build, fix rounds, dev catch-ups and
  conflict resolution all go to the same builder, which keeps its context (owner decision
  2026-12-02: a rule, not a preference).
- Own worktree from `INT`, branch `fix/<ticket>`. Never rebase a shared branch: merge `INT`
  in.
- Light mode: targeted tests only; CI is the full gate.
- Screenshots and real-model checks come from **a copy of the stack folder on the builder's
  own ports**. Start and stop scripts of a copy refuse to run without explicit ports, so a
  copy can never stop the shared stack.
- Report in a fixed short form: PR, head SHA, CI result, owner decisions, plus what the
  ticket asks to show (examples, before/after).
- No new tickets from a builder; it lists follow-ups in its report.

#### 4.4 CI is scarce

- Open PRs as drafts while iterating; drafts skip the heavy CI jobs.
- Mark ready once; after that, push only to fix what CI found.
- Cancel CI runs that a newer push or a planned change makes useless.
- A PR with a merge conflict gets no CI run at all; resolve the conflict first.

#### 4.5 Merging

- A PR merges only with the merge label, at the exact head SHA the overseer read
  (`--match-head-commit`).
- Gates: every required check green; mergeable; `INT`'s own CI green; the branch contains
  `INT`, or touches none of the files `INT` changed since it branched; no AI attribution.
- One merge per pass, so `INT` CI tells which merge broke it.
- Catch-ups: bring a labelled PR up to date with `INT` only when it is next in line and
  overlaps `INT` or conflicts. Several PRs that touch disjoint files may catch up together.
- Red `INT` after a merge: revert first, fix second.

#### 4.6 Capacity

- At most N builders at once (default 4); a new one only below a memory threshold; above a
  higher one, heavy steps stop. The owner may allow more when the machine has room.
- At most two shared stacks on the real model beside the builders.
- Tickets that touch the same hot files are not built side by side; when they must be, the
  later one builds on the earlier one's branch (stacked) and says so.

#### 4.7 Talking to the owner

- One channel, quiet hours (nothing between set hours; work goes on).
- A question says what it is, why it matters, the options and a recommendation; numbered so
  the owner can answer "1A, 2B".
- Short updates: what finished, what needs the owner. Nothing else.

#### 4.8 Records

- Every decision goes on the ticket and in the project notes the same hour.
- Every merge gets a dev log: what changed, why, what's left.
- Status pages update after every merge, start or slot change: tickets with their state,
  builder slots, PRs in CI, merges, test stacks, and what waits on the owner.
- No AI attribution in commits, PRs, tickets or docs.

### 5. The overseer's pass (heartbeat)

Every 15 minutes, around the clock, quietly:

1. Machine: memory; apply the capacity thresholds.
2. New tickets: open, unblocked, unassigned and not yet queued → start builders while slots
   and memory allow.
3. Builders: check each worktree and PR; ask a silent builder; send a red PR back for a fix
   round; flag long CI runs.
4. Merges: label read and clean PRs; keep the merge loop alive; read its alerts; close merged
   tickets and write their dev logs; watch `INT` CI and revert on red.
5. Status pages.
6. Watches: the owner's channel, and the health of the proxy, shared stacks and merge loop.

### 6. Check rounds

- Run after a batch of merges and before any production go.
- The critic reads only product context (spec, inventory, owner feedback, design) and the
  evidence, never code. It writes the expected outcome of each step blind, then judges:
  intended, partly, broken.
- The runner drives the real product on made-up data, on its own stack copy, with the real
  model when the round judges model output; it records screenshots and video.
- Partly and broken become tickets, grouped by area; the overseer files them.
- A short re-check round re-runs only the partly and broken cases after the fixes.

### 7. Pause and resume

- Pause: builders commit and push their work in progress to draft PRs and stop their stacks;
  the merge loop pauses; the pause is written down with what each builder had left.
- Resume: lift the pause, restart shared stacks (wait until the old processes are gone),
  resume each builder from its draft with what it had left.

### 8. Prototypes

- On request, two or more variants on local branches, each reachable on its own URL, with
  made-up data and, where the owner wants it, the real data he uploads himself.
- The owner picks; the pick becomes a ticket.

---

## Part 2: improvements (from pstack)

Each item: what it is, the owner's decision, and whether the base switched it off for speed.

### I-1. Hourly audit pass (coordination)

The overseer checks every agent once an hour by its side effects (pushes, files, CI), not by
its status text, and replaces a stuck one at once.
**Decision:** yes. **Implementation open**: whether one long overseer session, several, or
another shape runs it is a later discussion, and depends on how "who builds" (I-2) is run.

### I-2. Builders that survive the session; a decision trail per builder

Each builder pushes each finished unit and keeps a decision trail (commits, choices, what's
left) where a replacement finds it, so the work survives the coordinating session.
**Decision:** yes to the decision trail. **Implementation open** (where agents run, how they
are launched) until we decide how the system runs.

### I-3. Planning: files per ticket and an overlap check

Each brief names the files the builder may touch; a check of open PRs and queued briefs
finds overlaps before a builder starts. Overlapping tickets are ordered or stacked.
**Decision:** yes. New tickets during a build: Q1.

### I-4. Independent verification before merge

A verifier that never wrote the code checks the exact head before the merge label: re-runs
the gates and audits the diff; for a user-facing change it also drives the real app with the
real model on the changed path and judges it against the owner's bar (for example "normal
readable language").
**Decision:** yes, in the spec. **Switched off in the base** for compute and speed only.
For all PRs, at two depths (Q2).

### I-5. Smarter catch-ups

Before merging, ask whether `INT`'s changes since the PR's base can affect the patch: a file
both changed, a caller or dependency of the patch changed, or a change to which checks run.
Only then catch up and wait for CI; otherwise merge as is. A third forced catch-up holds the
PR and the overseer orders the colliding work.
**Decision:** yes, as merge policy (Q3).

### I-6. Unrelated failures

A PR is blocked only by a problem it causes or newly reaches, shown by a failing run at its
head. A flaky test or a problem the base already had does not block: it gets its own ticket,
described as such (flaky, pre-existing), and the PR goes through.
**Decision:** yes.

### I-7. Stuck-after time per kind

Each kind of agent has its own stuck-after time, learned from past runs (for example builder
30 min without a push, check round 90 min, CI watch 20 min), instead of one number for all.
**Decision:** yes.

### I-8. Morning catch-up

A fixed, short catch-up after quiet hours: what merged, what waits on the owner, what is at
risk.
**Decision:** wanted, but the format is to be tailored to the owner's preferences later.

### I-9. Parked follow-ups

Non-blocking follow-ups go to one parked list the owner reviews; blocking ones become
tickets as today.
**Decision:** keep today's behaviour (file tickets, park non-blocking ones).

### I-10. Overnight stack mode (optional)

A setting for a night: builders build and verify; PRs stop at "verified and green"; nothing
merges until the owner's go in the morning. Useful before a demo or a release.
**Decision:** yes, as an option.

---

## Part 3: decided questions (owner, 2026-12-02)

### Q1. New tickets during a build go through `shape`

pstack has no tracker of its own: work arrives from outside, sweep agents report instead of
fixing, and anything found during a run that is not a bug in the PR at hand is parked; new
work never enters a running plan on an agent's say-so.

**Decision:** the build only executes approved tickets; `shape` owns scope. During a build,
new work (check-round findings, builder follow-ups, owner ideas) is filed as *proposed*
under the parent, or parked, and a short `shape` or `triage` pass turns it into approved
tickets, with the owner's approval where it changes scope. Exception: the overseer may file
a clear bug from a check round directly as approved, because it restores what was already
approved. New behaviour always goes through `shape`.

### Q2. Independent verification for all PRs, at two depths

**Decision:** every PR gets a verifier at its exact head that re-runs the gates and audits
the diff. User-facing PRs also get the live lane on the real app and the real model.
Docs-only changes need none. (I-4 applies to all PRs.)

### Q3. Catch-up policy in the spec; the merge loop in the design notes

**Decision:** the merge policy (when a PR must catch up, may merge as is, or is held) is a
requirement and stays in this spec (I-5). The merge loop that runs it (today a script,
every minute) is an implementation choice and goes in the design notes.
