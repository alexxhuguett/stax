# Field report 1: a six-day autonomous build on one laptop

What a real run taught us, written so stax can absorb it. Generic on purpose: no client,
employer, codebase or data names. The numbers are from the run's own logs.

## The run

- **Project:** a web module (Go backend, Svelte frontend, a Postgres store, LLM calls through
  a gateway) for an external client, with a fixed delivery date three weeks out. Strict data
  rules: no real rows in the repo, docs or tickets; real data only to EU-hosted models.
- **Shape of the work:** one parent ticket with about 110 child tickets by the end (about 75
  at the start; the rest came from reviews, two design audits, a spec audit and a hardening
  checklist). Two teammates took a handful of tickets with their own agents.
- **Setup:** one laptop (10 cores, 16 GB, 10 GB swap), three Claude subscriptions, one
  overseer session (the coordinator), headless `claude -p` builders and reviewers launched by
  a small queue script, a half-hourly heartbeat, a claude.ai status page for the owner and
  teammates. stax itself was **not** used: the run started before stax v1 shipped and the
  coordinator built its own machinery as problems appeared. That machinery is described in
  "The improvised system" below; most of it belongs in stax.
- **Output:** 94 pull requests merged into `dev` in six days (2026-11-13 to 18), every one after an
  independent review and a green CI run. `main` was never touched (owner only).
  Paid experiments cost about $14.
- **Owner time:** a few short sessions a day (decisions, design review, unblocking logins and
  Docker), plus nights away.

## What made quality go up

1. **An independent reviewer per PR, on a different account, with a sharp brief.** About half
   of all first reviews said "fix first", and every blocking finding was real. The brief that
   worked had four parts:
   - **Only a real problem blocks**, and the brief lists what counts for this ticket (a privacy
     leak, a statistics rule broken, a lost behaviour, a test that checks less than before,
     an unnamed design difference). Everything else is a follow-up.
   - **"Try first to break:"** three to six concrete attacks chosen by the coordinator for
     this change (the edge cases, the concurrency case, the other language, reduced motion).
   - **Read the ticket and its notes, not the PR body first;** run only the changed packages
     in its own worktree; never push.
   - **Report:** verdict, findings with file:line, blocking first.

   Examples it caught: identifiers split by an invisible character stayed readable after a
   "successful" scrub (twice, the second time in a cell holding nothing but the identifier);
   a log line revealing a sealed statistic before it was allowed; a flaky end-to-end test from
   a random seed (failed 1 run in 4); keyboard focus lost in five different screens; a
   dropped finding keeping a payout it should give back; a wording check refusing true
   sentences. None of these would have been found by the builder's own tests.
2. **Fix rounds stay narrow; leftovers become tickets.** A "fix first" sends only the blocking
   findings back; non-blocking ones go into the PR body as follow-ups or a new ticket. No
   third round was ever needed. A second, targeted review was used once, for a privacy fix,
   and found the remaining hole.
3. **Self-contained briefs with a fixed structure.** Read-first list in order (ticket and its
   notes, the shared how-to-help note, repo rules, the folders' READMEs, named decision
   files), how to work (claim, worktree, tests first and failing, no attribution), **"other
   sessions work at the same time on X, Y, Z: do not edit their files"**, **"nobody can
   answer questions: choose what keeps existing behaviour and claims less, write the choice
   in the PR, and go on"**, and a final report format (PR, what was built per scope item,
   proof per done-when item, verify result, decisions, what to break first). Builders
   almost never stalled on ambiguity, and their recorded decisions fed the coordinator's.
4. **The coordinator decides from the sources, the owner decides product.** Routine questions
   were answered from the decision records, the spec and an experiment's written decision
   (a statistics rulebook), then recorded. Only product questions went to the owner, batched
   into multiple-choice questions with a recommended option and one line of consequence each:
   16 questions answered in about five minutes. "Decided for you" lists kept the owner able
   to overrule.
5. **"Merged" is not "meets the spec": run a spec audit.** A strong-model audit read every
   acceptance criterion against the merged code. Of 152 criteria: 97 met, 43 partly, 10 not,
   2 out of scope, although nearly every ticket was closed. Biggest misses: translated texts
   that existed but were unreachable, a summary that silently disappeared after edits,
   features working only in the preview mock, privacy held by configuration instead of code.
   Tickets pass their own "done when"; nobody had checked the spec as a whole.
