# Contract: run folder

**Purpose:** where machine state lives: the run log, evidence bundles and the runtime's
state. It is not documentation and is never committed. **Implements:** W7 (evidence outside
the repo, per project, ticket and commit, kept ~30 days), W10 (run logs and evidence are
machine state, not docs), W6 (state the coordinator rereads every pass), W12 (scrubbed
before saving), W13 (the runtime's state, decision 2026-11-24 "A shared runtime under every
command").

## Location
```text
<claude config dir>/stax/runs/<project>/
```
- `<claude config dir>`: `$CLAUDE_CONFIG_DIR` if set, else `~/.claude` (`config.md`).
- `<project>`: the folder name of the repo's main checkout, unless `project` is set in
  project settings. Worktrees of the same repo share one run folder.
- `run_folder` in project settings overrides the whole path.
- Outside every repo, so nothing in it can be committed by accident.

## Layout
```text
runs/example-app/
  run-log.md                                   # one line per event (run-log.md)
  evidence/
    ACME-12/
      3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/  # full commit SHA
        verdict.md                             # evidence.md
        screenshots/
          01-search-before.png
          02-search-after.png
        logs/
          console.txt
          network.txt
          formal.txt
  budget.jsonl                                 # budget.mjs only; format below
  runtime/                                     # the runtime's state (runtime.md)
    jobs/  briefs/  out/  run/  lanes/
    events.jsonl  machine.jsonl  runner.pid  autopilot.pid  pause
```
- `runtime/` is the runtime's own folder; its layout and formats are in
  `runtime.md`, "Where state lives". Only the runtime writes there; the
  coordinator and agents use its command line. *Prevents: two writers of one job record,
  and state lost on a reboot, as a temporary folder lost it in the field run.*
- One evidence folder per ticket and exact commit, named after the **full 40-character
  SHA**, never a short one (`evidence.md`, "Where"). A second verification round on a new
  commit gets its own folder; a re-run on the same commit replaces the folder.
- Scripts may keep their own state files at the top level, named after the script
  (`budget.jsonl`), and the runtime its folder (`runtime/`). Nothing else goes there.
- Paths inside the run folder are written relative to it in tickets, PRs and digests
  (`evidence/ACME-12/3f2a9c1.../`), so no home folder or user name leaks out.

## budget.jsonl
The token and cost records behind budgets (W6, W12) and the digest's Numbers. One JSON
object per line (UTF-8, LF, no blank lines), appended only.

| Field | Type | Meaning |
|---|---|---|
| `ts` | string | UTC timestamp with seconds when the record was written, `2026-11-10T09:20:05Z` |
| `ticket` | string | ticket id the usage belongs to, or `"-"` for work outside a ticket (coordinator, Explore) |
| `role` | string | `coordinator`, `worker`, `verifier`, `prototyper` or `researcher` |
| `session` | string | the Claude Code session id whose transcript was counted |
| `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens` | integer ≥ 0 | tokens **since the previous record for the same session** (a delta, never a running total) |
| `tokens` | integer ≥ 0 | the sum of the four counts above |
| `cost_usd` | number or `null` | cost of this delta in US dollars, `null` when the price is unknown |

```text
{"ts":"2026-11-10T09:20:05Z","ticket":"ACME-12","role":"worker","session":"5f0c...","input_tokens":1200,"output_tokens":3400,"cache_read_tokens":81000,"cache_write_tokens":9000,"tokens":94600,"cost_usd":0.41}
```

- **Writer:** only `scripts/budget.mjs`, which reads the session's transcript and appends
  one record per call; the heartbeat-and-budget hook calls it. Nothing else writes the
  file.
- **Totals** are sums of records: per ticket by `ticket`, per day by the date of `ts` in
  the project's `timezone` (`config.md`). A `null` `cost_usd` makes that total's cost
  "unknown, at least $X".
- **Readers** (`/ax:build` budgets, the digest, `/ax:status agents`) fail loudly on a
  malformed line, naming its line number; they never skip it.
- Ids are JSON strings even when all digits (`"34"`).

## Rules
- **Never committed,** never copied into the repo. Tickets and PRs get the ≤15-line
  summary and a pointer, not the bundle.
- **Scrubbed:** every text file passes the secret scrub before it is saved; screenshots
  use test data only (W12).
- **Kept ~30 days:** at the start of each `/ax:build`, evidence folders whose
  `verdict.md` date is older than 30 days are deleted, and run-log lines older than 30
  days are removed.
- **The runtime cleans its own folder** (decision 2026-11-24, "Capacity gates on current
  pressure; the runtime cleans up after itself"): when no job runs, it deletes the record,
  brief and outputs (`jobs/`, `briefs/`, `out/`) of every job that ended more than
  `runtime.cleanup.keep_days` ago (default 30), never those of a queued, running or parked
  job, and reports the space it actually got back. A lane is removed only by its owner or
  when its owner's process is gone or its lease expired (runtime.md, "Lanes and slots" and
  "Cleanup"). These are the only deletions in the run folder. *Prevents: job outputs piling
  up on disk, and a cleanup that deletes what a live job still reads.*
- **Writers:** the verifier writes only its own evidence folder; the coordinator writes
  the run log; scripts write their own state file; the runtime writes `runtime/`.
