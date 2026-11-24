---
name: help
description: 'Lists every stax command with one line each, grouped by mode (setup, Explore, Shape, Build, Ship, control). Read-only. Use when the owner types /ax:help, asks "what commands are there", "what can stax do", "how do I start" or "which command does X", or before you suggest a stax command, so that the name you suggest is one that exists.'
---

# Help

Prints the list of stax commands, one line each. Nothing else: it reads no files, runs
nothing and changes nothing, so it is safe to use at any time.

The list is the command inventory in decision P2 plus `/ax:clean` (owner decision
2026-11-24 on pause, stop and resume; 15 commands), and it names exactly the
user-invocable skills that ship with the plugin: a test compares it with every skill's
frontmatter, so a command listed here always exists.

Underneath, the commands that start agent work (`/ax:explore`, `/ax:shape`, `/ax:build`,
`/ax:ship`) queue jobs in the shared runtime (`scripts/runtime.mjs`, no model) rather
than launching agents themselves. If asked how to see or control those jobs, the answer
is `/ax:status agents`, `/ax:pause`, `/ax:stop` and `/ax:resume`, never a raw process
command, since the runtime tracks each job by its recorded pid.

## Accepted input (W9)

The arguments are `$ARGUMENTS`, with surrounding spaces ignored. <!-- cc -->

<!-- cc:begin -->
| Arguments | Does |
|---|---|
| none | prints the listing below |
| anything else | prints `usage: /ax:help`, then the listing, and does nothing else |

`/ax:help build` is "anything else": help has no per-command pages, so it never guesses
which command was meant or starts explaining one at length.
<!-- cc:end -->

## Steps

1. **Check the arguments.** If there are any, print the usage line first, so that the
   owner sees the argument was not understood instead of thinking it filtered the list.
   Run no command for this check and never put the typed text in a shell command: the
   text could close the quotes and run.
2. **Print the listing** below as written, in one code block, from `stax commands`
   to the last line. Don't reword, reorder, shorten or add commands, so that every
   session shows the same list and nothing invented appears in it.
3. **Stop.** Add nothing after the block. When you loaded this skill to answer a
   question ("which command pauses the run?") rather than because the owner typed the
   command, put one plain sentence answering it above the block, taken from the
   listing, so the answer is not buried in the list.

## Listing

<!-- cc:begin -->
```text
stax commands

Setup
  /ax:onboard               Get this repo ready for stax, or take the tour (tour).
  /ax:make-verifier         Teach stax how to run and check this project.
  /ax:help                  This list.

Explore: try options before choosing
  /ax:triage <work>         Size new work (tiny, small, large) and propose its route.
  /ax:explore <question>    Get 2 or 3 working prototypes to compare side by side.

Shape: turn a choice into a plan
  /ax:shape [prototype]     Tickets for the chosen prototype, approved in one go.

Build: the agents do the work
  /ax:build <parent id>     Approved tickets built, checked and merged into dev.

Ship: release
  /ax:ship                  dev to main to production, with your OK at each step.

Control
  /ax:status [scope]        Where things stand: a ticket, a goal, agents, a wave, digest.
  /ax:pause                 No new work; running jobs finish their step and end.
  /ax:resume [ticket]       Carry on after a pause or stop, everything or one ticket.
  /ax:stop [ticket]         Kill now: everything (resumable) or one ticket (final).
  /ax:clean                 Drop a paused or stopped run: jobs cancelled, tickets ready.
  /ax:correct <what>        Record a mistake and get a proposed fix so it won't repeat.
  /ax:retro [--since date]  Weekly look back: repeated problems and proposed fixes.
```
<!-- cc:end -->

## Example

<!-- cc:begin -->
```text
/ax:help commands
usage: /ax:help
stax commands
...
```
<!-- cc:end -->

Behaviour cases for evals and review: [eval-cases.md](eval-cases.md).
