# Checks

How to turn the scan into findings (steps 5 to 10 of the retro skill). The scan's
sections are: Signals, Asks and decisions, Decided for you, Failed verification rounds,
Failed verdicts in the evidence bundles, Start-here size, Outside the contracts.

## Grouping

1. Put every signal line, every owner intervention (a `blocked` or `needs-decision`
   ask, a `decision` the owner gave, a `granted` permission, a process the owner had to
   stop) and every failure cause from step 4 into a class: a generic noun phrase for the
   kind of mistake (`hand-typed timestamps`, `gate failure hidden by a pipe`). Use the
   wording `/ax:correct` used when a signal starts with `correct:`, so both skills count
   the same class.
2. Group by **what would have prevented it**, not by wording or ticket: two lines are one
   class when the same check, script or rule would have stopped both. "T08 committed
   with an invalid title" and "gate passed despite overlaps (pipe hid the exit code)" are
   one class, *a gate that ran but did not stop the step*.
3. A line can belong to only one class, so no problem is counted twice.
4. Count occurrences per class and keep the line numbers. A class with one occurrence is
   a repeat only when it happened after an earlier fix for it (the decision log or a
   rule stated in an earlier signal line); otherwise it is listed under "Single
   occurrences", in one line, without a fix.

## Ranking

Order the repeated classes by, in this order:
1. **Fails open first:** a class that let through what it should stop (an unsafe merge,
   a skipped gate) outranks one that only cost time.
2. **Owner time:** classes that needed the owner (asks, blocks, processes they had to
   stop) outrank those the agents absorbed.
3. **Count**, then **extra verification rounds** caused.

Keep the top 5; list the rest as one line each under "Also seen".

## The fix ladder

The order of decision W9, top first. Take the first level that makes the whole class
impossible or caught by a machine, and say in one line why each higher level does not
fit, so that an instruction line is never the default:

| # | Level | Makes the mistake... |
|---|---|---|
| 1 | Architecture | impossible: one script or one owner does the step |
| 2 | Types, lint or CI | caught mechanically before it lands |
| 3 | Behaviour test | caught by a failing test |
| 4 | Verify skill | caught at verification |
| 5 | Instruction line | less likely, if read (last resort, joins the monthly prune) |

- **A fix that did not hold:** if the decision log or a signal shows a fix for the class
  and it happened again after that date, go at least one level higher and name the
  earlier fix. A rule written in a signal line or a decision ("from now on ...") is a
  level-5 fix.
- **Class, not instance:** a fix that lists bad cases is not a class fix; state the
  accepted form (an allow-list or grammar).
- **Project or stack:** a stack lesson changes the stax plugin (its skills, scripts,
  hooks or contracts) and always needs the owner's approval; a project lesson changes
  only this project.

## Skills worth drafting

A sequence of three or more steps done by hand at least twice in the window, by the
coordinator or the owner, that no skill or script covers. Signs: the same kind of
`decision` line again and again (queueing, batching, resuming), a `#` note in the run
log that lists steps, a signal ending in "Rule: always ...". For each: the name it
would have (a verb), what it would do in one line, and the lines it would have replaced.
At most 3; a sequence that belongs in an existing skill is proposed as a change to that
skill instead.

## Start-here

The note is at most 80 lines (W10, write-docs "Size limit"). Over the limit: name the
sections that grew and propose where each part moves (the decision log, the
architecture doc, a hand-off note), never cutting a `## Rules` line. Under the limit:
one line, `<n> of 80 lines, ok`.

## Doc drift

Where practice and the written contracts or decisions disagree:
- every line of the scan's "Outside the contracts" section: unknown event names,
  decided-for-you lines outside the grammar, out-of-order timestamps, evidence folders
  that are not full SHAs, verdicts that do not parse. Group them by rule, with counts
  and the first few line numbers.
- decisions that say "until <ticket> lands" or "proposed" whose ticket has merged (the
  run log has its `merged` line), so the interim rule may now be stale;
- a rule stated in a signal or a resume note that no decision records.

For each, say which side looks right (practice or document), and propose the change to
the other side as a doc fix or a check, so that the two stop disagreeing.
