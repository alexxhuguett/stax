# Commands

Shell blocks for steps 1 and A.2 of the write-docs skill. Run them in one shell, in this
order; each block uses the variables the earlier ones set. Every block stops with a
`write-docs:` message and a non-zero exit when something is wrong, so a step never goes
on with a guessed value.

## Settings

Where the project, its run folder and its docs are (`config.md` and `run-folder.md` in
the stax contracts). Every worktree of a repo resolves to the same main checkout, so a
worker and the coordinator read the same run log and the same settings.

<!-- cc:begin -->
```sh
MAIN="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs")" || echo "write-docs: not in a repository; run this from the project's repo" >&2
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
```
<!-- cc:end -->

The stax script `scripts/main-checkout.mjs` asks git for the main checkout inside node,
because the command hooks block git inside a shell command substitution but not a `node`
one. A printed `write-docs:` line stops the step.

Then read the settings with the stax YAML reader, never by eye, so a value outside the
subset fails here instead of being misread. The project file is `MAIN/.stax/config.yml`
if it exists, else `CFG/stax/projects/<main checkout folder>.yml`; `defaults.docs` in
`CFG/stax/domain.yml` fills docs keys the project file leaves unset; `null` means unset.

<!-- cc:begin -->
```sh
SETTINGS="$(node --input-type=module -e '
import fs from "node:fs"; import path from "node:path"; import { pathToFileURL } from "node:url";
const [main, cfg, home, root] = process.argv.slice(1);
const { parseYaml } = await import(pathToFileURL(root + "/scripts/lib/yaml.mjs"));
const die = (m) => { console.error(`write-docs: ${m}`); process.exit(1); };
const load = (f) => { if (!fs.existsSync(f)) return null; try { return parseYaml(fs.readFileSync(f, "utf8")) ?? {}; } catch (e) { die(`${f}: ${e.message}`); } };
const folder = path.basename(main);
const repoFile = path.join(main, ".stax/config.yml"), homeFile = path.join(cfg, "stax/projects", folder + ".yml");
const proj = load(repoFile) ?? load(homeFile) ?? {};
const dom = load(path.join(cfg, "stax/domain.yml")) ?? {};
const get = (o, ...ks) => { for (const k of ks) { if (o === null || typeof o !== "object" || !Object.hasOwn(o, k)) return null; o = o[k]; } return o; };
const pick = (...vals) => vals.find((v) => v !== null && v !== undefined) ?? null;
const SEG = "[A-Za-z0-9_][A-Za-z0-9._-]*";
const rel = (key, v, md) => { const s = String(v).replace(/\/+$/, ""); if (!new RegExp(`^${SEG}(?:/${SEG})*$`).test(s) || (md && !s.endsWith(".md"))) die(`setting ${key} is ${JSON.stringify(v)}: expected a relative path of plain folder names${md ? " ending in .md" : ""}`); return s; };
const location = pick(get(proj, "docs", "location"), get(dom, "defaults", "docs", "location"), "repo");
const docsPath = rel("docs.path", pick(get(proj, "docs", "path"), get(dom, "defaults", "docs", "path"), "docs"), false);
const startHere = rel("docs.start_here", pick(get(proj, "docs", "start_here"), docsPath + "/start-here.md"), true);
const decisions = rel("docs.decisions", pick(get(proj, "docs", "decisions"), docsPath + "/decisions.md"), true);
const handoffs = rel("docs.handoffs", pick(get(proj, "docs", "handoffs"), location === "repo" ? "work/handoffs" : docsPath + "/handoffs"), false);
let run = get(proj, "run_folder");
if (run !== null) { run = String(run).replace(/^~(?=\/)/, home); if (!path.isAbsolute(run)) die(`setting run_folder is ${JSON.stringify(get(proj, "run_folder"))}: expected an absolute path or one starting with ~/`); }
else run = path.join(cfg, "stax/runs", String(pick(get(proj, "project"), folder)));
for (const [k, v] of Object.entries({ RUN: run, DOCS_LOCATION: location, DOCS_PATH: docsPath, START_HERE: startHere, DECISIONS: decisions, HANDOFFS: handoffs })) console.log(`${k}=${v}`);
' "$MAIN" "$CFG" "$HOME" "${CLAUDE_PLUGIN_ROOT}")" || exit 1
RUN="$(printf '%s\n' "$SETTINGS" | sed -n 's/^RUN=//p')"
DOCS_LOCATION="$(printf '%s\n' "$SETTINGS" | sed -n 's/^DOCS_LOCATION=//p')"
DOCS_PATH="$(printf '%s\n' "$SETTINGS" | sed -n 's/^DOCS_PATH=//p')"
START_HERE="$(printf '%s\n' "$SETTINGS" | sed -n 's/^START_HERE=//p')"
DECISIONS="$(printf '%s\n' "$SETTINGS" | sed -n 's/^DECISIONS=//p')"
HANDOFFS="$(printf '%s\n' "$SETTINGS" | sed -n 's/^HANDOFFS=//p')"
printf '%s\n' "$SETTINGS"
```
<!-- cc:end -->

