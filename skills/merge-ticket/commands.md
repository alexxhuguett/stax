# Git commands

The local git steps of the skill, in order, numbered by step. Run them from any checkout
of the repo; every command names its checkout with `git -C`, so a wrong current folder
can't make one act on the worker's worktree. Values in `<angle brackets>` come from
earlier steps. A command that exits non-zero stops the run unless the step says what to
do instead.

## Setup

```sh
MAIN="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
ID=ACME-12                     # the ticket id
INT=dev                        # branches.integration
BR=t/ACME-12-search-box        # the ticket's claimed_by
RUN=<the run folder>           # holds run-log.md and evidence/
git -C "$MAIN" remote          # prints nothing: local merge, skip pushes and ls-remote
```

## Step 3: pin the commit

```sh
git -C "$MAIN" fetch origin --prune
C="$(git -C "$MAIN" rev-parse "refs/remotes/origin/$BR")"   # local merge: "refs/heads/$BR"
git -C "$MAIN" ls-remote origin "refs/heads/$BR"            # same SHA as C, else fetch again
```

`C` is the full SHA; `<C short>` is `git rev-parse --short "$C"`.

## Step 6: sync INT in MAIN

```sh
test "$(git -C "$MAIN" symbolic-ref --short HEAD)" = "$INT"       # else stop
git -C "$MAIN" status --porcelain -- . ":(exclude)work/tickets"  # must print nothing
git -C "$MAIN" merge --ff-only "refs/remotes/origin/$INT"        # fails if diverged: stop
BASE="$(git -C "$MAIN" rev-parse "$INT")"
```

Use the project's `tracker.tickets_folder` in place of `work/tickets` (with a tracker,
drop the exclude: nothing may be uncommitted). `merge --ff-only` prints "Already up to
date" when `MAIN` holds coordinator commits not pushed yet; they ride along in step 9.

## Step 7: scratch worktree and rebase

```sh
git -C "$MAIN" worktree list --porcelain | grep 'stax-merge-'    # none: prints nothing, exit 1
TMP="$(mktemp -d)"
S="$TMP/stax-merge-$ID"
git -C "$MAIN" worktree add --detach "$S" "$C"
cp "$MAIN/<each worktree.copy file>" "$S/<same path>"            # if any are listed
git -C "$S" rebase "$BASE"
```

A leftover is removed with `git -C "$MAIN" worktree remove --force <its path>`; it is a
detached scratch copy, so nothing is lost.

On a conflict (`rebase` exits non-zero and names conflicting files):

```sh
git -C "$S" diff --name-only --diff-filter=U > "$TMP/conflict-$ID-files.txt"
git -C "$S" diff > "$TMP/conflict-$ID.diff"
git -C "$S" rebase --abort
git -C "$MAIN" worktree remove --force "$S"
```

## Step 8: checks, and a broken base

```sh
cd "$S" && <each check command>
```

When a check fails, check the base in its own scratch worktree:

```sh
git -C "$MAIN" worktree add --detach "$TMP/stax-base-$ID" "$BASE"
cd "$TMP/stax-base-$ID" && <the failing check command>
git -C "$MAIN" worktree remove --force "$TMP/stax-base-$ID"
```

## Step 9: land it

```sh
R="$(git -C "$S" rev-parse HEAD)"
git -C "$MAIN" push origin "$R:refs/heads/$INT"   # never --force
git -C "$MAIN" merge --ff-only "$R"
```

Push first, then move `MAIN`: if the push is refused, nothing local has changed and step
6 starts clean. After a refusal, tell the two causes apart:

```sh
git -C "$MAIN" fetch origin
git -C "$MAIN" rev-parse "refs/remotes/origin/$INT"   # differs from BASE: INT moved, redo step 6
                                                      # equals BASE: direct pushes refused, stop
```

## Step 10: run-log line

```sh
printf '%s merged %s %s on %s (base %s)\n' "$(date -u +%Y-%m-%dT%H:%MZ)" "$ID" \
  "$(git -C "$MAIN" rev-parse --short "$R")" "$INT" \
  "$(git -C "$MAIN" rev-parse --short "$BASE")" >> "$RUN/run-log.md"
```

Every other run-log line in the skill uses the same `printf ... >> "$RUN/run-log.md"`
shape: timestamp, event, ticket, detail, one line.

## Step 12: commit the bookkeeping

```sh
git -C "$MAIN" add -- "work/tickets/$ID.md" <new ticket files> <docs written>
git -C "$MAIN" commit -m "Merge $ID"
git -C "$MAIN" push origin "$INT"
```

## Step 13: clean up

```sh
git -C "$MAIN" worktree remove --force "$S"
git -C "$MAIN" cherry "$INT" "$C"                 # nothing, or only "-" lines; else stop
git -C "$MAIN" push origin --delete "$BR"
git -C "$MAIN" worktree list --porcelain          # find the ticket's worktrees (below)
git -C "$MAIN" worktree remove --force <path>     # once per worktree of the ticket
git -C "$MAIN" branch -D "$BR"
git -C "$MAIN" worktree prune
```

The ticket's worktrees are the entries with `branch refs/heads/$BR`, and the detached
entries whose `HEAD` is `C` or the name of a folder in `$RUN/evidence/$ID/` (every
verified commit of the ticket, earlier rounds included; `ls "$RUN/evidence/$ID"`).
Never `MAIN` itself. An entry marked `locked`
belongs to an agent that may still run: remove it only after that agent has finished,
with `git -C "$MAIN" worktree unlock <path>` first; otherwise leave it and report it.
`branch -D` is needed because the rebased commits have new SHAs; the `git cherry` check
above is what makes it safe.
