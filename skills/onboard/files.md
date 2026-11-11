# What onboarding writes

Every file is first written into the staging folder (see [commands.md](commands.md)), at
the same relative path it will have, then shown as a diff and installed only after the
owner says yes. Paths below: `<repo>` is the main checkout, `<cfg>` the Claude config
dir.

| Staged as | Installed at | When |
|---|---|---|
| `domain/domain.yml` | `<cfg>/stax/domain.yml` | domain setup (own diff and question, before the project questions) |
| `domain/projects/<repo>.yml` | `<cfg>/stax/projects/<repo>.yml` | P1 answered `domain` |
| `repo/.stax/config.yml` | `<repo>/.stax/config.yml` | P1 answered `repo` |
| `domain/adapters/<name>/ADAPTER.md` | `<cfg>/stax/adapters/<name>/ADAPTER.md` | a tracker or docs location with no adapter ([adapter.md](adapter.md)) |
| `repo/CLAUDE.md` | `<repo>/CLAUDE.md` | always (the start-here pointer, below) |
| `repo/<docs.start_here>` | the start-here note | only when it doesn't exist and `docs.location` is `repo` |
| `repo/<docs.decisions>` | the decision log | only when it doesn't exist and `docs.location` is `repo` |
| `repo/<tickets folder>/.gitkeep` | the tickets folder | plain files, only when the folder doesn't exist |
| `repo/.gitignore` | `<repo>/.gitignore` | when a line below is missing |

An existing start-here note or decision log is never rewritten: the owner's text wins.
With a docs adapter (`docs.location` not `repo`), a missing start-here note is created
with that adapter's `write note` verb after the owner's yes, instead of a staged file.

## domain.yml

```yaml
# Domain settings for stax. One per Claude config; never committed to any repo.
version: 1
domain: example-work

identity:
  name: Jane Example
  email: jane@example.com
  github: jane-example

# Orgs and repos agents may touch; the repo-limits hook blocks anything else.
allowed:
  orgs:
    - example-org
  repos: []

# Files agents never read (the never-read hook). Quoted: they start with * or ~.
never_read:
  - "**/.env"
  - "**/.env.*"
  - "**/*.pem"
  - "**/*.key"
  - "**/id_rsa*"
  - "**/id_ed25519*"
  - "~/.ssh/**"
  - "**/recovery-codes*"

password_manager: null

defaults:
  tracker: plain-files
  docs:
    location: repo
    path: docs
```

## Project settings

Only the keys from the questions, so the defaults of `config.md` cover the rest:

```yaml
# stax project settings (docs/contracts/config.md in the stax plugin).
version: 1

tracker:
  adapter: plain-files
  tickets_folder: work/tickets

docs:
  location: repo
  path: docs
  start_here: docs/start-here.md

branches:
  integration: dev
  production: main

worktree:
  copy:
    - .env.test

parallel_limit: 4

workday_end: "18:00"
timezone: Europe/London

# Commands the always-stop hook asks about before they run.
deploy:
  commands:
    - npm run deploy
```

Quoting, from the stax YAML subset: quote `workday_end` (`"18:00"`), any pattern that
starts with `*` or `~`, and any value with `: ` or `#` in it. An empty list is `[]`.

## The start-here pointer in CLAUDE.md

Add this block as the first thing after the title line (or as the whole file when there
is no `CLAUDE.md`), with the real path:

```markdown
## Start here
Read [docs/start-here.md](docs/start-here.md) first: status, how to run, rules and what
to read next. stax settings: `.stax/config.yml`.
```

With settings in the domain, the second line names that file. With a docs adapter, the
first line names the note in that location instead of a link. If a `## Start here`
section already exists, replace that section only, so the rest of the owner's file
stays as it is.

## New start-here note

The five sections and size limit of the start-here format (the `write-docs` skill's
`start-here.md`), filled from the repo, every section present:

```markdown
# example-app

## Status
As of 2026-11-11: set up for stax; no tickets yet.

## How to run
- `npm ci`, then `npm run dev`.
- `npm test`: all tests pass.
- Verification: the project's verify skill (`.claude/skills/verify/`).

## Rules
- Verified work merges to `dev`; only `/ax:ship` reaches `main`.

## Open threads
None.

## Reading order
1. [decisions.md](decisions.md): before changing anything already decided.
2. `work/handoffs/`: the latest note of the ticket you continue.
```

"How to run" holds only commands found in the repo (README, package scripts, Makefile);
a command you could not find is left out, not invented.

## New decision log

```markdown
# Decisions

Newest at the bottom. Each entry: date, decision, why.
```

## .gitignore lines

```text
# stax: ticket claim locks and agent worktrees
<tickets folder>/*.lock
.claude/worktrees/
```

The lock line only with plain files. Add only the lines that are missing, at the end.

## Integration branch

When P4 names an integration branch that doesn't exist, create it locally from the
production branch (`git branch dev main`) after the owner's yes. Pushing it is the
owner's call, and the always-stop hook asks anyway.
