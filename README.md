# stax

My personal Claude Code plugin (`ax`, commands typed as `/ax:...`): the way I work with coding agents, packaged so I can
bring it to every new project or job.

**Status:** version 0.1.0, the first working version, with a second version in progress
(the "Unreleased" section of the changelog): a runtime under every command, an autopilot
that keeps a build moving unattended, batches, and checks that run the output. It is a
personal plugin and still early: it is built around one owner's way of working, its safety
hooks are guardrails rather than a sandbox, and settings and commands may change between
versions. What changed is in [`CHANGELOG.md`](CHANGELOG.md); where things stand is in
[`docs/progress.md`](docs/progress.md).

## Idea in one paragraph

Minimal orchestration, maximal verification. I decide what gets built and approve
plans; agents build, check and fix on their own, in parallel, and leave their work for
me to review. The effort goes into making work checkable (a verification skill per
project, mistakes turned into lint rules and tests), not into elaborate pipelines. The
research behind this is in [`docs/research.md`](docs/research.md).

Minimal orchestration of the *work* does not mean no machinery for the *machine*: a small
deterministic runtime handles accounts, tokens, compute and liveness under every command,
so agents can work while the owner is away without the laptop or a usage limit stopping
them (see "How a run works").

## How a run works

Every command that launches agent work (`/ax:explore`, `/ax:shape`, `/ax:build`,
`/ax:ship`) goes through three layers:

1. **The runtime** (`scripts/runtime.mjs`, no model) queues each piece of work as a job
   and launches it as a headless session when the machine has room. It owns what is
   about resources, never about the work: job records, a capacity gate on current memory
   pressure, load and disk (limits set per machine), caps per job profile, test slots, a
   pool of accounts with health checks (a job that hits a usage limit parks and resumes
   after the reset), budgets per job, run and day, liveness from the process plus its
   activity, schedules, cleanup of merged worktrees and old build output, and an event
   log so every run can be measured. Its state lives in the run folder, outside the repo,
   so a crash or a reboot loses nothing.
2. **Flow rules as tested code.** For `/ax:build` this is the **autopilot**: on green CI
   it queues a review, on a "fix first" review a fix round, and it merges a reviewed PR
   with green CI when the rules allow. It is what keeps work moving while the owner is
   away.
3. **The coordinator session** keeps only judgment: exceptions, questions for the owner,
   triage and decisions. It reads the runtime's state instead of keeping its own, so any
   session, on any account, can take over (a "handover").

**Merging.** A ticket branch never rebases. It merges the integration branch in only when
its files overlap what is new there, the code host reports a conflict, or a risky path
(CI config, migrations, the storage layer; set per project) is touched; otherwise it
merges as it is, with no re-check. CI on the code host is the full gate; a worker runs
targeted checks before it pushes. Merges are the code host's merge commits, one at a
time. When the integration branch goes red, merging stops and the coordinator either
reverts the breaking merge or, for a small known break in tests or CI only, fixes forward.

**Batches.** Several small related tickets can share one branch, one worktree and one PR.
The PR stays a draft while the work goes on and is marked ready once, so the batch gets
one CI run and one review; each commit names its ticket, and every ticket closes when the
PR merges. Workers open their own PRs and mark them ready; the always-stop hook lets
exactly that through without asking.

**Two kinds of verification.** The independent verifier may read the diff to aim, but it
blocks only with evidence from running something. For backend work it runs the changed
packages repeatedly to expose flaky tests and writes a few attacks from the project's
rules list (privacy, data and domain rules). For screens it drives every "done when" item
in the real app, in every supported language, with side-by-side screenshots of the design
and the app and a keyboard pass. A gap found while building or verifying is fixed in the
PR or written off in its body with the reason; it never becomes a follow-up ticket, and
each parent has a hard cap on its ticket count.

**The owner's review page.** Screen changes merge into the integration branch once the
automated checks pass, marked **taste pending**. The owner then reviews them in batches
on a page with fresh side-by-side screenshots per screen and a running local demo, and
gives a verdict per screen (right, change or unsure). Taste pending blocks shipping, not
the integration branch. When a product decision blocks a ticket, the build can call
`/ax:explore` for a clickable prototype of the options while other work continues.

