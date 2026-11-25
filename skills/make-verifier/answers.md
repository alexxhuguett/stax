# The answers file (verify.json)

`verify.json` holds every fact the generated verify skill needs. It is the only input of
`render.mjs render`, it is copied into the skill folder, and the generated `helpers.mjs`
reads it at run time. Every key is required; use `null`, `[]` or `{}` when a key does not
apply. The exception is `rules`, `backend` and `frontend`, added later: a `verify.json`
written before them still renders (their parts of `sides.md` then say "not set up"), but
make-verifier always writes all three on a re-run. Unknown keys, missing keys and secret-looking values are rejected with the field
named, so that a wrong guess fails at render time instead of in a verifier run.

## Fields, where to find them, and what to ask

"Infer" means read it from the repo; "Ask" means it is a question for the owner when the
repo doesn't settle it. The recommended answer is what you offer with the question.

### How to ask

With the `AskUserQuestion` tool, up to 4 fields per call when no answer changes another's <!-- cc -->
options (`type` comes before `launch` and `drive`, since the type decides them), so the
owner answers a few screens instead of one message per field. Each question: a `header`
named after the field (`Type`, `Ports`, `Browser`), the question in one sentence, and 2
to 4 options, your recommendation first with its label ending in ` (Recommended)` and its
reason in the description. Free-text fields (a URL, a command, a name) offer the inferred
value first and rely on the tool's "Other" for anything typed; never add an "Other"
option yourself. A typed answer the renderer would reject gets one line saying why and
the same question again.

```text
header:   Ports
question: Which port should the first test slot's server use?
options:  4300 (Recommended): the dev port 3300 + 1000, so tests never take the dev server's port
          3301: right next to the dev port
```

| Field | What it is | Infer from | Ask when unclear; recommend |
|---|---|---|---|
| `version` | always `1` | | |
| `project` | the run folder name | `project` printed by `render.mjs settings` | never ask; settings decide it |
| `type` | `web`, `api`, `cli` or `library` | framework dependencies, `bin`, `main`/`exports`, a server start script | ask; recommend the type the start script suggests |
| `summary` | one line: what the project is | README first paragraph | ask only if the README has none |
| `stack` | languages, frameworks, runtimes | markers, dependencies, version files (`.nvmrc`, `.tool-versions`) | never ask |
| `run_folder` | override for the run folder | `run_folder` from `render.mjs settings` | never ask; `null` unless settings set it |
| `prerequisites` | `{name, check}`: tools that must exist | the runtime and package manager, `docker` if compose is used, a database client | ask only for tools CI installs that you can't see |
| `files` | untracked files the worktree needs, by path | `env_files` from `detect` (names only), `worktree.copy` in settings | ask which one is the test env file; recommend `.env.test` if present |
| `credentials` | `{name, source}`: test credentials by name | variable names in README or CI `env:` blocks; `source` is a file in `files` or `env` | ask for the names only, never values |
| `ports` | `{base, per_slot}` for servers, else `null` | the dev server's default port | ask; recommend `base` = default port + 1000 (below 60000), `per_slot` = number of ports the app opens |
| `database` | `{name, create, migrate, seed, drop}` or `null` | migration and seed scripts, compose services | ask; recommend `name` = `<project>_test_{slot}` |
| `env` | `{NAME: value}` set for every command | the variables the start command reads for port and database | never secrets: names with KEY, SECRET, TOKEN or PASSWORD are rejected |
| `setup` | commands run once per worktree | the install command for the lock file found (`npm ci`, `pnpm install --frozen-lockfile`, `uv sync`, ...) | never ask |
| `launch` | `{command, ready_url, timeout_s}` for servers, else `null` | the dev or start script; a health route if one exists | ask for the ready URL if no health route; recommend the home page |
| `smoke` | command that proves a non-server project runs, else `null` | `--help` of the CLI entry point; importing the library entry | never ask |
| `formal` | `{name, command}`: types, lint, build, unit tests (L0) | CI steps and package scripts | ask only if CI and scripts disagree; recommend what CI runs |
| `behaviour` | `{name, command}`: integration and end-to-end tests (L1) | `e2e`, `integration` scripts, Playwright or Cypress config | never ask; `[]` if none |
| `drive` | `{tool, entry, notes}` | `tool`: the browser, HTTP client or shell agents use here; `entry`: start URL, base URL, CLI command or import name | ask for the browser tool on web projects; recommend the project's own Playwright if installed |
| `cleanup` | extra commands after stop and database drop | containers started by `setup` | never ask; `[]` if none |
| `rules` | repo path of the **rules list** (`.md`), or `null` when the owner wants none | an existing rules, data-policy or privacy doc that `AGENTS.md` or `CLAUDE.md` points to | ask; recommend `docs/rules.md`, created from the skeleton |
| `backend` | `{paths, repeat, runs}` or `null` (no backend side): `paths` are repo path prefixes of business logic, data, routes and jobs; `repeat` reruns tests with `{targets}` (the changed packages or test files) and race detection where the language has it; `runs` from 2 to 20 | source folders, the test command and its race or count flags (`go test -race -count=1 {targets}`, `npx vitest run {targets}`) | ask only for the paths when the layout is unclear; recommend `runs` 5 |
| `frontend` | `{paths, languages, design, demo}` or `null` (no screens): `paths` are prefixes of screens, styles and client code; `languages` every supported language code; `design` where the design lives (repo folder or link); `demo` is `{command, ready_url}` for the built app with a fake model, on `{port}`, or `null` | `runtime.frontend_paths` in the project settings first (the autopilot picks the frontend verifier from it, so both lists must be equal); else the client folder, the translation files, a design folder; the build and start scripts and the fake-model switch | ask for the languages, the design location and the fake-model switch; when `runtime.frontend_paths` is unset or differs from `paths`, tell the owner to set it to the same list, since otherwise no PR gets the frontend verifier |

