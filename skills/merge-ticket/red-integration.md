# When the integration branch goes red: revert or fix forward

Decision 2026-11-24, "When `dev` goes red: revert or fix forward". `INT` is never reset or
force-pushed: the fix is a new commit or a revert, because other work builds on it. Names
are those of SKILL.md.

## Signals
- `CI status` on `INT` is `fail` after a merge (step 8), or the autopilot's alert
  `integration CI is red`.
- The run log's last `dev-broken` line has no later `dev-fixed` line: a fix is in flight.

## Steps
1. **Stop merging.** Nothing merges until a `dev-fixed` line is written, except the
   fix-forward PR of step 4, so the break is not buried under more merges. The autopilot
   already holds its merges while integration CI is red.
2. **Find the breaking merge:** the first merge commit on `INT` whose CI run failed while
   the one before it passed. Note its merge commit `M` and PR `N`.
3. **Decide, and log it** (shapes of `run-log.md`, "Merges and handovers"): first `<ts>
   dev-broken - <failing check> fails after #N (<tickets>)`, then the decision as its own
   line, and notify the owner (a broken integration branch is always worth a message,
   respecting quiet hours). `M7` is `M`'s first seven or more hex digits; `<tickets>` are
   comma-separated with no spaces; `<note>` is one sentence with no `;`:
   ```text
   <ts> fix-forward - #N <M7>; tickets <tickets>; fix -; <note>
   <ts> revert - #N <M7>; tickets <tickets>; <failing check>; <note>
   ```
   The digest lists both under "Decided for you", since the owner did not decide them.
   - **Fix forward** only when all three hold: the break is in tests or CI alone (no
     product behaviour is wrong), the cause is known, and the fix is a few lines. *Why:*
     in the field run a new CI job ran database tests for the first time and two tests did
     not know a table another PR had added; six lines of tests made `INT` green in 27
     minutes, where a revert would have removed either the new CI coverage or a correct
     66-file batch.
   - **Otherwise revert** `M` at once.
4. **Fix forward:** the fix PR goes through review and CI like any other. Once it is
   open, write its number alone into `RUN/runtime/fix-forward`: the autopilot then merges
   that one PR while `INT` is red (every other rule still applies) and removes the file.
   Merge it by hand through this skill's steps (step 2 lets it through) only when no
   autopilot runs. If `INT` is not green within an hour of the `dev-broken` line, empty
   the file, log a `revert` line for `M` (it follows the `fix-forward` line) and revert.
5. **Revert:** in a scratch worktree at the head of `INT` (commands below). Run the
   failing check (only it) there inside a test slot first: if it still fails, `M` was the
   wrong suspect; land nothing, remove the scratch worktree and tell the owner what was
   tried, since a revert that fixes nothing only removes good work. A conflicting revert is
   never resolved by hand: abort it and ask the owner, the way the coordinator asks every
   owner question (your recommendation as the first option).
6. **The reverted tickets get a fix round,** never a new ticket: a job on a new branch
   from `origin/<INT>` that reverts the revert commit first (so the work comes back),
   fixes what broke `INT`, and opens a new PR naming the same tickets. The old branch is
   never merged again: `INT` holds a revert of its commits, so they would not come back.
7. **Green again:** log `<ts> dev-fixed - <fix forward #<fix PR> merged | reverted #N>`;
   merging resumes once `CI status` on `INT` is `pass`.

## Revert commands

Every value typed literally, as in [commands.md](commands.md):

```sh
git -C <MAIN> fetch origin --prune
mktemp -d                                   # note it as TMP; S is <TMP>/stax-revert-<N>
git -C <MAIN> worktree add --detach <S> refs/remotes/origin/<INT>
git -C <S> revert --no-edit -m 1 <M>        # a conflict: git -C <S> revert --abort, then ask
git -C <S> rev-parse HEAD                   # note it as R
```

`-m 1` keeps the `INT` side of the merge commit, which is what taking a PR back means.
After the failing check passes there, land it as a plain push, then remove the scratch
worktree:

```sh
git -C <MAIN> push origin <R>:refs/heads/<INT>
git -C <MAIN> worktree remove --force <S>
```

A plain push succeeds only as a fast-forward, which is the guarantee wanted. Refused
because `INT` moved: start again from the fetch. Refused because the code host takes no
direct pushes to `INT`: open a PR from the revert commit (title starting `Revert`, which
the autopilot leaves alone) and merge it by hand as soon as its CI is green.
