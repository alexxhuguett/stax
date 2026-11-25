---
name: correct
description: 'Records a correction (what went wrong and why) as a learning signal, checks the run log and decision log for earlier occurrences of the same kind of mistake, and proposes one fix at the highest level that would stop it (architecture, then types, lint or CI, then a behaviour test, then the verify skill, then an instruction line). The fix is only proposed: a draft ticket, a small change for the owner to OK, or, for lessons about the stack itself, a draft pull request to the stax plugin that always needs the owner''s approval. Use when the owner types /ax:correct, says an agent got something wrong ("that''s wrong", "don''t do that again", "this keeps happening"), or explains a mistake and why it matters.'
argument-hint: '<what went wrong and why>'
---

# Correct

The per-mistake half of the learning loop (decision W9): turn one correction into a
recorded signal and a proposed fix that makes the mistake impossible or caught, instead
of a rule someone has to remember. Correct proposes; it never builds, commits, pushes,
opens a PR, merges or approves anything.

Read before the steps that use them: [ladder.md](ladder.md) (the fix levels and how to
pick one), [proposals.md](proposals.md) (the signal line and the three proposal shapes)
and [commands.md](commands.md) (finding the run log, the repeat search).

## Accepted input

`/ax:correct <what went wrong and why>`: one description in free text, any length. <!-- cc -->

The description as typed: `$ARGUMENTS` <!-- cc -->

Accepted: anything with at least one character that is not whitespace, once leading and
trailing whitespace is removed. When the skill is used without the command, the
description is the owner's own words from the conversation, quoted exactly; if there are
none to quote, treat it as empty. An empty or whitespace-only description prints this
line and stops, with nothing read or written, so a stray command never records a signal
nobody gave:

<!-- cc:begin -->
```text
usage: /ax:correct <what went wrong and why>, for example: /ax:correct The worker typed the run-log time by hand; times must come from the clock
```
<!-- cc:end -->

## Steps

1. **Check the input** (above). Empty: print the usage line and stop. Never put the
   description as typed in a shell command, not even quoted: the text could close the
   quotes and run. Only your own restated words reach a command (commands.md, "Record").
2. **Restate it in three short lines** and show them: *what happened* (one concrete
   instance), *why it matters* (the owner's reason, never invented), and the *class*: a
   generic noun phrase for the kind of mistake (`hand-typed timestamps`), with no
   project, person or customer names, so that the same class matches next time. If the
   why is missing and you cannot quote it, ask for it in one question and wait, because
   a fix chosen without the reason usually fixes the wrong thing. Offer the one or two
   likeliest reasons from the conversation as options (the owner's own words typed in
   "Other" win); record only a reason the owner picked or typed, never one you invented.
3. **Find the run log and the decision log** (commands.md, "Paths"). Outside a git
   repository or with no run log yet, go on with zero earlier occurrences and say so.
4. **Search for repeats** (commands.md, "Repeats"): `signal` lines in the run log, and
   decision-log entries that mention W9 or a fix for this class. Count the occurrences,
   this one included, and list their line numbers. Judge matches by class, not by
   wording, so that two descriptions of one mistake count as a repeat.
5. **Check earlier fixes.** If a fix for this class was already proposed or applied and
   the mistake happened again after it, that level did not hold: the new proposal starts
   one level higher (ladder.md, "When a fix did not hold").
6. **Decide whose lesson it is** (ladder.md, "Project or stack"): the project, or the
   stack (the stax plugin's own skills, scripts, hooks or contracts would prevent it in
   every project).
7. **Pick the fix level** (ladder.md): walk the five levels from the top and take the
   first one that would make this class impossible or caught by a machine. Say in one
   line why each higher level does not fit, so that "add an instruction line" is never
   the default.
8. **Record the signal** (proposals.md, "The signal line"): one `signal` line appended to
   the run log, its time from the clock, only when you are the main session. A worker or
   verifier puts the same line in its report instead, because the coordinator is the run
   log's only writer.
9. **Write the proposal** in the shape for its kind (proposals.md):
   - first occurrence, small and local: a **small fix** (exact change) for the owner to
     OK, or no fix with "recorded; a fix is proposed if it happens again";
   - a repeat, or anything larger: a **draft ticket** (W9: a mistake that happens twice
     gets a fix);
   - a stack lesson: a **draft pull request** to the stax plugin, always waiting for the
     owner's approval, even when the project part was already OK'd.
10. **Report** in at most 8 lines (proposals.md, "Report"), then ask the one question
    (proposals.md, "The question"): **Create it**, **Drop it**, or a change typed in "Other".
11. **On "Create it":** a draft ticket goes through the `create` verb (state is always
    `proposed`, parent as the owner says) and a `proposed <id> correct: <class>` line in
    the run log (main session only). A small fix or a draft PR is handed back as text:
    making the change, committing or opening the PR is a separate request the owner
    makes, so nothing is built under this skill.

## Rules

- **Ask with the `AskUserQuestion` tool**, recommended option first ending in " (Recommended)", so the owner answers in a click, not a chat protocol. <!-- cc -->
- Without a question tool (a worker or verifier session), ask in plain text, one question at a time, recommendation first.

- **Only propose.** No code, test, skill, ticket-state or settings change; no commit,
  push, PR or merge. A model-invoked skill that changed things would act without the
  owner asking (P2).
- **One correction, one class, one proposal.** Two different mistakes in one message are
  two runs, so each gets its own count and fix.
- **Generic words in anything meant for the stax repo** (`example-org`, `ACME-12`), and
  no secrets or personal data in the signal line, since run logs feed digests and stack
  PRs are public.
- **Never edit or delete earlier run-log lines**, even wrong ones: the log is append
  only, and a correction is a new line.

## Example

Owner: `/ax:correct The coordinator typed the run-log times by hand and some are hours off; times must come from the clock so the digest order is right` <!-- cc -->

```text
class     -> hand-typed timestamps (stack lesson)
repeats   -> 2: run-log L347 (signal, same class), this one; decision "date -u" rule not held
level     -> 2 types/lint/CI: a run-log append script that takes the time itself, plus a
             check that flags out-of-order lines (architecture: no; the log is plain text)
signal    -> 2026-11-11T15:20Z signal - correct: hand-typed timestamps: run-log times typed by hand, hours off (occurrence 2; proposed: CI log-append script)
proposal  -> draft PR "Append run-log lines through one script that stamps the time"
next      -> question: Create it (Recommended) / Drop it, or a change typed
```
