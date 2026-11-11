# Commands

Shell blocks for steps 1 and A.2 of the write-docs skill. Run them in one shell, in this
order; each block uses the variables the earlier ones set. Every block stops with a
`write-docs:` message and a non-zero exit when something is wrong, so a step never goes
on with a guessed value.

## Context

Where the project and its run folder are (`run-folder.md` and `config.md` in the stax
contracts). Every worktree of a repo resolves to the same main checkout, so a worker and
the coordinator read the same run log.

```sh
git rev-parse --git-dir >/dev/null 2>&1 || { echo "write-docs: not in a git repository; run this from the project's repo" >&2; exit 1; }
MAIN="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
RUN="$CFG/stax/runs/$(basename "$MAIN")"
```

If the project settings set `run_folder`, use that path as `RUN` instead; if they set
`project`, replace the last folder of `RUN` with it. Read both keys from the settings the
way the `tickets` skill does (stax YAML reader, never by eye), otherwise the guard looks
in the wrong folder and stops a real run.

## Guard

The last run-level line of the run log (`run-start`, `run-end`, or `paused`, `resumed`,
`stopped` with ticket `-`) must be `run-start` or `resumed`. Continuation lines (two
leading spaces) and `#` lines are skipped, as the run-log contract says.

```sh
LAST="$(awk '/^#/ || /^  / || NF < 3 { next }
  $2 == "run-start" || $2 == "run-end" { last = $2 }
  ($2 == "paused" || $2 == "resumed" || $2 == "stopped") && $3 == "-" { last = $2 }
  END { print last }' "$RUN/run-log.md" 2>/dev/null)"
case "$LAST" in
  run-start|resumed) echo "write-docs: active build run ($LAST)" ;;
  *) echo "write-docs: no active build run; shared docs are written inside a build run or by the owner" >&2; exit 1 ;;
esac
```

A missing run log prints nothing for `LAST`, so it stops the same way.

## Hand-off check

Set `NOTE` to the hand-off note's path and `ID` to the ticket id, then run the block. It
uses the plugin's own hand-off validator (the one the "no finish without evidence" hook
uses), then reads `## Docs to update` by the grammar in `handoff-input.md`.

<!-- cc:begin -->
```sh
node --input-type=module -e '
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const [note, id, root] = process.argv.slice(1);
const { validateHandoff, sections } = await import(pathToFileURL(root + "/hooks/agents/contracts.mjs"));
const { parseFrontmatter } = await import(pathToFileURL(root + "/scripts/lib/frontmatter.mjs"));
let text;
try { text = fs.readFileSync(note, "utf8"); } catch { console.error(`write-docs: ${note}: cannot read the hand-off note`); process.exit(1); }
const fail = (msgs) => { for (const m of msgs) console.error(`write-docs: ${note}: ${m}`); process.exit(1); };
const problems = validateHandoff(text, { ticket: id });
if (problems.length) fail(problems);
const docs = sections(parseFrontmatter(text).body).find((s) => s.title === "Docs to update");
const lines = docs.lines.map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
if (lines.length === 1 && lines[0] === "None.") { console.log("[]"); process.exit(0); }
const items = []; const bad = [];
const ITEM = /^- `([^`\s]+)`[:,] (\S.*)$/;
for (const l of lines) {
  const m = ITEM.exec(l);
  if (m) {
    const p = m[1];
    if (p.startsWith("/") || p.startsWith("~") || p.split("/").includes("..")) bad.push(`Docs to update: "${p}" must be a relative path inside the docs location`);
    else items.push({ doc: p, change: m[2] });
  } else if (/^  \S/.test(l) && items.length) items[items.length - 1].change += " " + l.trim();
  else bad.push(`Docs to update: not an item or "None.": ${JSON.stringify(l)}`);
}
if (bad.length) fail(bad);
console.log(JSON.stringify(items, null, 2));
' "$NOTE" "$ID" "${CLAUDE_PLUGIN_ROOT}"
```
<!-- cc:end -->

On success it prints the items as JSON, `[]` for `None.`:

```json
[
  { "doc": "docs/architecture.md", "change": "the orders API now takes a `q` query parameter." }
]
```

On failure it prints one `write-docs: <note>: <problem>` line per problem and exits 1.
Report those lines as they are; never fix the note yourself, since it is the worker's.
