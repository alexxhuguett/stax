# Commands

The exact commands for the steps of the skill, numbered by step. Values in
`<angle brackets>` come from earlier output: read the output, then **type the value**
into the next command. Never wrap git in `$( )`, backticks or a pipe, and never set a
shell variable for git to read: the safety hooks block those shapes, and the owner could
not see the value at the approval stop. Every git command names its checkout with
`git -C`, so a wrong current folder can't make it act on another worktree.

A command that exits non-zero stops the run unless its step says what to do instead.

## Setup (step 2)

```sh
git rev-parse --path-format=absolute --git-common-dir    # <MAIN>/.git: MAIN is its parent
git -C <MAIN> remote                                     # "origin", or nothing
```

Nothing printed by `remote` means **no remote** (a local-merge project): skip every
`fetch`, `ls-remote` and `push origin` below and use `refs/heads/<X>` wherever
`refs/remotes/origin/<X>` is written.

## Step 3: pin the commit

```sh
git -C <MAIN> fetch origin --prune
git -C <MAIN> rev-parse refs/remotes/origin/<INT>        # C: 40 hex characters
git -C <MAIN> rev-parse refs/remotes/origin/<PROD>       # P
git -C <MAIN> merge-base --is-ancestor <P> <C>           # exit 0: fast-forward possible
```

`rev-parse` for `PROD` failing means production does not exist yet: stop and ask the
owner, since creating it is a decision Ship does not take. `merge-base` exit 1: `PROD`
has commits `INT` lacks (skill, step 3).

## Step 4: what ships

```sh
git -C <MAIN> describe --tags --abbrev=0 <C>             # LAST; "No names found": first release
git -C <MAIN> log -1 --format=%cI <LAST>                 # the tag's date, for --since
git -C <MAIN> log --oneline --no-decorate <LAST>..<C>    # first release: log --oneline <C>
```

## Step 5: gates

Make the scratch folder first, alone (no git in it), and type the path it prints:

```sh
mktemp -d                                                # SCR
```

Tickets (plain files; with another tracker, `--from -` and the JSON on stdin):

```sh
SHIP gates --tickets <MAIN>/<tickets folder> --since <tag date>
```

Drop `--since` on a first release (it only limits the "merged since the last tag" list,
never the gate).

CHANGELOG at `C` (a missing file makes `git show` fail: the gate fails, "no CHANGELOG
at C"):

```sh
git -C <MAIN> show <C>:CHANGELOG.md > <SCR>/CHANGELOG.md
git -C <MAIN> tag --list > <SCR>/tags.txt
```

Then, as its own command (`SHIP` holds a variable, which the command hooks block in a
call that has git in it):

```sh
SHIP changelog --file <SCR>/CHANGELOG.md --tags <SCR>/tags.txt
```

Only when gate 4 runs the local check: the check on `C`, in a scratch worktree (copy
each `worktree.copy` file in first, or the check runs without the settings it needs):

```sh
git -C <MAIN> worktree add --detach <SCR>/stax-ship <C>
```

The copy is the helper's, as its own command: it reads `worktree.copy` from the settings
and prints paths only, so no command names a file the never-read hook guards
(`.env.test`) and its contents never reach the transcript. A non-zero exit fails the gate.
<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/skills/tickets/scripts/worktree-copy.mjs" --main <MAIN> --to <SCR>/stax-ship
```
<!-- cc:end -->

```sh
cd <SCR>/stax-ship && <CHECK>
git -C <MAIN> worktree remove --force <SCR>/stax-ship
```

Run `CHECK` on its own and read its exit code; never pipe it into `tail` or `grep`,
which hides a failure. `--force` on the remove is safe: the worktree is a detached
scratch copy with nothing of value in it.

CI on `INT`: the `CI status` verb of the `tickets` skill for commit `C` (GitHub adapter:
`--commit <C>`). Between polls, wait about a minute.

## Step 7: merge into production

```sh
git -C <MAIN> fetch origin
git -C <MAIN> rev-parse refs/remotes/origin/<PROD>       # must still be P
git -C <MAIN> push origin <C>:refs/heads/<PROD>          # never -f, never +
git -C <MAIN> ls-remote origin refs/heads/<PROD>         # first field must be C
```

Run them one at a time and read each output before sending the next. Never send the
push in the same batch as the re-read (or with any other command that might be
refused): if the re-read does not run, the push goes out without the check that `PROD`
is still `P`.

The push is a plain update, which the remote accepts only as a fast-forward. The
always-stop hook asks before it; that prompt is a second check after the owner's yes in
the chat. A refused push changes nothing: report the remote's message and stop.

**No remote:** `push . <C>:refs/heads/<PROD>` is refused when `PROD` is checked out, so:

```sh
git -C <MAIN> symbolic-ref --short HEAD                  # which branch MAIN has out
git -C <MAIN> push . <C>:refs/heads/<PROD>               # PROD not checked out in MAIN
git -C <MAIN> merge --ff-only <C>                        # PROD checked out in MAIN, clean
git -C <MAIN> rev-parse refs/heads/<PROD>                # must be C
```

Use the `push .` line or the `merge --ff-only` line, never both. Both refuse anything
but a fast-forward. The always-stop hook asks before either one moves `PROD`, as it does
for the push above.

## Step 8: CI on production

`CI status` for commit `C` (it is the head of `PROD` now). Report each change of state.

## Step 9: tag

```sh
git -C <MAIN> tag -a <TAG> -m "Release <V>" <C>
git -C <MAIN> rev-list -n 1 refs/tags/<TAG>              # must be C
git -C <MAIN> rev-parse refs/tags/<TAG>                  # the tag object, X
git -C <MAIN> push origin refs/tags/<TAG>
git -C <MAIN> ls-remote origin refs/tags/<TAG>           # first field must be X
```

The always-stop hook asks before `tag -a` and before the tag push: the owner's yes at
stop 2 comes first, and the hook's prompt is the second check.

`ls-remote` with a full ref name prints only the tag object, never the peeled commit,
so the commit is checked locally with `rev-list` and the remote by the tag object.

`tag -a` failing with "already exists": stop and report; an existing tag is never moved
or deleted, because others may have fetched it. No remote: the local tag is the release.

## Step 10: deploy

```sh
cd <MAIN> && <the deploy command, exactly as shown at stop 3>
```

The always-stop hook asks before every command in `deploy.commands`. Read the exit code
and the last lines of the output; report both.
