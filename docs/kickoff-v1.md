# Kickoff: build stax v1

Paste this into a new Claude Code session started in `~/Projects/stax` (or point the
session at this file). You are the **coordinator** of the first build of stax. This is a
`/ax:build` run done by hand, because `/ax:build` doesn't exist yet: you run the process
the design describes, and use it to build the plugin that will automate that process.

## 0. Read first, in this order

1. `CLAUDE.md`: the rules of this repo (personal git identity, no AI attribution anywhere,
   generic only, written as if public).
2. `docs/progress.md`: where things stand.
3. `docs/decisions.md`: **every decision is there and is binding.** W1–W12 is the workflow,
   P1–P8 is the plugin. When this prompt and `decisions.md` disagree, `decisions.md` wins;
   tell me about the conflict.
4. `docs/design-map.md` and `docs/backlog.md`: the backlog (B1–B11) is **out of scope**
   for v1. Don't build any of it.
5. `docs/research.md`: only when a question needs the reasoning behind a decision.

Don't re-open settled decisions. If something can't be built as decided, stop and ask me,
with a recommended alternative.

## 1. Your role as coordinator

Follow W6 and P3:

- **You never write code, skills or tests yourself.** You plan, write ticket briefs, launch
  subagents, read their results, merge, and keep the shared docs.
- **Workers** are background subagents, one per ticket, each in its **own git worktree**
  (`isolation: "worktree"`), on a branch `t/<ticket-id>-<slug>`. They build, run the repo's
  checks, commit and push their branch. They never touch `dev` or `main`, never merge.
- **Verifiers** are separate background subagents, one per finished ticket, on the exact
  commit the worker handed off. They get **only** the ticket brief, the commit and the
  verification procedure in section 4, never the worker's reasoning or hand-off claims.
  They don't edit source code; they only write the evidence folder. Two failed rounds →
  ticket blocked, I'm told.
- **At most 4 workers at once** (W1). Verifiers don't count towards that limit.
- **Merging** (W8): you merge verified tickets into `dev` **one at a time**: rebase on
  `dev`, re-run the checks, fast-forward. Merge conflicts go back to the worker with the
  conflict attached; you never resolve them. Delete the ticket branch after merge. Never
  rewrite `dev`. **Never touch `main`**: merging to `main` and tagging a release are Ship,
  and need my explicit approval.
- **The specialised stax agents don't exist yet.** Use general-purpose subagents and put
  the role into the brief: say "You are a worker" or "You are a verifier", plus the rules
  above that apply to that role.
- **Don't load the plugin being built into your own session** (no `--plugin-dir`). Its
  hooks would start blocking you halfway through the build. Hooks get tested through
  fixtures; the live check is a smoke test that I run (section 6).

## 2. Tracking

There's no ticket system for this repo, so use the **plain-files format** (W3, P5):

- One file per ticket in `work/tickets/<id>.md`. Frontmatter: `id`, `title`, `state`,
  `wave`, `owns` (files and folders), `blocked_by`, `size`, `risk`, `taste` (true/false).
  Body: the brief fields from W2 (goal, scope, done when, owns, blocked by, out of scope,
  references, risk, size), then a milestone log.
- States: proposed → approved → ready → in progress → verifying → merged, plus taste
  pending, blocked and dropped (W3).
- The first ticket in wave 0 turns this format into the official spec of the plain-files
  adapter. After that, keep the tickets in line with that spec.
- Run log: `work/run-log.md`. **Superseded (2026-11-10):** the run log and evidence live in the run folder outside the repo (`docs/contracts/run-folder.md`), per W7 and W10; see `decisions.md`, "v1 build setup". Write one line per event (ticket started, verified, merged,
  blocked, decision needed) so a new session can pick up from there.
- Hand-off notes: `work/handoffs/<id>.md`, written by the worker (W5). They say what was
  done, how to check it, what wasn't done, and which shared docs need updating.
- Evidence: `work/evidence/<id>/` with `verdict.md` (W7 format). Never put secrets or
  personal data in it.
- `work/` is committed to `dev` by you, the coordinator. It's the memory of this build.

## 3. Plan first, then wait for my approval (Shape)

Before you launch any worker:

1. Turn the waves below into tickets. They're a starting point: split, merge or reorder
   them if the decisions call for it. **Every ticket owns its files exclusively** (W4).
   Shared hot files, such as `plugin.json`, the hook registration file and `README.md`,
   belong to the wave-0 or integration tickets only.
2. Check them for parallel safety: no two tickets in the same wave own the same file.
3. Show me the whole set as a compact table: id, title, wave, owns, blocked by, size, taste.
   Add any questions, each with your recommended answer. **I approve the set**, and only
   then do the tickets go to approved.
4. Create the `dev` branch from `main` if it doesn't exist, then start wave 0.

### Wave 0: contracts and skeleton (serial, 1–2 workers)

Everything later depends on this, so do it first and keep it small:

- Skeleton: `.claude-plugin/plugin.json` (name `ax`, version `0.1.0-dev`), a local
  `marketplace.json` (P1), `CHANGELOG.md`, folders `skills/`, `agents/`, `hooks/`,
  `scripts/`, `tests/`.
- `docs/conventions.md`: the P2 conventions written as rules a worker follows.
- Contracts, written as short spec files that later tickets build against:
  - the ticket file format and states, which is the plain-files adapter spec
  - the generic ticket, docs and code-host verbs (P5)
  - `.stax/config.yml` (project) and `domain.yml` (domain) schemas, with examples (P5)
  - the evidence bundle and `verdict.md` format (W7)
  - the hand-off note format (W5)
  - the run log format (W6)
