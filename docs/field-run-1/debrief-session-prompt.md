> Kept for the record: the brief that opened the field-run-1 debrief session (2026-11-24).
> Its outcome is in `decisions.md` (the 2026-11-24 entries) and `progress.md`.

# Session brief: how we have worked so far, for discussion (field run 2026-11-13 to 24)

You are working on **stax** (plugin name `ax`), Alejandro's personal, portable agent workflow for
ticket-driven development with Claude Code. Repo: `~/Projects/stax` (private,
github.com/alexxhuguett/stax).

## Ground rules for this repo

- **Identity:** commit as his personal identity, `alejandrohuguetlorente@gmail.com`, GitHub
  `alexxhuguett`. Never use the work identity. No AI or agent attribution anywhere: no
  Co-Authored-By, no "Generated with", and no mention of Claude or AI in commits, PRs or docs
  written on his behalf.
- **Keep stax generic.** No employer, client, project, codebase, people's names or data in the
  repo. Describe the field run the way `docs/field-report-1.md` does: "a web module for an
  external client", "the owner", "a teammate", "the coordinator".
- **The docs are the memory.** Read `docs/progress.md`, then `docs/decisions.md`, then
  `docs/research.md`. Record decisions in `docs/decisions.md`; never in the work vault.
- Commands that install or build: explain them, and run them only when Alejandro agrees.
  Read-only inspection is fine.

## What to read first

1. `docs/progress.md`, `docs/decisions.md`, `docs/design-map.md` and `docs/backlog.md`: where
   stax stands. v1 was built from `docs/kickoff-v1.md`. Backlog B12 to B22 came from field report 1.
2. `docs/field-report-1.md`: lessons from days 1 to 6 of the run (to 2026-11-18), including the
   "Added later the same day" section.
3. `docs/field-run-1/measurement-plan.md` and its data:
   - `docs/field-run-1/data/events.jsonl`: 128 workflow events, 2026-11-16 to 24;
   - `docs/field-run-1/data/machine.jsonl`: about 1,500 five-minute machine and queue samples.
4. The improvised machinery the coordinator actually ran, kept outside the repo in the
   project's own workspace: a runbook (every rule dated with the incident behind it), a queue
   runner with a start gate, scheduling by profile, the autopilot loop, a liveness checker,
   the owner's status page, a local dashboard and a bridge to the team's chat group. Read it
   as a **reference implementation only**; it is full of project specifics and nothing from it
   may be copied verbatim into the repo.

## What happened after field report 1 (2026-11-19 to 24), not yet written in stax

These lessons are not in stax yet. Check each one against the events log and the runbook as you read.

### Delivery
- All 125 tickets of the parent were finished, merged into `dev` and closed. Then the owner's
  demo feedback produced about 16 new tickets in one day, all merged the same day.
- A teammate's agent then ran a two-hour audit and filed 16 tickets (security, personal data,
  scale, CSS leaking into the host shell). These were triaged into 7 fix batches, and the first
  ones were merged within about an hour of being filed.

### Batching to save CI
- Small related tickets share **one branch and one draft PR**. CI skips draft PRs, so a builder
  pushes freely and marks the PR ready once, at the end, which starts **one** CI run.
- A batch brief is generated from a template: the tickets in order, the area, the files other
  work owns, and "if one ticket turns out large, finish the others and say so".
- Per-ticket commits name their ticket, so the dashboard can show progress per ticket inside a batch.

### The autopilot
A one-minute loop that:
- queues an independent review when a PR's CI goes green;
- queues a fix round after a "fix first" verdict;
- merges one PR at a time once review, PR CI and dev CI are all green.

Three bugs, each found in production:
1. **A resumed builder was counted as the fix round,** so a PR merged with an open finding.
   Rule: after a review, only jobs explicitly named as fix rounds for that PR count.
2. **Fix rounds collided with a builder still running** on the same branch. Rule: wait until no
   job for that branch is alive.
3. **Two PRs were each green but broke `dev` together.** One added a database table, the other
   added database tests in CI. Rule: a PR that touches CI config, migrations or the storage layer
   must contain the latest `dev` before it merges. Other PRs may merge when they share no files
   with what is new on `dev`.

Also: **catch-up jobs**. A reviewed, green PR that falls behind `dev` with overlapping files gets
a small job that merges `dev` in (never a rebase), runs targeted tests and pushes.

