# Commands

Shell blocks for the onboarding steps. Shell variables do not carry over between
commands, so start every shell with the "Context" block; otherwise a later block runs
with empty paths.

## Context

**git and gh commands are written literally:** no variables, `$(...)`, pipes or env
prefixes in them, and nothing else in the same command that contains them. The
safety hooks block any other shape, so a clever one-liner fails where a plain command
works.

```sh
git rev-parse --path-format=absolute --git-common-dir
```

The main checkout `MAIN` is the parent of the printed folder (`/src/example-app/.git`
gives `/src/example-app`), also from a worktree, so settings land where every session
of the project finds them. `REPO` is its folder name. Then, in commands without git or
gh, start each shell with the values you just read:
<!-- cc:begin -->
```sh
MAIN=/src/example-app; REPO=example-app
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"; AX="${CLAUDE_PLUGIN_ROOT}"
DOMAIN_CFG="$CFG/stax/domain.yml"; REPO_CFG="$MAIN/.stax/config.yml"; HOME_CFG="$CFG/stax/projects/$REPO.yml"
printf 'config dir %s\n' "$CFG"; ls -1 "$DOMAIN_CFG" "$REPO_CFG" "$HOME_CFG" 2>/dev/null
```
<!-- cc:end -->

- Which files exist decides the run: no `DOMAIN_CFG` starts domain setup; a project file
  makes this a re-run. When both `REPO_CFG` and `HOME_CFG` exist, the repo file wins
  (`config.md`); say so, and offer to remove the other once the run is done.
- **Blocked before the first settings exist.** Inside a repo with no project settings the
  always-stop hook blocks every shell command, since it can't know the deploy list. If
  that happens, say so and ask: "Create a minimal settings file
  (`<cfg>/stax/projects/<repo>.yml`, just `version: 1`) so commands can run? Question 1
  then decides where the real settings live. Recommended: yes." Write it with the file
  tool, not the shell, and only on yes.

## Read the repo

Read only; never open env files or anything the never-read list matches. Run each line
as its own command:

```sh
git -C /src/example-app remote -v
git -C /src/example-app branch -a --format='%(refname:short)'
git -C /src/example-app symbolic-ref --short refs/remotes/origin/HEAD
git -C /src/example-app ls-files --others --ignored --exclude-standard --directory
```

Then read the README, `CLAUDE.md` or `AGENTS.md`, the package scripts or Makefile and the
CI workflow files, for the commands that install, start, test and deploy.

## Read existing settings

Parse with the stax YAML reader, never by eye, so a value outside the subset stops
here instead of being misread as the recommended answer:
<!-- cc:begin -->
```sh
node --input-type=module -e 'import fs from "node:fs"; import { pathToFileURL } from "node:url"; const { parseYaml } = await import(pathToFileURL(process.argv[2])); try { console.log(JSON.stringify(parseYaml(fs.readFileSync(process.argv[1], "utf8")))); } catch (e) { console.error(`${process.argv[1]}: ${e.message}`); process.exit(1); }' "$DOMAIN_CFG" "$AX/scripts/lib/yaml.mjs"
```
<!-- cc:end -->

For another settings file, put its path (`"$REPO_CFG"`, `"$HOME_CFG"`) in place of
`"$DOMAIN_CFG"`. No shell function: the command hooks can't read one and block it.

A parse error stops onboarding with the file and line: the owner fixes it first, so a
broken file is never silently replaced.

## Stage

```sh
STAGE="$(mktemp -d)"; mkdir -p "$STAGE/repo" "$STAGE/domain"; echo "$STAGE"
```

Note the printed path and set `STAGE` to it in every later shell, with the Context
values, so all steps draft into the same folder. Write every file into `$STAGE` at the
paths in [files.md](files.md). For a file that
already exists (a re-run, `CLAUDE.md`, `.gitignore`), copy it into `$STAGE` first and
edit the copy, so the diff shows only what onboarding changes.

## Check

