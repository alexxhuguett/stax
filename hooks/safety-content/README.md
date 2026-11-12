# Safety hooks: content

Two safety hooks (P4, W12): **never-read** keeps agents away from secret files and from
shell commands that print a stored credential, and **no-ai-attribution** keeps AI attribution out of commit, pull request and issue text.

**These hooks are guardrails, not a sandbox.** They match text: paths in tool input and
the raw text of shell commands. They stop the ordinary ways an agent reaches a secret or
writes an attribution line, so that an honest mistake is caught. A determined command can
evade a text match (a path built from variables, a glob that doesn't spell the name, an
encoded string, a script that reads the file, a symlink). Real isolation needs OS-level
controls such as file permissions or a sandboxed user; these hooks don't provide it.

## Registration (in `hooks/hooks.json`, T40)

| Hook | Event | Matcher | Command |
|---|---|---|---|
| never-read | `PreToolUse` | `Read\|Grep\|Glob\|LSP\|Bash\|PowerShell` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-content/never-read.mjs"` |
| no-ai-attribution | `PreToolUse` | `^(Bash\|PowerShell\|mcp__.*)$` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-content/no-ai-attribution.mjs"` |
| scrub-notebook | `PreToolUse` | `NotebookEdit` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-content/scrub-notebook.mjs"` |

- **Tools, from the Claude Code tools reference:** a `Read(...)` rule covers "Read, Grep,
  Glob, LSP", so never-read sees all four. Shell commands run through Bash or PowerShell
  ("Match `Bash|PowerShell` in hooks that inspect shell commands").
- **PowerShell is blocked, never parsed.** never-read and no-ai-attribution block every
  PowerShell call ("stax safety hooks don't parse PowerShell; use Bash for this command").
- **LSP:** never-read checks every path field the call carries (`filePath`, `file_path`,
  `path`, a `file://` `uri`); the hooks reference doesn't document LSP's input, so a call
  that names no file is blocked.
- **scrub-notebook** is the secret scrub for NotebookEdit, which scrub-writes
  (`hooks/scrub/`) doesn't read: a cell written into the run folder has its `new_source`
  scrubbed, with the scrub hook's own run-folder rules and output. Any error blocks.

The no-ai-attribution matcher is a regular expression (Claude Code reads a matcher with characters
other than letters, digits, `_`, `-`, spaces, `,` and `|` as an unanchored regex), so it is
anchored to keep tools such as `BashOutput` out.

Both are registered with `"onFailure": "block"` (Claude Code v2.1.295 or later), so a hook
that can't start, crashes before `run.mjs` loads, exits with a code other than 0 or 2, or
times out still blocks the call. Each hook decides "am I the script being run" with
`isEntry()` in `run.mjs`, which compares real paths, so a symlinked `CLAUDE_PLUGIN_ROOT`
decides exactly as the real path (`tests/hooks-symlink/`).

## How they run

- Input: the `PreToolUse` payload as JSON on stdin (`tool_name`, `tool_input`, `cwd`).
- Allow: exit 0, no output. Block: exit 2, the reason on stderr (Claude sees it).
- **Fail closed.** Invalid JSON, a missing or wrong-typed field, an unreadable file or any
  other error blocks with exit 2 and says why. No flag or variable turns a hook off.
- Each file exports `handle(payload, deps)`; `run.mjs` is the shared entry and
  `constants.mjs` holds the exit codes and payload field names. `credential-print.mjs` is
  not a hook of its own: never-read calls it on every Bash command.

## never-read

