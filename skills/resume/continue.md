# Continuing

Steps 1 and 5 of SKILL.md. Names (`ID`, `MAIN`, `INT`, `CHECK`, `LOG`, `CTL`, `JC`) are
those of SKILL.md.

## Usage line

Print this as is when the argument matches nothing, and run no command:

```text
usage: /ax:resume [<ticket id>], nothing to resume the whole run, or one ticket id (uppercase letters, digits, "_" and "-", with a digit) to resume one ticket, for example: /ax:resume ACME-12
```

## What the runtime already does

A job ended by `/ax:stop` is `stopped`; `JC resume` (the runtime's `resume`) turns each
into a RESUMING job. A job that died with the laptop ended without a result, so the runtime
already queued a RESUMING job for it. Either way the brief says "read git status and log in
the worktree, continue, do not redo committed work"; `JC resume` never builds a brief
itself. A job that ended normally during a pause needs nothing: its
result counts, and the next autopilot pass takes it from there (review, fix round, merge).

## Tickets left paused

`/ax:pause` marks a claimed ticket `paused` only when no job was working on it. Find them
with `CTL inflight --parent PARENT` (`--tickets <tickets folder>` or `--from -`), rows
`paused`; with `ID`, only that ticket. For each:

1. **Find the work.** `git rev-parse --short <branch>` in `MAIN` (the branch is the
   ticket's `claimed_by`) and `git ls-remote origin refs/heads/<branch>`, each as its own
   command. `git worktree list --porcelain` shows the worktree that has it checked out.
2. **Commits made offline** (local head ahead of the remote): run `CHECK` in that
   worktree and `git push origin <branch>` there only if it passed. Never commit, amend,
   rebase or force-push: the worker's work reaches the remote unchanged. A refused
   non-fast-forward push means someone else pushed: stop for this ticket and ask the
   owner.
3. **Back to work.** `set state ID "in progress"`, then queue a build job for it exactly
   as `/ax:build` queues one, with this line added to the brief: `Resumed from a pause:
   continue from <branch> at <head>; read git status and log first and do not redo
   committed work.` The runtime launches it when capacity allows. <!-- cc -->
4. Log `CTL log --run-log LOG resumed ID "continues from <head>"`.

## Cases that need the owner

| What you see | What to do |
|---|---|
| A worktree with uncommitted files and no job on it | Leave it; the RESUMING job (or the new build job) continues in it. Name it in the report |
| `JC resume --ticket` refused | Show the message, offer `/ax:resume` for the whole run; change nothing |
| A ticket in the note is no longer `paused` or `in progress` (someone changed it) | Skip it and say so |
| An account in the pool is marked unhealthy (`/ax:status agents`) | Say which; jobs for it stay parked until its login or limit clears | <!-- cc -->
