# Safety hooks: always-stop and repo limits

Two PreToolUse safety hooks that enforce decisions W8, W12 and P4 mechanically instead of
by instruction, so that an agent can't talk its way past them.

| Hook | File | Decision | Settings read |
|---|---|---|---|
| always-stop | `always-stop.mjs` | **ask** before always-stop actions | project settings: `branches.integration`, `branches.production`, `deploy.commands` |
| repo limits | `repo-limits.mjs` | **block** git, gh and MCP actions on repos outside the domain | `domain.yml`: `allowed.orgs`, `allowed.repos` |

- **Event:** `PreToolUse`. **Matcher:** `Bash|mcp__.*` (Bash and every MCP tool). Each hook
  allows any other tool without reading anything.
- **Command:** `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-commands/<hook>.mjs"`; the payload
  arrives as JSON on stdin.
- **Output** (Claude Code hooks reference): *allow* = exit 0 with no output, so the normal
  permission flow still applies (the hook never auto-approves); *ask* = exit 0 with
  `hookSpecificOutput.permissionDecision: "ask"` and a reason shown in the prompt;
  *block* = exit 2 with the reason on stderr. Constants live in `lib/protocol.mjs`.
- **Fail closed:** a crash, a payload that isn't valid JSON, or a missing or malformed
  settings file blocks with a reason that names the file and the fix. Both hooks export
  `handle(payload, deps)`, and every outside read goes through `deps`: `readFile`, `git`,
  `env`, `homedir`.
- **Speed:** a few `git` calls with no network (`symbolic-ref`, `config --get`,
  `remote get-url`), well under a second; asserted in `tests/safety-commands/runtime.test.mjs`.

## Where settings come from

`docs/contracts/config.md` defines them. Project: the main checkout is the parent of
`git rev-parse --git-common-dir`, so a ticket worktree resolves to the same project. Its
settings are `<main checkout>/.stax/config.yml`, or else
`<config dir>/stax/projects/<name>.yml`. Domain: `<config dir>/stax/domain.yml`. The config
dir is `$CLAUDE_CONFIG_DIR`, or else `~/.claude`.

- always-stop reads project settings on every Bash call. Outside a git repo there is no
  project, so the defaults apply (`dev`, `main`, no deploy commands). **Inside a repo,
  missing project settings block**, because the hook can't know the project's deploy
  commands. A project file that sets a domain-only key (`allowed`, `never_read`, ...)
  also blocks.
- repo-limits reads `domain.yml` only when a command touches a hosted repo, so a
  missing file blocks only those commands.

## Shell grammar (`lib/shell.mjs`)

