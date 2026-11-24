# Field run 1: results

Analysis for [`measurement-plan.md`](measurement-plan.md), aggregates only. Sources: merged pull
requests and CI runs from the code host, the per-job reports (cost, outcome), the workflow event
log and the five-minute machine samples (raw logs stay out of the repo). Written 2026-11-24.

**Read the throughput numbers with care.** From the evening of 11-18 the run often had nothing
left to build: the limit moved from the machine and the gate to the supply of work (owner
decisions, feedback, audits). Lower merges per hour in later phases mostly mean less work queued,
not a slower process. Machine samples start 11-18 15:25; the event log goes almost silent after
11-20 because it was written by hand.

## 1. Throughput

139 pull requests merged into `dev` from 11-13 to 11-24 (130 by the build, 9 by teammates); no
reverts.

| Phase | Merges | Per hour | PR open to merge (median) |
|---|---|---|---|
| Full local verify before every push (11-13 to 11-18 10:20) | 93 | 0.71 | 1.5 h |
| Targeted tests, CI as gate, local batch verify (11-18 10:20 to 15:45) | 5 | 0.92 | 1.1 h |
| Merge on review + green CI, autopilot (11-18 15:45 to 11-20 12:00) | 22 | 0.50 | 3.5 h |
| Batches (11-20 12:00 to 11-21) | 13 | 0.36 | 2.8 h |
| Audit batches (11-24) | 6 | 0.25 | 1.5 h |

Merges per day peaked at 27 (11-15 and 11-17). Since batching, 19 PRs carried 29 tickets (7 PRs
held more than one ticket).

## 2. Lead time

From a review being queued to the merge: median 15 minutes without a fix round, 96 minutes with
one. Fix rounds are the slow path; hence "fix rounds first" in the queue (decisions, 2026-11-24).

## 3. Quality cost of the faster gate

- After the push rule changed (11-18 10:20): 5 of 148 PR CI runs failed (about 3%), 1 of 45 `dev`
  runs failed; 18 runs were cancelled by newer pushes. The alarm level was one in five.
- The one red `dev` was two PRs that were each green (a new table, and a new CI job running the
  database tests); fixed forward with six lines of tests in 27 minutes.
- No reverts. 14 of 34 PRs reviewed by the autopilot got "fix first" (about 41%); about half of
  all first reviews over the run.

## 4. Machine

- Before 11-21: swap over 4 GB in 85 of 568 samples (15%); 1-minute load over 60 twice; 5-minute
  load over 40 once. The profile mix kept CPU and memory below crisis after 11-18.
- 11 jobs were killed to free memory; none were left frozen (freezing does not free memory).
- After 11-21 swap stayed at 11 to 13 GB on an idle machine: swap level is not a live gauge.
- Disk free went as low as 19 GB in the samples; a cleanup on 11-24 removed 97 worktrees and the
  11 GB build cache.

## 5. Waste

60 of 322 job runs (19%) ended without a usable report (usage limit, expired login, network drop,
memory kill); 61 RESUMING briefs brought the work back. No committed work was lost.

## 6. Cost

Subscription-equivalent dollars from the job reports, about $1,050 in total:

| Kind | Runs | Total | Median per run |
|---|---|---|---|
| Builder | 151 | $674 | $2.71 |
| Reviewer | 97 | $160 | $1.39 |
| Fix round | 18 | $36 | $1.56 |
| Batch builder | 6 | $101 | $16.22 |
| Audit batch builder | 7 | $69 | $8.02 |
| Catch-up | 6 | $7 | $0.72 |

About $7 per merged PR. Review cost about 16% of build cost and found a real blocker in about
half the PRs. A batch cost about the same per ticket as single tickets, with one CI run instead of
several.

## 7. Scope

The parent grew from about 75 to 110 tickets in 36 hours before the scope freeze (11-18 13:30);
after it, growth came only from owner feedback (about 16 tickets, 11-20) and an external audit
(16 tickets, 11-24). Every ticket of the parent was merged.

## 8. People

Owner decisions logged: 10 on 11-18, 5 on 11-19, 1 on 11-20 (the log is incomplete after that).
Teammates merged 9 PRs through the same review and merge rules; a teammate's agent ran the
external audit.

## Which changes to keep

All decided with the owner on 2026-11-24 (`../decisions.md`): CI as the full gate, merging `dev`
in only on overlap, batches, output verification split by backend and frontend, no follow-up
tickets with a cap, guard mode, a shared runtime with cleanup, capacity on current pressure, the
owner's review page as the frontend gate, fixed status words, and the lessons from these logs.
