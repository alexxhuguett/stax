# Git commands

The local git steps of the skill, by section. Run them from any checkout of the repo;
every command names its checkout with `git -C`, so a wrong current folder can't make one
act on a worker's worktree. A command that exits non-zero stops the merge unless the
section says what to do instead.

**Type every value literally.** `<MAIN>`, `<H>`, `<BR>` and the other names in angle
brackets stand for values from earlier steps: replace each one with the value itself (a
path, a SHA, a branch name), never with a shell variable or `$(...)`. The command hooks
block a git command that has a variable or a command substitution in it. When a step says
"note X", copy the printed value and type it where `<X>` appears later.

## Setup

<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs"
```
<!-- cc:end -->

It prints the main checkout's absolute path (also from a worktree): note it as `MAIN`.

```sh
git -C <MAIN> remote          # prints nothing: no remote, a local merge with no pushes
```

## Overlap (rules 2 and 3)

```sh
git -C <MAIN> fetch origin --prune
git -C <MAIN> merge-base --is-ancestor refs/remotes/origin/<INT> refs/remotes/origin/<BR>
```

Exit 0: the branch contains `INT`; nothing more to check. Exit 1: compare what each side
changed since they parted:

```sh
git -C <MAIN> merge-base refs/remotes/origin/<INT> refs/remotes/origin/<BR>   # note it as BASE
git -C <MAIN> diff --name-only <BASE> refs/remotes/origin/<BR>                # the branch's files
git -C <MAIN> diff --name-only <BASE> refs/remotes/origin/<INT>               # what is new on INT
```

A file on both lists, or a path under `runtime.risky_paths` on either, means the branch
must catch up (merge `origin/<INT>` in, never rebase) and pass CI before it merges. The
branch's list is also checklist item 2's list of changed paths.

## Local merge (no code host)

`MAIN` must have `INT` checked out and no uncommitted changes outside the tickets folder;
otherwise stop, because the merge could stop halfway:

```sh
git -C <MAIN> symbolic-ref --short HEAD                     # must print <INT>, else stop
git -C <MAIN> status --porcelain -- . ":(exclude)work/tickets"  # must print nothing
git -C <MAIN> merge --ff-only refs/remotes/origin/<INT>     # fails if diverged: stop
git -C <MAIN> merge --no-ff --no-edit <BR>                  # a conflict: abort and stop
git -C <MAIN> push origin <INT>                             # skip with no remote; never --force
```

Use the project's `tracker.tickets_folder` in place of `work/tickets`. On a conflict, run
`git -C <MAIN> merge --abort` and send the PR back for a catch-up: the coordinator never
resolves a conflict.

## Clean up (local merge only)

On a code host the merge deletes the branch, and the runtime's cleanup removes the
worktree. With no code host:

```sh
git -C <MAIN> branch --merged <INT>             # BR must be listed, else stop
git -C <MAIN> push origin --delete <BR>         # skip with no remote
git -C <MAIN> branch -D <BR>
```

Deleting `BR` on the remote and `branch -D` ask for the owner's OK (the always-stop hook:
they remove a branch that is not the session's own); never rewrite either command to avoid
that prompt. The `branch --merged` check is what makes `-D` safe.

## Run-log line

```sh
printf '%s merged %s #%s on %s\n' "$(date -u +%Y-%m-%dT%H:%MZ)" <ID> <N> <INT> >> <RUN>/run-log.md
```

Every other run-log line uses the same `printf ... >> <RUN>/run-log.md` shape. The `date`
substitution is fine there because that command has no git in it; in the same call as a
git command it would be blocked, since the hooks check the whole call.
