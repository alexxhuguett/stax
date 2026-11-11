# Brief checks

Run these at step 3, right after the guard, before any code. Each check names the
mistake it prevents. Any failed check: stop as in SKILL.md step 13, with the failed check
and a proposed fix as the reason, so that the brief is fixed before anyone builds on it.

1. **The required sections exist:** `Goal`, `Done when` and `Milestone log`, and
   `owns` is not empty. Without them there is nothing to build against or to stay inside.
2. **Every "done when" item is checkable:** a test, a command or a file check, or it
   starts with `Taste item:`. A vague item ("works well", "is robust") can't be passed
   by a verifier, so the ticket fails round after round.
3. **Tickets that parse or match input state their accepted grammar in "done when":**
   when the ticket builds anything that reads, validates or matches input (a parser, a
   format reader, a schema or lint rule, a validator, a command's arguments, a hook that
   matches commands or paths), at least one done-when item states what input is accepted
   (a grammar, an allow-list or an exact set of forms), and that anything outside it gets
   a clear message and no action. A list of bad cases alone is not enough: the verifier
   always finds one more case the list missed, and each find costs a full round.
4. **The size fits one session:** `size` is `S`, `M` or `L`. A ticket that plainly
   needs more than one session should have been split; building it anyway leaves it
   half done when the session ends.
5. **Out of scope is clear:** nothing in `Scope` or `Done when` needs a file outside
   `owns`. If it does, building it would break hard rule 3, so it must be fixed in the
   brief first.
6. **References resolve:** every decision and doc the brief names exists. A missing
   reference means you would guess what was decided.

Not a check: whether you agree with the design. Decisions in the brief are the owner's;
if one can't be built as written, that is SKILL.md step 13, not a reason to skip a step.