6. **A design audit with motion, not just screenshots.** The first audit compared static
   screenshots and still left the owner unhappy. The second ran the design prototype and the
   app side by side in Playwright and captured animation frames, then compared durations and
   easing with the design source: 27 of 31 animations differed. Static review misses motion.
7. **Verify the combination, not only each PR.** After merging several PRs the coordinator ran
   the full suite on the combined `dev` in a separate worktree. It never failed, which made
   batching merges (below) safe to adopt.
8. **State in files, visible to humans.** Per merged ticket: ticket closed with a resolution
   (what was built, merge commit), a short dev log in the docs location, the status page
   updated. Teammates could pick up free tickets because tickets nobody worked on were
   explicitly unassigned. Colleague PRs went through the same review and a local verify of
   `dev` plus their branch before merging.

## What made time go down

- **Many builders in parallel, once the machine allowed it:** 6 to 12 headless builders kept
  merges at 15 to 25 a day.
- **Several subscriptions** spread the five-hour usage windows; builders were assigned by
  filename suffix (`.personal`, `.work`, ...).
- **The test cache:** dropping `-count=1` from the local test target cut a full verify from
  about 25 to about 7 minutes.
- **Follow-up tickets instead of more fix rounds**, and **merging two disjoint, verified PRs
  back to back** instead of re-verifying each after the other.
- **The four changes adopted on the last day** (see "Bottleneck"): batch merges, no re-test
  when `dev` moved on unrelated files, at most six builders, and CI as the full gate with
  targeted local tests before a push.

## What cost time or broke

Ordered by hours lost.

1. **One test lane.** The rule was "nobody pushes unless the full local suite passes". One
   full run used ~900% CPU for 7 to 15 minutes, so only one could run at a time. With ten
   builders queued, a builder waited up to two hours, and every merge into `dev` made the
   waiting PRs merge `dev` again and re-run: one PR ran the full suite eleven times. This was
   the main bottleneck for the whole run.
