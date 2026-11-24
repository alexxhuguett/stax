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
  heartbeats.jsonl      # {"t", "ticket", "job"} per ticket of a running job (below)
  alerts.jsonl          # owner alerts, with notify_now (quiet hours)
  accounts.json         # reserved accounts and health marks
  fix-forward           # written by the coordinator: one PR number (Autopilot, 7)
  blocked.txt           # written by the coordinator: blocked ticket ids, one per line
  to-close.txt          # tickets of merged PRs, for the coordinator to close
```
The run folder is `run-folder.md`'s; nothing here is committed. Only the runtime writes these
files, except `fix-forward` and `blocked.txt`; the coordinator uses the CLI.

**Heartbeats:** when the runner launches a job, and on every runner pass while it runs, it
appends one line per ticket of the job to `heartbeats.jsonl`:
`{"t": ISO, "ticket": "ACME-7", "job": "build-acme-7"}`. A reader (the build's plan) takes a
ticket's latest line as "a live job worked on it at t"; no line for a while means nothing runs
on it. Lines are only appended; cleanup may truncate the file.

## Job record
| Field | Value |
|---|---|
| `id` | `<kind>-<ticket or slug>[-<n>]`, `[a-z0-9-]`, unique |
| `kind` | `fix`, `catchup`, `review`, `build`, `batch`, `audit`, `prototype`, `research`, `ship` |
| `tickets` | ticket ids the job works on, in order (a batch has several) |
| `pr` | PR number or `null` |
| `branch`, `worktree` | the branch and worktree the job uses, or `null` |
| `own_worktree` | `true` when the runtime makes the worktree before launch and removes it after the job ends (reviews) |
| `agent` | the agent definition it launches with (`claude --agent`), or `null`; set at queue time (`--agent`, else by kind) |
| `profile` | `cpu`, `memory` or `light` (scheduling; unknown = `cpu`) |
| `account` | account name from the pool, or `null` = any; once launched, the account it ran on |
| `pinned_account` | the account named when the job was queued (`--account`), or `null`; a resume keeps only this one |
| `head` | the PR head the job was queued against (reviews, fix rounds and catch-ups), or `null` |
| `state` | `queued`, `running`, `finished`, `failed`, `parked`, `dead`, `cancelled`, `superseded` (a RESUMING job took over), `stopped` (ended by `stop`, resumable) |
| `resume_of` | id of the job this one resumes, or `null` |
| `park_until` | ISO time a parked job may run again, or `null` (waits for the owner) |
| `park_account` | the account whose health parked it (`session` with no pool), or `null` |
| `hold` | `true` (default): waits while the run is paused; `false`: released, may launch while paused (`resume --ticket`, `launch`); `pause` and `stop` set it back to `true` |
| `attempts` | launches so far |
| `created`, `started`, `ended` | ISO times or `null` |
| `cost_usd`, `turns`, `duration_ms` | from the report, or `null` |
| `outcome` | `ok`, `auth`, `limit`, `network`, `error`, `empty`, or `null` |
| `verdict` | a finished review's `merge` or `fix`, else `null` |
| `left_head` | a `fix` or `catchup` job that ended ok: the head its report's last line names (`Pushed: <full SHA>`; backticks, bold (also the whole line), any case and a trailing period are accepted, a short SHA or text after it is not), when that is still the branch head on origin (`git ls-remote`); with `Pushed: none`, the head it was queued against when origin is still there; else `null` (a push that landed while it ran is never credited to it) |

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
  ends `superseded` (its `outcome` kept), the account is marked unhealthy, a `RESUMING` job is
  queued `parked`, and the owner is told (respecting quiet hours). The original is final so it
  never blocks a later job or idleness; only the resume is parked.
  - `limit`: `park_until` (and the account's mark) is the report's reset time ("resets 3pm",
    "15:40", or an ISO time) in the zone the report names, else the project's `timezone`, else
    the system's; tomorrow when that time has passed today; one hour when there is no readable
    reset time.
  - `auth`: no `park_until`; the job waits for the owner. `account clear <name>` (after logging
    in again) puts every job parked on that account back in the queue; `unpark <id>` does it for
    one parked job. With no pool (`accounts: []`) the account name is `session`.
  - The resume is not tied to the account that failed: its `account` is `pinned_account`
    (normally `null` = any healthy account).
- `network`, `error`, `empty`: a `RESUMING` job is queued for the same worktree.
- A process that ended with no report is `dead`; it gets a `RESUMING` job too. Dead jobs never
  pin a worktree.
- **At most `runtime.max_attempts` resumes per original job** (default 3): only ends with an
  outcome other than `auth`, `limit` or `stopped` count (the original's and each resume's); after that the job ends `failed`, the owner is
  alerted once ("gave up after N resumes"), and no new job is queued, so a job that keeps
  failing is never relaunched without end.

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
  `STAX_JOB=<id>` and `STAX_RUNTIME_DIR=<absolute runtime folder>` (so the job's hooks can
  read its record), `CLAUDE_PLUGIN_ROOT=<the plugin's folder>`, JSON output to `out/<id>.json`, in its own process group (so a stop kills
  the whole tree), and **the job's agent definition** (`--agent <agent>`). By kind: `review` ->
  `ax:backend-verifier` or `ax:frontend-verifier` (the autopilot chooses), `research` ->
  `ax:researcher`, `prototype` -> `ax:prototyper`, `build`/`batch`/`fix`/`catchup` ->
  `ax:worker`; other kinds none. `queue --agent <name>` (or `none`) overrides.