The reader accepts a strict subset of POSIX shell. **If any part of a command is outside
it, the whole command is unparsable and always-stop asks.** repo-limits does not rely
on this reader alone: it also scans the raw text for repo references (see "Repo limits
grammar"), so an outside repo in an unparsable command is still blocked.

- **Separators:** `&&`, `||`, `;`, `|`, `|&`, `&` and newline split the command into simple
  commands. Each one is checked, so **if any part asks, the whole command asks; if any
  part blocks, it blocks.**
- **Words:** single quotes, double quotes (with `\"`, `\\`, `\$` and `` \` `` escapes),
  backslash escapes, line continuations, and `#` comments.
- **Unknown values:** `$VAR`, `${...}`, `$'...'`, brace expansion and command
  substitutions make a word *unknown*. Unquoted `*` or `?` make it a *glob*. A rule that
  needs the value of an unknown or glob word asks. So does an unknown word wherever an
  option could hide.
- **Command substitutions** `$( )` and backticks are read as commands and checked like
  the rest. The one exception is ``$(cat <<'EOF' ... EOF)`` with a quoted delimiter, which
  is a literal string (the usual way to pass a commit message).
- **Redirections** (`>`, `>>`, `<`, `2>&1`, `&>`, ...) are removed from the words.
  Here-documents and here-strings become the command's stdin. An unquoted here-document
  that contains `$(` or a backtick is unparsable. A here-string with an unknown value
  makes the stdin unknown.
- **Keywords:** `if`, `then`, `else`, `elif`, `while`, `until`, `do`, `!` and `time`
  before a command are dropped, a lone `fi` or `done` is skipped, and `for NAME in ...`
  only sets a variable.
- **Unparsable:** unbalanced quotes; subshells `( )`; groups `{ }`; function
  definitions; `case`, `select`, `[[ ]]`; process substitution `<( )`; arithmetic
  `$(( ))`; an unterminated here-document; a redirection with no target.
- **Wrappers** are stripped before checking: `sudo`, `env` (its `NAME=value` items count as
  assignments), `nohup`, `time`, `command`, `exec`, `nice`, `timeout`, `stdbuf` and
  `xargs`. Words given to `xargs` are unknown, so `xargs git ...` asks. Exceptions:
  `env -C` and `env -S` ask, and `eval` always asks.
- **Shells** (`sh`, `bash`, `zsh`, `dash`, `ksh`) are treated like `eval`. They check
  what they will run when that is a literal, and ask when it is not:
  - `-c '<text>'`: the text is read and checked as a command.
  - A script file (`bash ./x.sh`, `sh -x x.sh`): only its path is checked (deploy
    commands); its contents are not read.
  - No script, `-s`, or `-`: the shell runs its stdin. A here-document or here-string
    with a literal body is read and checked as a command. `echo LITERAL | bash` (plain
    `echo`, no `-e`) is read the same way. Anything else asks: a pipe from any other
    command (`cat x | sh`, `curl ... | sh`, `printf ... | bash`), `< file`, or a
    here-string with an unknown value.
- **Folder:** `cd DIR` (and `pushd`) followed by `&&`, `;`, `||` or a newline changes the
  folder for the commands after it. `cd -`, `popd`, or `cd` to an unknown value makes the
  folder unknown, so a later git or gh command asks.
- **Environment:** `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_NAMESPACE`,
  `GIT_INDEX_FILE` and `GIT_CONFIG*`, whether set before a git or gh command or exported,
  ask. `GH_REPO` names the repo for gh.

## Branch terms

- **production** = `branches.production` (default `main`); **integration** =
  `branches.integration` (default `dev`).
- **own** = the branch checked out in the session's folder (the payload `cwd`), and only
  when it starts with `t/`. A `t/` branch checked out anywhere else is **another agent's
  branch**. A session on `dev` or `main` has no own branch.
- `refs/heads/X` means `X`. `HEAD` and `@` mean the branch checked out in the folder the
  git command runs in (after `-C`). A detached HEAD has no branch.

## git grammar (always-stop)

**Options apply in order, as git applies them.** A later `--no-X` cancels an earlier `X`,
and for `pull`, the last of `--ff`, `--no-ff` and `--ff-only` wins. A `--no-X` option is
accepted only when `X` is an option this grammar models; any other `--no-*` asks, as does
any unknown option. `-n`/`--dry-run` is never trusted: a push is checked as if it ran.

Global options: `-C DIR` changes the folder. With `-c KEY=VALUE` or
`--config-env=KEY=ENV`, a key under `push.`, `remote.`, `branch.`, `url.`, `pull.`,
`alias.`, `include` or `core.sshCommand` asks, because the hook reads those settings from
the repo. `--git-dir`, `--work-tree`, `--namespace` and `--bare` ask. An unknown global
option asks.

| Command | Asks when |
|---|---|
| `git push` | `--all`, `--branches`, `--mirror`, `--tags`, `--follow-tags`, `--prune`; any refspec with `*`; a destination under `refs/` that is not `refs/heads/` (tags, notes); destination = **production** (always, even fast-forward); destination = **integration** and forced (`-f`, `--force`, `--force-with-lease[=...]`, `--force-if-includes`, or a `+` refspec); destination = any branch that is not own (forced or not); deleting (`-d`, `--delete`, or `:dst`) anything that is not own. Each of these flags counts only if no later `--no-` form cancels it (`--no-force`, `--no-force-with-lease`, `--no-delete`, `--no-tags`, ...). `-n`/`--dry-run` does not exempt a push. |
| `git push` destinations | `src:dst` → `dst`; `src` alone → `src` (`HEAD` → the current branch); no refspec → the current branch (or its upstream with `push.default=upstream`); `push.default=matching` asks; a detached HEAD asks. |
| `git branch` | `-d`/`--delete` of a branch that is not own; `-D` or `-d -f` of any branch (it may not be merged); `-m`, `-M`, `-c`, `-C` (rename or copy); `-f NAME` when NAME is not own. With `-r`, `origin/X` means `X`. Listing and creating new branches never ask. |
| `git tag` | Anything except listing (no arguments, `-l`, `--list`, `-n`, `--contains`, ...) and `-v`. Creating, moving, or deleting a tag asks. |
| `git reset` | A commit argument other than `HEAD` or `@` while a branch that is not own is checked out (it moves that branch). `git reset`, `git reset -- paths`, `git reset --hard` and `-p` never ask. |
| `git rebase` | The rewritten branch (the `<branch>` argument, else the current one) is a branch that is not own; `--exec`; `--update-refs`. `--continue`, `--abort`, `--skip`, `--quit` never ask. A detached HEAD never asks. |
| `git commit --amend` | The current branch is a branch that is not own (unless a later `--no-amend` cancels it). |
| `git merge` | The current branch is production. `--abort` and `--continue` never ask. |
| `git pull` | Rebasing (`-r`, `--rebase`, `pull.rebase`, `branch.X.rebase`) on a branch that is not own; merging into production unless the last of `--ff`/`--no-ff`/`--ff-only` is `--ff-only` (or none is given and `pull.ff=only`). `--no-ff-only` drops back to `pull.ff`. |
| `git checkout -B` / `git switch -C` | The branch named is not own (it resets that branch). |
| `git update-ref`, `filter-branch`, `filter-repo`, `replace` | Always. |
| `git reflog expire/delete`, `git symbolic-ref A B`, `git symbolic-ref -d` | Always. |
| other subcommands | Known local and read-only commands (`status`, `log`, `diff`, `add`, `commit`, `fetch`, `clone`, `stash`, `worktree`, `cherry-pick`, `revert`, ...; the list is `GIT_ALLOWED` in `lib/analyze.mjs`) never ask. **Any other subcommand asks**, since it may be an alias. |

## gh grammar (always-stop)

`-R`/`--repo` may appear anywhere and is removed first. Then the first word is the group
and the next non-option word is the subcommand.

| Group | Never asks | Asks |
|---|---|---|
| `pr` | `view`, `list`, `diff`, `checks`, `status`, `checkout` | everything else: `create`, `merge`, `comment`, `review`, `edit`, `close`, `reopen`, `ready`, ... |
| `issue` | `view`, `list`, `status` | everything else |
| `release` | `view`, `list`, `download`, `verify` | everything else (`create`, `delete`, `edit`, `upload`) |
| `run` / `workflow` | `view`, `list`, `watch`, `download` / `view`, `list` | `rerun`, `cancel`, `delete` / `run`, `enable`, `disable` |
| `repo` | `view`, `list`, `clone` | everything else (`create`, `delete`, `edit`, `fork`, `rename`, `archive`, `sync`, ...) |
| `secret`, `variable`, `label`, `cache`, `gist`, `auth`, `config`, ... | their `list`, `view`, `get` and `status` forms | everything else |
| `search`, `status`, `browse`, `help`, `version` | always | never |
| `api` | `GET` or `HEAD` (the default when no `-f`, `-F`, `--field`, `--raw-field` or `--input` is given); `graphql` with a known `query=` that has no `mutation` | any other method, fields without `-X GET`, any graphql mutation or unknown query |
| any other group (extensions, aliases) | never | always |

## Other always-stop actions

- **Deploy commands:** each `deploy.commands` entry is a prefix of words. A simple command
  (after wrappers) whose first words equal the prefix asks. An unknown word inside the
  compared part asks.
  - **A prefix with no `/` in its first word:** the first word is compared by basename
    (`npm` matches `/usr/bin/npm`).
  - **A prefix with a `/` in its first word** is a script path, relative to the checkout
    (or absolute). It matches the same file however it is reached: `./scripts/ship.sh`,
    `bash scripts/ship.sh`, `sh -x ./scripts/ship.sh`, `source`/`.`, an absolute path,
    `cd scripts && ./ship.sh`, or `./scripts/../scripts/ship.sh`. The path is resolved
    against the current folder (after `cd`) and compared relative to the checkout that
    contains it (the session's checkout or the project's main checkout).
  - Commands hidden inside scripts can't be seen; list the script itself as a deploy
    command.
- **Destructive data:**
  - SQL clients (`psql`, `mysql`, `mariadb`, `sqlite3`, `sqlcmd`, `clickhouse-client`,
    `cockroach`, `duckdb`, `bq`, `snowsql`) whose arguments or stdin contain
    `DROP TABLE|DATABASE|SCHEMA|VIEW|INDEX|USER|ROLE`, `TRUNCATE`, `DELETE FROM`, or
    `ALTER TABLE ... DROP`, or that read SQL from a file or a pipe.
  - `mongosh`/`mongo` drop or delete calls; `redis-cli FLUSHALL`/`FLUSHDB`.
  - `dropdb`, `dropuser`, `shred`, `mkfs*`, `dd of=/dev/...`.
  - `terraform`/`tofu destroy`, `pulumi destroy`, `kubectl delete`/`drain`,
    `helm uninstall`, `aws ... rm|rb|delete-*|terminate-*`, `gcloud`/`az`/`doctl ... delete`,
    `gsutil rm`, `docker ... prune` and `docker volume rm`.
  - `rails`/`rake db:drop|reset|purge`, `prisma migrate reset`, `--force-reset`,
    `supabase db reset`.
  - `rm -r` of a target that is absolute, starts with `~`, contains `..`, or is `.` or `*`.
- **Messages to people:** `mail`, `mailx`, `sendmail`, `mutt`, `msmtp`, `swaks`; `curl`
  with `-d`, `--data*`, `-F`, `--form*`, `-T`, `--json`, or a method other than
  GET/HEAD/OPTIONS; `wget --post-*`, `--method` and `--body-*`; and the gh forms above.
- **MCP tools:** the tool name (the part after `mcp__<server>__`) is split into words. Any
  of `send`, `post`, `reply`, `forward`, `publish`, `share`, `invite`, `notify`,
  `broadcast`, `announce`, `comment`, `respond`, `deploy`, `release`, `delete`, `destroy`,
  `drop`, `purge`, `trash`, `merge`, `migrate`, `migration` or `rollback` asks. So does any
  input string that contains destructive SQL.

## Repo limits grammar

A *target* is an owner/repo (or just an owner) on a code host. A target outside
`allowed.orgs` (by owner) and `allowed.repos` (by `owner/repo`) blocks; both checks ignore
case. The host is not checked. Local paths and `file://` URLs are not targets.

Targets come from two places, and both are always used:

1. **The command grammar** (below), for commands the shell reader can parse.
2. **A scan of the raw command text** (`scanRawTargets` in `lib/analyze.mjs`), parsed or
   not, so that no shell form hides a repo:
   - `ssh://`, `git://` and `git+ssh://` URLs, and `user@host:owner/repo` addresses;
   - `http(s)` URLs on a code host (`github`, `gitlab`, `bitbucket`, `git.*`) or ending
     in `.git` (`api.*` hosts by `repos/OWNER/REPO`, `orgs|users/OWNER`);
   - in any part of the command that runs `gh`: `-R`/`--repo` values,
     `gh repo <sub> OWNER/REPO`, `gh repo list OWNER`, `repos/OWNER/REPO` and
     `orgs|users/OWNER`;
   - `GH_REPO=...` anywhere.

**A repo argument only known at run time blocks**, with a reason that asks for a literal
repository. This covers a `$VAR`, `${...}`, `$(...)` or backtick in a remote position
(`git push|fetch|pull|ls-remote|clone` remote, `git remote add|set-url` URL),
`gh -R`/`--repo`/`GH_REPO`, `gh repo <sub>`, or a URL's owner. In a command the reader
can't parse, a `$` or backtick anywhere in a `git push|fetch|pull|clone|ls-remote|remote|submodule`
part also blocks.

- **git:** any argument that is a URL (`scheme://...` or `user@host:path`), after
  `insteadOf` rewrites (`git ls-remote --get-url`). Also the remote of `push` (its push
  URLs), `fetch`, `pull` and `ls-remote`; with no remote given, the branch's
  `pushRemote`/`remote.pushDefault`/`remote`, or else `origin`. `fetch --all`,
  `pull --all` and `remote update` check every remote. Also the source of `clone` and the
  URL of `remote add`/`set-url`. A remote name that does not exist blocks.
- **gh:** `-R`, `--repo` or `GH_REPO` (`OWNER/REPO`, `HOST/OWNER/REPO` or a URL); URL
  arguments; the positional of `gh repo clone|view|fork|...` (a name without an owner
  blocks) and the owner of `gh repo list OWNER`; for `gh api`, `repos/OWNER/REPO/...`,
  `orgs/OWNER`, `users/OWNER` and graphql `owner` values. With no `-R`, repo-scoped
  groups (`pr`, `issue`, `run`, `workflow`, `release`, `secret`, `variable`, `label`,
  `cache`, `browse`, `ruleset`) and `repos/{owner}/{repo}` check the remote marked
  `gh-resolved`, or else every remote.
- **MCP:** an input with `owner` and `repo`, or a `repo`, `repository`, `full_name`,
  `repo_full_name` or `repository_full_name` field shaped `OWNER/REPO`, or only `owner`.
  Free text in MCP inputs is not scanned, so a link in a ticket body doesn't count.

## Known limits

The raw-text scan is broad on purpose. A code-host URL that names an outside repo
anywhere in a Bash command blocks, even inside a commit message or an `echo`. Use the
`OWNER/REPO#N` form in such text.

These are guardrails, not a sandbox. They don't see what scripts, Makefiles, package
scripts or aliases run inside; a deploy hidden in a script is caught only if the script is
listed in `deploy.commands`. The MCP word list is a heuristic. graphql reads can name
repos in ways other than `owner:`. Anyone who can edit `.stax/config.yml` in the main
checkout can change the deploy list.
