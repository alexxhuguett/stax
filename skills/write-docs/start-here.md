# Start-here note

The one note every session of a project reads first (W10). The project's agent
instructions point to it; its path is `docs.start_here` in the project settings (default
`<docs.path>/start-here.md`). It is short so that reading it costs little, and it links
to detail so that it is never the second copy of anything.

## Format

A `# ` title with the project name, then exactly these five `## ` sections, in this
order. A section with nothing to say contains `None.`, so a reader can tell "nothing"
from "forgotten".

1. `## Status`: where the project stands, as of a date. One line per merged ticket of the
   current run or milestone, newest last (`- ACME-12 search box merged (2026-11-10)`),
   then one line on what is next. When a run or milestone ends, fold its lines into one
   summary line, so the section never grows without bound.
2. `## How to run`: the commands to install, start, test and verify, each with what you
   should see. Exact commands, not descriptions, so a new session doesn't guess.
3. `## Rules`: the project's hard rules an agent could break (branches, never-touch
   paths, data rules), one line each, linking to the doc that explains them.
4. `## Open threads`: questions waiting for the owner, blocked tickets and known
   breakages, each with the ticket id or decision it belongs to. Remove a thread in the
   same write that records its answer, so a settled question doesn't stay open.
5. `## Reading order`: links to the docs to read next (decision log, architecture,
   hand-off notes folder), with one line on when each is worth reading.

## Size limit

**At most 80 lines**, counted on the whole file. The weekly retro checks it too. Over
the limit, move detail into the doc it belongs to and link it, in the same write; never
cut a `## Rules` line to make room. *Prevents: an entry point so long that sessions skim
it and miss the rule that matters.*

## Who writes which part

Only the coordinator writes it inside a build run (one `write note` per change, re-read
afterwards); onboarding creates it; the owner may edit any part. `## Status` changes once
per merged ticket; the other sections change when a hand-off note or a decision says so.

## Example

```markdown
# example-app

## Status
As of 2026-11-10, run ACME-10 (search and export):
- ACME-12 search box merged (2026-11-10)
- ACME-14 empty-query fix merged (2026-11-10)
Next: ACME-13 export, waiting on the open thread below.

## How to run
- `npm ci`, then `npm run dev`: the app answers on the port the verify helpers give.
- `npm test`: all tests pass.
- Verification: the project's verify skill (`.claude/skills/verify/`).

## Rules
- Never push to `main`; verified work merges to `dev` ([decisions](decisions.md)).
- Screenshots use test data only ([data rules](architecture.md#data)).

## Open threads
- ACME-13: CSV or XLSX export? Needs the owner.

## Reading order
1. [decisions.md](decisions.md): before changing anything already decided.
2. [architecture.md](architecture.md): before touching the orders API.
3. `work/handoffs/`: the latest note of the ticket you continue.
```