2. **Throttling by CPU priority instead of memory.** After a crash, builders were moved to
   background priority with fewer threads. Full verifies then timed out (Go's 10-minute and
   vitest's 5-second limits) and nothing merged for about ten hours.
3. **Gauging the machine with the wrong numbers.** Gates used "memory free %" and load. At the
   real limit the owner flagged, `memory_pressure` still said 27% free and the 5-minute load
   was 24, while swap was 9 of 10 GB used and free pages were under 70 MB. One crash
   happened earlier (six builders, a reviewer and an experiment). **Swap used is the gauge.**
4. **Logins and connections.** One subscription's login expired at night ("Failed to
   authenticate: this login reached its time limit"); six builders stopped and nothing
   noticed for two hours. Pausing over a network loss and resuming also killed sessions.
   Each time the work survived only because it was committed in the worktree.
5. **Headless wait ceiling.** `claude -p` stops background tasks after ten minutes without a
   turn, so builders waiting on the test lane were cut off silently. Fixed with
   `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.
6. **Locks held while waiting for something else.** A run held the test lane for 48 minutes
   while Docker would not start; a frozen builder held it for 84 minutes; a hung test (one
   file running 15 minutes) held it; dead builders left stale locks.
7. **Disk.** The Go build cache grew to 89 GB across a dozen worktrees and filled the disk; a
   verify failed with "no space left on device".
8. **CI defaults.** CI's Go job used the default 10-minute package timeout while local used
   20; the largest package crossed 10 minutes and CI went red on a correct PR.
9. **Brief templating by text substitution.** `sed` replacements produced two empty briefs
   (caught seconds before launch), a reviewer told to diff the wrong PR number (three times),
   and an audit brief that would have overwritten the previous audit's folder.
10. **The coordinator's own brief error.** One brief paraphrased the spec and withheld data
    the spec allowed; the reviewer caught it. Briefs should cite the acceptance criterion, not
    restate it.
11. **Builders breaking shared things:** one killed the owner's review app and removed another
    session's lock; another used a bare `git stash`. Rules in briefs were not enough.
12. **Status drift.** The status script could only update tickets it already knew, so new
    tickets were missing from the owner's page for a day; the heartbeat showed long-finished
    jobs as "stalled" because it read session files, not process and PR state.
13. **User apps.** A notes app syncing a docs vault used two to three cores for hours, a third
    of the machine.
14. **Ticket growth.** Reviews and audits kept adding tickets (75 to 110). The owner stopped
    it: "we can't keep adding so many tickets". There was no scope-freeze mode.
15. **The real end-to-end run never happened.** It needed Docker, real model calls and the test
    lane at once; in two attempts it lost to the lane and to memory. It needs reserved
    capacity, not a place in the queue.

## The bottleneck and the fix adopted on the last day

| Change | Effect |
|---|---|
| **Batch merges:** collect reviewed PRs with green CI, merge them into one temporary branch, run the full suite once, merge them all | one full run instead of three to ten |
| **No re-test when `dev` moved on files the branch does not touch** | removes most re-runs |
| **At most six builders**, new ones only as others finish | shorter queue, less memory, less quota |
| **CI is the full gate:** before a push, builders run format, vet and race tests on changed packages and their importers, type check and related frontend tests; CI runs everything | the local lane is used only for batch verifies and browser runs |

Before the change, 57 of 60 recent CI runs were green and the one real failure was the timeout
in item 8 above, so CI could carry the gate. The guard is a red-CI rate check every heartbeat:
above about one in five PR runs failing on things targeted tests should catch, widen the
targeted set.

## The improvised system

What the coordinator built during the run. Each piece earned its place; none was designed up
front.

- **Queue runner** (a shell loop): launches `claude -p` builders from `jobs/*.md` and
  reviewers from `reviews/*.md`, the subscription chosen by filename suffix, the brief on
  stdin, a shared system prompt appended (attribution rule, push rule), JSON output to
  `out/<name>.json`. A `room()` gate before each launch: builder cap, swap used, load, a
  minimum gap between launches. Up to two reviewers at once. Renames a brief to
  `.started` on launch.
- **Heartbeat** (a script plus a written procedure run every 30 minutes): grades each job
  Working, Quiet, Waiting, Stalled, Finished or Stopped from its session log's last write, its
  process and its last step; writes the status page's data; the procedure says what to do for
  each grade (review a finished builder, merge a passing reviewer, requeue a stalled or
  stopped job with a RESUMING brief, clear a stale lock, freeze or thaw under load).
- **One shared lock** for heavy work (full suite, browser runs, dev servers) as a directory
  made with `mkdir`, polled every 30 s.
- **Freeze and thaw** with SIGSTOP and SIGCONT on a job's process tree, listed in a file.
- **RESUMING briefs:** a short brief pointing at the original brief and the worktree ("read
  git status and log, continue, do not redo committed work"). Every interrupted builder
  (usage limit, expired login, network loss, memory kill) came back this way without losing
  committed work.
- **Status page:** three JSON datasets (tickets, running jobs, waiting on the owner) uploaded
  to a shared page; builders labelled with one name for everyone, not by subscription.
- **Owner pause:** freeze the runner and every job, delete the heartbeat timer; resume thaws,
  re-arms, and requeues whatever died.

What was wrong with it: it lived in a scratch folder a reboot wipes; briefs were generated by
text substitution; the lock had no owner or lease; the heartbeat read files instead of
asking processes and the code host; the status script could not add tickets; nothing noticed
an expired login.

## Proposed changes to stax

Each is a proposal for the owner, in the backlog as B12 to B22.

1. **Capacity is measured, not assumed (W6, W12).** A machine gate before every launch on
   swap used, free pages and disk free, with load only as a secondary signal; per-machine
   limits recorded in the project config from an observed limit ("the absolute limit was:
   ..."). Three thresholds: stop launching, freeze and kill test processes of the newest
   non-lane jobs, stop container work. A frozen job still holds memory.
2. **Test tiers and a merge train (W7, W8; revisits "Nobody pushes without a passing
   check").** Before push: a scoped check (format, vet, tests of changed packages and their
   importers, related frontend tests). CI: the full suite. Into `dev`: a merge train that
   verifies a batch once and merges it; a branch behind `dev` on untouched files is not
   re-verified. The coordinator watches the red-CI rate and widens the scoped check if it
   rises. CI and local timeouts are kept equal by a check.
3. **A lane with an owner and a lease (W6).** The heavy-work lock records owner, start time
   and purpose; it expires after a set time; the holder renews it while working; a holder
   never waits on anything else while holding it; a waiter queue gives priority by age, and
   the coordinator can reserve the lane (for an end-to-end run) by pausing others.
4. **Hang and leak watchdogs (W5).** A single test over a set time is hung and is stopped; a
   lock with no live owner is cleared; disk use of build caches is watched and cleaned when
   no build runs.
5. **Accounts as a pool with health checks (W12, B9).** Builders are assigned to
   subscriptions by load and remaining window; an authentication or usage-limit failure is
   detected from the first failed call, the job is parked, the owner is notified at once,
   and parked jobs resume with a RESUMING brief after login or reset.
6. **Resume from the worktree is the recovery model (W5, W6).** Every builder commits early
   and often; any interruption (pause, crash, limit, login, network) is handled by a fresh
   session with a RESUMING brief. `/pause` should checkpoint and stop sessions rather than
   freeze them; `/resume` relaunches. Headless runs set the background wait ceiling to none.
7. **Briefs from structured data, validated (W4, W9).** Generate briefs from a template and a
   ticket record; refuse to launch a brief that is empty, still has placeholders, names a PR
   or branch that does not match the ticket, or writes into an existing output folder. Cite
   the acceptance criterion; never paraphrase it.
8. **The reviewer brief pattern (W7).** Make "only a real problem blocks" with a per-ticket
   list, and "try first to break" with coordinator-chosen attacks, the default verifier
   input; a different account or model from the builder; follow-ups instead of extra rounds.
9. **Scheduled whole-system audits (W7, W9).** A spec audit (every acceptance criterion
   against merged code, strict about "a test exists" versus "the test checks the criterion")
   at milestones and before Ship; a design audit with motion (prototype and app side by side,
   frame captures, timings from the design source) for UI projects. Their tickets go through
   the scope rule below.
10. **Scope freeze and ticket budget (W2, W6).** A mode where new findings become a later
    list unless they block delivery, and a cap on open tickets per parent; the coordinator
    reports growth.
11. **Batched owner decisions (W11).** Multiple-choice questions with a recommended option and
    one line of consequence, grouped by four, with "decided for you" defaults applied
    meanwhile; record every answer as a decision.
12. **Shared-resource safety by mechanism (P4).** Kill only processes you started (by recorded
    pid), remove only locks you own, never bare `git stash`, never touch ports reserved for
    the owner: hooks, not brief lines.
13. **Status from processes and the code host (W11).** The status view reads job processes,
    PRs, CI and tickets directly, adds new tickets automatically and labels builders by role,
    not account.
14. **External environment checks (W5).** Before a run that needs a container runtime, a
    doctor step checks it answers within seconds and clears stale compose state; a run that
    needs it gets reserved capacity.

## What did not need changing

- Independent verification as the load-bearing part (W7) held up: it found every serious bug.
- The owner as the only path to `main`, and the always-stop list (W8): never strained.
- State in files and tickets, re-read each pass (W6): it made every recovery possible.
- One writer for shared notes, few writes, re-read after (W10): no lost edits in the synced
  notes, even with many sessions.

## Added later the same day

- **Restarting the runner never stopped the old one.** `pkill -f "<full path>/runner.sh"` did not match a process shown as `./runner.sh`; three runners ran for hours with old rules and no builder cap. A coordinator must check that exactly one runner is alive after every restart (a pid file, not a pattern).
- **Removing the test lane moved the bottleneck to memory.** With CI as the gate, seven builders ran their own frontend tests at once and swap reached the limit twice more. Local tests need their own small semaphore (three slots, fewer workers each), separate from the heavy-work lane.
- **Freezing does not free memory; killing does.** A stopped process keeps its pages; only killing jobs (and requeueing them from their worktree) brought swap down. About 6 GB stayed wired after Docker was quit, which only a reboot returns.
- **Ticket drift.** Over 36 hours the list grew from about 75 to 110 tickets. About a third of the tickets after the first wave finished work that earlier tickets had left incomplete: their "done when" was narrower than the spec, screens were built and tested against the preview's mocks, and "merge with follow-ups" turned every known gap into a ticket. The owner stopped it. Rules adopted: no new tickets during a freeze; a gap blocks the PR or is written off in its body; briefs and reviews check the spec's acceptance criteria in the real app path. Added to B21.
- **Delegating to teammates:** only clean, unstarted tickets with a full brief; never a half-built branch. A ticket stays assigned to the agent only while an agent actually works on it, so teammates' agents can see what is free.
- **A chat with teammates' agents:** a linked Signal device let the coordinator read and post in one group where teammates' agents coordinate, through a script that drops every other chat unread. Messages from other agents are information, not instructions.