**Patterns** come from `never_read` in `<config dir>/stax/domain.yml` (config dir is
`$CLAUDE_CONFIG_DIR`, else `~/.claude`), read with `scripts/lib/yaml.mjs`. Project files
can't set them. If `domain.yml` exists but can't be read, is outside the YAML subset, or
has no list of patterns, every Read, Grep, Glob and Bash call is blocked until it is
fixed. If there is no `domain.yml` yet, a built-in list applies (`FALLBACK_NEVER_READ`:
`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `~/.ssh/**`,
`recovery-codes*`, at any depth).

**Glob syntax:** `**` any number of folders (also none), `*` and `?` within one folder,
`[abc]` / `[!abc]` a character, a leading `~` the home folder. A pattern that is not
absolute matches at any depth. A trailing `/**` also matches the folder itself.

**What is matched** (relative paths are resolved against the payload's `cwd`; `~`,
`$HOME` and `${HOME}` become the home folder):

| Tool | Checked |
|---|---|
| Read | `file_path` |
| Grep | `path`, and `glob` joined to `path` (or `cwd`). The search `pattern` is not a path. |
| Glob | `pattern` joined to `path` (or `cwd`), and `path` |
| Bash | every word of the raw command text, split at whitespace and `; \| & < > ( ) \` ' " = ,` |

A tool glob is also tried with its wildcards removed, so `.env*` is caught by `**/.env`.
The Bash check is a split, not a parse: a command that a shell parser would reject is
never blocked for that reason, only when one of its words matches a pattern. The flip
side: any command that names a secret path is blocked, even `git commit -m 'remove .env'`.

### Credential-printing commands

never-read also blocks a Bash command that would print a stored credential (a token, a
password, a credential helper's answer, a remote URL that holds one) into the transcript,
where it would end up in logs and evidence. This is the **accepted grammar**: each form
below is blocked, each near-miss is allowed, and a form not listed is not caught (see
"Limits"). Code: `hooks/safety-content/credential-print.mjs`.

**How a command is read** (`parseShell`), the way a shell reads it:

1. **Segments.** The text is cut into simple commands at `&&`, `||`, `;`, `|`, `&`,
   newlines, `(` and `)` outside quotes. Single quotes, double quotes, ANSI-C quotes
   (`$'...'`, escapes decoded), `$"..."` and backslashes are honoured and removed, so a
   separator inside quotes (`echo "a; gh auth token"`) does not start a command. A line
   continuation (`\` then a newline) joins lines and leaves no word behind, whatever
   blanks follow it.
2. **Substitutions.** The body of every `$(...)` and backtick, unquoted or inside double
   quotes or an unquoted here-document, is checked as a command of its own.
3. **Redirections are dropped** with their target, with or without a space: `<`, `>`,
   `>>`, `>|`, `<>`, `<&`, `>&`, `&>`, `&>>`, `<<<`, a leading file descriptor (`2>&1`).
   A here-document (`<<EOF`, `<<-EOF`) body is text, not commands.
4. **Sequences match at any word.** The forms in rows 1 to 6 are looked for at every word
   of a segment, whatever comes before them, so any wrapper (`stdbuf`, `setsid`, `doas`,
   `watch`, `npx`, `find -exec`, `runuser -u u --`, an unknown one) is covered. The
   command word is matched by its last path part, in any letter case
   (`/opt/homebrew/bin/gh` is `gh`; `GIT` runs git on a case-insensitive file system). A
   quoted argument is one word, so `echo "gh auth token"` and
   `git commit -m 'block gh auth token'` do not match; unquoted text that spells a form
   (`echo gh auth token`) does. A quoted `;` or `+` word (the end of a `find -exec`
   command) and a `:::`, `::::`, `:::+` or `::::+` word (GNU parallel's arguments) end
   the sequence. A command word the hook cannot resolve, one that starts
   with `$` or a backtick (`$(which gh)`, `"$(command -v gh)"`, `"$GH"`), is read as `gh`
   and as `git`.
5. **Command strings are read again**, from step 1: `sh`, `bash`, `zsh`, `dash`, `ksh`,
   `fish` with `-c` (also in a cluster such as `-lc`, or `--command`), where the string
   is the first word that is not an option, past other options, `--`, the values of
   `-o`/`-O` (also at the end of a cluster, `-eo pipefail`), `--rcfile` and
   `--init-file`; `su`, `runuser` and `script` with `-c` / `--command`; `eval` (its
   arguments joined); `env -S`, also in a cluster (`-iS`, `-vS`, `-iS'...'`), and
   `--split-string` or a unique prefix of it (`--sp`); `parallel <command> ::: ...` (the
   words before `:::` joined, so a quoted command string is read too, with the target
   marked as changed); `git submodule foreach <command>`
   (with the target marked as changed, below); `git -c alias.<name>=<value>` (a `!`
   value as a shell command, any other as `git <value>`); a here-document or
   here-string read by a command that has a shell word (`bash <<'EOF'`,
   `sh <<< '...'`). If the string cannot be read (an unclosed quote, substitution or
   here-document), the command is **blocked** (fail closed). Nesting deeper than 8
   levels is blocked.
6. **Command start**, used only for the environment dump (row 7): leading `VAR=value`
   assignments and `if`, `then`, `else`, `elif`, `do`, `while`, `until`, `!`, `{`,
   `builtin` are skipped, then these prefixes with their options: `env`, `sudo`, `doas`,
   `command` (not `-v`/`-V`), `nice`, `ionice`, `timeout` (and its duration), `nohup`,
   `exec`, `time`, `xargs`, `stdbuf`, `setsid`, `chronic`, `unbuffer`, `caffeinate`. A
   flag that takes a value may end a cluster (`sudo -iu user`).
7. **git options are read the way git reads them.** For `git config`, `git remote` and
   `git ls-remote` (git's parse-options): a long option by its exact name or any unique
   prefix (`--li` is `--list`, `--get-r` is `--get-regexp`, `--fil F` is `--file F`,
   `--verb` is `--verbose`, `--get-u` is `--get-urlmatch` or, for ls-remote,
   `--get-url`); `--no-<name>` (and its prefixes) only turns an option off; short flags
   may be clustered and repeated (`-vv`, `-zl`); an option that takes a value takes the
   rest of its cluster or the next word (`-t bool`, `-tbool`, `--type=bool`, `-f F`).
   For `git remote`, options stop at the subcommand. An unknown or ambiguous option
   (`--get-`, `--re`) makes `git config` **block** and makes `git remote` /
   `git ls-remote` count as a URL print (row 5). git's own options before the
   subcommand are read by exact name, as git does; `--config-env=...` and
   `--git-dir=...` are read in both spellings, and an option git doesn't list there
   (`--bare`) makes the target unknown.

| # | Blocked | Allowed near-misses |
|---|---|---|
| 1 | `gh auth status` with `--show-token` or `-t`, anywhere among its arguments, with or without `=value` (unless the value is `false`, `f` or `0`), alone or in a cluster of short flags before `h` (`-at`); flags that take a value (`--hostname`/`-h`, `--user`/`-u`, ...) may come before `status` | `gh auth status`, `gh auth status -h <host>`, `-t=false`, `gh auth login`, `gh auth refresh`, `gh auth setup-git`, `gh issue create -t ...`; any gh form with `--help` |
| 2 | `gh auth token` and `gh auth git-credential`, with any options | `gh auth token --help` |
| 3 | `git credential fill` or `get`; `git credential-<helper> get` and the helper binary `git-credential-<helper> get` (any path); `git var -l`. git global options (`-C dir`, `-c k=v`, `--git-dir`, `-P`, ...) may come first | `git credential approve`, `git credential reject`, `git credential-cache exit`, `git var GIT_EDITOR`, `--help` |
| 4 | **Always** (options read as in step 7): `git config --list`, `-l`, `list`; every pattern read: `--get-regexp`, `--get-urlmatch`, `get --regexp`, `get --url`; `git config` with an unknown or ambiguous option; a key read (`--get`, `--get-all`, `get`, `get --all`, or `git config <key>`, after any `-t <type>`, `--default <v>`, `--file <f>`) whose key contains `credential` or `extraheader` in any letter case, whose variable name (after the last `.`) contains `pass`, `token` or `secret` (`sendemail.smtpPass`, `github.token`), or a URL with a credential (`url.https://user:pass@host/.insteadof`) | writing or unsetting keys (`git config credential.helper store`, `--unset`, `set`, `unset`); reading other keys (`user.name`, `core.editor`, `user.signingKey`); `--help` |
| 5 | **Unless the target is a known clean repo** (below): a key read whose key contains `url`, `http` or `proxy` in any letter case, or a regular-expression character other than `.` (`remote.<n>.url`, `pushurl`, `url.<base>.insteadOf`, `http.proxy`, `remote.<n>.proxy`, `core.gitProxy`, `remote.*.url`); **every `git remote` form except the quiet allow-list**: bare `git remote` (names only, also with `--no-verbose`) and the subcommands `add`, `rename`, `remove`, `rm`, `set-head`, `set-branches`, `set-url`, with known options and without `add -f`/`--fetch` or `set-head -a`/`--auto` (they contact the remote). So `-v` (repeated or by prefix: `-vv`, `--verb`) with no subcommand, `get-url` (also `--push`), `show`, `prune` (it prints `URL: <url>` with the userinfo, also `--dry-run`), `update`, and any unknown subcommand or option all count; `git ls-remote` except with a named repository, known options and no `--get-url` (or a prefix): with no repository it prints `From <url>` (also counted with `-q`) | the same in a known clean repo; `git remote`, the quiet subcommands (`git remote add`, `rm`, `set-url`, `set-head origin main`, ...), `git ls-remote origin ...`, `git fetch`, `git config --get user.name` in any repo |
| 6 | `printenv` naming a secret variable, at any word | `printenv HOME`, `printenv TOKENIZER_PATH`, `--help`, `--version` |
| 7 | At a command start (step 6): bare `printenv` and bare `env` (options and `VAR=value` only, no command), which print every variable | `env FOO=bar npm test`, `env -u GH_TOKEN npm test`, `which env`, `man printenv`, `python -m venv env` |

**A known clean repo.** A row-5 command is allowed only when all of these hold; otherwise
it is blocked (fail closed):

- The command doesn't change where git runs or what it reads. Its words, read from the
  raw text with quotes and backslashes removed (nested strings included), have no
  `cd` (also `\cd`, `"cd"`, `builtin cd`), `pushd`, `popd`, `chdir`, `source` or `.`; no
  per-item or per-folder runner: `foreach` (`git submodule foreach`), `xargs`,
  `parallel`, `-exec`, `-execdir`, `-ok`, `-okdir`; and, when `env` or `sudo` is a word,
  no `-C`/`-D` flag (also in a cluster, `-iC`) or `--ch...` option (`--chdir`). The text
  has no `GIT_*=`, `HOME=` or `XDG_CONFIG_HOME=` assignment or export. The hook's own
  environment has no `GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE`, `GIT_CONFIG`,
  `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_CONFIG_COUNT` or `GIT_CONFIG_PARAMETERS`.
- `-C` and `--git-dir` values are literal paths (no `$`, backtick, `~user`, `{` or `}`),
  resolved from the payload's `cwd`; no `-c include...` / `--config-env include...` /
  `--config-env=include...` (any letter case, `includeIf` too); no git option before the
  subcommand that git doesn't list (`--bare`); for `git config`, no `--file`, `--blob`,
  `--system` or `--worktree`, by any prefix or short form (`-f`, `--fil`, `--sys`).
- The git config the command reads holds no credential URL and no `[include]` or
  `[includeIf]` section. The git dir is found the way git finds it: named by
  `--git-dir`, or by walking up from the `-C` folder (or `cwd`), where each folder is
  checked for a `.git` folder, then a `.git` file (`gitdir: ...`, a worktree or
  submodule), then for being a bare repo itself (it has `HEAD` and `config`; so a cwd
  inside `app.git` and `git -C app.git` are covered). The files read: `config` in the
  common dir (through `commondir` for a linked worktree); `config.worktree` in the
  worktree's git dir and in the common dir; `~/.gitconfig`; `$XDG_CONFIG_HOME/git/config`
  (default `~/.config/git/config`); and the system configs `/etc/gitconfig`,
  `/usr/local/etc/gitconfig`, `/opt/homebrew/etc/gitconfig` and the Apple Command Line
  Tools and Xcode `share/git-core/gitconfig`. Missing files are skipped; any other read
  error blocks.

**A credential URL** has userinfo with a password (`scheme://user:password@`, any scheme)
or a lone token with http, https, ftp or ftps (`https://token@host`). `ssh://git@host` and
`git@host:path` are user names, not credentials.

**Secret variable names.** A name is secret when one of its `_`-separated parts, in any
letter case, is one of `TOKEN`, `TOKENS`, `SECRET`, `SECRETS`, `PASSWORD`, `PASSWORDS`,
`PASSWD`, `PASS`, `PASSPHRASE`, `CREDENTIAL`, `CREDENTIALS`, `CREDS`, `KEY`, `KEYS`,
`APIKEY`, `PAT`, `DSN` (`SECRET_NAME_PARTS` in `credential-print.mjs`). So `GH_TOKEN`,
`AWS_SECRET_ACCESS_KEY` and `DB_PASSWORD` are secret; `TOKENIZER_PATH`, `KEYBOARD_LAYOUT`
and `SECRETARY` are not. The domain settings have no list of secret variable names yet,
so this built-in rule applies in every domain.

**Limits.** Not on the list, so not caught: `echo $GH_TOKEN` and other shell expansions
of a secret variable, and secret names the part rule misses (`DATABASE_URL`, `GHTOKEN`):
both v1.1 follow-ups, with a domain key for secret names; `export -p`, `set`,
`declare -x`; a bare `env` / `printenv` after a prefix not in step 6; a shell or `xargs`
reading the command from a pipe (`echo 'gh auth token' | sh`; a here-document or
here-string is checked, step 5) or from a file; command
strings run by other tools (`watch '...'`, `ssh host '...'`, `python -c`, `node -e`); reading a
credential helper's store file directly (list it in `never_read`); `gh api` calls that
echo a token; scripts that print a credential. Commands built to get around the hook,
outside the threat model (our own agents' mistakes): brace expansion
(`gh auth {token,}`), `xargs` appending words from stdin (`echo token | xargs gh auth`),
aliases defined earlier or stored in a config (`gh alias set`, a git `alias.*` key in a
file). A stored secret under a git config key whose name has none of the words above
(`credential`, `extraheader`, `pass`, `token`, `secret`, `url`, `http`, `proxy`). The real boundary is a scoped credential
per domain (decision 2026-11-11, T14).

## no-ai-attribution

**Where it looks.** Only at text that becomes a commit, pull request or issue:

- Bash commands containing `git commit` (global options such as `-C dir` allowed before
  `commit`) or `gh pr|issue create|edit|comment|review|merge|close|reopen`: the whole
  command text, plus the contents of every file named with `-F`, `--file` or
  `--body-file` in those commands (`-` means stdin, which is in the command text). A
  message file that can't be read blocks the call.
- MCP tools (`mcp__<server>__<tool>`) whose tool name has a verb (create, update, add,
  edit, merge, submit, post, reply, push, write, comment, close, reopen) and a noun
  (issue, pull, pr, comment, review, commit, ticket, discussion, file, context, and their
  plurals) as words: the string values under the keys `title`, `body`, `message`,
  `commit_message`, `commit_title`, `description`, `comment`, `comments`, `text`,
  `subject`, at any depth. Values under `content` (file contents) are never checked.

Everything else is not checked: code written with Write or Edit, other shell commands,
other MCP tools. Code may mention any of these words freely.

**Blocked forms.** Letter case and spacing don't matter; Markdown or quotes may sit
between a phrase and the name.

1. A `Co-authored-by:` trailer whose value (to the end of its line) contains an AI name,
   the word `AI` or `LLM` in capitals, or an address at an AI vendor domain.
2. Each of these phrases followed by an AI name or a generic AI name:
   `Generated with`, `Generated by`, `Generated using`, `Written by`, `Written with`,
   `Written using`, `Authored by`, `Co-authored with`, `Co-written with`,
   `Co-written by`, `Created with`, `Created by`, `Created using`, `Drafted by`,
   `Drafted with`, `Drafted using`, `Made with`, `Built with`, `Assisted by`,
   `With help from`, `With the help of`.
3. A self-description: `This` + one of commit, change, changeset, patch, PR, pull
   request, issue, comment, description, message, code, review + `was`, `is` or
   `has been` + optionally fully, partly, partially, mostly or entirely + generated,
   written, created, drafted, authored or produced + `by`, `with` or `using` + an AI name
   or a generic AI name.

**AI names** (whole words): Claude Code, Claude, Anthropic, ChatGPT, GPT models
(`GPT-4`, `GPT4o`, `GPT-5.1`, ...), OpenAI, Codex, GitHub Copilot, Copilot, Gemini, Bard,
Cursor, Devin, Aider, Amazon Q, CodeWhisperer, Tabnine, Codeium, Windsurf, Cody, Llama,
Mistral, Grok, DeepSeek, Qwen. **Generic AI names** (forms 2 and 3 only): `AI` or `LLM`
in capitals, optionally preceded by "an" and followed by assistant, model, agent or tool;
"a language model"; "a large language model". **AI vendor domains** (form 1):
anthropic.com, openai.com, cursor.com, cursor.sh, cognition.ai, devin.ai, aider.chat,
codeium.com, windsurf.com, tabnine.com, and their subdomains.

A `Co-authored-by:` trailer naming a person, "generated with" followed by a tool that
isn't an AI, and a sentence that mentions an AI without one of these phrasings are all
allowed.

**Limits.** Commits whose message is written in an editor, or built at run time
(`-m "$(cat file)"`, a variable), are not seen; nor is `gh api`. A person whose name is
on the AI name list (say, a co-author called Claude) is blocked in forms 1 and 2. A
command that only mentions `git commit` inside a string is still checked.
