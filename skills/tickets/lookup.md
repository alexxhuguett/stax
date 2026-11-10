# Lookup: settings and adapter

Commands for steps 1 to 4 of the tickets skill. They follow `docs/contracts/config.md`
("Where a session is", "Lookup order") in the stax plugin. Run them in one shell; each
block uses the variables the earlier ones set.

## Context

```sh
git rev-parse --git-dir >/dev/null 2>&1 || { echo "tickets: no project here (not a git repository); run this from the project's repo" >&2; exit 1; }
MAIN="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
PROJECT="$(basename "$MAIN")"
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
```

- `MAIN` is the main checkout, also when you run from a ticket worktree, so that every
  worktree resolves to the same project and the same tickets folder.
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
yaml_json() { node --input-type=module -e 'import fs from "node:fs"; const { parseYaml } = await import(process.argv[2]); try { console.log(JSON.stringify(parseYaml(fs.readFileSync(process.argv[1], "utf8")))); } catch (e) { console.error(`${process.argv[1]}: ${e.message}`); process.exit(1); }' "$1" "${CLAUDE_PLUGIN_ROOT}/scripts/lib/yaml.mjs"; }
yaml_json "$REPO_CFG"
```
<!-- cc:end -->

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
```sh
ADAPTER=plain-files   # the name resolved in step 2
case "$ADAPTER" in
  plain-files|github-issues) AFILE="${CLAUDE_PLUGIN_ROOT}/adapters/$ADAPTER/ADAPTER.md" ;;
  *) AFILE="$CFG/stax/adapters/$ADAPTER/ADAPTER.md" ;;
esac
test -f "$AFILE" || { echo "tickets: adapter $ADAPTER not found at $AFILE; run /ax:onboard" >&2; exit 1; }
```
<!-- cc:end -->

The built-in names always resolve to the plugin, so that a company folder with the same
name can never replace a built-in adapter without the owner knowing. A docs adapter
named by `docs.location` (anything but `repo`) is found the same way under
`$CFG/stax/adapters/`.

## Plain-files guard

```sh
DIR="$MAIN/work/tickets"   # "$MAIN/<tracker.tickets_folder>" when it is set
test -d "$DIR" || echo "missing tickets folder: $DIR"
```

When plain files is the tracker and `$DIR` does not exist, stop (the message is in step
4 of the skill). A missing folder means the project was never set up for stax, and the
tickets script would fail on the first verb anyway. Do not create the folder: only
onboarding or Shape creates tickets.
