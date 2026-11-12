---
name: status
description: 'Shows where the work stands, read-only: a one-screen overview, one ticket, the running workers and verifiers, the roll-up of a parent ticket or a wave, or the latest morning digest with its "Decided for you" section. Running comes from ticket heartbeats, so a claimed ticket with no heartbeat for about 10 minutes shows as "claimed, not running". Use when the owner asks for status, "where are we", "what is running", "what needs me", about one ticket id, a parent ticket, a wave, or the digest; or before you report progress yourself, so that the report rests on tickets and the run log instead of memory.'
argument-hint: '[ticket id | parent id | agents | wave <n> | digest]'
---

# Status

Read-only status from the tickets and the run log (decision W11). Every view says the
outcome first, then what needs the owner, then the detail. A script does all of the
reading and rendering, so two runs over the same files print the same thing and nothing
is guessed.

## Names used below

<!-- cc:begin -->
- `ST` is `node "${CLAUDE_SKILL_DIR}/scripts/status.mjs"`; type the command, not the word.
- `ARG` is the argument the owner typed after the command (`$ARGUMENTS`), as given.
<!-- cc:end -->
- `ADAPTER`: the tracker adapter file `ST where` names (`adapter_file`).
- Exact commands for each step: [commands.md](commands.md).

## Accepted input (W9)

`ARG`, trimmed of spaces at both ends, must match exactly one of these patterns, so that
a typo never reads or prints the wrong scope:

| Pattern | Scope | Shows |
|---|---|---|
| `^$` | overview | one screen: each active parent's count, needs you, in flight, taste to try, next up |
| `^[A-Za-z0-9][A-Za-z0-9_-]*$`, a child ticket | ticket | state, worker and heartbeat, verifier, blockers, evidence, last milestones and run-log lines |
| the same pattern, a parent ticket | roll-up | done, in flight, blocked, left (ready or waiting on what), dropped, pace |
| `^agents$` | agents | every worker (running or not, from heartbeats) and verifier, how long, budget spent |
| `^wave (0\|[1-9][0-9]*)$` | roll-up | the same roll-up for the children in that wave |
| `^digest$` | digest | the newest digest file, then "Decided for you" since it |

The bare word `wave` is not an id. Anything else (two ids, `wave x`, flags, quotes)
prints the usage, which lists the scopes, and reads nothing. Goal roll-ups are a
parent's roll-up: a Shape run has one parent per goal.

## Hard rules

1. **Read only.** Never claim, heartbeat, set state, log a milestone, close, or write the
   run log, a digest or any file; status is the one view the owner trusts not to change
   what it shows. When a view flags something, name the command that would act on it
   and stop there.
2. **Show the script's output, never a reworded or recomputed one.** Retelling the
   numbers is how a stale "running" got reported for hours (decision 2026-11-11,
   "Running comes from heartbeats, never from memory").
3. **No other source.** Tickets come only from the script: plain files read by it from
   the tickets folder, as `/ax:ship` reads them; any other tracker through the adapter's
   `get` and `find ready` rows. No ticket file opened by hand, no memory of earlier runs,
   so that status and ship show the same tree to every session and UI.
4. **Never guess a run-log line.** The script lists the lines it could not read and the
   rule each breaks; pass that on as is, so that a malformed line is seen, not
   silently interpreted.

## Steps

1. **Check the argument, with no command.** Trim spaces from both ends of `ARG` and
   match it against the table above yourself. If it matches no row, or has any character
   outside `[A-Za-z0-9 _-]`, or is over 100 characters, print the usage of
   [commands.md](commands.md) and stop: run no command at all. Otherwise the trimmed
   text is `SCOPE`. Never put `ARG` itself in a shell command, not even quoted: the text
   could close the quotes and run (`'$(touch X)'`, `'; touch X #`).