`RUN` honours `run_folder` (a leading `~/` is the home folder) and `project`, so the
guard reads the run log the build actually writes. The docs values are the allow-list
the hand-off check uses (`handoff-input.md`).

## Guard

The last run-level line of the run log (`run-start`, `run-end`, or `paused`, `resumed`,
`stopped` with ticket `-`) must be `run-start` or `resumed`. A CR before the line end
is removed first, so a CRLF line such as `paused -` still counts. Continuation lines
(two leading spaces) and `#` lines are skipped, as the run-log contract says.

```sh
test -f "$RUN/run-log.md" || echo "write-docs: no active build run; shared docs are written inside a build run or by the owner" >&2
test -f "$RUN/run-log.md" && awk '{ sub(/\r$/, "") }
  /^#/ || /^  / || NF < 3 { next }
  $2 == "run-start" || $2 == "run-end" { last = $2 }
  ($2 == "paused" || $2 == "resumed" || $2 == "stopped") && $3 == "-" { last = $2 }
  END {
    if (last == "run-start" || last == "resumed") print "write-docs: active build run (" last ")"
    else { print "write-docs: no active build run; shared docs are written inside a build run or by the owner" > "/dev/stderr"; exit 1 }
  }' "$RUN/run-log.md"
```

It exits 1 unless the build run is active; a missing run log prints the same `no active
build run` line and exits 1. The decision is made inside `awk`, with no
shell `case`, because the command hooks can't read a `case` and block it.

## Hand-off check

Set `NOTE` to the hand-off note's path and `ID` to the ticket id, then run the block. It
uses the plugin's own hand-off validator (the one the "no finish without evidence" hook
uses), then reads `## Docs to update` by the grammar and the doc allow-list in
`handoff-input.md`, using the docs settings from the Settings block. Every path
comparison ignores letter case. With `docs.location: repo`, the main checkout is resolved
once with realpath, and so is the docs folder `docs.path` when it exists; both are
trusted, even when `docs.path` is itself a symlink. Below the docs folder (for a path
under it) or below the main checkout (for a start-here note or decision log outside it),
every existing part of the path is checked with lstat and any symlink (dangling or not)
is rejected, so no link can steer a write at code,
a hand-off note or a file outside the checkout. Printed paths use the spelling on disk,
and items naming one doc in different letter cases print the same path, so it gets one
write.

