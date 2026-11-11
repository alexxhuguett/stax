# Commands

The shell commands for steps 1 to 4 and 12 of the skill, in order. Run them from the root
of the checkout under test. Shell variables do not carry over between commands, so each
block sets what it needs again from the values you noted. Values in `<angle brackets>`
come from earlier steps.

<!-- cc:begin -->
`PRE` stands for `node "${CLAUDE_SKILL_DIR}/scripts/preflight.mjs"` and `EVIDENCE` for
`node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs"`; type the commands, not the words.
<!-- cc:end -->

## Step 1: guard

```sh
PRE inputs <ID> <COMMIT>      # exit 2 + one usage line: stop, do nothing else
```

```sh
git rev-parse --verify --quiet "<COMMIT>^{commit}"   # prints COMMIT, else unknown here
git rev-parse HEAD            # must print COMMIT
git symbolic-ref -q HEAD      # must print nothing and exit 1: HEAD is detached
git status --porcelain        # must print nothing: no local changes
```

- The inputs are the two values your launch brief names, passed as two arguments
  exactly as given. Never fix them up (no trimming, no lowercasing, no `git rev-parse`
  of a short SHA), otherwise a malformed launch is verified as something else.
- The commit is unknown: run `git fetch origin` once and check again; still unknown is
  a stop.
- `HEAD` is not `COMMIT`, or not detached: run `git checkout --detach <COMMIT>` once in
  your own checkout. If that is refused or the tree has local changes, stop and ask the
  launcher for a checkout detached at `COMMIT`, such as
  `git worktree add --detach <folder> <COMMIT>`, so that every check runs on the commit
  that would merge.
<!-- cc:begin -->
- The verifier-cant-edit hook blocks every changing git command, `git checkout`
  included, and lets you write only the evidence folder named after `HEAD`, so evidence
  from any other checkout is refused anyway.
<!-- cc:end -->
- Ticket state comes from the `get <ID>` verb, never from reading a ticket file, so that
  a tracker other than plain files works the same.

## Step 2: context and stamp

```sh
PRE context                          # JSON: run_folder, verify_skill_abs, verify_installed, integration
PRE stamp <verify_skill_abs>         # only when verify_installed is true
```

`context` reads the project settings the same way make-verifier does, so that the run
folder and verify skill match what every other stax step uses. A settings file that does
not parse stops it with the file and line: stop and report that line.
<!-- cc:begin -->
The settings are `.stax/config.yml`, else `<claude config dir>/stax/projects/<project>.yml`
(`$CLAUDE_CONFIG_DIR`, else `~/.claude`); the agent hooks read the same files.
<!-- cc:end -->

## Step 3: round, base and evidence folder

```sh
git fetch origin
git merge-base <COMMIT> origin/<integration>      # note it as BASE
git rev-parse --verify --quiet "<PREV>^{commit}"   # PREV: the earlier round's commit, if any
```

```sh
EVIDENCE create --run-folder "<run_folder>" --ticket <ID> --commit <COMMIT>
```

- Type `BASE` and the other values literally in later commands, never as a command
  substitution or a variable: the command hooks block git with either in it. For the
  same reason, run a git block and a `PRE` or `EVIDENCE` block as separate calls, since
  the plugin path in those is a variable.
- `ROUND` is 1 when the ticket's milestone log (from `get`) has no `verdict` line, else
  2. `PREV` is the full SHA in the bundle pointer of the latest `verdict` line
  (`bundle evidence/<ID>/<sha>/`). A third round that the coordinator granted is still
  written as round 2 (the format allows only 1 or 2), and the Header says "extra round".
- `create` prints the bundle folder: that is `BUNDLE`. It refuses a folder that already
  exists. Add `--replace` only when the launch brief says this is a re-run on the same
  commit, otherwise an earlier verdict is erased.

## Step 12: finish

```sh
EVIDENCE finish "<BUNDLE>"                  # scrubs every text file, validates, prints the summary
EVIDENCE validate "<BUNDLE>/verdict.md"     # the same validation alone; prints the summary
```

`finish` exits 1 and prints `path:line: error: message` for each problem: fix
`verdict.md` and run it again. A redaction report on stderr means a secret reached a log:
check the redacted line still proves what it should.

## Processes

```sh
ps -o pid=,command= -p <pid>       # is this one of yours, and still running?
kill <pid>                          # only for a pid you started
```

Keep the list of pids and background tasks you started in `BUNDLE/logs/processes.txt`
as you go (one line: pid, command, started at), so that cleanup knows exactly what is
yours. Never `pkill`, `killall`, `kill` by port or by name, since another worker's app or
the owner's own processes may match.
