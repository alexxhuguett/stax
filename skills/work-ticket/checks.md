# Targeted checks, test slots and overlap

Steps 6, 9 and 11 of SKILL.md (decision 2026-11-24, "CI is the full gate"). Names are
those of SKILL.md. Run each command from your worktree, values typed literally.

## What runs locally

- **Format, lint or vet** of the files you changed, and **the tests of what you changed**
  (the test files you wrote or touched, and the package or folder they cover). The
  project's verify skill or instructions file names the commands; if neither does, stop
  and report rather than invent one.
- **Not the full suite.** CI on the code host runs everything and is the gate for
  merging; a full local run competes with other jobs for the machine. Run it only when
  your brief says the machine is idle (`runtime.full_local_check`).
- **The app, driven,** for a "done when" item that needs it (a screen, a flow), with the
  project's verify skill, on your own ports and test database; run its cleanup after, so
  your ports and database are freed.

## Inside a test slot

Every local test run happens inside a runtime test slot, so jobs never run their test
suites all at once and lag the machine. Take the slot, run the tests and release it **in
one shell command**: the slot is owned by that command's shell and expires when it exits,
and a slot held across calls would be reaped as stale.

<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" --runtime-dir <RUN>/runtime lane take test-cpu-1 --job <JOB> --purpose tests && <targeted test command>; node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" --runtime-dir <RUN>/runtime lane release test-cpu-1 --job <JOB>
```
<!-- cc:end -->

- Slots are `test-<profile>-<n>`, `n` from 1 to `runtime.slots.<profile>` (default 2):
  `test-cpu-1`, `test-cpu-2`; `test-memory-1` for browser or database-heavy runs.
- `lane take` exits 1 (`held by ...`): try the next slot; all held: wait a few minutes
  and try again. Never remove a slot you did not take, and never wait on anything else
  while you hold one: a holder that waits blocks every other job.
- The test output decides, not the slot: read it before the release message.

## Overlap (step 11)

```sh
git fetch origin
git merge-base HEAD origin/<INTEGRATION>                   # note it as BASE
git diff --name-only <BASE> HEAD                           # your files
git diff --name-only <BASE> origin/<INTEGRATION>           # what is new on INTEGRATION
```

Merge `origin/INTEGRATION` in only when a file is on both lists, either list has a path
under `runtime.risky_paths`, or the code host reports a conflict on your PR:

```sh
git merge --no-edit origin/<INTEGRATION>
```

Never a rebase and never a force-push: the review stays valid for your commits. Resolve
conflicts only inside `owns`; a conflict in another ticket's file: `git merge --abort`,
then SKILL.md step 13. Regenerate lockfiles and generated files with their tool, never by
hand. A branch that shares no files with the new commits needs no merge and no re-check.
