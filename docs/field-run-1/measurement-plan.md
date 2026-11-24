# Field run 1: measurement plan for the last days

Companion to [`../field-report-1.md`](../field-report-1.md). The workflow changed many times in
one day; this plan records each change and what to measure, so the last days of the run show which
changes paid off. Generic on purpose: the raw data stays on the project machine; only aggregates
come back here.

## Workflow changes to evaluate (2026-11-16 to 18)

| When | Change | Expected effect |
|---|---|---|
| 11-16 | Test cache in the local full suite | full verify ~25 to ~7 min |
| 11-16 | One heavy-work lane | fewer timeouts; became the bottleneck |
| 11-17 | Headless background-wait ceiling off | builders stop dying while waiting |
| 11-18 10:20 | Targeted tests before push, CI as full gate, batch merges, no re-test on unrelated dev moves, 6 builders | more merges per hour |
| 11-18 11:35 | Gate on swap (the observed absolute limit) | no more memory crises |
| 11-18 12:30 | Exactly one runner; three local test slots | no duplicate launches; bounded test memory |
| 11-18 13:30 | Scope freeze; no follow-up tickets; criteria checked in the real app | open tickets go down, not up |
| 11-18 13:40 | Teammates get only clean, unstarted tickets | parallel work off the machine |
| 11-18 14:50 | Laptop restart (wired memory 6.1 to 1.7 GB); 8 builders, 3 reviewers; heartbeat 15 min | more parallel work |
| 11-18 15:15 | Mixed scheduling by profile (CPU-heavy go, memory-heavy web, light); split test slots | neither CPU nor memory saturates alone |
| 11-18 15:30 | Fix rounds first; Go tests with fewer threads | open PRs finish before new work |
| 11-18 15:45 | No local batch verify; merge on review + green CI; revert at once if dev CI goes red | merge minutes after green CI |

## What is logged (on the project machine)

- **Machine and queue samples, every 5 minutes** (`machine.jsonl`): swap, free pages, wired and
  compressed memory, load, CPU of tests and of agents, running jobs per profile, queued jobs and
  reviews, held locks, disk free.
- **Workflow events** (`events.jsonl`): every change, intervention (freeze, kill, requeue), incident
  (memory limit, expired login, hung test, disk), owner decision, merge and revert, with a timestamp.
- **Per job** (the headless JSON reports): cost, duration, turns, final status; launch and end
  times from the runner log.
- **From the code host, pulled at analysis time** (no logging needed): per PR open, first review,
  fix rounds, CI runs and results, merge time; dev CI runs after each merge; reverts.
- **From the tracker, pulled at analysis time:** tickets opened, closed and parked per day.

## Questions for the analysis

1. **Throughput:** merges per hour before and after each change (especially 10:20, 14:50 and 15:45).
2. **Lead time:** ticket start to merge, and PR open to merge; how much is waiting (queue, lane,
   slots, review, CI) versus working.
3. **Quality cost of the faster gate:** red CI rate on PRs and on dev after the push rule change;
   number and cause of reverts; review "fix first" rate.
4. **Machine:** time spent with swap over 4 GB or load over 60; how often jobs were frozen or
   killed; whether the profile mix kept both CPU and memory busy without crises.
5. **Waste:** builder time lost to restarts (killed, expired login, pause), measured as job runs
   that ended without a report and were relaunched.
6. **Cost:** dollars and tokens per merged PR, per ticket kind (go, web, light), builder versus
   reviewer.
7. **Scope:** open-ticket count per day after the freeze; share of work that finished earlier
   tickets' gaps.
8. **People:** owner interventions per day and what they were about; teammate tickets taken.

## How to analyse

At the end of the run, copy aggregates only (no ticket text, no data) into
`docs/field-run-1/results.md`: a table per question above, the before/after numbers per change,
and which changes to keep in stax (feeding backlog items B12 to B22).
