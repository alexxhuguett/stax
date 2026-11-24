---
name: status
description: 'Shows where the work stands, read-only, in five fixed words (Not started, In progress, Built, In review, Done) with marks (taste pending, blocked, dropped, stalled) and a line per ticket saying where it is and what it waits on: a one-screen overview, one ticket, a parent or wave roll-up, the agents view (runtime jobs, queue, accounts, capacity, lanes) or the latest digest. Liveness comes from the runtime''s process check and heartbeat grade, never from memory. Use when the owner asks for status, "where are we", "what is running", "what needs me", about one ticket id, a parent ticket, a wave, the agents or the digest; or before you report progress yourself, so that the report rests on the runtime, the tickets and the run log instead of memory.'
argument-hint: '[ticket id | parent id | agents | wave <n> | digest]'
---

# Status

Read-only status from the runtime, the tickets and the run log (decisions W11 and
2026-11-24, "Status words"). Every view says the outcome first, then what needs the
owner, then the detail. A script does all of the reading and rendering, so two runs over
the same state print the same thing and nothing is guessed.

## Names used below

<!-- cc:begin -->
- `ST` is `node "${CLAUDE_SKILL_DIR}/scripts/status.mjs"`; `RT` is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs"`; type the commands, not the words.
- `ARG` is the argument the owner typed after the command (`$ARGUMENTS`), as given.
<!-- cc:end -->
- `ADAPTER`: the tracker adapter file `ST where` names (`adapter_file`).
- Exact commands for each step: [commands.md](commands.md).

## Accepted input (W9)

`ARG`, trimmed of spaces at both ends, must match exactly one of these patterns, so that
a typo never reads or prints the wrong scope:

| Pattern | Scope | Shows |
|---|---|---|
| `^$` | overview | each active parent's counts, needs you, rows by word, next up, other jobs |
| `^[A-Za-z0-9][A-Za-z0-9_-]*$`, a child ticket | ticket | word and where, worker, verifier, evidence, milestones, run-log lines, its jobs |
| the same pattern, a parent ticket | roll-up | rows by word for every descendant, done, dropped, pace |
| `^agents$` | agents | runtime jobs, queue, accounts, capacity, lanes, then ticket heartbeats |
| `^wave (0\|[1-9][0-9]*)$` | roll-up | the same roll-up for the children in that wave |
| `^digest$` | digest | the newest digest file, then "Decided for you" since it |

The bare word `wave` is not an id. Anything else (two ids, `wave x`, flags, quotes)
prints the usage and reads nothing.

## Hard rules

1. **Read only.** Never claim, heartbeat, set state, queue, pause, cancel, log a
   milestone, close, or write the run log, a digest or a ticket; status is the one view
   the owner trusts not to change what it shows. The two runtime calls are its own
   reads: `status --json` (it may create the empty runtime folder) and, for `agents`
   only, `sample`, which writes only the runtime's own sample cache. When a view flags
   something, name the command that would act on it and stop there.
2. **Show the script's output, never a reworded or recomputed one.** Retelling the
   numbers is how a stale "running" got reported for hours, and how "13 tickets being
   built" was reported when most were queued.
3. **No other source.** Tickets come only from the script (plain files read from the
   tickets folder; any other tracker through the adapter's `get` and `find ready` rows);
   jobs only from `RT status --json`. No ticket or job file opened by hand, no memory.
4. **Never guess a run-log line.** Pass on the script's list of unread lines as is.

## Steps

1. **Check the argument, with no command.** Trim `ARG` and match it against the table
   above yourself. No match, any character outside `[A-Za-z0-9 _-]`, or over 100
   characters: print the usage of [commands.md](commands.md) and stop, running no
   command. Otherwise the trimmed text is `SCOPE`. Never put `ARG` itself in a shell
   command, not even quoted: the text could close the quotes and run.
2. **Find the project.** Run `ST where`. It prints JSON: main checkout, settings file,
   tracker adapter, tickets folder, run folder, runtime folder, digests folder, budgets.
   Stop and show the message when:
   - it exits non-zero (not a repo, settings that don't parse): settings read wrongly
     would point at another project's run log;
   - `adapter_found` is false: `status: adapter <name> not found at <adapter_file>; run /ax:onboard` <!-- cc -->
   - the adapter is `plain-files` and `tickets_folder` does not exist:
     `status: no tickets folder at <path>; run /ax:onboard` <!-- cc -->
3. **Digest scope: skip to step 6** with no other flags; the digest view reads only the
   digest folder and the run log. If `digests` is `null`, the script says so.
4. **Build the ticket flags** ([commands.md](commands.md), "Step 4"):
   - **plain-files:** `--tickets <tickets_folder>` and `--find-ready`: the adapter's
     `find ready` row with `--json` added;
   - **any other tracker:** `--get` (its `get` row with `--json` and `{id}`) and
     `--find-ready`. A missing row stops with `status: no mapping for "<verb>" in <adapter file>`.
5. **Build the runtime flags** ([commands.md](commands.md), "Step 5"): `--jobs` (the
   runtime's `status --json` with `--runtime-dir <runtime_dir>`, plus `--config
   <settings_file>` when that is not null) and `--runtime-dir <runtime_dir>`; for
   `agents` also `--sample` (the runtime's `sample` with the same options).
6. **Render.** Run `ST show 'SCOPE'` (the matched value, never `ARG`) with the flags of
   steps 4 and 5. A non-zero exit is a failure: show its message and stop, never an
   empty or partial view, so that "tracker unreachable" or "runtime unreadable" is never
   read as "nothing running". Empty output is a failure too.
7. **Answer.** Print the output unchanged in a code block.
   - When you were not asked for status by name but loaded this to answer a question
     ("is ACME-12 running?"), put one plain sentence answering it above the block,
     taken from the output.
   - Add nothing else: no summary, no advice beyond what the output says.

## What a row means

The script applies these; [views.md](views.md) shows every view on example data and
explains each line, so you can answer "why does it say that?".

- **The five words** map the stored states and the runtime's jobs: **Not started**
  (proposed, approved, ready, or a build only queued), **In progress** (a live build or
  batch job, or a fresh heartbeat), **Built** (pushed or on a PR, not reviewed yet),
  **In review** (verifying, or a review, fix round or catch-up job), **Done** (merged or
  taste pending).
- **Marks:** taste pending, blocked, dropped, and the grade when it needs attention:
  `stalled` (alive, no activity for 45 min) or `stopped` (ended without a report).
- **Where:** the job doing it (kind, id, grade, account, PR), or what it waits on
  (ready, a blocker, approval, your taste review, your choice between prototypes).
- **Live** means the job's pid is still the agent and its grade is working, quiet or
  stalled (the runtime checks both); with no job, a heartbeat at most 10 minutes old.
- **Finished rows drop after 30 minutes:** merged tickets and ended jobs leave the rows
  and stay in the `Done (n)` summary.
- **Nothing falls off:** views are built from every ticket of the parent's tree and every
  runtime job; a job naming no ticket read shows under `Other jobs`.
- **Idle** is said plainly ("Idle: nothing is queued or running.") with a pointer to
  Needs you, since input is then the limit.

## Known limits

- Trackers other than plain files have no "list tickets" verb (P5), so a ticket nothing
  names is not seen; those views say so in one line ("Counts may be short").
- CI state is not read: a Built row says "not reviewed yet", never "waiting on CI".

Behaviour cases for evals and review, including a refused input (`wave x`):
[eval-cases.md](eval-cases.md).