## Placeholders

`{slot}`, `{port}`, `{port2}` ... `{portN}` (up to `per_slot`) and `{db}` are filled in per
worktree by the helpers, in any string. Use them for anything that would collide between
two workers running side by side: ports, database names, output folders.

## Rules the renderer enforces

- `web` and `api` need `ports` and `launch`; `cli` and `library` need `smoke`.
- `database.name` contains `{slot}`, and `database.drop` is set, so that each worktree
  gets its own database and cleanup can remove it.
- Never the project's default port or database: `launch.ready_url` and, for `web` and
  `api`, `drive.entry` use `{port}`; the app gets `{port}` through `env` or in
  `launch.command`; with a database, `env` sets the app's database to `{db}` (or every
  database command and `launch.command` name `{db}` themselves).
- Credentials from a file are read by the generated helpers at run time and put into
  the environment of the app and of every helper command, by name; `verify.json` and the
  skill hold only the name and the source.
- No value looks like a secret: no `user:pass@` in URLs, no token prefixes (`ghp_`,
  `sk-`, `AKIA`, ...), no JSON web tokens, no private keys, no `Authorization` or bearer
  values, no `NAME_KEY=value`. Write `$NAME` to refer to a credential instead.
- Every string is one line; paths stay inside the repo.

## Example (web)

```json
{
  "version": 1,
  "project": "example-app",
  "type": "web",
  "summary": "the orders dashboard for example-org",
  "stack": ["Node.js 20", "Next.js 14", "PostgreSQL 16"],
  "run_folder": null,
  "prerequisites": [{ "name": "node", "check": "node --version" }, { "name": "psql", "check": "psql --version" }],
  "files": [".env.test"],
  "credentials": [{ "name": "TEST_USER_EMAIL", "source": ".env.test" }, { "name": "TEST_USER_PASSWORD", "source": ".env.test" }],
  "ports": { "base": 4300, "per_slot": 1 },
  "database": { "name": "example_app_test_{slot}", "create": "createdb {db}", "migrate": "npm run db:migrate", "seed": "npm run db:seed", "drop": "dropdb --if-exists {db}" },
  "env": { "PORT": "{port}", "DATABASE_NAME": "{db}" },
  "setup": ["npm ci"],
  "launch": { "command": "npm run dev", "ready_url": "http://localhost:{port}/api/health", "timeout_s": 120 },
  "smoke": null,
  "formal": [{ "name": "types", "command": "npm run typecheck" }, { "name": "lint", "command": "npm run lint" }, { "name": "unit", "command": "npm test" }],
  "behaviour": [{ "name": "e2e", "command": "npx playwright test" }],
  "drive": { "tool": "the project's Playwright (npx playwright)", "entry": "http://localhost:{port}/", "notes": ["Sign in at /login first."] },
  "cleanup": [],
  "rules": "docs/rules.md",
  "backend": { "paths": ["src/server/", "src/lib/"], "repeat": "npx vitest run {targets}", "runs": 5 },
  "frontend": {
    "paths": ["src/app/", "src/components/", "src/styles/"],
    "languages": ["en", "nl"],
    "design": "design/ (one PNG per screen)",
    "demo": { "command": "npm run build && npm run start -- --fake-model", "ready_url": "http://localhost:{port}/" }
  }
}
```
