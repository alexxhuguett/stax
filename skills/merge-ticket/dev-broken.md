# When the integration branch is broken

W8: stop merging, one fix ticket, and if that doesn't land, revert the breaking merge;
then resume. Dev is never reset or force-pushed: the fix is a new commit or a revert,
because other workers build on it.

## Signals
- `CI status` on `INT` is `fail` (step 1 of the skill).
- A check fails on `BASE` itself in step 8 of the skill.
- The run log's last `dev-broken` line has no later `dev-fixed` line: a fix is in flight.

## Steps
1. **Stop merging.** No ticket merges until a `dev-fixed` line is written, except the
   fix ticket from step 4, so the break is not buried under more merges.
2. **Find the suspected merge.** Walk the run log's `merged` lines from the newest back;
   for each, run the failing check on its merged commit in a scratch worktree
   (`git -C <MAIN> worktree add --detach <tmp folder> <commit>`, run the check there,
   then `git -C <MAIN> worktree remove --force <tmp folder>`). The suspect is the
   oldest merge whose commit fails while the merge before it passes. Each `merged` line has the commit and its
   base, which is the range a revert needs.
3. **Log and tell the owner.** Append `<ts> dev-broken - <failing check> fails; suspected
   merge <ticket> <commit>` and `<ts> signal <ticket> INT broke after its merge` (every
   break is a learning signal), then notify the owner: a broken integration branch is
   one of the push-notification events.
4. **One fix ticket.** `create` it with: title `Fix <failing check> on INT after
   <ticket>`; the parent and wave of the suspect ticket; `owns` the files the failing
   check points at, or the suspect ticket's `owns` when it points at none; `blocked_by`
   empty; size `S`; "done when" `<failing check> passes on INT`. It is strictly needed to
   finish approved work, so the coordinator approves it itself (W4): `set state <fix>
   approved` (actor `coordinator`) and append `<ts> approved <fix> fix for broken INT,
   approved by the coordinator (W4)`. It then goes through work, verification and this
   skill like any ticket, ahead of every other ready ticket; its worker starts only
   through `/ax:build`'s "Recount, then launch", like every launch.
5. **If the fix lands,** append `<ts> dev-fixed <fix> fix merged` and resume merging.
6. **If it doesn't land** (the fix ticket ends `blocked` or `dropped`, or its own merge
   stops), revert the suspect merge:
   1. In a scratch worktree detached at `INT`'s head:
      `git -C <scratch> revert --no-edit <base>..<commit>` (the range from the suspect's
      `merged` line). A conflicting revert is never resolved by hand: abort it
      (`git -C <scratch> revert --abort`), append `<ts> needs-decision - revert of
      <ticket> conflicts in <files> - recommended: <a recommendation>`, and wait for the
      owner.
   2. Re-run the failing check there. If it still fails, the suspect was wrong: don't
      land the revert; remove the scratch worktree and report to the owner what was
      tried, because a revert that fixes nothing only removes good work.
   3. Land the revert as step 9 of the skill lands a ticket: `git -C <MAIN> push origin
      <scratch head>:refs/heads/<INT>` (never `--force`), then `git -C <MAIN> merge
      --ff-only <scratch head>`, then remove the scratch worktree.
   4. Append `<ts> dev-fixed - reverted <ticket> (<base>..<commit>)`. A merged ticket
      cannot change state, so `create` a `proposed` ticket to redo the reverted work,
      naming the original ticket and the failing check in its brief, and log
      `<ts> proposed <new id> redo of <ticket> after revert`.
7. **Resume merging** only after the `dev-fixed` line and a `pass` (or `none`) from
   `CI status` on `INT`.

While a fix has failed and no `dev-fixed` line is written yet, the run starts no new
work (W6: dev broken and the fix failed); say so in the notification to the owner, so
nobody waits for workers that will not start.
