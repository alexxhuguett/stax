# Commands

Values in `<angle brackets>` are literal values you found in an earlier step: write them
out in full in every command. Shell variables do not carry over between commands, and
git is always run as a plain command of its own (never inside `$(...)` or backticks),
because the command hooks block git in a substitution.

## Setup

1. Run `git rev-parse --path-format=absolute --git-common-dir`. An error means no git
   repository: stop with `explore: not in a git repository; run explore from the project's repo`.
   Otherwise `<main>` is the printed path without its last part (`/src/example-app/.git`
   gives `/src/example-app`), so every worktree resolves to the same project.
2. The settings files, read in this order (decision P5); the first that sets a key wins:
   - `<main>/.stax/config.yml`, else `<config dir>/stax/projects/<folder name of main>.yml`
     (`<config dir>` below);
   - `defaults.docs` in `<config dir>/stax/domain.yml`;
   - the defaults: `docs.location: repo`, `docs.path: docs`, `branches.integration: dev`.

   `<config dir>` is `$CLAUDE_CONFIG_DIR` if set, else `~/.claude`. <!-- cc -->

3. Parse each file that exists with the stax YAML reader, never by eye, so a value
   outside the subset stops here instead of being misread. It prints JSON; read
   `docs.location`, `docs.path` and `branches.integration` from it (`null` counts as not
   set). A parse error stops with `explore: <file>: line N: <reason>`.
<!-- cc:begin -->
   ```sh
   node --input-type=module -e 'import fs from "node:fs"; const { parseYaml } = await import(process.argv[2]); try { console.log(JSON.stringify(parseYaml(fs.readFileSync(process.argv[1], "utf8")))); } catch (e) { console.error(`${process.argv[1]}: ${e.message}`); process.exit(1); }' "<file>" "${CLAUDE_PLUGIN_ROOT}/scripts/lib/yaml.mjs"
   ```
<!-- cc:end -->
4. Check the integration branch exists: `git -C <main> rev-parse --verify --quiet <integration branch>`.
   If it prints nothing, stop and say which branch is missing, so no prototype starts
   from a guessed base.

## Names

- `<slug>`: 2 to 4 lowercase words naming the subject of the question, joined by `-`,
  ASCII letters and digits only, at most 40 characters (`order-search`, not
  `how-should-support-staff-find-an-order`). It names the branches and the folder, so
  keep it short and stable for the whole session.
- `<date>`: today in UTC, `YYYY-MM-DD`.
- `<notes>`: `<main>/<docs.path>/explore/<date>-<slug>`. If that folder exists from a
  different question, choose another slug; never mix two questions in one folder.
- Letters: list the taken ones with `git -C <main> branch --all --list "*proto/<slug>-*"`.
  Start at the first letter not taken (`a` on a new slug), so a new round never reuses
  a branch name.

## The runtime

Jobs go through the runtime CLI, `RT` below. Find its folder once, as `/ax:status` does,
and pass it to every call, so this session and the runner use the same queue:

<!-- cc:begin -->
```sh
node "${CLAUDE_PLUGIN_ROOT}/skills/status/scripts/status.mjs" where
```
<!-- cc:end -->

Take `runtime_dir` and `settings_file` from its JSON. `RT` is `node
"<plugin root>/scripts/runtime.mjs"` followed by the command, then `--runtime-dir
'<runtime_dir>'` and, when `settings_file` is not `null`, `--config '<settings_file>'`.
Write briefs to files in a new temporary folder `<briefs>` (`mktemp -d`, outside the
repo), one per job, so no brief lands in a commit.

## Research job

The brief is the question, the scope (files, libraries or sites to read) and the report
form: "a source for every claim (file and line, or URL and section); say plainly what
you could not find". Queue it with an id `research-<slug>[-<n>]`, profile `light`:

```sh
RT queue --kind research --id research-order-search --brief <briefs>/research.md --profile light
```

The runtime launches it with the researcher's definition (read-only tools) when it
supports that; until then the brief starts with the researcher's rules: "Edit nothing,
run nothing that changes files, start no other agents." Wait until `RT status --json`
shows it `finished` with outcome `ok`, then read its answer with `RT result
research-order-search`; with a runtime that has no `result` command, it is the `result`
field of `<runtime_dir>/out/research-order-search.json`. A job that failed is reported
as "research failed: <outcome>"; never answer it yourself in its place.

## Queue the prototypes

For each letter, in `<main>`:

```sh
git -C <main> worktree add -b proto/<slug>-<letter> <main>-proto/<slug>-<letter> <integration branch>
```

Then, as its own command:

```sh
RT queue --kind prototype --id prototype-<slug>-<letter> --brief <briefs>/<letter>.md --branch proto/<slug>-<letter> --worktree <main>-proto/<slug>-<letter> --profile cpu
```

`<base commit>` in the brief is `git -C <main> rev-parse <integration branch>`. The
runtime refuses a brief that still holds a placeholder or names another branch, so fill
every `<...>` of prototype-brief.md first. The job runs in its worktree on its
branch; it never sees the others.

## Check a prototype

When `RT status --json` shows `prototype-<slug>-<letter>` as `finished` with outcome
`ok` (any other end is a failed prototype, with that outcome as its reason):

```sh
git -C <main> log -1 --format=%H proto/<slug>-<letter>
git -C <main> merge-base --is-ancestor <integration branch> proto/<slug>-<letter>
git -C <main> diff --stat <integration branch>...proto/<slug>-<letter>
git -C <main> show proto/<slug>-<letter>:proto-note.md
```

The first gives the commit; the second must exit 0 (built on the current integration
branch); the third's last line gives the "Size of change" row; the fourth is the note,
which must have every section of the template. Otherwise mark the prototype failed with
what is missing.

## Save the notes

1. Screenshots first, when the note lists any:
   `mkdir -p <notes>/<letter>-shots` then `cp <worktree>/proto-shots/*.png <notes>/<letter>-shots/`.
2. Each note: `write note` to `<notes>/<letter>-<approach>.md`, where `<approach>` is the
   approach name in lowercase joined by `-` (`b-search-page.md`), with the text of the
   branch's `proto-note.md`, screenshot links pointing at `<letter>-shots/`. Re-read it; a difference
   is a lost edit, so stop and report.
3. The comparison: `write note` to `<notes>/comparison.md`, then re-read it.

With `docs.location: repo` (the default), `write note` is writing the whole file and
reading it back. With any other docs location, the notes go there through the docs
adapter (the internal `tickets` skill routes the verb). Shape takes a local `.md` path, so
in that case say to shape from the prototype's branch instead:

`/ax:shape proto/<slug>-<letter>` <!-- cc -->

The notes stay uncommitted; say which files were written.

## Clean up

```sh
git -C <main> worktree remove <worktree path>
git -C <main> worktree prune
git -C <main> branch --list "proto/<slug>-*"
```

- Never `--force`: a refusal means uncommitted work in that worktree. Leave it, and
  report the path and what `git -C <worktree path> status --short` shows.
- Keep every branch. Give the owner the delete command for the ones not picked
  (`git -C <main> branch -D proto/<slug>-a`) and run it only when the owner asks.
