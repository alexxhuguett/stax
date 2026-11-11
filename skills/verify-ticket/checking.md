# Checking the done-when items (steps 5 to 7, 9)

How to check each layer so that a `pass` is proof, not agreement with the worker.

## L0 formal

- Run the formal checks of the project's verify skill (or, for a project without one,
  the one check command its agent instructions or README name), with output to
  `BUNDLE/logs/formal.txt`. Count pass and fail from the output, never from memory.
- **A timing flake under load is rerun and noted, not counted.** A failure whose message
  is about time (timeout, slow, deadline, out-of-order event) is rerun alone once, then
  the whole check once more. If both reruns pass, write it under `## Formal checks` as
  `flake: <test>, failed once under load, passed on rerun` and leave it out of
  `formal_fail`. If either rerun fails, it counts. *Prevents: failing a correct ticket
  because the machine was busy, and hiding a real race behind "it was a flake".*
- A failure that is not about time is never rerun to make it pass.

## L1 behaviour: every item, on your own inputs

For each "done when" item, in brief order:

1. Read the item and the decisions or contracts it cites. Write down what would prove
   it and what would disprove it before you run anything, so that the proof is not
   chosen after seeing the result.
2. Run the worker's tests for it, then **your own inputs**: one ordinary case, the edge
   cases (empty, one, many, the boundary values, the largest allowed), and bad cases
   (wrong type, missing field, malformed text). A test suite written by the worker only
   proves what the worker thought of.
3. Save each probe script and its output in `BUNDLE/logs/` (`logs/<item>-probe.mjs`,
   `logs/<item>-probe.txt`), since you write nowhere else and the owner can rerun them.
4. Note the exact command and what it printed in the item's block.

### Parsers and matchers: check against the accepted grammar, mechanically

When an item parses or matches input (arguments, files, commands, patterns, paths):

1. Take the **accepted grammar** from the brief (W9: every such item states it). No
   grammar in the brief: check the stated behaviour as written, and add "brief states no
   accepted grammar" under `## Not verified` and `## For the owner`, so that the brief
   gets fixed instead of the verifier inventing a grammar to fail it against.
2. Write a **reference** from the grammar alone, character class by character class
   (a set of allowed characters, a length rule, a tiny hand parser), never by copying
   the code's regex, otherwise you test the code against itself.
3. **Generate inputs**: every accepted form, and near misses built by changing one thing
   at a time: each character class boundary, one character outside it (space, tab,
   newline, U+00A0, U+200B, U+2028, a letter with an accent, `.`, `/`, `:`, `#`),
   too short, too long, empty, prefix and suffix junk, upper and lower case.
4. Run the code and the reference on every input and compare. Every disagreement is a
   failure; quote the smallest input that shows it.
5. Check what happens on a rejected input: the clear message the brief asks for, and
   **no action** (no file written, no state changed, exit code as stated).

## L2 drive it

Follow the thing as its user would, literally, on a small example:

- **An app:** the Drive section of the project's verify skill, on this checkout's own
  ports and test database; before and after screenshots per step, console and network
  errors in `logs/`.
- **A skill or other instructions:** read it as the agent that will run it would, and
  walk every step on a small example (a scratch folder under `BUNDLE/logs/`, or a
  temporary folder you delete before finishing). Note each step that needs guessing,
  refers to a missing file, exceeds the size limits, uses a call that is not a generic
  verb, or contradicts a decision it cites.
- **A script or hook:** run its command line with your own inputs and payloads,
  including the crash path the conventions require.

Record anything you could not drive (no app, no credentials, a step needing the owner)
as `not verified` with the reason, never as `pass`.

## Fail open or fail safe (step 9)

Every `fail` item gets exactly one of these in its `Why:` line, so that the coordinator
can apply its rule (merge with a follow-up only when everything fails safe; block and ask
the owner when anything fails open):

- **fail open:** lets through what it should stop. Accepts input outside the grammar,
  allows a forbidden action, reports pass on something broken, leaks a secret, writes
  outside its scope.
- **fail safe:** over-cautious. Rejects valid input, asks instead of allowing, blocks a
  permitted action, over-redacts, stops with a clear message where it could have gone on.

When unsure, mark it **fail open**: a wrong "safe" lets a real gap merge, a wrong
"open" only costs a question to the owner.
