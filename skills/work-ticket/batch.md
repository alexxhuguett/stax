# Batch mode

Several small related tickets on one branch, one worktree and one PR (decision
2026-11-24, "Small related tickets are built and verified as a batch"). The PR stays a
draft while you work (CI skips drafts) and is marked ready once, so the batch gets one CI
run and one review. Names are those of SKILL.md.

1. **Order:** build the tickets in the order of your brief; a later one may build on an
   earlier one, never the other way round.
2. **Every commit names its ticket** (`ACME-12: Add search box`), so progress shows per
   ticket and a reviewer can follow each one.
3. **Draft PR after the first commit:** push `BRANCH`, then `open PR` from `BRANCH` into
   `INTEGRATION` as a **draft**, titled with every ticket id (`ACME-11, ACME-12, ACME-13:
   <area>`) and with a body whose first line is `Tickets: ACME-11 ACME-12 ACME-13`. The
   autopilot reads the tickets from the title and that first line, and closes all of them
   when the PR merges. Then `link PR <id> <url> BRANCH` for each ticket. Where the
   adapter's `open PR` has no draft option, use the code host's own; on GitHub, from this
   worktree (`BRANCH` checked out): `gh pr create --base INTEGRATION --draft --title
   "<title>" --body-file <file>`. Name the base every time: without it gh picks the
   repository's default branch, and the always-stop hook asks instead of letting it
   through, which a headless job cannot answer. Add no `--head`, `--reviewer` or
   `--assignee` for the same reason.
4. **Push as you go,** after each ticket's checks pass, so nothing exists only in this
   worktree; a draft runs no CI, so pushing costs nothing.
5. **One ticket turns out large** (it would not fit this session with the others): finish
   the others first, then stop that one as SKILL.md step 13 says (blocked, with the
   reason), remove its id from the PR title and first line, and say so in the PR body and
   your report. Never leave the whole batch unfinished for one ticket.
6. **Mark the PR ready once,** at the end, after the hand-off notes for every finished
   ticket are committed and pushed: on GitHub `gh pr ready` with no argument, run in this
   worktree (or `gh pr ready <number>` only when your job record names that PR). Any other
   form makes the always-stop hook ask, which stalls a headless job. That starts the one
   CI run; then SKILL.md step 12 goes on from "watch the PR's CI".
7. **Gaps** found in any ticket are fixed in the PR or written off in its `## Written off`
   section, one line each with the ticket id and the reason; never a new ticket.
