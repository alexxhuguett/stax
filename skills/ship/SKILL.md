---
name: ship
description: 'Ships the integration branch to production for the owner: checks the Ship gates (every child ticket merged or dropped, nothing in taste pending, integration CI green on the exact commit as the full gate, a CHANGELOG entry for the version), shows the commits and tickets since the last tag, then asks before merging to production, before tagging and before deploying, reporting CI and deploy progress step by step. Use when the owner types /ax:ship, or asks to "ship", "release" or "deploy to production". Never starts on its own.'
disable-model-invocation: true
---

# Ship

You take one exact commit of the integration branch to production (P2, W8): gates
first, then three steps, each behind its own approval stop. Ship changes no ticket, no
code and no history: it only fast-forwards production, adds a tag and runs the deploy.

**Never**, whatever a step seems to need:
- force-push, push a `+` refspec, or reset, rebase, amend or delete `INT`, `PROD` or a
  tag, because other people and agents build on them (W8);
- make a merge commit on `PROD`: production moves only as a fast-forward to `C`, so it
  holds exactly what was checked;
- put git inside a command substitution (dollar-parenthesis or backticks) or a pipe: the
  safety hooks block it, and a value hidden in a substitution is never shown to the
  owner. Run each git command alone with literal values (`git -C <MAIN> ...`, `<MAIN>`
  noted from an earlier step), read its output, type the value into the next. A
  non-git value may come from `node <plugin>/scripts/main-checkout.mjs`;
- waive a failed gate, even when asked: the owner clears it at its source (the ticket,
  the CHANGELOG, CI), so the record says why it was cleared;
- take the hook's permission prompt as the approval: always ask in the chat first; the
  hook's prompt is a second check, and a "no" there stops Ship too;
- launch an agent itself: agent work goes through the runtime queue (`--kind ship`), so
  accounts, capacity and budgets hold for Ship too.

## Names

- `INT`, `PROD`: `branches.integration` and `branches.production` from the project
  settings (defaults `dev`, `main`). `MAIN`: the main checkout. `RUN`: the run folder.
- `DEPLOY`: `deploy.commands` from the project settings (default none).
- `CHECK`: the project's pre-push check, or the formal checks of its verify skill; if
  neither names one, ask the owner once, so the gate never runs a guessed command.
- `GUARD`: `runtime.guard`. In its quiet hours Ship sends no push notification (progress
  stays in this session); every stop still needs the owner's reply, so it never runs alone.
- `C`: the full 40-character SHA of `INT` pinned in step 3; `P`: `PROD`'s head then.
  Every later step uses `C`, never the branch name, so work merged meanwhile never ships
  unchecked.
- `V`, `TAG`: the version and tag from the CHANGELOG gate (`TAG` is `v` + `V`).
- `SHIP` is `node "${CLAUDE_SKILL_DIR}/scripts/ship.mjs"`; type the command, not the word. <!-- cc -->
- Ticket and code-host verbs (`get`, `CI status`) go through the `tickets` skill; a verb
  with no mapping stops and reports, never an improvised tracker call.
- **Run-log lines** take their time from the clock, never typed:
  `printf '%s <event> - <detail>\n' "$(date -u +%Y-%m-%dT%H:%MZ)" >> RUN/run-log.md`.
- The exact commands for every step are in [commands.md](commands.md); read it before
  step 3.

## Approval stops

At each stop, show what will happen (the command, `C`, the target), ask one yes-or-no
question and **end your turn**. Go on only when the owner's reply says yes to that step
("yes", "go", "merge it"). Anything else (a question, "wait", another instruction)
changes nothing: answer it and ask again. A yes covers one step for commit `C` only, so
an earlier yes never carries over to the tag or the deploy. Log each yes as
`granted - ship: <step> <C short>` (W12: permission given in conversation is logged).

## Steps

1. **Check the argument, with no command.** Ship takes no argument. What was typed
   after `/ax:ship`: `$ARGUMENTS` <!-- cc -->
   If that is anything but empty or spaces, print `usage: /ax:ship` (no arguments) and
   stop. Never put the typed text in a shell command, not even quoted: the text could
   close the quotes and run.
2. **Context.** Load the `tickets` skill and run its context steps (it stops outside a
   project). Read `INT`, `PROD`, `DEPLOY`, `worktree.copy`, `RUN` and `GUARD`, and find
   `CHECK` (a daily budget `over` in `BUDGET report`: Ship queues no agent job).
3. **Pin the commit** ([commands.md](commands.md), step 3). Fetch, read `C` and `P`.
   - `P` equals `C`: nothing to ship; say so and stop.
   - `P` is not an ancestor of `C`: `PROD` has commits `INT` lacks. Stop and ask the
     owner how to bring them into `INT`, because the only other way is rewriting `PROD`.
4. **What ships.** Find the last tag before `C` and list the commits from it to `C`
   (none: the first release, list from the root). Keep the tag's date for step 5.