Every staged settings file must pass before it is shown, so the owner never approves a
file the hooks would reject:
<!-- cc:begin -->
```sh
node "${CLAUDE_SKILL_DIR}/scripts/check-settings.mjs" domain "$STAGE/domain/domain.yml"
node "${CLAUDE_SKILL_DIR}/scripts/check-settings.mjs" project "$STAGE/repo/.stax/config.yml"
node "${CLAUDE_SKILL_DIR}/scripts/check-settings.mjs" machine "$STAGE/domain/machine.yml"
```
(or `"$STAGE/domain/projects/$REPO.yml"` when P1 put the settings in the domain)
<!-- cc:end -->

Exit 0 prints `ok <file>`. Exit 1 prints one `<file>: <key>: <problem>` line each: fix the
staged file and check again. It checks the stax YAML subset, every key and value type of
`config.md`, and refuses a domain-only key in a project file and anything but machine keys
in the machine file (checked only when one is staged).

## Diff

The skill's script walks the staged files, so no shell function, subshell or loop is
needed (the command hooks block those):
<!-- cc:begin -->
```sh
node "${CLAUDE_SKILL_DIR}/scripts/stage.mjs" diff "$STAGE/repo" "$MAIN"
node "${CLAUDE_SKILL_DIR}/scripts/stage.mjs" diff "$STAGE/domain" "$CFG/stax"
```
<!-- cc:end -->

Each existing file gets a `diff -u` against its staged copy; a new one gets
`new file: <path>` and its whole text. A non-zero exit is a failure: report it and stop.
No output means nothing to change: say "Settings are up to date" and skip the install.

## Install

Only after the owner's yes to the diff it installs:

<!-- cc:begin -->
```sh
node "${CLAUDE_SKILL_DIR}/scripts/stage.mjs" install "$STAGE/repo" "$MAIN"
node "${CLAUDE_SKILL_DIR}/scripts/stage.mjs" install "$STAGE/domain" "$CFG/stax"
```
<!-- cc:end -->

Each copied file prints `installed <path>`; a non-zero exit is a failure: report it and
stop.

Then re-run the "Check" block on the installed settings files, so a copy that went wrong
is caught before anything reads them.

## Skill shell lines

All three use the skill's script, which prints only fixed words, names and paths: never
a line of a skill and never a value from a settings file (one can hold credentials in
its `env` block).

**Scan** the user, project and installed plugin skills (the locations of the Claude Code
skills docs) for shell lines, so the owner sees exactly which skills the setting would
stop before choosing:
<!-- cc:begin -->
```sh
node "${CLAUDE_SKILL_DIR}/scripts/skill-shell.mjs" scan --config "$CFG" --plugins "${CLAUDE_CODE_PLUGIN_CACHE_DIR:-$CFG/plugins}" --project "$MAIN"
```
<!-- cc:end -->

It first names what it covered (`scanned: ...`, `absent: ...`, `not scanned: ...`), then
one line per finding: `uses <source> <name> <path>`, `unreadable <source> <name> <path>`
or `not checked: <path> (<why>)` for anything it could not read or does not recognise.
It ends with `none found in those locations` or a `found:` count. Show the findings and
the last line as printed, and the coverage lines when asked. An `unreadable` or
`not checked` entry may use shell lines too, so say so; never open it to look.

**Check** the setting in each settings file. Each prints one word: `true`, `false`,
`not set`, `no file`, `not valid JSON`, `invalid` (any value that is not a boolean) or
`unreadable` (also anything that is not a regular file):
<!-- cc:begin -->
```sh
node "${CLAUDE_SKILL_DIR}/scripts/skill-shell.mjs" get "$CFG/settings.json" "$MAIN/.claude/settings.json" "$MAIN/.claude/settings.local.json"
```
<!-- cc:end -->

**Set** it, only after the owner's `on` and then `yes`. It keeps every other key
(rewritten with two-space indents), creates the file if it is missing, and stops without
writing if the file is not valid JSON or not a JSON object, so a hand-edited file is
never overwritten:
<!-- cc:begin -->
```sh
node "${CLAUDE_SKILL_DIR}/scripts/skill-shell.mjs" set "$CFG/settings.json"
```
<!-- cc:end -->

A non-zero exit is a failure: report it and stop. Then run the check again; it must
print `true` for the user settings file.
