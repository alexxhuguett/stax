# Safety hooks: content

Two safety hooks (P4, W12): **never-read** keeps agents away from secret files and from
shell commands that print a stored credential, and **no-ai-attribution** keeps AI attribution out of commit, pull request and issue text.

**These hooks are guardrails, not a sandbox.** They match text: paths in tool input and
the raw text of shell commands. They stop the ordinary ways an agent reaches a secret or
writes an attribution line, so that an honest mistake is caught. A determined command can
evade a text match (a path built from variables, a glob that doesn't spell the name, an
encoded string, a script that reads the file, a symlink). Real isolation needs OS-level
controls such as file permissions or a sandboxed user; these hooks don't provide it.

## Registration (done in `hooks/hooks.json` by T40)

| Hook | Event | Matcher | Command |
|---|---|---|---|
| never-read | `PreToolUse` | `Read\|Grep\|Glob\|Bash` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-content/never-read.mjs"` |
| no-ai-attribution | `PreToolUse` | `^(Bash\|mcp__.*)$` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/safety-content/no-ai-attribution.mjs"` |

The second matcher is a regular expression (Claude Code reads a matcher with characters
other than letters, digits, `_`, `-`, spaces, `,` and `|` as an unanchored regex), so it is
anchored to keep tools such as `BashOutput` out.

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
password, a credential helper's answer) into the transcript, where it would end up in
logs and evidence. This list is the **accepted grammar**: each form below is blocked, and
each near-miss is allowed; a form not on the list is not caught (see "Limits").

**How a command is read.** The raw text is cut into simple commands at `&&`, `||`, `;`,
`|`, `&`, newlines, `(`, `)`, `{`, `}`, backticks and `$(`, so a form inside a pipeline,
a list or a command substitution is found. Quotes and backslashes are dropped from each
word. Before the command name, `VAR=value` assignments and `sudo`, `command`, `exec`,
`nohup`, `time`, `builtin`, `if`, `then`, `else`, `elif`, `do`, `while`, `until`, `!` are
skipped. The command name is matched by its last path part (`/opt/homebrew/bin/gh` is
`gh`). A word such as `gh` that is only an argument (`echo "gh auth token"`) is not a
command.

| # | Blocked | Allowed near-misses |
|---|---|---|
| 1 | `gh auth status` with `--show-token`, `--show-token=<anything but false>`, or `-t` alone or in a cluster of short flags before `h` (`-at`) | `gh auth status`, `gh auth status -h <host>`, `--show-token=false`, `gh auth login`, `gh auth refresh`, `gh issue create -t ...` |
| 2 | `gh auth token`, with any options | `gh auth token --help`; any gh form with `--help` |
| 3 | `git credential fill`; `git credential-<helper> get` (`credential-osxkeychain`, `credential-store`, `credential-manager`, ...); git global options (`-C`, `-c`, `--git-dir`, ...) may come first | `git credential approve`, `git credential reject`, `git credential-cache exit`, `--help` |
| 4 | `git config` reading a credential key: `credential` or `credential.*` (URL-scoped ones such as `credential.https://example.org.username` included) or any key ending in `.extraheader` (where CI keeps an `Authorization` header), by `--get`, `--get-all`, `--get-urlmatch`, `get` (with `--all`, `--url`), or the one-argument form `git config <key>`; `--get-urlmatch http <url>`; `--get-regexp` / `get --regexp` whose pattern matches a credential or extraheader key, is missing, or is not a valid pattern; `git config --list`, `-l` and `git config list`, which print every key | writing or unsetting those keys (`git config credential.helper store`, `--unset`, `set`, `unset`); reading other keys (`user.name`, `remote.origin.url`); `--get-regexp '^user\.'`; `--help` |
| 5 | `printenv` naming a secret variable; bare `printenv` and bare `env` (options and `VAR=value` only, no command), which print every variable | `printenv HOME`, `printenv TOKENIZER_PATH`, `env FOO=bar npm test` and `env -u GH_TOKEN npm test` (the command after `env` is checked itself), `--help`, `--version` |

**Secret variable names.** A name is secret when one of its `_`-separated parts, in any
letter case, is one of `TOKEN`, `TOKENS`, `SECRET`, `SECRETS`, `PASSWORD`, `PASSWORDS`,
`PASSWD`, `PASS`, `PASSPHRASE`, `CREDENTIAL`, `CREDENTIALS`, `CREDS`, `KEY`, `KEYS`,
`APIKEY`, `PAT`, `DSN` (`SECRET_NAME_PARTS` in `credential-print.mjs`). So `GH_TOKEN`,
`AWS_SECRET_ACCESS_KEY` and `DB_PASSWORD` are secret; `TOKENIZER_PATH`, `KEYBOARD_LAYOUT`
and `SECRETARY` are not. The domain settings have no list of secret variable names yet,
so this built-in rule applies in every domain.

**Limits.** Not on the list, so not caught: `echo $GH_TOKEN` and other shell expansions
of a secret variable; `export -p`, `set`, `declare -x`; `git remote -v`,
`git remote get-url` and `git config --get remote.<name>.url` (a token embedded in a
remote URL is printed; keep tokens out of remote URLs and use a credential helper);
reading a credential helper's store file directly (list it in `never_read`); `gh api`
calls that echo a token; scripts that print a credential. The real boundary is a scoped
credential per domain (decision 2026-11-11, T14).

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
