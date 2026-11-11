# Launching workers and verifiers

Steps 2, 3, 6 and 9 of "Each pass". Names (`ID`, `INT`, `MAIN`, `RUN`, `CHECK`) are
those of SKILL.md.

## Rules for every launch

- **One agent, one ticket, its own worktree, in the background.** Two agents in one
  checkout overwrite each other's files and ports.
- **Workers start from the latest `INT`.** A new worktree may start on another branch
  (the production branch, an old commit); the brief tells the worker to branch from
  `origin/INT` (its own process checks it), so nobody builds on stale code.
- **The brief carries only what the agent needs**, below. Never paste your reasoning,
  another agent's report or the owner's chat into it: a verifier that reads the
  worker's story stops being independent, and a worker that reads the coordinator's
  guesses builds them.
- **Keep the agent's id** next to the ticket for the rest of the run, so steps 2 and 3
  can tell "my agent is still on it" from "nobody is on it".
- **Never remove a worktree** you launched an agent into, except in `merge-ticket`'s
  clean-up after that ticket merged: a fix round, a conflict or a restart reuses the
  branch, and the worktree may hold commits not pushed yet.
<!-- cc:begin -->
- Launch with the `Agent` tool: `subagent_type` `ax:worker` or `ax:verifier`,
  `isolation: "worktree"`, in the background, with a `description` such as
  `ACME-12 worker` or `ACME-12 verifier r1`. Those agents preload `work-ticket` and
  `verify-ticket`, which hold their process.
- A worktree made by `isolation: "worktree"` starts from the remote default branch
  (or local HEAD, per the `worktree.baseRef` setting), not from `INT`; that is why the
  brief names `origin/INT`.
- A finished agent arrives as a notification in a later turn; `/tasks` lists the
  agents still running. Read a finished agent's output file with `Read` if its report
  was cut.
<!-- cc:end -->

## Worker brief

```text
You are the worker for ticket <ID> on branch <BRANCH>.
The coordinator has claimed <ID> for <BRANCH>; never claim it yourself.
Integration branch: <INT>; create <BRANCH> from origin/<INT> (git fetch origin first).
Tickets folder (main checkout, absolute): <path>   # plain files only
Run folder: <RUN>
Follow your work-ticket process. Push only after <CHECK> passes, run as its own
command (never piped). Send a heartbeat about every 10 minutes during long steps.
Stop and report out-of-scope needs; never stop a process you did not start.
<one of the round lines below, when it applies>
```

Round lines:
- **Fix round** (failures.md): `Fix round <n>: the verdict summary for round <n-1> is
  in <ID>'s milestone log; the branch exists, continue from it.`
- **Extra grammar round** (failures.md): `Extra grammar round (decided for you): state
  the accepted grammar for <items> and make the code match it; change no decision or
  contract.`
- **Merge conflict** (a ticket on `SLOTS`' `conflict rounds due:` line, left there by
  `merge-ticket`): `Merge-conflict round: rebase <BRANCH> onto origin/<INT>, re-run the
  checks, push, hand off again; the conflict (or failing check) is in <file path>.`
- **Restart**: `Restart from <BRANCH>: an earlier session stopped without handing off;
  read the milestone log and the branch before continuing.`

**Round gate, before any fix round or extra round, and before its slot.** Run it first,
before the pause guard, `SLOTS --for ID` and any state change, so a refusal never
leaves a claimed ticket with nothing running. Never count rounds or grants from memory
or from your own reading of the run log. Run, as its own command:
<!-- cc:begin -->
`node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs" rounds ID --run-log RUN/run-log.md --evidence RUN/evidence`
<!-- cc:end -->
- The gate counts the verifications the run log records, so every `verifying`,
  `verified` and `failed` line names the ticket and its `round <n>` (run-log contract,
  "Verification records").
- **Exit 0:** it prints `round: <n>`, and for round 3 and up `granted_by: "<grant>"`.
  Launch fix round `<n>` (the worker's fix-round line uses that `<n>`), and give its
  verifier that exact `granted_by` line. Never a round number or a grant of your own.
- **Exit 1 (refused):** no accepted grant covers the next round, or the evidence could
  not be read as the run folder's `evidence/` (a wrong path, a symbolic link, a bundle
  with no `verdict.md`, a verdict filed under the wrong ticket or commit), or the run log
  and the evidence disagree (a recorded round with no verdict, a verdict with no
  record). Never "fix" a disagreement by editing the evidence. Take no slot,
  change no state, launch nothing for `ID`; go to failures.md "Block and ask". A malformed
  grant line it reports is never rewritten into a grant you assume: round 3 needs the
  ticket's first accepted `decided-for-you: extra-round` line, round 4 and up an
  `owner-grant:` line written only after the owner granted it (run-log contract, "Owner
  grants").
- Restarts and merge-conflict rounds keep the round they had; they need no gate. A
  merge-conflict commit of a ticket whose last verdict is round 3 or more cannot be
  verified again: a second verdict for that round is rejected (evidence contract,
  uniqueness). Block and ask the owner instead.

A fix round, an extra round, a merge-conflict round, a restart or a follow-up's waiting
ticket goes through SKILL.md "Recount, then launch" like a new ticket: the pause guard
and `SLOTS --for ID` right before it,
never a free count from earlier in the pass, since each launch takes a slot. On
`launch: ok`, make the ticket `in progress` and held by `BRANCH` (`set state ID "in
progress"` from `verifying` or `blocked`, which renews the lease, or `claim ID BRANCH`
when the lease expired) and launch at once, otherwise it shows as claimed, not
running. On `launch: wait`, change nothing: it stays where it is until a later pass.

## Verifier brief

```text
You are the verifier for ticket <ID> at commit <full 40-character SHA>, round <n>.
<round 3 and up only:> <the granted_by line the round gate printed, unchanged>
Integration branch: <INT>. Run folder: <RUN>.
Scratch folder, yours alone: <a new empty temp folder>
Check out the commit detached: git fetch origin && git checkout --detach <SHA>.
Follow your verify-ticket process. Write only your evidence folder and your scratch
folder; stop only processes you started.
```

- **Nothing else:** no hand-off note, PR text, worker report or summary of earlier
  rounds, so the verdict rests on the brief, the commit and the decisions only.
- **A new scratch folder per verifier** (`mktemp -d`), so two verifiers running at
  once never share probes, ports files or logs.
- **Pin the SHA** from the remote branch head (`git ls-remote origin refs/heads/<BRANCH>`
  after a fetch); never a short SHA or a branch name, which can move under the verifier.
- Verifiers do not use a worker slot, but each one runs the app: if the project's verify
  skill says how many can run at once, never launch more.