2. **Find the project.** Run `ST where`. It prints JSON: the main checkout, tracker
   adapter, tickets folder, run folder, digests folder and budgets, following the
   project settings (`config.md` lookup order). Stop and show the message when:
   - it exits non-zero (not a repo, settings that don't parse): settings read wrongly
     would point at another project's run log;
   - `adapter_found` is false: `status: adapter <name> not found at <adapter_file>; run /ax:onboard` <!-- cc -->
   - the adapter is `plain-files` and `tickets_folder` does not exist:
     `status: no tickets folder at <path>; run /ax:onboard` <!-- cc -->
3. **Digest scope: skip to step 5** with no ticket flags; the digest view
   reads only the digest folder and the run log. If `digests` is `null` (docs kept
   outside the repo), the script says so; show that and stop.
4. **Build the ticket flags** ([commands.md](commands.md) has them for both built-in
   adapters):
   - **plain-files:** `--tickets <tickets_folder>` (every entry of the folder is read, so
     no ticket is missed) and `--find-ready`: the adapter's `find ready` row without
     `--parent`, with `--json` added;
   - **any other tracker:** `--get`: its `get` row with `--json` and `{id}` where the id
     goes, and `--find-ready` as above. If either row is missing, stop with
     `status: no mapping for "<verb>" in <adapter file>`, never an improvised call.
5. **Render.** Run `ST show 'SCOPE'` (the matched value from step 1, never `ARG`) with
   the flags from step 4; the script checks the grammar again. It reads the run log
   (`<run folder>/run-log.md`), the tickets, the whole ticket tree (`## Children` and
   `parent`, at any depth), and for `agents` the `budget.jsonl` in the run folder.
   A non-zero exit is a failure: show
   its message and stop, never an empty or partial view, so that "tracker unreachable"
   is never read as "nothing running". Empty output is a failure too, so a script that
   never ran is never read as an empty project.
6. **Answer.** Print the output unchanged in a code block.
   - When you were not asked for status by name but loaded this to answer a question
     ("is ACME-12 running?"), put one plain sentence answering it above the block,
     taken from the output.
   - Add nothing else: no summary, no advice beyond what the output says.

## What the flags mean

The script applies these; they are here so you can explain a line if asked.
[views.md](views.md) shows every view on example data.

- **Running:** `in progress`, claimed, heartbeat in the last 10 minutes; never from any
  other source. Any claimed ticket counts, parent field or not.
- **Claimed, not running:** `in progress`, claimed, and no heartbeat for over 10
  minutes, a heartbeat missing or unreadable, or a heartbeat more than 2 minutes in the
  future (clock skew up to 2 minutes is allowed; beyond it, it is not a real heartbeat).
  Flagged under Needs you with the reason. The coordinator decides whether to restart or
  release it.
- **The tree** (the same rules and messages as `/ax:ship`'s gate): a roll-up covers every
  descendant at any depth, reached through `## Children` (any ticket that has one) or
  `parent`, each once, so a cycle ends the walk and is reported. Flagged under Needs you,
  never dropped: a folder entry that is not exactly `<id>.md`; a file that does not
  parse, or has a line ending other than LF or CRLF; a listed child with no readable
  ticket (counted as "unreadable", never done); a `parent` naming no ticket; a child whose
  `parent` names another ticket; any heading-like line that is not exactly a heading of
  the ticket contract, or sits in a blockquote, list or footnote (ids under one that reads
  as "Children" are still looked up), a repeated heading, a `## Children` out of place; a
  `## Children` line outside the grammar (ids and same-prefix, same-width en-dash ranges
  of at most 15 digits and 500 ids); a parent with no children; a cycle. The overview
  shows all of them. The rules live in one shared module that `/ax:ship`'s gate also
  uses, so a ticket that blocks Ship is never shown as fine here.
- **In progress with no claim:** set by hand outside the tickets script; nobody holds it.
  Flagged under Needs you.
- **Verifying:** the verifier's launch time is the last `verifying` run-log line for that
  ticket with no `verified`, `failed`, `merged`, `blocked`, `paused`, `stopped`,
  `dropped` or `started` after it. Verifiers send no heartbeat.
- **Needs you:** claimed but not running, no claim, blocked (with `blocked_reason`),
  proposed tickets and Shape plans (a proposed parent) waiting for approval,
  `needs-decision` lines with no later `decision` for the same ticket field, `dev-broken`
  with no later `dev-fixed`, `budget-hit` since the last `run-start` or `resumed`, and
  tickets the adapter could not read.
- **Run-log footer:** lines not read (not in the line format, bad timestamp, ticket field
  not a ticket id, ticket field naming no ticket), then lines read with a warning (event
  not in the contract, dated after now, earlier than the line above).
- **Decided for you:** `decision` lines whose detail starts with `decided-for-you`
  (any case; space, hyphen or underscore; extra spaces or tabs), checked against the
  accepted grammar in `run-log.md`; accepted ones in the digest's line format, the rest
  as `Malformed run-log line <n>: <first rule it breaks>.`

## Known limits

- Trackers other than plain files have no "list tickets" verb (P5), so a ticket nothing
  names is not seen; those views say so in one line ("Counts may be short").
- Open Explore sessions are not recorded anywhere yet, so status cannot list them; Shape
  plans waiting for approval are listed (a proposed parent).

Behaviour cases for evals and review, including a refused input (`wave x`):
[eval-cases.md](eval-cases.md).
