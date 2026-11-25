---
name: retro
description: 'Runs the weekly retrospective of the learning loop: reads the run log, evidence bundles and the owner''s interventions since a date (default the last 7 days), and reports the top repeated problems with one proposed fix each at the highest level that would stop it, skills worth drafting, the start-here size check and docs that drifted from practice. Every item is proposed; nothing is built, merged or approved. Use when the owner types /ax:retro, or asks for "a retro", "the weekly review" or "what keeps going wrong".'
argument-hint: '[--since YYYY-MM-DD]'
disable-model-invocation: true
---

# Retro

The weekly half of the learning loop (decision W9). `/ax:correct` handles one mistake as
it happens; retro looks across a week for what repeats, so that each repeated problem
gets a fix that holds instead of another reminder. Retro reads and proposes; it writes
nothing until the owner picks items, and even then only `proposed` tickets.

Read before the steps that use them: [checks.md](checks.md) (grouping, the fix ladder,
skills worth drafting, doc drift) and [layout.md](layout.md) (the report layout and what
happens on a pick).

<!-- cc:begin -->
`RETRO` is `node "${CLAUDE_SKILL_DIR}/scripts/retro.mjs"`; type the command, not the word.
<!-- cc:end -->

## Accepted input

`/ax:retro` or `/ax:retro --since YYYY-MM-DD`. <!-- cc -->

Nothing means the last 7 days. `--since` takes a real calendar date, not after today,
separated by one space. Anything else prints the usage line and stops, with nothing
read, so a typo never produces a report over the wrong window:

<!-- cc:begin -->
```text
usage: /ax:retro [--since YYYY-MM-DD], for example: /ax:retro --since 2026-11-04
```
<!-- cc:end -->

## Steps

1. **Check the argument, yourself first.** What was typed after `/ax:retro`:
   `$ARGUMENTS` <!-- cc -->
   Trim spaces from both ends and match it against `^$` or
   `^--since [0-9]{4}-[0-9]{2}-[0-9]{2}$`; the match is `VALUE`. Anything else, any
   character outside `[A-Za-z0-9 _-]`, or over 100 characters: print the usage line
   above and stop, running no command at all. Never put the typed text in a shell
   command, not even quoted: the text could close the quotes and run. Pass only `VALUE`;
   the script checks the date too (a real date, not after today):
   ```sh
   printf '%s\n' 'VALUE' | RETRO args
   ```
   Exit 2 prints the usage line: stop there. Exit 0 prints `args: ok since <date> (...)`:
   that date is `SINCE`.
2. **Find the paths:** `RETRO paths` prints `RUN`, `DOCS_LOCATION`, `START_HERE` and
   `DECISIONS` from the project settings. An error (not a repo, a settings file that does
   not parse) is reported as printed and stops, so that no report is built from guessed
   paths.
3. **Scan, read only:**
   `RETRO scan --log RUN/run-log.md --since SINCE --evidence RUN/evidence --start-here START_HERE`
   (leave out `--start-here` when `DOCS_LOCATION` is not `repo`; then read the note with
   the `read start-here` verb and count its lines yourself). `no run log`: say there is
   nothing to review yet and stop.
4. **Read the causes behind the numbers.** For each failed verdict the scan lists, read
   the `## For the owner` section of its `verdict.md`, so failures are grouped by cause
   (W9: "verifier failures by cause"), not by ticket. Read the decision-log entries dated
   on or after `SINCE`, and the earlier ones that mention W9.
5. **Group into problem classes** (checks.md, "Grouping"): signals, owner interventions,
   failure causes and contract problems together. A class is a **repeat** when it occurs
   twice or more in the window, or once in the window after an earlier fix for it.
6. **Rank and keep the top 5** (checks.md, "Ranking"), so the owner reads the problems
   that cost most, not every line.
7. **Propose one fix per top problem** at the highest level of the ladder (checks.md,
   "The fix ladder"). If an earlier fix exists and the class occurred after it, name it
   and go at least one level higher. Mark each as a project or a stack lesson.
8. **Find skills worth drafting** (checks.md, "Skills worth drafting"): at most 3.
9. **Check the start-here size:** at most 80 lines; over the limit, propose what to move
   where (checks.md, "Start-here").
10. **Find doc drift** (checks.md, "Doc drift"): where practice and the contracts or
    decisions disagree, with the line numbers that show it.
11. **Report** in the layout of layout.md, every item numbered and marked
    **(proposed)**, then the one question (layout.md, "The question"): which items to
    turn into proposals.
12. **On the owner's pick** (layout.md, "On a pick"): project items become `proposed`
    tickets through `create`, stack items become draft pull requests shown as text.
    Nothing else is written.

## Rules

- **Ask with the `AskUserQuestion` tool** (several items in one `multiSelect` answer), so the owner picks in clicks, not a chat protocol. <!-- cc -->
- Without a question tool, ask in plain text, one question at a time.

- **Read only until the owner picks.** No run-log line, ticket, doc, branch or commit
  from steps 1 to 11, so that a retro over the wrong window costs nothing.
- **Never build, merge or approve.** A picked item ends as a `proposed` ticket or a
  draft PR; the owner approves it like any other proposal (W9).
- **Every claim cites lines** (`L284`, `evidence/ACME-14/<sha>/`), so the owner can check
  a finding in seconds instead of trusting it.
- **Generic words in stack items** (`example-org`, `ACME-12`): the stax repo is public.

## Example

Owner: `/ax:retro --since 2026-11-04` (report trimmed): <!-- cc -->

```text
Retro 2026-11-04 to 2026-11-11: 364 run-log lines, 57 verdicts (56% failed), 18 signals
1. Verification gates hidden or skipped (4: L181 L190 L284, dev CI 7 failures) (proposed)
   Fix, level 1: push only through one script that runs the gate and the check and
   reads their exit codes; nothing pipes them. Stack lesson.
2. Open-ended "list of bad cases" briefs (3 tickets, 12 extra rounds) (proposed) ...
Skills worth drafting: "queue for free slots" decisions (8 lines) -> part of /ax:build
Start-here: 69 of 80 lines, ok
Doc drift: 7 decided-for-you lines break the run-log grammar (L243 L249 ...)
question  -> Proposals (multiSelect): 1. Hidden gates / 2. Open-ended briefs / ...
```