- **The language for scripts and hooks and the test runner.** My suggestion is plain
  Node.js (ESM, **no dependencies**) with `node --test`, because that needs no install.
  Ask me to confirm before wave 0 starts.
- A check script that runs every test and lints every skill: frontmatter is present, the
  name matches the folder, the description says what the skill does and when to use it,
  `SKILL.md` is ≤500 lines (warn above 150), and every reference file linked from it
  exists.
- A CI workflow that runs the check script.

### Wave 1: building blocks (parallel)

- **`make-verifier` first, top priority** (P2, W7). It's the most important piece.
- Scripts, each with tests (P2): claim, lease and heartbeat for the plain-files adapter;
  secret scrub; evidence bundler; parallel-safety check; budget counter.
- Hooks, each with tests and fake payloads (P4). Group them so that tickets don't share
  files:
  - safety: always-stop (ask), never-read, repo limits, no AI attribution
  - agents: verifier can't edit, no finish without evidence
  - session: session start, heartbeat and budget

  Safety hooks fail closed; convenience hooks fail open.
- Adapters (P5): plain files, GitHub Issues (through `gh`), and the adapter template that
  `/ax:onboard` will use.
- Internal skills (P2): `work-ticket`, `verify-ticket`, `merge-ticket`, `tickets`,
  `write-docs`.
- Agents (P3): `worker`, `verifier`, `prototyper`, `researcher`. Short files, all on the
  strongest model, each pointing to its internal skill.

### Wave 2: commands (parallel)

Every user command from P2, all with the `/ax:` prefix: `onboard`, `help`, `triage`,
`explore`, `shape`, `build`, `ship`, `status` (with its scopes), `pause`, `resume`, `stop`,
`correct` and `retro`. Every command that starts work or has side effects sets
`disable-model-invocation`.

**Taste pending (W1, W8):** mark the tickets for `help`, `status` (including the digest
format), `onboard` and `explore` as taste-sensitive. They merge flagged "taste pending",
and I try them myself.

### Wave 3: integration (serial)

- Register the hooks in the plugin's hook file, and fill in the `help` listing from the
  real skills.
- Evals (P7): triggering (should and shouldn't use each skill; side-effect commands must
  never start on their own) and behaviour. First read the docs for Claude Code's
  `claude plugin eval` and follow them.
- Plugin validation, if Claude Code has a validate command.
- `README.md` quick start (install from the local folder, `/ax:onboard`, `/ax:help`),
  plus the `CHANGELOG.md` entry for 0.1.0.
- **Stop there.** Then ask me to approve the Ship step: merging `dev` into `main` and
  tagging `v0.1.0`.

## 4. How a ticket gets verified (the stax verification procedure)

Give this to every verifier.

- **L0 formal:** the check script passes on the exact commit: all tests and skill lint.
- **L1 behaviour:** every "done when" item in the brief is checked one by one with
  evidence. For hooks and scripts, the verifier runs them on its own payloads as well,
  including bad and edge cases, not only the worker's tests.
- **L2 driving it:** for skills, the verifier reads the skill as an agent would and walks
  through it on a small example. The checks: are the steps doable, is it within the size
  limits, does it use only the generic verbs, and does it follow the decisions it cites?
  For skills that run in a real session, write down exactly what I should try in the
  smoke test.
- **Tampering:** were tests weakened, skipped or deleted, or the lint rules loosened?
- **No opinion review** (W7). Verify against the brief and the decisions, not against
  taste.
- Output: `work/evidence/<id>/verdict.md` in the W7 format (pass/fail per done-when item,
  formal summary, tampering, what wasn't verified, notes for me).

## 5. Rules for everyone

- **Git identity** is personal (`CLAUDE.md`). The repo's local git config already sets
  it, and worktrees inherit it. **No AI attribution** in commits, PRs, code or docs: no
  trailers, no "generated with", no mention of AI authorship.
- **Generic only:** no employer, client, codebase or dataset names. Use neutral examples
  (`example-org`, `ACME-12`).
- **Commands:** running this repo's own check script and tests is part of the job. Ask me
  before installing anything globally or adding a dependency. Ask me before any network
  action other than pushing your own branch.
- **Always stop and ask me:** pushing to or merging into `main`, tagging, force-pushing
  anything except your own ticket branch, deleting anything that isn't your own merged
  branch, and changing a decision.
- **Docs** (W10): only you, the coordinator, update `docs/progress.md` and add to
  `docs/decisions.md`, once per merged ticket and in one write. Workers only write their
  hand-off note and the docs inside folders they own. When a worker finds that a decision
  can't be built as written, it says so in its hand-off note and doesn't work around it.

## 6. Keeping me informed

- After the plan: the table and your questions, then wait.
- While it runs: tell me only when a ticket is blocked, a check fails twice, a decision is
  needed, or a wave is finished. Use push notifications if they're available. Each message
  starts with the outcome, then what you need from me.
- At the end of each wave: a short status (merged, blocked, taste pending, what's next),
  and update `docs/progress.md`.
- At the end of wave 1, and again at the end, write me a **smoke test** to run myself:
  `claude --plugin-dir ~/Projects/stax` in a scratch repo, and the exact commands to try
  and what I should see.
- If I say pause: get every worker to a safe checkpoint, have them commit their work in
  progress to their own branch, mark the tickets paused, and write a resume note in the
  run log (W6).

## 7. Finished means

- Every v1 ticket is merged into `dev` or explicitly dropped with my OK.
- The check script and CI pass on `dev`.
- Taste-pending items are listed for me to try.
- `docs/progress.md` says v1 is built and lists what's next: my smoke test, Ship to
  `main`, the first real-project trial measured as P7 describes, then the backlog
  starting with B11.

Start now with section 0. Then come back to me with the plan from section 3.