- **Review worktrees:** verifier agents cannot run `git worktree add`, so a review on a branch
  gets `<main checkout>-wt/<job id>`, made by the runtime (`git worktree add --detach <dir>
  origin/<branch>`) just before launch and removed (`git worktree remove --force`) whenever the
  job reaches a final state: it ends, or it is cancelled, killed, or cancelled by `stop --ticket`
  or `clean`. If it cannot be made the job fails and the owner is alerted; it never runs
  elsewhere.
- **Briefs name the plugin root:** a brief's `${CLAUDE_PLUGIN_ROOT}` is replaced by the
  plugin's absolute folder when it is queued, so a headless job never meets an unset variable.
- **Budgets** (the project's `budgets.per_day_usd` and `budgets.per_ticket_usd`, config.md)
  are enforced at launch from the `cost_usd` of ended jobs: when today's total (in the
  project's `timezone`) reaches the day cap, nothing new launches until tomorrow; when a
  ticket's total reaches its cap, that ticket's queued and parked jobs wait. One alert each,
  and one per job that ended with a report (ok, or failed with one) that gave no cost, since
  the caps cannot count it; stopped, killed, cancelled and dead jobs have no report. The caps
  are numbers above 0 (a decimal quoted, `"2.5"`); any other value is refused as bad settings.

## Pause, stop, resume, clean (decision 2026-11-24, "Pause, stop, resume and clean")
- `pause` / `unpause`: the `pause` file; while it exists the runner launches only released jobs
  (`hold: false`) and running jobs go on to a checkpoint.
- `pause` on a run that is already paused changes nothing (released jobs and `released.txt`
  stay), so a coordinator pass never undoes a ticket the owner resumed alone. `pause --all`
  (what `/ax:pause` runs) also holds those tickets again and clears `released.txt`, paused
  or not.
- **The emergency stop never depends on the settings:** `stop`, `stop --ticket` and `kill`
  (and `/ax:stop`) still work when the settings cannot be read, with one warning. Every
  successful settings load records its folder in `<config dir>/stax/runtimes.json` (main
  checkout's absolute path -> runtime folder, written atomically). Without settings the
  folders are, in order: `--runtime-dir` alone when given; else the registered folder of this
  checkout, the `run_folder` read from the unreadable project file by a tolerant line scan,
  and the default `<config dir>/stax/runs/<main checkout's name>/runtime`; then any other
  registered folder, for its running jobs whose worktree is one of this repo's only (that
  folder is not paused; `stop --ticket` and `kill` there touch only this repo's jobs and
  report the others as `skipped` or refuse). Only the folder from the repo's own settings is
  registered, never one given with `--runtime-dir`, and a job counts as running only while
  its recorded pid is alive. When none holds a running job the command exits 1 ("settings
  unreadable; no running jobs found in <folders>; pass --runtime-dir"), never a silent
  success.
- `stop`: writes the pause file and ends every running job's process group at once: `SIGTERM`,
  then `SIGKILL` if it has not ended after 10 s. Only a pid from `run/<id>.pid` whose command
  line is the agent is signalled (never a pattern; pids are reused); a job whose process already
  ended is left to the reaper. Those jobs become `stopped`. Worktrees, branches, claims and PRs
  are kept.
- `stop --ticket <id>`: ends that ticket's running jobs and cancels them and its queued, parked
  and stopped jobs (`cancelled`, final), and prints JSON `{cancelled, worktrees, branches,
  prs}` for the skill to close. No pause; everything else keeps running.
- `resume [--ticket <id>]`: each `stopped` job (or only the ticket's) gets a RESUMING job (as
  in "A result counts only if ...") and goes to `superseded`. Without a ticket the pause file
  is removed; with one the pause stays and the ticket's RESUMING, queued and parked jobs are
  released (`hold: false`).
- `launch <id>`: releases one queued or parked job and launches it now, even while paused,
  when the capacity gate and an account allow (else the runner launches it when it fits).
- `cancel <id>`: a queued, parked or stopped job becomes `cancelled` (final).
- `kill <id>`: ends one running job's process group the same way; state `cancelled`. On the
  owner's word, for a stalled or over-budget job.
- `clean`: cancels queued, parked and stopped jobs and prints JSON `{cancelled, dirty}`, the
  worktrees of those jobs with uncommitted changes (`git status --porcelain`, untracked
  included). It deletes nothing; the skill removes worktrees after the owner confirms.
- `stopped` jobs pin their worktree in cleanup and are not active for the autopilot.

## Capacity gate
- Gates on **current pressure**, never on the swap level: free pages, compressor growth and the
  swap-out rate between two samples, plus the 5-minute load and disk free. Swap used is only a
  warning (macOS grows swap and returns it slowly).
- Limits come from `runtime.capacity` (per machine, from observation). The gate stops launches
  `margin_pct` below each limit; the limits are the point where the machine starts to lag.
- Memory is read as **available pages**: on macOS `free + inactive + speculative` from
  `vm_stat` (macOS keeps free pages low on purpose; a busy 16 GB Mac showed ~3,900 free pages
  next to ~110,000 reclaimable ones), on Linux `MemAvailable`. `capacity.min_free_pages` is the
  floor for that number.
- Disk free comes from `df -Pk` (one line per file system). An unreadable value is a gate
  reason ("disk free unknown"), never a silent pass; the same for memory.
- A running demo or reserved lane pauses new launches.

## Lanes and slots
A lane is a folder made atomically (`mkdir`) holding `owner.json` (`job`, `pid`, `purpose`,
`started`, `renewed`). Its owner is a **job**, not a process: `lane take <name>` records
`--job`, which defaults to `STAX_JOB` (set in every launched job's environment); `--pid` is
optional. A lane expires when it was not renewed within `runtime.lane_lease_s`, when its job's
record exists and is not `running`, or when a recorded pid is gone. A job id with no record (a
coordinator's own id) is held by the lease alone. The caller's parent pid is never used: from
an agent's Bash tool it is a short-lived shell. A holder never waits on anything else while
holding it. Only the owner or the runtime's reaper removes it; `renew` or `release` by anyone
else is refused (exit 1). Test slots are lanes per profile (`runtime.slots`).

## Accounts
`runtime.accounts` lists the pool (`name`, `config_dir`). The owner can take an account out
with `runtime.reserved` (or `runtime.mjs account reserve <name>`), which the runtime never
uses. An account marked unhealthy (`auth` or `limit`) gets no launches until its `park_until`
passes or the owner clears it (`account clear <name>`, which also requeues the jobs parked on
it). The name `session` is reserved for the session's own config when `accounts` is empty; no
pool account may use it. `unpark <id>` puts one parked job back in the queue.

## Liveness and status
- A job is alive only if its pid exists **and** its command line is the agent (`claude ...`);
  pids are reused.
- Its grade comes from the process plus lease activity (report, session log, commits):
  `working`, `quiet` (alive, no activity for 15 min), `stalled` (alive, none for 45 min),
  `finished`, `stopped` (ended without a valid report).
- The owner sees five words (`tickets.md`, "What the owner sees"): **Not started**, **In
  progress**, **Built** (pushed, no review started, including stored `verifying`), **In
  review** (a review started, or a fix round), **Done**, with marks (taste pending, blocked,
  paused, dropped, stalled) and a "where" line. A blocked or paused ticket shows the word of
  where its work is ("Not started, blocked" when nothing was built). Finished rows drop from
  views after 30 minutes.
- When wall-clock time jumps (the machine slept), every job and lane is re-checked before any
  timer is trusted.

## Schedules (guard mode)
- `runtime.guard.mode`: `notify` (owner alerts at any hour) or `quiet` (no owner alerts inside
  `runtime.guard.quiet_hours`, for example `"00:00-09:00"`; they wait for the digest).
- The machinery (runner, autopilot) works in both modes.
- **No idle work:** when nothing is queued, running or waiting on CI, schedules that only report
  are throttled to `runtime.idle_interval_min`.

## Autopilot (the `/ax:build` flow rules)
`autopilot` runs one pass; `autopilot --loop [--interval <s>]` runs one pass per minute (or
per interval), one instance per run folder: `autopilot.pid`, which counts only while that pid's
command line is this script's autopilot loop (the runner's `runner.pid` works the same way).
**While the pause file exists the autopilot only alerts**: no reviews, fix rounds, catch-ups
or merges, except for PRs naming a ticket the owner resumed alone (`resume --ticket`: its jobs
are released, `hold: false`, and the ticket is listed in `<runtime>/released.txt`, even with
no job, only an open PR; a pause from unpaused and `stop` clear the list): those go on as usual, the pass
prints `paused: alerts only, except released tickets <ids>`, and the jobs queued for them are
released too, so a ticket resumed alone can still be reviewed and merged.

A PR's tickets: a first body line `Tickets: A, B` (batches write it) is the list; else the ids
in the title and first body line; else the first id in the branch name. Ids match
`runtime.ticket_id_pattern`.

Each pass, for each open PR into the integration branch by the build's identity:
1. Draft: skip (a batch PR stays a draft until its builder marks it ready).
1a. A PR naming a ticket listed in `<runtime>/blocked.txt` (one ticket id per line, written by
   the coordinator): alert once and leave the PR alone.
2. PR CI red: alert once.
3. CI green, no review queued or finished: queue a `review` job, recording the PR head.
   **Backend and frontend:** files under `runtime.frontend_paths` need the frontend verifier,
   any other file the backend one (no frontend paths configured = backend only). A PR touching
   both gets a backend review first, then a frontend review; it is ready only when both said
   merge (a fix round counted as in 4 stands for the review that asked for it).
   The verdict is the **first non-empty line** of the review's report, matched exactly
   (case-insensitive, trimmed, trailing punctuation and markdown emphasis allowed): `merge`, or
   `fix first` / `fix-first`. Anything else is no verdict, never a merge. A review that finished
   ok with no verdict: alert once ("review of #N gave no verdict"); no new review for that head
   (a new head may be reviewed).
4. Latest review says "fix first": a fix round counts only if a `fix` job for this PR ended
   **ok** after the review and left a head other than the reviewed one, **and** the PR is now
   at a head a fix round or catch-up of this PR left (`left_head`). A head moved by anything
   else (another job, a push by hand) is reviewed again, never merged on the old review. Until then
   queue a `fix` job (recording the reviewed head), unless any job on the same branch is
   queued, running or parked (wait for it). Only jobs of kind `fix` for this PR count; a resumed
   builder never does. A fix round that ended ok with the head unchanged: alert once, no merge,
   one more fix round. **At most two fix rounds per PR** (W7; a resume is part of its round, a
   cancelled round does not count): when the review still says fix first after them, alert once
   and wait for the coordinator.
5. Ready to merge when: the review says merge (or its fix round counted as above), no job on
   the branch is queued, running or parked, PR CI green,
   integration CI green and finished, and the branch **contains the integration branch or
   shares no files with what is new there**, unless either side touches `runtime.risky_paths`
   (then it must contain it). A merge verdict holds for the head it reviewed, or a head a fix
   round or catch-up of the PR left after that review (`left_head`); any other head is
   reviewed again. The merge is the code host's merge commit with `--match-head-commit` set
   to the head this pass checked, so a push in between makes it fail (an alert), never merge
   unchecked code. At most one merge per pass.
6. Ready but behind with overlap or a conflict: queue a `catchup` job (merge the integration
   branch in, never rebase; targeted tests; push), recording the PR head. At most two catch-ups
   per PR head (a resume is part of the same one); then alert once and wait for the
   coordinator.
7. Integration CI red: no merges; alert once per failing run (keyed on its run id), and again
   for a later red run once integration CI was green in between. The coordinator decides revert or fix forward
   (decisions 2026-11-24). **Fix forward:** the coordinator writes the PR number into
   `<runtime>/fix-forward`; that one PR may merge while integration CI is red (all its other
   rules still apply), and the file is removed after the merge.
Every action is an event. After a merge, every ticket the PR names is closed (a batch closes
all of them).

## Merge and checks policy
- Merge the integration branch in; never rebase a ticket branch.
- CI is the full gate. `runtime.full_local_check`: `idle` (default: run a full local check only
  when nothing is building or queued), `never`, or `always`.

## Cleanup
When no job runs: remove worktrees whose PR is merged or closed (or whose head is in the
integration branch) and that no live job uses, with no changes (tracked or untracked; only
gitignored files are ignored) and nothing unpushed. Queued, running, parked and **stopped**
jobs pin their worktree, and so does a superseded job nothing has resumed yet: `/ax:resume`
continues there, uncommitted files included. A worktree git refuses to remove is kept and
reported, never removed with `--force`; only a removed worktree's local branch is deleted,
with `-d` only. The runtime is not idle (`status` says `(idle)`) while a stopped job exists,
so the build's idle cleanup never runs on a stopped run; run each `runtime.cleanup.commands` entry (for
example a build-cache clean) when the cache path is over its size; delete job outputs older
than `runtime.cleanup.keep_days`. Report the space actually returned, not the size on paper.

## Events
`events.jsonl`: one JSON object per line, `{"t": ISO, "type": ..., "text": ..., ...}`. Types:
`queue`, `launch`, `end`, `park`, `resume`, `merge`, `review`, `fix`, `catchup`, `alert`,
`capacity`, `cleanup`, `account`, `decision`, `handover`. The runtime writes them itself, so a
run can always be measured. The coordinator adds its own with `event <type> <text>` (marked
`"by": "coordinator"`).

## CLI for the coordinator and skills
- `status [--json]`: first line `runtime: <folder>`, then one row per job; `--json` gives
  `{runtime_dir, paused, jobs}` with each job's `pid`, `started`, `ended`, `last_activity`,
  `resume_of`, `park_until`, `hold`, grade, outcome, account and cost.
- `result <id>`: the result text of a job that finished ok (else refused, exit 1).
- `event <type> <text>`: one event; an unknown type is bad usage (exit 2).
- Also `stop`, `resume`, `clean`, `kill`, `launch`, `unpark`, `cancel`, `pause`, `unpause`,
  `account`, `lane`, `autopilot`, `runner`, `tick`, `sample`, `cleanup` (above and
  `runtime.mjs help`). Exit 0 done, 1 refused, 2 bad usage.

## Settings
Under `runtime:` in project settings (`config.md`). All optional; defaults in parentheses.

**Where they are read from**, later layers overriding earlier ones key by key (mappings merge,
lists and values replace):
1. Built-in defaults (the table below).
2. `defaults` in `<config dir>/stax/domain.yml` (`<config dir>` = `$CLAUDE_CONFIG_DIR`, else
   `~/.claude`).
3. The project file, the first that exists: `<main checkout>/.stax/config.yml` (the main
   checkout is found from any worktree, so a ticket branch's copy is never read), else
   `<config dir>/stax/projects/<repo>.yml`; when both exist the first wins and a warning names
   the other. `--config <file>` replaces this step.
4. **The machine layer**, `<config dir>/stax/machine.yml`: machine limits live here, never in
   a committed file. It holds `version: 1` and `runtime:` with only `capacity`, `accounts`,
   `reserved` and `slots`, validated like the rest; any other key is an error. Its values
   override the project's for those keys.

```yaml
# <config dir>/stax/machine.yml
version: 1
runtime:
  capacity:
    max_load5: 30
  slots:
    cpu: 1
  accounts:
    - name: main
      config_dir: "~/.claude-main"
```

`identity` comes from `domain.yml` (a project file given with `--config` may set it, for
tests). The run folder defaults to `<config dir>/stax/runs/<project>/`.

| Key | Value |
|---|---|
| `max_jobs` | builders and other non-review jobs at once (`4`) |
| `max_reviews` | review jobs at once (`2`) |
| `max_attempts` | RESUMING jobs per original job before it fails for good (`3`) |
| `profiles.cpu`, `.memory`, `.light` | caps per profile (`3`, `2`, `99`) |
| `launch_gap_s` | seconds between launches (`60`) |
| `lane_lease_s` | lane lease before it expires (`2400`) |
| `slots.cpu`, `.memory` | local test slots per profile (`2`, `2`) |
| `capacity.min_free_pages` | available pages, see "Capacity gate" (`32000`, about 500 MB at 16 KB pages) |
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
| `frontend_paths` | path prefixes reviewed by the frontend verifier (`[]` = backend only) |
| `ticket_id_pattern` | regular expression for a ticket id (`[A-Z][A-Z0-9]+-\d+\|T\d+`) |
| `full_local_check` | `idle`, `never` or `always` (`idle`) |
| `cleanup.commands` | list of `command` and `path` and `max_gb` (`[]`) |
| `cleanup.keep_days` | job outputs (`30`) |