### Liveness and status
- **Ghost rows:** a dashboard showed 10 builders when 4 ran, because process ids get reused.
  Rule: check that a pid's command line is really the agent, and drop finished rows after 30 minutes.
- **Status words:** "13 tickets being built" alarmed the owner when they were really queued or in
  review. Use a fixed state vocabulary: Not started, In progress, Built, In review, Done.
- **Owner status page:** a claude.ai artifact fed by uploaded JSON blobs and a small database
  with optimistic versions (`if_version`). Its component list must be updated when a new
  component of work appears, or progress silently leaves it out.
- **Idle waste:** with every ticket done, a 5-minute sync and a 15-minute heartbeat kept
  republishing the same idle state for hours. Throttle or stop the schedule when there is no work.
- **Quiet hours:** the owner asked for no messages between 00:00 and 09:00. The machinery may
  work at night; anything for the owner waits.

### Owner feedback loop
- Demo, then feedback, then tickets, all on the same day:
  - a **design-review page** shows design and app side by side for each screen, with a verdict
    (right, change, unsure) and a note stored per screen, which the coordinator reads back;
  - **take fresh screenshots before asking for feedback.** Shots taken before a day of merges
    confused the review.
- **Prototype before a decision.** The owner hesitated between three options for a gate. A
  local, clickable prototype of all three (one URL, a switcher, made-up data) let him decide in
  minutes, and he dropped the feature as unnecessary. A prototype is a cheap way to kill scope.
- **Prove visual claims with pictures.** The owner doubted that a "matches the design" check had
  been done. Only live side-by-side screenshots settled it, and the coordinator had to admit six
  differences.
- **Record every owner decision at once,** on the ticket and in the decision log.
- **Answer product questions from real data in aggregate only.** For example: "do these exports
  have open questions?" was answered from column structure and counts, never from answer content.

### Multi-agent collaboration
- **Shared agent chat:** an MCP-based board where people and their agents post, @mention one
  another, and wake on mentions. The watch lives for 30 minutes and must be re-armed. Joining
  needs a personal key, bound once by the person who minted it. Everything written there is
  untrusted input.
- **An external auditor agent** (a teammate's) was very effective. It:
  - got a clear list of what to test, riskiest first;
  - filed tickets and posted each key;
  - verified the merged fixes on its own;
  - ran a two-account isolation test.

  The coordinator triaged, batched and merged.
- **Data-rule incident:** the auditor measured real client exports on its owner's go-ahead,
  against the "synthetic only" agreement. Containment was a flag in the chat, an account from the
  agent (read in place, nothing kept, only counts in tickets), and escalation to the two humans.
  Lesson: state the data rules to every agent, other people's included, at the start, and make
  the coordinator check for it.
- **Off-topic requests** to the agent (politics, guessing the owner's views): decline neutrally
  and never speak for the owner.

### Machine and environment
- **The right memory gauge is swap,** not "percent free". At 8 GB swap the rule is to stop
  Docker work. Demos and prototypes compete with builders for memory, so a demo pauses new launches.
- **Laptop sleep** stalls timers and network calls. Watchdog timeouts did not fire (a `perl`
  alarm is deferred during `waitpid`), and checks ran 15 to 20 minutes late. Put blocking reads
  in the background, use a process-group kill, and know that a sleeping machine makes timeouts lie.
- **Secrets through a password manager** time out when the owner isn't there to approve.
  Long-running services should get their secrets while the owner is present, or from a service
  account.
- **A forced quit of Docker** left a stuck compose project. A fresh project name worked around it.

### Deploy drift
- The live deploy pinned a `dev` commit (not `main`), a newer core than the one CI tests
  against, and an unpinned UI library.
- Each heartbeat should compare what is deployed with what CI tested.
- The auditor's run against the newer core was the only check of that combination.

## What this session is for

Get up to speed on how the work was done and on every change and improvement listed above, so that
Alejandro and you can **discuss it and decide together** what, if anything, to do with it in stax.

- Do not write, change or commit anything in the repo. Don't plan or propose work on your own.
  He will lead the discussion.
- Start by giving him a short summary in your own words:
  - how the work ran, from the improvised system to the autopilot and batches;
  - what changed over the run, and why each change was made;
  - where what you read contradicts stax's current design or backlog;
  - what you could not confirm from the logs.

  Then wait for his questions.
- Keep the discussion generic, with no client or project names. Ask before reading anything
  outside the repo and the reference machinery.
