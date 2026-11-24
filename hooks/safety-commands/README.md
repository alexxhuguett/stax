# Safety hooks: always-stop and repo limits

Two PreToolUse safety hooks that enforce decisions W8, W12 and P4 mechanically instead of
by instruction, so that an agent can't talk its way past them.

| Hook | File | Decision | Settings read |
|---|---|---|---|
| always-stop | `always-stop.mjs` | **ask** before always-stop actions | project settings: `branches.integration`, `branches.production`, `deploy.commands`, `project`, `run_folder`; the runtime's job record named by `$STAX_JOB` (see "Branch terms") |
| repo limits | `repo-limits.mjs` | **block** git, gh and MCP actions unless their target is proven to be on the domain's allowed list | `domain.yml`: `allowed.orgs`, `allowed.repos`; the repo's git config files (remotes) |

- **Event:** `PreToolUse`. **Matcher:** `Bash|PowerShell|mcp__.*` (Bash, PowerShell and every
  MCP tool). A PowerShell call is always blocked ("stax safety hooks don't parse PowerShell;
  use Bash for this command"): the hooks read only Bash's grammar. Each hook
  allows any other tool without reading anything.
- **Command:** `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-commands/<hook>.mjs"`; the payload
  arrives as JSON on stdin. Registered in `hooks/hooks.json` (T40) with
  `"onFailure": "block"` (Claude Code v2.1.295 or later), so a hook that can't start,
  crashes before its own code runs, exits with a code other than 0 or 2, or times out
  still blocks the call.
- **Symlinked plugin root:** each hook decides "am I the script being run" with
  `isEntry()` in `lib/protocol.mjs`, which compares real paths, so a symlinked
  `CLAUDE_PLUGIN_ROOT` decides exactly as the real path (`tests/hooks-symlink/`).
- **Output** (Claude Code hooks reference): *allow* = exit 0 with no output, so the normal
  permission flow still applies (the hook never auto-approves); *ask* = exit 0 with
  `hookSpecificOutput.permissionDecision: "ask"` and a reason shown in the prompt;
  *block* = exit 2 with the reason on stderr. Constants live in `lib/protocol.mjs`.
- **Fail closed:** a crash, a payload that isn't valid JSON, or a malformed settings file
  blocks with a reason that names the file and the fix. A missing project settings file
  blocks everything but onboarding's commands (see "No project settings"). Both hooks export
  `handle(payload, deps)`, and every outside read goes through `deps`: `readFile`, `git`,
  `env`, `homedir`.
- **Speed:** a few local `git` calls (`rev-parse`, `symbolic-ref`, `config --get`) and file
  reads, no network, well under a second. `tests/safety-commands/runtime.test.mjs` asserts
  it in ways machine load can't break: each hook process uses under 1 s of CPU, `handle()`
  uses under 250 ms of CPU and at most 10 git calls, and nothing hangs (15 s). The strict
  wall-clock bound (1 s per process) applies with `STAX_PERF=1`.

## Threat model

The hooks catch **our own agents' mistakes**, not a deliberately malicious agent. They
stop an agent from pushing to `main`, rewriting `dev`, deploying, or touching a repository
outside the domain by accident or through a careless command. They are not a sandbox. The
grammar in this file is the contract: verification checks the hooks against these
accepted shapes, not against new evasion techniques beyond them. The real boundary for
what must never happen is on the server: branch protection or rulesets on `main`, and
credentials scoped to the allowed repositories (decision 2026-11-11; `/ax:onboard` helps
set this up).

## Accepted shapes (commands that contain git or gh)

A Bash command **contains git or gh** when its raw text, with quotes, backslashes and line
continuations removed, has `git` or `gh` as a word in any letter case. `.git`, `github`,
`gh-pages`, `GIT_DIR` and `digit` are not that word. Such a command must have **all** of
these properties, or **both hooks block it**:

1. **Simple commands joined only by `&&` or `;`.** A newline counts as `;`. No `|`, `||`,
   `&`, subshells `( )`, groups `{ }`, `[[ ]]`, keywords (`if`, `for`, `while`, `!`,
   `time`, ...) or anything else the shell reader can't read.
2. **Literal arguments everywhere.** No `$VAR`, `${...}`, `$(...)`, backticks, unquoted
   globs or brace expansion in any command of the chain. The one literal form of a
   substitution is the quoted here-document used for commit messages:
   ``git commit -m "$(cat <<'EOF' ... EOF)"``. Its delimiter is quoted, so its body is
   taken as typed. A variable in a commit message (`-m "$MSG"`) blocks.
3. **No environment changes.** No `NAME=value` before a command or on its own, quoted or
   not. None of these commands: `export`, `unset`, `set`, `alias`, `unalias`, `source`,
   `.`, `eval`, `exec`, `env`, `command`, `builtin`, `declare`, `typeset`, `local`,
   `readonly`, `shopt`, `trap`, `hash`, `enable`, `pushd`, `popd`. `cd <literal path>` is
   fine.
4. **git and gh run by name, never through another command.** The command word is exactly
   `git` or `gh`, not `/usr/bin/git` or `GIT`. No other command in the chain may have git
   or gh among its arguments. That rules out wrappers such as `find -exec`, `xargs`,
   `watch`, `parallel`, `ssh`, `sudo`, `nohup`, `time`, `timeout`, `sh -c`, `python -c`,
   `node -e`, `perl -e` and `awk 'system()'`. It also rules out text that only mentions
   git, such as `echo "use git"` or `command -v git`.
5. **No input fed in, no writes into git's files.** No here-documents, here-strings or
   `<` redirections. Output redirections to literal files (`> log.txt 2>&1`) are fine,
   except into a git directory or git config file: a path with a `.git` segment,
   `.gitconfig`, `.config/git/` or `.gitmodules`. **Such a redirection blocks in any
   command, with or without git in it** (`echo x >> .git/config` blocks on its own).
6. **No git config or remote change before a network call.** A push, fetch, pull, clone,
   ls-remote, submodule, `remote <sub>` or any gh command blocks if anything earlier in
   the chain changes git config or remotes. That covers:
   - `git config` other than reads (`--get`, `--list`, `get`, `list`);
   - `git remote add|set-url|rename|remove|...`;
   - `git branch -u|--set-upstream-to|-m|-c|-t`;
   - `git checkout|switch --track`, and any branch created from a start point
     (`git checkout -b|-B X START`, `git switch -c|-C X START`, `git branch X START`),
     because git may record START's remote as X's upstream;
   - `gh pr checkout`;
   - `git submodule`;
   - any command with an argument inside `.git/` or naming a git config file.

   `git -c` or `--config-env` on the network command itself also blocks. These always
   block: `--git-dir`, `--work-tree`, `--namespace`, `--exec-path`, `--bare` and
   `--super-prefix`.
7. **Every push names its remote and branch** (owner, 2026-11-11). The accepted pattern
   is:

   ```text
   git [-C <path>] push [<options>] <remote> <refspec> [<refspec> ...]
   refspec = [+]<branch> | [+]<src>:<dst> | :<dst>
   ```

   `<remote>` is a remote name or URL, and `<branch>`, `<src>` and `<dst>` are literal
   names or refs. Neither `<src>` nor `<dst>` may be `HEAD` or `@`, or start with
   `HEAD~`, `HEAD^`, `@{` and the like. Each of these blocks: `git push`,
   `git push origin`, `git push origin HEAD`, `git push origin @`,
   `git push -u origin HEAD`, `git push origin HEAD:main`, and
   `git push --tags|--all|--mirror` with no refspec. `--repo` is not accepted. The hooks
   then judge the named destination: own branch allow, `dev` fast-forward allow, `main` ask
   (see "git grammar"). Nothing tracks which branch an earlier command checked out.
8. **No branch switch before a command that acts on the current branch** (T44, a shape
   added by the implementer and approved). After a `git checkout` or `git switch` (other
   than `git checkout -- <paths>` and `-p`), `git bisect` or `gh pr checkout` in the
   chain, these block:
   - `git merge`, `rebase`, `reset`, `pull`, `cherry-pick`, `revert` and `am`;
   - `git commit --amend`;
   - `git fetch` with no remote;
   - any gh command.

   Run them as a separate command, so the hooks see the branch that is really checked
   out. Commands that don't depend on the branch stay fine
   (`git switch --detach origin/dev && git branch -d t/<id>-x`).

The block message says what was wrong and how to rewrite the command. repo-limits adds
the allowed list and its rewrite advice.

Commands that don't contain git or gh are read with the full shell grammar below, so a
must-ask action with no git in it still **asks** behind a prefix or wrapper
(`A="1" npm run deploy`, `sudo ./scripts/release.sh`).

URLs and repository paths are **normalised** before the allow-list check: percent
decoding, `.` and `..` resolved, empty segments dropped, letter case ignored, and a
trailing `.git` removed. A path that climbs above its root blocks.

### Examples

Each line reads `always-stop | repo-limits | command`, in a worktree on the agent's own
branch `t/ACME-12-search`, whose `origin` is in the allowed org `example-org` and whose
second remote `up` is `outside-org/tool`. The deploy command is `npm run deploy`.
`tests/safety-commands/shapes.test.mjs` runs every line (`\n` is a newline).

```examples
allow | allow | git fetch origin && git rebase origin/dev
allow | allow | git push -u origin t/ACME-12-search
allow | allow | git push --force-with-lease origin t/ACME-12-search
allow | allow | git add src/a.mjs docs/b.md && git commit -m "Fix the parser"
allow | allow | git commit -m "$(cat <<'EOF'\nFix the parser\n\nKeep the session.\nEOF\n)"
allow | allow | git push origin dev
allow | allow | git switch --detach origin/dev && git branch -d t/ACME-12-search
allow | allow | git push origin --delete t/ACME-12-search
allow | allow | gh pr view 12 -R example-org/app
allow | allow | cd /work/app/.claude/worktrees/t14 && git push origin t/ACME-12-search
allow | allow | git -C /work/app/.claude/worktrees/t14 fetch origin
allow | allow | gh pr create -R example-org/app --draft --base dev --title "ACME-12: Search" --body "Adds the search box."
allow | allow | gh pr ready -R example-org/app
ask | allow | gh pr create -R example-org/app --fill
ask | allow | gh pr merge 12 -R example-org/app --merge
ask | allow | git push origin main
ask | allow | git push --force origin dev
ask | allow | git tag v1.0.0
ask | allow | gh release create v1.0.0 -R example-org/app
ask | allow | npm run deploy
ask | allow | A="1" npm run deploy
allow | block | git fetch up
allow | block | git push https://github.com/outside-org/tool.git t/ACME-12-search
allow | block | git clone https://github.com/example-org/../outside-org/tool.git
allow | block | gh pr list -R outside-org/tool
block | block | A="1" git push origin main
block | block | GIT_DIR=../other/.git git push
block | block | git log --oneline | head -5
block | block | find . -exec git push origin main \;
block | block | python3 -c 'import os; os.system("git push origin main")'
block | block | git push origin $BRANCH
block | block | git commit -m "$MSG"
block | block | git config remote.pushDefault up && git push
block | block | (git push origin main)
block | block | eval 'git push origin main'
block | block | command -v git
block | block | git push
block | block | git push origin HEAD
block | block | git push -u origin @
block | block | git checkout main && git push origin HEAD
block | block | git checkout dev && git reset --hard HEAD~1
block | block | git checkout -b t/ACME-12-y up/t/ACME-12-y && git push origin t/ACME-12-y
block | block | echo 'pushurl = github.com:outside-org/x' >> .git/config && git push origin t/ACME-12-search
block | block | echo x >> .git/config
ask | block | gh extension install outside-org/gh-x
allow | allow | git pull --rebase origin dev
allow | allow | git push origin t/ACME-12-search:t/ACME-12-search
```

## Where settings come from

`docs/contracts/config.md` defines them. Project: the main checkout is the parent of
`git rev-parse --git-common-dir`, so a ticket worktree resolves to the same project. Its
settings are `<main checkout>/.stax/config.yml`, or else
`<config dir>/stax/projects/<name>.yml`. Domain: `<config dir>/stax/domain.yml`. The config
dir is `$CLAUDE_CONFIG_DIR`, or else `~/.claude`.

- always-stop reads project settings on every Bash call. Outside a git repo there is no
  project, so the defaults apply (`dev`, `main`, no deploy commands). **Inside a repo
  with no project settings file, only onboarding's commands run** (next section),
  because the hook can't know the project's deploy commands. A file that is there but
  malformed, has another `version` or sets a domain-only key (`allowed`, `never_read`,
  ...) blocks everything.
- repo-limits reads `domain.yml` only when a command can reach a remote, so a missing
  file blocks only those commands.

## No project settings (`lib/bootstrap.mjs`)

Decision 2026-11-25. In a git repo with neither settings file, always-stop allows a command
only when every simple command in it (joined by `;`, `&&`, `||`, a pipe, or inside `$(...)`)
is one of these, and blocks the rest with "no project settings ... run /ax:onboard":

- **git, read-only:** `rev-parse`, `ls-files`, `status`, `remote` or `remote -v`, `branch`
  listing (`-a`, `-r`, `-l`, `-v`, `--format=...`, `--sort=...`, a pattern only after
  `--list`), `symbolic-ref` with one ref (`--short`, `-q`). Global option `-C <path>` only.
  The accepted shapes still apply first, so no variables in a git command.
- `ls`, `echo`, `printf` (format first, so no `printf -v`), `mktemp -d`, `mkdir -p <folders>`.
- **Variables** onboarding sets, alone on their command: `MAIN`, `REPO`, `CFG`, `AX`,
  `DOMAIN_CFG`, `REPO_CFG`, `HOME_CFG`, `STAGE`. `AX` may only be set to
  `"${CLAUDE_PLUGIN_ROOT}"`. A `${...}` must be a plain read (`${NAME}`, `${NAME:-default}`),
  never `${NAME:=...}`.
- **`node <script> [args]`,** no node options first, where the script is
  `${CLAUDE_SKILL_DIR}/...`, `${CLAUDE_PLUGIN_ROOT}/...` or `$AX/...` (only after `AX` was
  set earlier in the same command, outside a pipe or `$(...)`), or an absolute path under the
  plugin folder (this hook's own, or `$CLAUDE_PLUGIN_ROOT`). The rest of the path is literal
  (`[A-Za-z0-9._/-]`), has no `.` or `..` segment and ends in `.mjs`, `.cjs` or `.js`.
- **Redirections** only to `/dev/null`; no input redirections, here-documents or `&`.

So `node -e`, `bash -c`, `eval`, `gh`, `curl`, `git push`, `git config` and any other
program block. Once a settings file exists this list plays no part.

## Shell grammar (`lib/shell.mjs`)

This is how both hooks read a command once it has passed the accepted shapes, and how they
read every command that contains no git or gh. In a command that contains git or gh,
everything below that the shapes rule out (pipes, wrappers, variables, keywords,
environment changes, input) blocks before these rules apply.

The reader accepts a strict subset of POSIX shell. **If any part of a command is outside
it, the whole command is unparsable and always-stop asks.** repo-limits blocks an
unparsable command that has a `$`, a backtick or a word that runs other text (see "Repo
limits grammar").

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
  `xargs`. Words given to `xargs` are unknown, so a must-ask command behind `xargs` asks.
  Exceptions: `env -C` and `env -S` ask, and `eval` always asks.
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
- **Assignments:** `NAME=value` before a command is an assignment when `NAME=` is
  unquoted, whatever the quoting of the value (`A="1"` is one; `"A=1"` is not). A
  command that contains git or gh and has any assignment blocks (shape 3).

## Branch terms

- **production** = `branches.production` (default `main`); **integration** =
  `branches.integration` (default `dev`).
- **own** = the branch checked out in the session's folder (the payload `cwd`), when it
  is a ticket branch and neither the integration nor the production branch. A ticket
  branch is:
  - in a runtime job (`$STAX_JOB` set, by the runtime's launcher) whose job record names
    a `branch`: exactly that branch, whatever its name, so a batch branch counts. The
    record is `<runtime dir>/jobs/<STAX_JOB>.json`, where the runtime dir is
    `$STAX_RUNTIME_DIR`, else `<run_folder>/runtime` from the project settings, else
    `<config dir>/stax/runs/<project>/runtime` for both `$CLAUDE_CONFIG_DIR` and
    `~/.claude` (a job on a pool account has that account's config dir). Its `id` must
    equal `$STAX_JOB`.
  - otherwise (no `$STAX_JOB`, no record, or a record with `branch: null`): a branch that
    starts with `t/`.

  A job record that can't be trusted (a `$STAX_JOB` outside `[a-z0-9-]`, a read error,
  not JSON, another job's id, a `branch` that is not a branch name, a relative
  `$STAX_RUNTIME_DIR` or `run_folder`) means **no own branch**: everything that needs
  one asks, and nothing else is blocked. A ticket branch checked out anywhere else is
  **another agent's branch**. A session on `dev` or `main` has no own branch.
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
| `pr` | `view`, `list`, `diff`, `checks`, `status`, `checkout`; `create` and `ready` of the session's own ticket PR (below) | everything else: `merge` (always), `comment`, `review`, `edit`, `close`, `reopen`, other `create` and `ready`, ... |
| `issue` | `view`, `list`, `status` | everything else |
| `release` | `view`, `list`, `download`, `verify` | everything else (`create`, `delete`, `edit`, `upload`) |
| `run` / `workflow` | `view`, `list`, `watch`, `download` / `view`, `list` | `rerun`, `cancel`, `delete` / `run`, `enable`, `disable` |
| `repo` | `view`, `list`, `clone` | everything else (`create`, `delete`, `edit`, `fork`, `rename`, `archive`, `sync`, ...) |
| `secret`, `variable`, `label`, `cache`, `gist`, `auth`, `config`, ... | their `list`, `view`, `get` and `status` forms | everything else |
| `search`, `status`, `browse`, `help`, `version` | always | never |
| `api` | `GET` or `HEAD` (the default when no `-f`, `-F`, `--field`, `--raw-field` or `--input` is given); `graphql` with a known `query=` that has no `mutation` | any other method, fields without `-X GET`, any graphql mutation or unknown query |
| any other group (extensions, aliases) | never | always |

**A worker's own PR** (decision 2026-11-24, "Field run 1 debrief": a headless worker
can't answer an ask, so its PR stalled). These never ask; every other form asks:
- `gh pr create` when the session has an own branch, the last `-B`/`--base` names the
  integration branch (`dev` or `refs/heads/dev`), and either the last `-H`/`--head` is
  exactly the own branch or, with no head, the folder gh runs in has the own branch
  checked out. Options allowed: `--title`/`-t`, `--body`/`-b`, `--body-file`/`-F`,
  `--draft`/`-d`, `--fill`/`-f`, `--fill-first`, `--fill-verbose`, `--label`/`-l`,
  `--template`/`-T`, `--no-maintainer-edit`, `--dry-run`, and `-R`/`--repo` (repo limits
  checks it). No `--base` asks, because gh would pick the repository's default branch;
  so do `--reviewer`, `--assignee` (they notify people), `--web` and any other option, a
  positional argument, or an option between `pr` and `create`.
- `gh pr ready` with no option when the session has an own branch and: no argument, in a
  folder with the own branch checked out; or the own branch by name; or the PR number the
  job record's `pr` names, when its `branch` is the own branch. A number the hook can't
  tie to the job, a URL and `--undo` ask. The PR's base is not checked here (it would
  need the network); the PR was opened into the integration branch by the rule above,
  and the autopilot only merges PRs into it.
- `gh pr merge` always asks from an agent: the runtime's autopilot merges from a script,
  which hooks never see, and a coordinator's manual merge is the owner's call.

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

## Repo limits grammar: an allow-list

**The rule:** a git or gh command that can reach a remote is allowed **only when the hook
can prove that its target repository is on the allowed list**. A target outside the list
blocks. **A target the hook can't prove also blocks, and never just asks**, because an
ask could be approved. Everything else (local git, commands that aren't git or gh) is not
repo-limits' concern.

A *target* is an owner/repo, or just an owner, on a code host. It is on the list when its
owner is in `allowed.orgs`, or `owner/repo` is in `allowed.repos`. Both checks ignore
case, and the host is not checked. Local paths, `file://` URLs and the `.` remote are not
targets.

**Network-capable:**
- git: `push`, `fetch`, `pull`, `clone`, `ls-remote`, `submodule`, `request-pull`,
  `remote <sub>`, `archive --remote`, and any subcommand that is not a known local one (it
  may be an alias).
- gh: every command except those that touch no repository (`auth`, `config`, `alias`,
  `status`, `search`, `help`, `version`, `completion`, `gist`, `ssh-key`, `gpg-key`,
  `org`). **`gh extension` (also `ext`, `extensions`) always blocks in repo limits:**
  it installs, upgrades and runs code from repositories the hook doesn't check.

### Provable forms (accepted)

In a command the shell reader parses, where git or gh is the command word itself (after
the wrappers in "Shell grammar"), and everything the grammar reads is literal:

| Form | Target |
|---|---|
| A URL argument: `scheme://host/OWNER/REPO`, `user@host:OWNER/REPO` | that repository, after `url.<base>.insteadOf` (or `pushInsteadOf` for a push) |
| `git push\|fetch\|pull\|ls-remote <name>` | every `remote.<name>.url`; for a push, every `pushurl` if any is set |
| `git fetch\|pull\|ls-remote` with no remote (a push always names one, shape 7) | the default remote: `branch.<b>.remote`, then `origin` |
| `git fetch --all`, `git pull --all`, `git remote update` | every remote |
| `git clone <URL>`, `git remote add\|set-url <name> <URL>` | that URL; a plain local folder is local |
| `gh ... -R\|--repo OWNER/REPO` (or `HOST/OWNER/REPO`, a URL), `GH_REPO=...` | that repository |
| `gh repo <sub> OWNER/REPO`, `gh repo list OWNER` | that repository, or that owner |
| `gh api repos/OWNER/REPO/...`, `orgs/OWNER`, `users/OWNER` | that repository or owner |
| `gh api repos/{owner}/{repo}/...`, and `pr`, `issue`, `run`, `workflow`, `release`, `secret`, `variable`, `label`, `cache`, `browse`, `ruleset` with no `-R` | the remote marked `gh-resolved`, or the repo it names, else every remote |
| `gh api user`, `user/...`, `rate_limit`, `meta`, `zen`, `octocat`, `emojis`, `gitignore/templates`, `licenses` | no repository |

**Remotes are read from git's config files, never by running git.** git is only asked
where the repository is (`git rev-parse --git-dir --git-common-dir`). The hook then reads,
in git's order: `/etc/gitconfig`, the global config (`$GIT_CONFIG_GLOBAL`, else
`$XDG_CONFIG_HOME/git/config` and `~/.gitconfig`), the repository's `config`, and the
worktree's `config.worktree`. It follows every `include.path` and `includeIf.*.path`,
whatever the condition. Reading a superset of the files can only make the check
stricter. The branch comes from the worktree's `HEAD` file.

A command the reader **can't** parse blocks if it contains git or gh, because it is outside
the accepted shapes. Without git or gh, repo-limits blocks it when it has a `$`, a
backtick or a word that runs other text (`eval`, `xargs`, `parallel`, a shell, `env`,
`source`, `exec`), since git or gh could run inside. Anything else is left to always-stop,
which asks.

### Everything else network-capable blocks

**Blocked:**
- a variable, substitution or glob anywhere the grammar must read a repo, remote or option
  of a network git or gh (`gh pr list -R $R`, `git push $REMOTE`, `git push origin $BRANCH`);
- a command name only known at run time (`$GH repo clone ...`);
- `eval` of anything not literal;
- `xargs` into git, gh, eval, env, sudo, xargs or a shell;
- `env -S` and `env -C`;
- `GIT_DIR`, `GIT_WORK_TREE` or `GIT_CONFIG*` set or exported for git or gh;
- a shell that runs code it reads from a pipe (other than `echo literal`), a file, or a
  here-string with a variable;
- a git alias or unknown subcommand;
- a gh extension or unknown group;
- a `gh api` endpoint other than those listed above (`graphql` included);
- an unparsable command that fails the conditions above;
- a remote name that the repository doesn't define;
- a folder that is not in a repository when a remote must be resolved.

**The block message says how to rewrite the command:** "run git/gh directly with a
literal repository on the allowed list (no eval, variables or pipes into git/gh);
allowed: example-org/*, partner-org/shared-config".

### Also scanned, parsed or not

On top of the grammar, the raw command text is scanned as typed and with quotes removed
(`scanRawTargets` in `lib/analyze.mjs`). Every reference it finds must be on the list:
- `ssh://`, `git://` and `git+ssh://` URLs, and `user@host:owner/repo` addresses;
- `http(s)` URLs on a code host (`github`, `gitlab`, `bitbucket`, `git.*`) or ending in
  `.git` (on `api.*` hosts, by `repos/OWNER/REPO` and `orgs|users/OWNER`);
- in any part of the command that runs `gh`: `-R`/`--repo` values,
  `gh repo <sub> OWNER/REPO`, `gh repo list OWNER`, `repos/OWNER/REPO` and
  `orgs|users/OWNER`;
- `GH_REPO=...` anywhere.

A reference in the scan that contains a `$` or backtick blocks.

### MCP tools

An input with `owner` and `repo` fields, or a `repo`, `repository`, `full_name`,
`repo_full_name` or `repository_full_name` field shaped `OWNER/REPO`, or only an `owner`
field. Free text in MCP inputs is not scanned, so a link in a ticket body doesn't count.

## Known gap: shell commands injected by skills

- A skill's `` !`…` `` lines and ` ```! ` blocks run shell commands before the skill
  content reaches Claude, and no PreToolUse hook sees them, so none of the safety hooks
  checks them.
- Claude Code's `disableSkillShellExecution` setting closes this: each such command is
  replaced by `[shell command execution disabled by policy]`. Per the
  [skills docs](https://code.claude.com/docs/en/skills), it applies to "skills and
  custom commands from user, project, plugin, or additional-directory sources";
  "Bundled and managed skills are not affected"; and skills synced from a claude.ai
  account never run such lines on the machine, whatever the setting.
- Onboarding scans the user, project and installed plugin skills, lists by name and path
  the ones that use such lines and anything it can't read or recognise (it says "none
  found in those locations" only with the locations named), and recommends turning the setting on
  (owner decision, 2026-11-13, replacing the 2026-11-12 "leave it off"). It writes the
  setting only after `on` and `yes`.
- No ax skill uses such lines (`skills/onboard/scripts/skill-shell.test.mjs` checks it).

## Known limits

The raw-text scan is broad on purpose. A code-host URL that names an outside repo
anywhere in a Bash command blocks, even inside a commit message or an `echo`. Use the
`OWNER/REPO#N` form in such text. Running a script file (`./x.sh`, `bash x.sh`) is
allowed: the hook can't see the git or gh commands a script runs.

These are guardrails, not a sandbox. They don't see what scripts, Makefiles, package
scripts or aliases run inside; a deploy hidden in a script is caught only if the script is
listed in `deploy.commands`. The MCP word list is a heuristic. Anyone who can edit
`.stax/config.yml` in the main checkout can change the deploy list.