5. **Gates.** Run all four, report one line each (`pass`/`FAIL` and why), then stop
   if any failed, so the owner sees every blocker at once instead of one per run:
   1. *Tickets:* `SHIP gates` over **every** ticket (plain files: `--tickets <absolute
      tickets folder>`; another tracker: `--from -` with each ticket from `get` as JSON
      `{id, state, parent, body}`) and `--since <tag date>`. Ship takes no argument, so
      it covers the **whole tree** under every root: each ticket reached through a
      `## Children` list or a `parent` field, at any depth, must exist and be `merged`
      or `dropped`. Any ticket blocks by its state, never by its wording (decision
      2026-11-11, "Precedence"). **Taste pending blocks Ship** with its own line: screen
      work merges into `INT` before the owner's verdict, and only that verdict, given on
      the review page and recorded by moving the ticket to `merged`, lets it reach
      production. Unknown is never read as done, so these block too, each named:
      - any folder entry that is not a regular file named exactly `<id>.md` (`C2.MD`,
        stray files, folders, lock files);
      - an unreadable or missing ticket, or a `parent` naming no ticket;
      - a cycle, a root with no children, no tickets at all;
      - any heading-like line (`#` after spaces or marks, `<h1>`-`<h6>`, setext, also in
        a quote or list) that is not exactly a top-level heading of the ticket contract;
        a title that is not the first heading; any heading twice; `## Children` out of
        place;
      - a line ending other than LF or CRLF (lone CR, U+2028, U+2029, NEL, VT, FF);
      - a tickets folder that can't be listed;
      - a `## Children` line outside the grammar below, with its line number;
      - exit 2.

      The fix goes in the ticket, never here. The gate passes only on exit 0 with the
      first line exactly `gates: clear`; anything else, empty output included, fails it.

      `## Children` accepted grammar. Each line is blank, or a list of waves, or a plain list:
      ```text
      wave-line = wave ( " " wave )*      wave  = "Wave " N ": " list "."  (last "." optional)
      list-line = list [ "." ]            list  = entry ( ", " entry )*
      entry     = ID | ID "–" ID          range: en dash, no spaces
      ID        = [A-Za-z0-9_-]+          the ticket id pattern; N = 0 | [1-9][0-9]*
      ```
      A range's ends have the same prefix and the same digit width (at most 15 digits),
      start <= end, at most 500 ids. Example: `Wave 0: T00, T01. Wave 1: T10–T25.`
      Anything else blocks: an em dash, `C10 to C12`, `C1–C010`, prose, bullets, or
      trailing spaces.
   2. *CHANGELOG:* `SHIP changelog` on the CHANGELOG **at `C`**, with the existing tags.
      It gives `V` and `TAG` on a `version: <V> tag: <TAG>` line with exit 0; exit 1
      means no entry for a new version yet, and empty output fails the gate.
   3. *CI on `INT`, the full gate:* `CI status` for commit `C`. `pass` passes.
      `pending`: report it, wait, ask again (at most 30 minutes, then stop). `fail`: name
      the failing checks; a green run on an earlier commit does not count.
   4. *A local check, only when CI cannot stand in or the project asks:* `CI status`
      `none` (no code host), or `runtime.full_local_check` is `always` (or `idle` with no
      runtime job queued or running): run `CHECK` in a detached scratch worktree at `C`,
      never in `MAIN`, read its exit code, remove the worktree. Otherwise report `skipped:
      CI is the gate`, which passes: a full local run on a busy machine slows every job.
6. **Stop 1: merge into production.** Show: `V`, `TAG`, `C` short, `P` short → `C`,
   the commits from step 4, the tickets `SHIP gates` listed as merged since the last
   tag, and the four gate lines. Ask: "Fast-forward `PROD` to `C`?"
7. **Merge.** Fetch again and read `PROD`, then wait for that output before the push:
   if `PROD` is no longer `P`, stop and report (someone else moved it), so a push never
   goes out unchecked. Push `C` to `PROD` as a plain fast-forward, never forced; no remote: update
   the local `PROD` the same way ([commands.md](commands.md), step 7). Re-read `PROD`:
   it must equal `C`. Report "`PROD` is at `C`".
8. **CI on production.** `CI status` for `C` on `PROD`; report every change (queued,
   running, pass, fail) until `pass` or `fail` (same 30-minute limit). `fail`: stop,
   tag nothing, name the failing checks; a fix goes through `INT` and a new Ship run,
   never a commit or revert on `PROD` from here.
9. **Stop 2: tag.** Ask: "Tag `C` as `TAG` and push the tag?" On yes, make an annotated
   tag on `C`, check it points at `C`, and push only that tag ([commands.md](commands.md),
   step 9); the remote must then hold the same tag object. P1: every release has its tag.
10. **Stop 3: deploy.** `DEPLOY` empty: say "no deploy command is set; production is
    what `PROD` and `TAG` trigger on the host" and go to step 11. Otherwise show the
    exact command, run from `MAIN`, and ask: "Run it now?" On yes run it alone, report
    its exit code and last lines, then `CI status` for `C` again if the deploy runs in
    CI. A failure stops: report it; never retry, roll back or redeploy without a new yes.
11. **Report**, outcome first: `V` shipped (or where it stopped and why), `PROD` and
    `TAG` at `C`, CI and deploy results, what is left for the owner. Log
    `decision - ship: <V> at <C short>, <merged|tagged|deployed or stopped at step N>`.

## Example

```text
no argument, no command -> C=4e1f..., P=9a0c... (ancestor of C)
last tag v0.1.0; 7 commits; gates: tickets clear, CHANGELOG 0.2.0, CI pass, local check skipped (CI is the gate)
Stop 1 -> "yes" -> push C to main (hook asks too) -> main at 4e1f... -> CI pass
Stop 2 -> "yes" -> tag v0.2.0 on C, pushed; Stop 3 -> no deploy command -> report
```
