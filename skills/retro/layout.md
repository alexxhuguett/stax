# Report layout

Shown in chat, in this order. Every numbered item ends with **(proposed)**. Keep it
readable in five minutes: one or two lines per item, line numbers instead of quotes.

```text
Retro <SINCE> to <today>: <n> run-log lines, <v> verdicts (<p>% failed), <s> signals, <a> owner asks

Top repeated problems
1. <class> (<count>: <line numbers>) (proposed)
   Fix, level <n> <name>: <the fix in one line>. Not higher: <why, short>.
   <project | stack> lesson. <Earlier fix <what>, did not hold after <date> | No earlier fix.>
2. ...
Also seen: <class> (<count>), ...
Single occurrences: <class> (L<n>), ...

Skills worth drafting
6. <name>: <what it would do> (replaces L.., L..) (proposed)

Start-here: <n> of 80 lines, <ok | over: move ... to ...> (proposed when over)

Doc drift
7. <rule broken> (<count>: L.., L..): <which side is right>; <change proposed> (proposed)
```

Number the items across the whole report (1, 2, 3 ... through doc drift), so that the
owner can answer with numbers alone.

## The question

After the report, one question with `multiSelect: true`, so several items are picked in
one answer:

```text
header:   Proposals
question: Which items should I turn into proposals? (Others: type numbers, "all" or "none")
options:  1. Hidden gates: fix level 1, stack lesson
          2. Open-ended briefs: fix level 2, project lesson
          ... one option per item, the top 4 by count
```

With more than 4 items, the rest are picked by typing their numbers in "Other". A typed
answer that is not numbers from the report, "all" or "none" gets one line saying so and
the same question, so a vague reply never creates tickets.

## On a pick

For each picked item, once, in the order picked:
- **Project item:** the `create` verb, through the `tickets` skill, with the fields of a
  draft ticket: a title, the parent the owner names (the active run's parent if there is
  one), the exact paths it changes as `owns`, size and risk, taste `false`, and a body
  with `## Goal` (the class, its count and line numbers, "Source: /ax:retro <SINCE>"),
  `## Done when` (the fix as a checkable statement, stating the accepted form, never a
  list of bad cases) and `## Out of scope`. Its state is always `proposed`. In the main
  session, append `proposed <id> retro: <class>` to the run log, its time from
  `date -u +%Y-%m-%dT%H:%MZ`, so that the digest lists it for approval.
- **Stack item:** a draft pull request to the stax plugin, shown as text: title, files,
  the exact change, and a body with the problem (generic words), the fix level and why,
  and the decision entry to add. It is never branched, committed, pushed or opened from
  here; the stax repo's owner approves it first (W9).
- **"none":** say "nothing proposed" and stop.

Then list what was created (ticket ids) and what was drafted, in at most 5 lines.
