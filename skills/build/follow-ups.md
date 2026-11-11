# Follow-ups found mid-build (W4)

Step 2 of "Each pass": a worker stopped (`blocked`) because finishing its ticket `ID`
needs work outside its `owns`. Names are those of SKILL.md.

## Approve it yourself only when all three hold

1. **Strictly needed** to finish `ID`, an approved ticket: without it `ID` cannot meet
   its "done when". Nice-to-have, cleanup and "while we are here" are not.
2. **Inside the parent's scope:** it serves `PARENT`'s goal and adds no feature,
   screen or behaviour the plan did not have.
3. **No taste impact:** nothing about how something looks, reads or flows.

Anything else is new scope: create it `proposed` (below, without step 4), log
`proposed <F> follow-up from ID: <need>`, and leave `ID` blocked with the question for
the owner. Approving new scope yourself changes what the owner approved.

## Create it

`create` with actor `coordinator`:
- **title:** the need, short; **parent** `PARENT`; **wave** that of `ID`;
- **owns:** exactly the paths the need names, nothing wider, so it holds no file it
  does not change;
- **blocked_by:** every ticket that owns any of those paths and is not `merged` or
  `dropped` (except `ID`, whose worker has stopped), so the follow-up starts only after
  the ticket whose files it takes over has landed; `[]` when nobody owns them;
- **size** `S`, **risk** `normal`, **taste** `false`;
- **body:** `## Goal` (the need, and `Strictly needed to finish ID.`), `## Done when`
  (the need as a checkable statement, from the worker's report), `## Out of scope`
  (everything else).

A path that `ID` itself owns is no follow-up: the worker may change it, so tell it so
in a restart instead.

## Approve and record it

1. Run `PS` (SKILL.md step 8) while `F` is still `proposed`. An overlap means the
   `owns` or `blocked_by` above is wrong and no verb edits them: leave `F` proposed, log
   `needs-decision ID follow-up <F> overlaps <ticket> - recommended: <an order>`.
2. `set state <F> approved` (actor `coordinator`).
3. Log `approved <F> follow-up for ID, approved by the coordinator (W4): <need>`, and
   `log milestone ID decision "waits for follow-up <F>"` (actor `coordinator`), so both
   tickets say why `ID` is waiting.
4. `F` starts like any ready ticket (SKILL.md step 9). When `F` is merged and a slot
   is free, move `ID` back with `set state ID "in progress"` (actor `coordinator`,
   reason `follow-up <F> merged`) and relaunch its worker at once with the restart
   line, so `ID` never sits claimed with nobody on it.
