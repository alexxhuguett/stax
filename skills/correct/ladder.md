# The fix ladder

Decision W9: a mistake that happens twice gets a fix, at the highest level that works.
Higher levels hold without anyone remembering them; lower ones depend on an agent
reading and obeying a line, which is exactly what failed.

## The five levels, top first

| # | Level | Makes the mistake... | Typical fix | Example (class -> fix) |
|---|---|---|---|---|
| 1 | **Architecture** | impossible | one owner for a state, a single entry point, a script that does the step so nobody types it | hand-typed timestamps -> every log line is appended by one script that stamps the time itself |
| 2 | **Types, lint or CI** | caught by a machine before it lands | a check in the project's check script, a lint rule, a schema, a pre-push hook, a failing exit code | gate failures hidden by a pipe -> the gate is a script whose exit code the push step reads, never piped |
| 3 | **Behaviour test** | caught by a test that fails | a test with the bad case as a fixture | a parser that accepts a malformed line -> a test case with that line |
| 4 | **Verify skill** | caught at verification | a step or check in the project's verify skill | a leaked test server -> verify lists listening ports before and after and fails on a new one |
| 5 | **Instruction line** | less likely, if read | one line in a skill or agent instructions, naming the mistake it prevents | only when 1 to 4 cannot express it |

## How to pick

1. Start at level 1 and ask: "Could the code or the process be shaped so this cannot
   happen?" If yes, propose that, even when it is more work, because every lower level
   leaves the mistake possible.
2. Otherwise go down one level at a time and take the first that a machine can enforce
   for this whole class, not just this one instance. A fix that lists bad cases one by
   one is not a class fix: state the accepted form (an allow-list or grammar) instead,
   so that the next new bad case is rejected too.
3. Write one line per level above the chosen one saying why it does not fit
   (`architecture: no; the log is free text written by several tools`). A missing line
   means the level was skipped, not considered.
4. Level 5 is a last resort. Its line names the mistake it prevents (conventions, W9) and
   joins the monthly prune, so that it is removed once the mistake stops happening.

## When a fix did not hold

If the decision log or the run log shows a fix for this class (a `W9 fix` decision, a
rule stated in a `signal` line, a merged ticket) and the mistake happened again **after**
it, that fix was too low or too narrow:
- an instruction line or a rule in prose that was not followed -> propose level 2 or
  higher;
- a check that exists but did not gate (it ran, but its failure was ignored or hidden)
  -> propose making the check gate the step (level 1: the step cannot run without it);
- a fix for one instance -> propose the class fix (accepted form, not a list).

Name the earlier fix and the occurrence after it, so the owner sees why the level went up.

## Project or stack

- **Project lesson:** only this project's code, tests, verify skill, config or docs would
  change. It becomes a project ticket or a small project fix.
- **Stack lesson:** the mistake came from how stax itself works (one of its skills,
  agents, hooks, scripts or contracts) or would happen in any project using stax. It
  becomes a draft pull request to the stax plugin, which **always** needs the owner's
  approval, because it changes every project at once (W9).
- Both: propose both, the project part first (it can land today), the stack part as a
  separate draft PR.
