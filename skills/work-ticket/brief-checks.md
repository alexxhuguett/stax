# Brief checks

Run these at step 2, before claiming. Each check names the mistake it prevents. Any
failed check: do not claim; report the ticket id, the failed check and a proposed fix in
the report (at most 15 lines), so that the brief is fixed before anyone builds on it.

1. **The required sections exist:** `Goal`, `Done when` and `Milestone log`, and
   `owns` is not empty. Without them there is nothing to build against or to stay inside.
2. **Every "done when" item is checkable:** a test, a command or a file check, or it
   starts with `Taste item:`. A vague item ("works well", "is robust") can't be passed
   by a verifier, so the ticket fails round after round.
3. **Parser and validator tickets define their accepted grammar in "done when":** when
   the ticket builds anything that reads or validates input (a parser, a format reader,
   a schema or lint rule, a validator), at least one done-when item states what input is
   accepted (a grammar, an allow-list or an exact set of forms), and everything outside
   it is rejected. A list of bad cases alone is not enough: the verifier always finds one
   more case the list missed, and each find costs a full round.
4. **The ticket is yours to build now:** it is not a parent ticket, its state is
   `approved` (or `in progress` with you as holder, for a resume), and the coordinator
   gave it to you. Claiming anything else races another worker.
5. **Out of scope is clear:** nothing in `Scope` or `Done when` needs a file outside
   `owns`. If it does, building it would break hard rule 3, so it must be fixed in the
   brief first.
6. **References resolve:** every decision and doc the brief names exists. A missing
   reference means you would guess what was decided.

Not a check: whether you agree with the design. Decisions in the brief are the owner's;
if one can't be built as written, that is SKILL.md step 13, not a reason to skip a step.