**Guard mode.** A run may go on outside working hours. With notifications, the owner hears
about a blocked ticket, a broken integration branch, a budget hit or a finished run at any
hour; with quiet hours, the machinery keeps working but nothing reaches the owner inside
the window, and what was held comes first in the next digest. When nothing is queued,
running or waiting on CI, reporting schedules slow down instead of repeating the same
idle state.

**Pause, stop, resume and clean.**
- `/ax:pause`: the slow, clean exit. Nothing new launches; running jobs reach a checkpoint
  and commit.
- `/ax:stop`: the instant exit. New launches stop and every running job is killed at once;
  claims, worktrees with their uncommitted files, branches and PRs are kept.
- `/ax:stop <ticket>`: sacrifice one ticket. Its job is killed, its worktree, branch and
  PR are closed, and the ticket goes back to ready, to be rebuilt later; everything else
  keeps running.
- `/ax:resume [<ticket>]`: continues after a pause or a stop, relaunching each job from
  its worktree.
- `/ax:clean`: ends a paused or stopped run for good: cancels its jobs, releases claims,
  puts tickets back to ready, and removes worktrees only after the owner confirms the list
  of those holding uncommitted work.

**Status words.** The owner sees five words for every ticket: **Not started**, **In
progress**, **Built**, **In review** and **Done**, with marks such as taste pending,
blocked, dropped or stalled, and a line saying where the work is and what it waits on.
Status is read from processes, PRs, CI and tickets, never from memory.

## Requirements

- **Node.js 20 or later** on your `PATH`. Every hook and script is a Node.js file with
  no dependencies, so there is nothing to install besides Node itself.
- **Claude Code 2.1.314 or later.** The safety hooks are only complete from that
  version: blocking when a hook fails (`"onFailure": "block"`) arrived in 2.1.295, and
  hooks that match Bash also see the commands the Monitor tool runs from 2.1.314. On an
  older version a safety hook can fail open, so a session on one starts with a warning
  to update. A plugin can't declare a minimum Claude Code version, which is why this is
  a warning and not a refusal.
- `git`, and `gh` if the project's code host is GitHub (pull requests, CI status,
  merges) or you use the GitHub Issues tracker adapter.

## Quick start

1. **Get a copy of this repository on disk**, for example at `/path/to/stax`. The repo
   is also a plugin marketplace named `stax` (`.claude-plugin/marketplace.json`) that
   holds one plugin, `ax`.
2. **Add the marketplace and install the plugin.** In a Claude Code session started in
   the project you want to use it on:

   ```text
   /plugin marketplace add /path/to/stax
   /plugin install ax@stax
   ```

   `/plugin install` opens the plugin's details and asks for a scope. For a first try,
   pick **Install for you, in this repo only** (local scope), so the safety hooks run in
   this project only. With user scope they run in every project, and in a git repo
   that has no stax settings yet they allow only onboarding's read-only commands until
   you onboard it (see "Safety hooks"). If the install summary says `Run /reload-plugins to apply.`, run
   `/reload-plugins`.

   The same from your shell, in the project's folder, outside a session:

   ```text
   claude plugin marketplace add /path/to/stax
   claude plugin install ax@stax --scope local
   ```

   To try the plugin for one session without installing anything, start Claude Code
   with `claude --plugin-dir /path/to/stax` instead.
3. **Onboard the project.** In a session inside the project's repo, run `/ax:onboard`.
   It runs like a setup wizard: a banner, a header per step, and a few screens of
   Claude Code's pick-list questions, each with the recommended answer first ("Other"
   lets you type your own). You can walk through or take every recommendation at once;
   either way it shows a diff of every file it would write, and writes nothing until you
   say yes. `/ax:onboard tour` only explains how stax works.
4. **See the commands** with `/ax:help`: every command with one line each, grouped by
   mode.

