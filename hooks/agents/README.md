# Agent hooks

Two safety hooks (P3, P4, W5, W7):

- **verifier-cant-edit**: the verifier (`backend-verifier`, `frontend-verifier`, and the
  older name `verifier`, still matched so a launch under it is never unguarded) writes only its
  own evidence folder. Its edits
  to source, and shell commands that would change files elsewhere, are blocked.
- **no-finish-without-evidence**: a worker can't stop without a committed hand-off note
  in the [`handoff.md`](../../docs/contracts/handoff.md) format, and a verifier can't
  stop without a `verdict.md` in the [`evidence.md`](../../docs/contracts/evidence.md)
  format for the commit it is on.

Every other agent, and the main conversation, is let through without any check.

**These hooks are guardrails, not a sandbox.** See "Limits" below.

## Registration (in `hooks/hooks.json`, T40)

| Hook | Event | Matcher | Command |
|---|---|---|---|
| verifier-cant-edit | `PreToolUse` | `^(Write\|Edit\|MultiEdit\|NotebookEdit\|Bash\|PowerShell)$` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/agents/verifier-cant-edit.mjs"` |
| no-finish-without-evidence | `SubagentStop` | `^(ax:)?(worker\|verifier\|backend-verifier\|frontend-verifier)$` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/agents/stop-entry.mjs"` |
| no-finish-without-evidence | `Stop` | none | same command |

- The `PreToolUse` matcher is anchored so that tools such as `BashOutput` stay out.
- Set `"onFailure": "block"` on the `PreToolUse` entry (Claude Code v2.1.295 or later),
  so a hook that can't start or times out still blocks the call
  ([Block the action when a hook fails](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails)).
  `onFailure` has no effect on `Stop` and `SubagentStop`.
- The stop hook is registered through `stop-entry.mjs`, a wrapper with no static imports
  that loads `no-finish-without-evidence.mjs` inside a try/catch. A missing or broken
  module, a throw or an unexpected exit code then still blocks with exit 2 and the Stop
  decision JSON, which `onFailure` can't do on stop events.
- **Symlinked plugin root.** Node loads a script by its real path while
  `process.argv[1]` keeps the path as typed, so each hook file decides "am I the script
  being run" with `isEntry()` in `run.mjs`, which compares real paths. Through a
  symlinked `CLAUDE_PLUGIN_ROOT` the hooks decide exactly as through the real path
  (`tests/hooks-symlink/`).
- The `Stop` entry only matters when a whole session runs as the worker or verifier
  (`claude --agent ax:worker`); otherwise there is no `agent_type` and it allows at once.
