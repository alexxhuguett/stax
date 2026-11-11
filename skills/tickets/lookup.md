# Lookup: settings and adapter

Commands for steps 1 to 4 of the tickets skill. They follow `docs/contracts/config.md`
("Where a session is", "Lookup order") in the stax plugin. Run them in one shell; each
block uses the variables the earlier ones set.

## Context

<!-- cc:begin -->
```sh
MAIN="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs")" || echo "tickets: no project here (not in a repository); run this from the project's repo" >&2
PROJECT="$(basename "$MAIN")"
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
```
<!-- cc:end -->

- `MAIN` is the main checkout, also when you run from a ticket worktree, so that every
  worktree resolves to the same project and the same tickets folder. The stax script
  `scripts/main-checkout.mjs` asks git for it inside node, because the command hooks
  block git inside a shell command substitution but not a `node` one.
- `PROJECT` is the folder name of the main checkout. If the project settings set
  `project`, that name is used for the run folder only; the per-project settings file is
  still looked up as `<CFG>/stax/projects/$PROJECT.yml` (`config.md`: `<repo>.yml`).
- `CFG` is the Claude config dir of this session, one per domain (for example
  `~/.claude-example-work`). Its `stax/adapters/` folder holds the company adapters.

## Settings files

```sh
REPO_CFG="$MAIN/.stax/config.yml"
HOME_CFG="$CFG/stax/projects/$PROJECT.yml"
DOMAIN_CFG="$CFG/stax/domain.yml"
ls -1 "$REPO_CFG" "$HOME_CFG" "$DOMAIN_CFG" 2>/dev/null
```

Parse each file that exists with the stax YAML reader, never by eye, so that a value
outside the subset fails here instead of being misread:
<!-- cc:begin -->
```sh
node --input-type=module -e 'import fs from "node:fs"; const { parseYaml } = await import(process.argv[2]); try { console.log(JSON.stringify(parseYaml(fs.readFileSync(process.argv[1], "utf8")))); } catch (e) { console.error(`${process.argv[1]}: ${e.message}`); process.exit(1); }' "$REPO_CFG" "${CLAUDE_PLUGIN_ROOT}/scripts/lib/yaml.mjs"
```
<!-- cc:end -->

Use the same command with `"$HOME_CFG"` or `"$DOMAIN_CFG"` in place of `"$REPO_CFG"`.
It is one command, not a shell function, because the command hooks can't read a
function definition and block it.

It prints the file as JSON. A parse error prints `<file>: line N: <reason>` and exits 1:
stop with `tickets: <file>: line N: <reason>`, so that no verb runs on half-read settings.
Read the keys below from the JSON; a key that is absent or `null` is not set.

Which project file counts: `REPO_CFG` if it exists, else `HOME_CFG`. When both exist,
use `REPO_CFG` and say `tickets: using <REPO_CFG>; ignoring <HOME_CFG>`.

## Keys this skill reads

| Key | From | Default |
|---|---|---|
| `tracker.adapter` | project file, else `defaults.tracker` in `domain.yml` | `plain-files` |
| `tracker.space` | project file | none (`github-issues` stops without it) |
| `tracker.tickets_folder` | project file | `work/tickets` |
| `docs.location`, `docs.path`, `docs.start_here`, `docs.decisions`, `docs.handoffs` | project file, else `defaults.docs` in `domain.yml` | as in `config.md` |
| `identity.github` | `domain.yml` only | none (`github-issues` stops without it) |
| `branches.integration`, `branches.production` | project file | `dev`, `main` |

A key set to `null` counts as not set, so the next layer applies (`config.md`, Rules).

## Adapter file

<!-- cc:begin -->
`AFILE` depends on the name resolved in step 2: for `plain-files` or `github-issues` it
is `${CLAUDE_PLUGIN_ROOT}/adapters/<name>/ADAPTER.md`, for any other name
`$CFG/stax/adapters/<name>/ADAPTER.md`.

```sh
AFILE="${CLAUDE_PLUGIN_ROOT}/adapters/plain-files/ADAPTER.md"   # or "$CFG/stax/adapters/<name>/ADAPTER.md"
test -f "$AFILE" || echo "tickets: adapter <name> not found at $AFILE; run /ax:onboard" >&2
```
<!-- cc:end -->

A printed `not found` line stops the run (step 3 of the skill). There is no `case` or
`{ ...; }` group here, because the command hooks can't read those and block them.

The built-in names always resolve to the plugin, so that a company folder with the same
name can never replace a built-in adapter without the owner knowing. A docs adapter
named by `docs.location` (anything but `repo`) is found the same way under
`$CFG/stax/adapters/`.

## Plain-files guard

<!-- cc:begin -->
```sh
DIR="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs" --tickets)"
test -d "$DIR" || echo "missing tickets folder: $DIR"
```
<!-- cc:end -->

`--tickets` prints `<MAIN>/<tracker.tickets_folder>` (default `work/tickets`), read from
the same project file as above, so that the guard and the adapter use one folder.

When plain files is the tracker and `$DIR` does not exist, stop (the message is in step
4 of the skill). A missing folder means the project was never set up for stax, and the
tickets script would fail on the first verb anyway. Do not create the folder: only
onboarding or Shape creates tickets.
