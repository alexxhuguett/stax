# No follow-up tickets; block or write off; the cap

Decision 2026-11-24, "No follow-up tickets from existing tickets; a hard cap per parent".
It replaces the earlier rules that merged a ticket "with a follow-up". Names are those of
SKILL.md.

## A gap is fixed in its PR or written off in it

A gap found while building, reviewing or verifying a ticket is one of two things:
1. **It blocks the PR:** the worker or the fix round fixes it in the same PR. Anything that
   fails open (lets through what it should stop) is always this case.
2. **It is written off in the PR body,** under its `## Written off` section, one line per
   gap with the reason: a fail-safe edge, something nobody uses yet, a cosmetic note.

Never a third way: no fix round, review, hand-off note or worker report creates a ticket,
and nothing merges "with a follow-up". Items a hand-off note lists under `## Follow-ups`
are read as written off; if one looks like it blocks, it goes back to the PR as a fix,
not into a new ticket. *Why:* in the field run "merge with follow-ups" turned every known
gap into a ticket and the list grew by half in 36 hours.

## The only exception: the requirements changed

A new ticket may come from an existing one only when the requirements or spec themselves
changed, and only with the owner's approval: `create` it (it is `proposed`) and ask. A
ticket implemented wrongly does not qualify: that is case 1 above.

## New input is not a follow-up

Audits, the owner's feedback, review-page "change" verdicts and findings from other
people's agents go through triage ([exceptions.md](exceptions.md)) and count against the
same cap.

## The cap per parent

1. **Where it is:** the newest `decision` milestone on the parent whose detail starts
   `cap <n>:`, normally recorded when the plan was shaped. An older one no longer counts.
2. **None recorded:** record the default once, the approved children at the first build
   plus 10% rounded up (at least one more), with `log milestone PARENT decision "cap <n>:
   approved children <k> plus 10%"` (actor `coordinator`), and say so in the next
   report, so the owner can change it.
3. **Count** every child of `PARENT` in any state (the `children:` line of `SLOTS`),
   dropped ones included: a split or a replacement is still growth.
4. **At the cap,** create nothing: ask the owner, with what you would add and why. Only
   the owner raises the cap (a newer `cap <n>:` milestone).
5. **Report growth** in the digest: children now, the cap, and what was added since the
   last digest.
