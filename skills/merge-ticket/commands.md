# Git commands

The local git steps of the skill, in order, numbered by step. Run them from any checkout
of the repo; every command names its checkout with `git -C`, so a wrong current folder
can't make one act on the worker's worktree. A command that exits non-zero stops the run
unless the step says what to do instead.

**Type every value literally.** `<MAIN>`, `<C>`, `<S>` and the other names in angle
brackets stand for values from earlier steps: replace each one with the value itself
(a path, a SHA, a branch name), never with a shell variable or `$(...)`. The command
hooks block a git command that has a variable or a command substitution in it, so a
command written with `$MAIN` would never run. When a step says "note X", copy the
printed value and type it where `<X>` appears later.

## Setup

<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs"
```
<!-- cc:end -->

It prints the main checkout's absolute path (also from a worktree):
note it as `MAIN`. The other names: `ID` is the ticket id (`ACME-12`), `INT` is
`branches.integration` (`dev`), `BR` is the ticket's `claimed_by`
(`t/ACME-12-search-box`), and `RUN` is the run folder, which holds `run-log.md` and
`evidence/`.

```sh
git -C <MAIN> remote          # prints nothing: local merge, skip pushes and ls-remote
```

## Step 3: pin the commit

```sh
git -C <MAIN> fetch origin --prune
git -C <MAIN> rev-parse refs/remotes/origin/<BR>   # note it as C; local merge: refs/heads/<BR>
git -C <MAIN> ls-remote origin refs/heads/<BR>     # same SHA as C, else fetch again
git -C <MAIN> rev-parse --short <C>                # <C short>
```

`C` is the full SHA.

## Step 6: sync INT in MAIN

```sh
git -C <MAIN> symbolic-ref --short HEAD                     # must print <INT>, else stop
git -C <MAIN> status --porcelain -- . ":(exclude)work/tickets"  # must print nothing
git -C <MAIN> merge --ff-only refs/remotes/origin/<INT>     # fails if diverged: stop
git -C <MAIN> rev-parse <INT>                               # note it as BASE
```

Use the project's `tracker.tickets_folder` in place of `work/tickets` (with a tracker,
drop the exclude: nothing may be uncommitted). `merge --ff-only` prints "Already up to
date" when `MAIN` holds coordinator commits not pushed yet; they ride along in step 9.

## Step 7: scratch worktree and rebase

```sh
git -C <MAIN> worktree list --porcelain     # a path with stax-merge- in it is a leftover
mktemp -d                                   # note it as TMP; S is <TMP>/stax-merge-<ID>
git -C <MAIN> worktree add --detach <S> <C>
```

Copy the `worktree.copy` files in with the helper, as its own command. It reads the list
from the settings and prints paths only, so no command names a file that the never-read
hook guards (`.env.test`) and its contents never reach the transcript:
<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/skills/tickets/scripts/worktree-copy.mjs" --main <MAIN> --to <S>
```
<!-- cc:end -->

A non-zero exit stops the merge with its message. Then:

```sh
git -C <S> rebase <BASE>
```

A leftover is removed with `git -C <MAIN> worktree remove --force <its path>`; it is a
detached scratch copy, so nothing is lost.

On a conflict (`rebase` exits non-zero and names conflicting files):

```sh
git -C <S> diff --name-only --diff-filter=U > <TMP>/conflict-<ID>-files.txt
git -C <S> diff > <TMP>/conflict-<ID>.diff
git -C <S> rebase --abort
git -C <MAIN> worktree remove --force <S>
```

## Step 8: checks, and a broken base

```sh
cd <S> && <each check command>
```

When a check fails, check the base in its own scratch worktree:

```sh
git -C <MAIN> worktree add --detach <TMP>/stax-base-<ID> <BASE>
cd <TMP>/stax-base-<ID> && <the failing check command>
git -C <MAIN> worktree remove --force <TMP>/stax-base-<ID>
```

## Step 9: land it

```sh
git -C <S> rev-parse HEAD                            # note it as R
git -C <MAIN> push origin <R>:refs/heads/<INT>       # never --force
git -C <MAIN> merge --ff-only <R>
```

Push first, then move `MAIN`: if the push is refused, nothing local has changed and step
6 starts clean. After a refusal, tell the two causes apart:

```sh
git -C <MAIN> fetch origin
git -C <MAIN> rev-parse refs/remotes/origin/<INT>    # differs from BASE: INT moved, redo step 6
                                                     # equals BASE: direct pushes refused, stop
```

## Step 10: run-log line

```sh
git -C <MAIN> rev-parse --short <R>       # <R short>
git -C <MAIN> rev-parse --short <BASE>    # <BASE short>
```

Then, as a separate command:

```sh
printf '%s merged %s %s on %s (base %s)\n' "$(date -u +%Y-%m-%dT%H:%MZ)" <ID> <R short> <INT> <BASE short> >> <RUN>/run-log.md
```

Every other run-log line in the skill uses the same `printf ... >> <RUN>/run-log.md`
shape: timestamp, event, ticket, detail, one line. The `date` substitution is fine there
because that command has no git in it; in the same call as a git command it would be
blocked, since the hooks check the whole call.

## Step 12: commit the bookkeeping

```sh
git -C <MAIN> add -- work/tickets/<ID>.md <new ticket files> <docs written>
git -C <MAIN> commit -m "Merge <ID>"
git -C <MAIN> push origin <INT>
```

## Step 13: clean up

```sh
git -C <MAIN> worktree remove --force <S>
git -C <MAIN> cherry <INT> <C>                  # nothing, or only "-" lines; else stop
git -C <MAIN> push origin --delete <BR>
git -C <MAIN> worktree list --porcelain         # find the ticket's worktrees (below)
git -C <MAIN> worktree remove --force <path>    # once per worktree of the ticket
git -C <MAIN> branch -D <BR>
git -C <MAIN> worktree prune
```

The ticket's worktrees are the entries with `branch refs/heads/<BR>`, and the detached
entries whose `HEAD` is `C` or the name of a folder in `<RUN>/evidence/<ID>/` (every
verified commit of the ticket, earlier rounds included; `ls <RUN>/evidence/<ID>`).
Never `MAIN` itself. An entry marked `locked`
belongs to an agent that may still run: remove it only after that agent has finished,
with `git -C <MAIN> worktree unlock <path>` first; otherwise leave it and report it.
`branch -D` is needed because the rebased commits have new SHAs; the `git cherry` check
above is what makes it safe. Deleting `BR` on the remote and `branch -D` ask for the
owner's OK (the always-stop hook: they remove a branch that is not the session's own);
never rewrite either command to avoid that prompt.