The install commands follow the Claude Code docs:
[Install and manage plugins](https://code.claude.com/docs/en/discover-plugins) and the
[plugin commands reference](https://code.claude.com/docs/en/plugins/cli-reference). A
local marketplace does not update on its own; "Keep plugins updated" on the first page
says how to update.

### Working on stax itself

After cloning, run `node scripts/setup.mjs` once (and again after moving the clone). It
installs a pre-push hook that runs `node scripts/check.mjs` on every pushed commit and
refuses the push if it fails; `node scripts/setup.mjs --check` tells you whether it is
installed and current. `node scripts/check.mjs` (also `npm run check`) runs every test
and lints every skill, and CI runs the same check. The rules every file follows are in
[`docs/conventions.md`](docs/conventions.md).

## Layout

| Path | What |
|---|---|
| `.claude-plugin/plugin.json` | Plugin manifest (`ax`) |
| `.claude-plugin/marketplace.json` | The local `stax` marketplace, which lists `ax` |
| `skills/` | One folder per skill: the `/ax:` commands and the internal skills agents preload |
| `agents/` | Subagent definitions: `worker`, `backend-verifier`, `frontend-verifier`, `prototyper`, `researcher` |
| `hooks/` | `hooks.json` and the hook scripts, one folder per group, each with a README |
| `adapters/` | Tracker adapters (`plain-files`, `github-issues`) and a template for new ones |
| `scripts/` | Shared scripts (runtime, check, setup, tickets, evidence, scrub, budget, ...); modules in `scripts/lib/` (the runtime's in `scripts/lib/runtime/`), the pre-push hook in `scripts/git-hooks/` |
| `tests/` | `node:test` tests, one folder per area, run by `node scripts/check.mjs` |
| `evals/` | Model-graded skill evals for `claude plugin eval` (not part of CI) |
| `docs/progress.md` | Where things stand and what's next. **Read first.** |
| `docs/decisions.md` | Decisions with their reasons |
| `docs/conventions.md` | The rules every skill, script, hook and test follows |
| `docs/contracts/` | The formats the parts of stax share: settings, tickets, verbs, evidence, hand-offs, run folder, run log, digest, runtime |
| `docs/design-map.md` | Every component that was decided, with status |
| `docs/backlog.md` | Ideas to pick up after the first version |
| `docs/research.md` | What expert practitioners recommend, with sources |
| `docs/kickoff-v1.md` | The prompt that started the v1 build |
| `work/` | This repo's own tickets and hand-off notes from building v1 |
| `.github/workflows/check.yml` | CI: runs `node scripts/check.mjs` on Node 22 |

## Safety hooks

The plugin registers these hooks in [`hooks/hooks.json`](hooks/hooks.json). How each
kind fails:

- **The tool-call safety hooks** (always-stop, repo-limits, never-read,
  no-ai-attribution, the scrub hooks, verifier-cant-edit) run before a tool call with
  `"onFailure": "block"`: if one crashes, can't start or times out, the call is blocked.
- **no-finish-without-evidence** runs when an agent stops, where Claude Code ignores
  `onFailure`. Its wrapper blocks on its own errors, but if the hook can't start at all
  (its file missing), the agent stops anyway, and Claude Code stops honouring stop-hook
  blocks after 8 in a row. Details are in [`hooks/agents/README.md`](hooks/agents/README.md).
- **The two convenience hooks** fail open: an error never blocks anything.

| Hook | Runs on | What it does |
|---|---|---|
| always-stop | Bash, PowerShell, MCP tools | Asks you before a push to production, a force-push to the integration branch, merging a pull request, a tag, a release and the project's deploy commands; lets a worker open and mark ready its own ticket PR into the integration branch |
| repo-limits | Bash, PowerShell, MCP tools | Blocks git, gh and MCP actions on a repository outside the domain's allowed list |
| never-read | Read, Grep, Glob, LSP, Bash, PowerShell | Blocks reading files on the never-read list (env files, keys) and commands that print a stored credential |
| no-ai-attribution | Bash, PowerShell, MCP tools | Blocks AI attribution in commit, pull request and issue text |
| scrub-writes, scrub-notebook | Write, Edit, Bash, NotebookEdit | Keep secrets and personal data out of the run folder (evidence, logs) |
| verifier-cant-edit | Write, Edit, MultiEdit, NotebookEdit, Bash, PowerShell | The verifier agent writes only its own evidence folder |
| no-finish-without-evidence | a worker or verifier stopping | A worker needs a committed hand-off note, a verifier a verdict |
| session start (convenience) | session start | A short context: the start-here pointer, the run state, the version warning |
| heartbeat and budget (convenience) | every tool call | Renews a worker's ticket lease and records its token use against the budget |

- **PowerShell is blocked.** The command hooks read only Bash's grammar, so every
  PowerShell call is blocked with "stax safety hooks don't parse PowerShell; use Bash for
  this command".
- **A repo with no stax settings allows only onboarding's commands.** Inside a git repo
  without project settings, always-stop can't know the deploy commands, so it allows only
  the read-only commands `/ax:onboard` runs (read-only git, `ls`, `printf`, `echo`,
  `mktemp -d`, `mkdir -p` and the plugin's own scripts) and blocks everything else until
  onboarding has written the settings. A settings file that is there but broken blocks
  everything.
- **Guardrails, not a sandbox.** The hooks catch our own agents' mistakes by reading
  commands as text; they don't stop a deliberately hostile agent. The real boundary is
  on the code host: branch protection on production and a token limited to the allowed
  repos. `/ax:onboard` helps you check both. The accepted command shapes and the threat
  model are in [`hooks/safety-commands/README.md`](hooks/safety-commands/README.md).

### Known gap: shell lines in skills

A skill can contain lines that Claude Code runs as shell commands while it loads the
skill: `` !`command` `` lines and blocks opened with ` ```! `. They run before the skill
reaches the model, and no PreToolUse hook sees them, so none of the safety hooks above
checks them (Claude Code still checks each one against your permission rules). No `ax`
skill uses such lines; the gap is about the other skills you install or write.

Claude Code's `disableSkillShellExecution` setting closes the gap: with
`"disableSkillShellExecution": true` in a settings file, each such command is replaced
by `[shell command execution disabled by policy]` instead of being run. The trade-off,
per the [skills docs](https://code.claude.com/docs/en/skills): it applies to "skills and
custom commands from user, project, plugin, or additional-directory sources", so those
skills get the placeholder instead of the data they expect; "Bundled and managed skills
are not affected"; and skills synced from a claude.ai account never run such lines on
your machine, whatever the setting.

`/ax:onboard` recommends turning it **on**. Before asking, it scans your user, project
and installed plugin skills and lists, by name and path, exactly which ones use such
lines and would stop working, plus anything it could not read or recognise, so you see
the real cost first. It reports none only when nothing turned up, and then names the
folders it covered. It writes the setting only after you answer `on` and then `yes`.

## Evals

Model-graded tests for the skills (a command triggers when it should, never triggers on
its own, and behaves as written) live in [`evals/`](evals/) and run with
`claude plugin eval`. They need a model, so they are not part of CI or of
`node scripts/check.mjs`. How to run them, with the exact commands and cost caps, is in
[`evals/README.md`](evals/README.md).

## Rules for this repo

- Generic only: nothing about a specific employer, client, codebase or dataset.
  Project-specific settings live in each project, through adapters.
- Every design decision goes into `docs/decisions.md`; progress into `docs/progress.md`.

## Credits

The ideas here come from people who shared how they work with coding agents. No text or
code is copied; everything is written from scratch. Sources, with links, are in
[`docs/research.md`](docs/research.md). In particular:

- Lauren Tan (poteto) and pstack: the verification skill, `correct`, autopilot flows,
  report-only sweeps.
- Matt Pocock: interviewing before building ("grill me"), skills as written-down process.
- HumanLayer: separating research, planning and implementation; keeping context small.
- Anthropic: guidance on writing skills and agent harnesses.