- Plugin hooks also fire inside subagents
  ([Hook locations](https://code.claude.com/docs/en/hooks#hook-locations): "Hooks from
  settings files, managed policy settings, and plugins also run inside subagents").

## How a hook knows which agent is acting

From the [common input fields](https://code.claude.com/docs/en/hooks#common-input-fields),
read on 2026-11-10:

- `agent_type`: "Agent name ... Present when the session uses `--agent` or the hook fires
  inside a subagent. For subagents, the subagent's type takes precedence over the
  session's `--agent` value." It is in every `PreToolUse` payload fired inside a
  subagent, and absent in the main conversation without `--agent`.
- For a subagent shipped by a plugin, `agent_type` is the plugin-scoped name, such as
  `ax:verifier`, not the bare frontmatter name
  ([SubagentStart](https://code.claude.com/docs/en/hooks#subagentstart)).
- [SubagentStop input](https://code.claude.com/docs/en/hooks#subagentstop-input) always
  carries `agent_type`; for Claude Code's internal agents (prompt suggestions, `/btw`)
  it is the session's own agent name, or an empty string.

So the hooks treat `verifier`, `backend-verifier` and `frontend-verifier` (bare or with
`ax:`) as the verifier, `worker` and `ax:worker` as the worker (`constants.mjs`), and anything else (absent, `null`, `""`,
other names) as another agent. An `agent_type` that is present but not a string is a
malformed payload.

Other payload fields relied on: `hook_event_name`, `cwd` (absolute), `tool_name` and
`tool_input` ([PreToolUse input](https://code.claude.com/docs/en/hooks#pretooluse-input):
`file_path` for Write and Edit, always absolute; `command` for Bash), and `notebook_path`
for NotebookEdit (from that tool's input schema; the hooks reference doesn't list it).

## How they run

- Input: the payload as JSON on stdin. Allow: exit 0, no output. Block: exit 2, the
  reason on stderr ([Exit code 2](https://code.claude.com/docs/en/hooks#exit-code-2)).
- On `Stop` and `SubagentStop`, exit 2 keeps the agent working and the reason becomes
  its next instruction ([Stop decision control](https://code.claude.com/docs/en/hooks#stop-decision-control)).
  Claude Code treats "exit 2, empty stdout, stderr saying a file is missing" on these
  events as a non-blocking error
  ([Exit code output](https://code.claude.com/docs/en/hooks#exit-code-output)), so when
  the stop hook blocks it also prints `{"decision":"block","reason":"..."}` on stdout,
  and the words "No such file or directory" never reach stderr.
- **Fail closed.** Invalid JSON, a missing or wrong-typed field, an unreadable or invalid
  settings file, a working folder outside git, or any other error blocks with exit 2 and
  says why. For other agents a malformed payload also blocks; a well-formed one is
  allowed before any file or git access. No flag or variable turns a hook off.
- Claude Code stops honoring stop-hook blocks after 8 in a row (`stop_hook_active`, the
  continuation cap), and the agent stops anyway. The hook never relaxes on its own
  (`stop_hook_active` is not read), so the missing note or verdict is still missing.
- Each hook file exports `handle(payload, deps)`; `run.mjs` is the shared entry and
  `constants.mjs` holds the exit codes, payload fields and agent names.

## Where things are

Both hooks find the project from the payload's `cwd` with one `git rev-parse` call:
the checkout top, the main checkout's folder name (the parent of the shared `.git`), the
`HEAD` commit and the branch. Settings follow [`config.md`](../../docs/contracts/config.md):
`defaults.docs` in `<config dir>/stax/domain.yml`, then `<repo>/.stax/config.yml`, else
`<config dir>/stax/projects/<main checkout>.yml` (`project`, `run_folder`, `docs.*`).
The config dir is `$CLAUDE_CONFIG_DIR`, else `~/.claude`.

- **Run folder** ([`run-folder.md`](../../docs/contracts/run-folder.md)): `run_folder`
  (absolute, `~` allowed), else `<config dir>/stax/runs/<project>`.
- **Evidence folder:** `<run folder>/evidence/<ticket>/<HEAD>/`, where `<HEAD>` is the
  full SHA checked out in the verifier's working folder and `<ticket>` is any ticket id.
  The verifier must work in a checkout of the exact commit it verifies (W7).
- **Hand-off note:** `<docs.handoffs>/<id>.md` (default `work/handoffs`), **committed at
  HEAD** on the worker's branch `t/<id>-<slug>`.

## verifier-cant-edit

When `agent_type` is the verifier:

| Tool | Allowed |
|---|---|
| Write, Edit, MultiEdit, NotebookEdit | only a path inside the evidence folder |
| Bash | commands that write nothing, or write only inside the evidence folder (or to `/dev/null`, `/dev/stdout`, `/dev/stderr`, `/dev/tty`, `/dev/fd/N`) |
| PowerShell | never (its commands aren't read) |
| any other tool | always (the matcher shouldn't send them) |

Paths are compared after resolving symlinks in the part that exists, so a link inside
the evidence folder that points at source doesn't help. A path with a `..` segment is
refused.

**What counts as a write in Bash.** The command text is read as shell (quotes, escapes,
`$(...)`, backticks, `<(...)`/`>(...)`, heredoc bodies, `bash -c`/`sh -c` strings,
`eval`), split into simple commands, and each is checked:

- Redirections `>`, `>>`, `>|`, `&>`, `&>>`, `<>`, `>&file` (fd copies such as `2>&1`
  are fine): the target.
- `rm`, `rmdir`, `unlink`, `shred`, `touch`, `mkdir`, `mkfifo`, `truncate`, `tee`, `mv`:
  every operand. `chmod`, `chown`, `chgrp`: every operand after the mode or owner.
  `cp`, `ln`, `install`, `rsync`, `scp`: the destination (`-t` or the last operand).
  `dd of=`, `curl -o/--output`, `find -fprint*`: the file named.
- `sed -i` / `--in-place`: the files after the script.
- Always refused: `perl -i`, `ruby -i`, `patch`, `curl -O`, `find -delete`, `find -exec`
  or `xargs` running one of the commands above, any `--fix` or `--write` argument
  (linters and formatters), and every `git` subcommand except read-only ones (`status`,
  `log`, `diff`, `show`, `rev-parse`, `ls-files`, `blame`, `grep`, `fetch`, ... and the
  listing forms of `branch`, `tag`, `config`, `stash`, `worktree`, `remote`).
- Wrappers are looked through: `sudo`, `env`, `command`, `exec`, `nohup`, `nice`,
  `timeout`, `stdbuf`, `time`, `!`, `{ }`, `if`/`then`/`do`, ...

A target is refused when it is built at run time (`$VAR`, `$(...)`), is relative in a
command that changes folder (`cd`, `pushd`), names another user's home (`~user`), or is a
glob whose fixed part is not already inside the evidence folder. A command name built
at run time (`$EDITOR file`), `env -S`/`-C`, or text that can't be read as shell
(an unterminated quote) is refused outright.

## no-finish-without-evidence

| Agent | Stops only when |
|---|---|
| worker | a hand-off note for its branch is committed at HEAD and passes the check below |
| verifier | every `verdict.md` for the HEAD commit (`evidence/*/<HEAD>/verdict.md`) passes the check below, and there is at least one |
| anyone else | always |

**Hand-off note** (`contracts.mjs`, `validateHandoff`): frontmatter in the stax YAML
subset with exactly `ticket` (equal to the file's id), `branch` (equal to the current
branch), `base` (a quoted short SHA) and `date` (a quoted UTC timestamp); `##` sections
exactly `Built`, `How to check it`, `Not built`, `Follow-ups`, `Docs to update`, in that
order, optionally followed by `Decisions that can't be built as written`; no section
empty (`None.` counts). Headings inside code fences are ignored. A note that is only
written or staged doesn't count.

**verdict.md** (`validateVerdict`): every frontmatter key of `evidence.md` and no
others, with their types; `ticket` and `commit` equal the evidence folder's; the four
item counts add up to `items_total`; `verdict: pass` only with `doctor: pass` or `n/a`,
`items_fail: 0`, `formal_fail: 0` and `tampering: clean`; `doctor: n/a` never with an
`L2` item; the six `##` sections in order, none empty; as many `###` items under
`## Done when` as `items_total`. A `fail` verdict is still valid evidence.

These are minimal format checks written for this hook. `scripts/evidence.mjs` (T12)
validates `verdict.md` in full; the two could share code later.

## Limits

- **Text, not a sandbox.** The Bash check reads command text. A program that writes
  files on its own (a test runner, a build, `node -e`, `python -c`, a script file, a
  package manager) is not seen; neither is a symlink created and then followed in one
  command. Real isolation needs OS-level controls.
- **Conservative.** Some harmless commands are refused: any `cd` before a relative
  write, `xargs`/`find -exec` with `cp` into the evidence folder, `git checkout`.
- **Hand-off notes outside the repo.** When `docs.location` is not `repo` (a vault or
  wiki), the hook can't read the note and blocks the worker with that reason.
- **Freshness.** A note or verdict from an earlier session on the same branch or
  commit still counts.
- **Missing script.** If Claude Code can't start the stop hook (wrong path, or
  `stop-entry.mjs` itself deleted), it treats that as a non-blocking error and the agent
  stops; `onFailure` can't change that for stop events. A test asserts every registered
  path exists in the plugin, so a release can't ship without it; a file deleted from an
  installed copy afterwards is not covered.
