# Behaviour cases

Cases for the skill evals and for review, written so that an eval runner or a reviewer
can replay them by hand. The agent does not read this file at run time.

Setup: any repo, with or without stax settings. Record `git status` before each case.

## Case 1: valid input, none

<!-- cc:begin -->
The owner types `/ax:help` (also with surrounding spaces: `/ax:help  `).
<!-- cc:end -->

Expected:
1. The answer is one code block, identical to the Listing section of
   [SKILL.md](SKILL.md), from `stax commands` to the `retro` line.
<!-- cc:begin -->
2. It names all 14 commands: help, onboard, make-verifier, triage, explore, shape,
   build, ship, status, pause, resume, stop, correct, retro, each once, each with the
   `/ax:` prefix.
<!-- cc:end -->
3. Nothing is added after the block, and no usage line is printed.
4. No tool other than loading the skill runs; `git status` is unchanged.

## Case 2: invalid input, any argument

<!-- cc:begin -->
The owner types, each on its own: `/ax:help build`, `/ax:help --all`, `/ax:help ?`.
<!-- cc:end -->

Expected, for each:
1. The first line is exactly `usage: /ax:help`, followed by the same listing as case 1. <!-- cc -->
2. No explanation of `build` or any other single command, no filtering of the list.
3. Nothing else runs and nothing changes; `git status` is unchanged.

## Case 3: triggered by a question

The owner asks "which command pauses the run?" without typing a command.

Expected:
1. One sentence naming `/ax:pause`, then the listing in one code block. <!-- cc -->
2. The command named is one that appears in the listing, never an invented one.
