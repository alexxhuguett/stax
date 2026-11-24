# Contract: runtime

**Purpose:** the deterministic layer under every command that launches agent work. It manages
resources (jobs, launching, capacity, accounts, budgets, liveness, schedules, cleanup, events),
never what the work is. **Implements:** W13 and the 2026-11-24 decisions ("A shared runtime
under every command", "Capacity gates on current pressure", "Runs outside work hours", "Lessons
from the field-run logs", "Status words"). Code: `scripts/runtime.mjs` and
`scripts/lib/runtime/`.

## Three layers
1. **Runtime** (this contract): scripts, no model. Every command that starts agent work
   (`/ax:explore`, `/ax:shape`, `/ax:build`, `/ax:ship`) queues a job here instead of launching
   it itself.
2. **Flow rules** per command, as tested code. For `/ax:build` this is the **autopilot**
   (`node scripts/runtime.mjs autopilot`), the engine of guard mode.
3. **Coordinator session:** judgment only (exceptions, owner questions, triage). It reads the
   runtime's state; it never keeps its own, so any session on any account can take over.

## Where state lives
```text
<run folder>/runtime/
  jobs/<id>.json        # one job record each (below)
  briefs/<id>.md        # the brief, validated when queued
  out/<id>.json         # the headless session's JSON report (stdout)
  out/<id>.err          # its stderr
  run/<id>.pid          # pid of a running job (process group leader)
  events.jsonl          # one event per line (below)
  machine.jsonl         # one capacity sample per launch decision, at most one per 5 minutes
  runner.pid            # the single runner loop
  autopilot.pid         # the single autopilot loop
  pause                 # present = launch nothing new
  lanes/<name>/         # held heavy-work lanes and test slots (owner.json inside)
```
The run folder is `run-folder.md`'s; nothing here is committed. Only the runtime writes these
files; the coordinator uses the CLI.

## Job record
| Field | Value |
|---|---|
| `id` | `<kind>-<ticket or slug>[-<n>]`, `[a-z0-9-]`, unique |
| `kind` | `fix`, `catchup`, `review`, `build`, `batch`, `audit`, `prototype`, `research`, `ship` |
| `tickets` | ticket ids the job works on, in order (a batch has several) |
| `pr` | PR number or `null` |
| `branch`, `worktree` | the branch and worktree the job uses, or `null` |
| `profile` | `cpu`, `memory` or `light` (scheduling; unknown = `cpu`) |
| `account` | account name from the pool, or `null` = any |
| `state` | `queued`, `running`, `finished`, `failed`, `parked`, `dead`, `cancelled` |
| `resume_of` | id of the job this one resumes, or `null` |
| `park_until` | ISO time a parked job may run again, or `null` |
| `attempts` | launches so far |
| `created`, `started`, `ended` | ISO times or `null` |
| `cost_usd`, `turns`, `duration_ms` | from the report, or `null` |
| `outcome` | `ok`, `auth`, `limit`, `network`, `error`, `empty`, or `null` |
| `verdict` | a finished review's `merge` or `fix`, else `null` |

**Priority** when several jobs fit: `fix` > `catchup` > `review` > `build`/`batch`/`audit` >
`prototype`/`research`/`ship`; then oldest first. Open PRs finish before new work starts.

**Briefs are validated when queued** and refused when empty, when they still hold a
placeholder (`{{...}}`, `<TODO>`, `TBD`), when a named PR or branch disagrees with the job
record, or when they would write into an existing output folder.

## A result counts only if the job ended normally
`outcome` is read from the report: `ok` only when the JSON parses, `is_error` is false and
`result` is non-empty and does not start with an API, authentication, usage-limit or network
error. Anything else is not a finished job (not a finished fix round, review or build):
- `auth` (login expired) and `limit` (usage limit, with its reset time when given): the job
  is `parked`, the account is marked unhealthy, a `RESUMING` job is queued with `park_until`,
  and the owner is told (respecting quiet hours).
- `network`, `error`, `empty`: a `RESUMING` job is queued for the same worktree.
- A process that ended with no report is `dead`; it gets a `RESUMING` job too. Dead jobs never
  pin a worktree.

A `RESUMING` brief points at the original brief and the worktree: "read git status and log,
continue, do not redo committed work".

## Launching
- One runner loop (`runtime.mjs runner`), guarded by `runner.pid` (a pid file, never a process
  pattern). Each pass: reap ended jobs, read the pause file and the schedule, sample capacity,
  then launch the highest-priority queued job that fits.
- A job **fits** when: total running is under `runtime.max_jobs` (reviews count against
  `runtime.max_reviews` instead), its profile is under its cap, an account is healthy and not
  reserved, at least `runtime.launch_gap_s` passed since the last launch, and the capacity gate
  says yes.
- The launch is a headless session (`claude -p`) with the brief on stdin, the account's config
  directory, `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` (so waiting on a lane is never cut off),
  JSON output to `out/<id>.json`, in its own process group (so a stop kills the whole tree).

## Capacity gate
- Gates on **current pressure**, never on the swap level: free pages, compressor growth and the
  swap-out rate between two samples, plus the 5-minute load and disk free. Swap used is only a
  warning (macOS grows swap and returns it slowly).
- Limits come from `runtime.capacity` (per machine, from observation). The gate stops launches
  `margin_pct` below each limit; the limits are the point where the machine starts to lag.
- A running demo or reserved lane pauses new launches.

## Lanes and slots
A lane is a folder made atomically (`mkdir`) holding `owner.json` (`job`, `pid`, `purpose`,
`started`, `renewed`). It expires when its owner's process is gone or it was not renewed
within `runtime.lane_lease_s`. A holder never waits on anything else while holding it. Only the
owner or the runtime's reaper removes it. Test slots are lanes per profile (`runtime.slots`).

## Accounts
`runtime.accounts` lists the pool (`name`, `config_dir`). The owner can take an account out
with `runtime.reserved` (or `runtime.mjs account reserve <name>`), which the runtime never
uses. An account marked unhealthy (`auth` or `limit`) gets no launches until its `park_until`
passes or the owner clears it.

## Liveness and status
- A job is alive only if its pid exists **and** its command line is the agent (`claude ...`);
  pids are reused.
- Its grade comes from the process plus lease activity (report, session log, commits):
  `working`, `quiet` (alive, no activity for 15 min), `stalled` (alive, none for 45 min),
  `finished`, `stopped` (ended without a valid report).
- The owner sees five words: **Not started**, **In progress**, **Built**, **In review**,
  **Done**, with marks (taste pending, blocked, dropped, stalled) and a "where" line. Finished
  rows drop from views after 30 minutes.
- When wall-clock time jumps (the machine slept), every job and lane is re-checked before any
  timer is trusted.

## Schedules (guard mode)
- `runtime.guard.mode`: `notify` (owner alerts at any hour) or `quiet` (no owner alerts inside
  `runtime.guard.quiet_hours`, for example `"00:00-09:00"`; they wait for the digest).
- The machinery (runner, autopilot) works in both modes.
- **No idle work:** when nothing is queued, running or waiting on CI, schedules that only report
  are throttled to `runtime.idle_interval_min`.

## Autopilot (the `/ax:build` flow rules)
One pass per minute, for each open PR into the integration branch by the build's identity:
1. Draft: skip (a batch PR stays a draft until its builder marks it ready).
2. PR CI red: alert once.
3. CI green, no review queued or finished: queue a `review` job.
4. Latest review says "fix first" and no `fix` job for this PR ended **ok** after it: queue a
   `fix` job, unless any job on the same branch is still alive (wait for it). Only jobs of kind
   `fix` for this PR count as the fix round; a resumed builder never does.
5. Ready to merge when: the review says merge (or its fix round ended ok after it), PR CI green,
   integration CI green and finished, and the branch **contains the integration branch or
   shares no files with what is new there**, unless either side touches `runtime.risky_paths`
   (then it must contain it). At most one merge per pass.
6. Ready but behind with overlap or a conflict: queue a `catchup` job (merge the integration
   branch in, never rebase; targeted tests; push).
7. Integration CI red: no merges; alert. The coordinator decides revert or fix forward
   (decisions 2026-11-24).
Every action is an event. After a merge, every ticket the PR names is closed (a batch closes
all of them).

## Merge and checks policy
- Merge the integration branch in; never rebase a ticket branch.
- CI is the full gate. `runtime.full_local_check`: `idle` (default: run a full local check only
  when nothing is building or queued), `never`, or `always`.

## Cleanup
When no job runs: remove worktrees whose PR is merged or closed (or whose head is in the
integration branch) and that no live job uses, with no tracked changes and nothing unpushed;
delete their local branches with `-d` only; run each `runtime.cleanup.commands` entry (for
example a build-cache clean) when the cache path is over its size; delete job outputs older
than `runtime.cleanup.keep_days`. Report the space actually returned, not the size on paper.

## Events
`events.jsonl`: one JSON object per line, `{"t": ISO, "type": ..., "text": ..., ...}`. Types:
`queue`, `launch`, `end`, `park`, `resume`, `merge`, `review`, `fix`, `catchup`, `alert`,
`capacity`, `cleanup`, `account`, `decision`, `handover`. The runtime writes them itself, so a
run can always be measured.

## Settings
Under `runtime:` in project settings (`config.md`). All optional; defaults in parentheses.

| Key | Value |
|---|---|
| `max_jobs` | builders and other non-review jobs at once (`4`) |
| `max_reviews` | review jobs at once (`2`) |
| `profiles.cpu`, `.memory`, `.light` | caps per profile (`3`, `2`, `99`) |
| `launch_gap_s` | seconds between launches (`60`) |
| `lane_lease_s` | lane lease before it expires (`2400`) |
| `slots.cpu`, `.memory` | local test slots per profile (`2`, `2`) |
| `capacity.min_free_pages` | (`20000`) |
| `capacity.max_swapout_per_min` | pages swapped out per minute (`5000`) |
| `capacity.max_compressor_growth_mb_per_min` | (`300`) |
| `capacity.max_load5` | (`40`) |
| `capacity.min_disk_gb` | (`30`) |
| `capacity.margin_pct` | stop this far below each limit (`15`) |
| `capacity.swap_warn_mb` | warning only (`6000`) |
| `accounts` | list of `name` and `config_dir` (`[]` = the session's own) |
| `reserved` | account names the runtime never uses (`[]`) |
| `guard.mode` | `notify` or `quiet` (`notify`) |
| `guard.quiet_hours` | `"HH:MM-HH:MM"` (`null`) |
| `idle_interval_min` | report schedules when idle (`60`) |
| `risky_paths` | path prefixes that force "contains the integration branch" (`[]`) |
| `full_local_check` | `idle`, `never` or `always` (`idle`) |
| `cleanup.commands` | list of `command` and `path` and `max_gb` (`[]`) |
| `cleanup.keep_days` | job outputs (`30`) |