<!-- cc:begin -->
```sh
node --input-type=module -e '
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [note, id, root, docsPath, startHere, decisions, handoffs, location, main] = process.argv.slice(1);
const { validateHandoff, sections } = await import(pathToFileURL(root + "/hooks/agents/contracts.mjs"));
const { parseFrontmatter } = await import(pathToFileURL(root + "/scripts/lib/frontmatter.mjs"));
if (!docsPath || !startHere || !decisions || !handoffs || !location || !main) { console.error("write-docs: docs settings missing; run the Settings block first"); process.exit(1); }
let text;
try { text = fs.readFileSync(note, "utf8"); } catch { console.error(`write-docs: ${note}: cannot read the hand-off note`); process.exit(1); }
const fail = (msgs) => { for (const m of msgs) console.error(`write-docs: ${note}: ${m}`); process.exit(1); };
const problems = validateHandoff(text, { ticket: id });
if (problems.length) fail(problems);
const docs = sections(parseFrontmatter(text).body).find((s) => s.title === "Docs to update");
const lines = docs.lines.map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
if (lines.length === 1 && lines[0] === "None.") { console.log("[]"); process.exit(0); }
const SEG = "[A-Za-z0-9_][A-Za-z0-9._-]*";
const PATH = new RegExp(`^${SEG}(?:/${SEG})*\\.md$`);
const lc = (x) => x.toLowerCase();
const under = (p, dir) => lc(p).startsWith(lc(dir) + "/");
const placed = (p) => PATH.test(p) && !under(p, handoffs) && (lc(p) === lc(startHere) || lc(p) === lc(decisions) || under(p, docsPath));
const top = location === "repo" ? fs.realpathSync.native(main) : null;
const docsRoot = (() => { if (top === null) return null; try { return fs.realpathSync.native(path.join(top, docsPath)); } catch { return null; } })();
const walk = (p) => {
  let base = top, prefix = [], segs = p.split("/");
  const n = docsPath.split("/").length;
  if (docsRoot !== null && under(p, docsPath)) { base = docsRoot; prefix = docsPath.split("/"); segs = segs.slice(n); }
  let cur = base, gone = false; const names = [];
  for (const seg of segs) {
    if (!gone) {
      let entries;
      try { entries = fs.readdirSync(cur); } catch { return { error: "a part of it is not a folder" }; }
      const name = entries.find((e) => e === seg) ?? entries.find((e) => lc(e) === lc(seg));
      if (name === undefined) gone = true;
      else {
        cur = path.join(cur, name);
        if (fs.lstatSync(cur).isSymbolicLink()) return { error: `"${prefix.concat(names, name).join("/")}" is a symlink` };
        names.push(name); continue;
      }
    }
    names.push(seg);
  }
  return { doc: prefix.concat(names).join("/") };
};
const items = []; const bad = []; const seen = new Map();
const ITEM = /^- `([^`]+)`[:,] (\S.*)$/;
const reject = (p, why) => bad.push(`Docs to update: "${p}" is not a shared doc (${why}; allowed: ${startHere}, ${decisions}, or a .md file under ${docsPath}/ outside ${handoffs}/, with no symlink below the docs root); nothing written`);
for (const l of lines) {
  const m = ITEM.exec(l);
  if (m) {
    if (!placed(m[1])) { reject(m[1], "not on the allow-list"); continue; }
    if (top === null) { items.push({ doc: m[1], change: m[2] }); continue; }
    const w = walk(m[1]);
    if (w.error) { reject(m[1], w.error); continue; }
    const doc = seen.get(lc(w.doc)) ?? w.doc;
    seen.set(lc(doc), doc);
    items.push({ doc, change: m[2] });
  } else if (/^  \S/.test(l) && items.length) items[items.length - 1].change += " " + l.trim();
  else bad.push(`Docs to update: not an item or "None.": ${JSON.stringify(l)}`);
}
if (bad.length) fail(bad);
if (top === null && items.length) fail([`docs location "${location}" has no local files to check for symlinks, so no item can be checked; nothing written`]);
console.log(JSON.stringify(items, null, 2));
' "$NOTE" "$ID" "${CLAUDE_PLUGIN_ROOT}" "$DOCS_PATH" "$START_HERE" "$DECISIONS" "$HANDOFFS" "$DOCS_LOCATION" "$MAIN"
```
<!-- cc:end -->

On success it prints the items as JSON, `[]` for `None.`:

```json
[
  { "doc": "docs/architecture.md", "change": "the orders API now takes a `q` query parameter." }
]
```

On failure it prints one `write-docs: <note>: <problem>` line per problem and exits 1;
one bad item rejects the whole note, so it is never half-applied. Report those lines as
they are; never fix the note yourself, since it is the worker's.
