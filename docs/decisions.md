# Decisions

Newest at the bottom. Each entry: date, decision, why.

## 2026-11-06: A personal, portable plugin
Build my agent workflow as a Claude Code plugin in its own private repo, separate from any
employer's repos, so it comes with me to new projects and jobs.
**Why:** my current orchestrator lives inside one employer's project, is tied to its ticket
system and docs, and doesn't work well. I want one system shaped around how I work.

## 2026-11-06: Start over, don't port the old orchestrator
Design a new orchestrator from expert recommendations (`research.md`) rather than
extracting the existing one.
**Why:** the old one is a long single chat with two pasted prompts; it fills its own
context, reviews its own work, and has no shared verification skill.

## 2026-11-06: Guiding principle: minimal orchestration, maximal verification
Few loops, few roles, short prompts. Invest in making work checkable: a verification skill
per project that runs the app and collects evidence, and repeated mistakes turned into lint
rules, types and tests.
**Why:** the point where almost every source in `research.md` converges (Anthropic, poteto,
Carlini, Cognition, Ronacher, Willison, Osmani).

## 2026-11-06: The engineer drives, agents execute
I decide what gets built and approve briefs or prototypes; agents build, verify and fix
autonomously and leave PRs for my review. Autonomy grows step by step: daytime runs first,
then overnight runs whose PRs wait for me.
**Why:** review capacity is the real limit (Osmani, Willison); poteto's own setup is
engineer-steered during the day with hand-off overnight.

## 2026-11-06: Generic core, per-project adapters
Skills speak in generic verbs (find ready work, claim, log, link PR, close; write docs; merge
policy). An adapter per project maps them to that project's ticket system, docs location and
commands.
**Why:** portability across jobs; keeps employer specifics out of this repo.

## 2026-11-10: No AI attribution
Commits, PRs, issues and docs carry no AI attribution (no `Co-Authored-By` trailers, no
"Generated with" lines). The first commit was rewritten to remove one.
**Why:** my rule for all my work; also set in every Claude Code configuration I use.

## 2026-11-10: Built to be open-sourced
The repo stays private for now but is written as if public, so it can be opened later.
Before opening it: pick a license (MIT likely), check that nothing in the history is
employer-, client- or data-specific, and keep quotes from others attributed and short.
**Why:** I'd like to share it once it works.

## 2026-11-10: W1 operating model (partly decided)
- **Work happens in modes, each with its own gates and autonomy.** Today's flow is: explore
  (many sessions, high autonomy) → a planning session that defines the design and the
  tickets → a light coordinator that implements the tickets. Improving the step from
  ideation to creation (poteto-style prototypes) is an explicit goal.
- **Exploration sessions get a high level of autonomy:** they may decide a lot on their own.
- **Gates are defined per mode,** and I can override them for a run with explicit permission.
- **Merging:** after heavy verification passes, agents may merge into dev/integration
  branches on their own. Production always needs my explicit approval.
- **My time goes to the input side** (ideas, shaping, planning), with verification strong
  enough that I don't review every PR.
**Why:** my own way of working; matches where the research converges (strong verification,
human at the high-leverage points, irreversible actions gated).

## 2026-11-10: W1 operating model (settled)
- **Four modes:**
  - **Explore:** research, spikes, 2–3 rival prototypes in parallel. High autonomy,
    throwaway branches, never merges. I choose between prototypes.
  - **Shape:** turns the chosen prototype into a design and tickets; interviews me on open
    questions. I approve the plan and tickets.
  - **Build:** a light coordinator works through approved tickets. High autonomy inside a
    ticket; merges into dev on its own once verification passes.
  - **Ship:** dev → production. Always my explicit approval.
- **A chosen prototype is the spec.** For small work, Shape can be skipped and the
  prototype hardened directly.
- **Permission in conversation counts.** Each mode has default gates. If I explicitly
  grant something mid-session ("you may force-push"), the agent may do that action in that
  context; no flag is needed when starting a run. The grant is logged. (Claude Code's own
  permission system can still block an action; the plugin can't override that, so such
  actions may need a permission rule or me running the command.)
- **Light review:** a morning digest (contents to be defined) plus spot checks, instead of
  reviewing every PR.
- **I am the verifier of taste:** every user-experience choice (UI, flows, wording) gets my
  review. A process for this is in `backlog.md` (B2).
- **Parallel limit:** the number of Build workers running at once. Start at 4; raise it
  when the signals allow (see `backlog.md`, B1).
**Why:** machine-checkable work can run unattended; judgment needs me at the start (choosing
prototypes, approving plans) or the end (taste). The parallel limit guards against merge
conflicts, cost, shared test resources and the coordinator's own load, not my review time.

## 2026-11-10: W7 verification (mostly decided)
- **Four layers, cheapest first:** L0 formal (types, lint, build, unit tests), L1 behaviour
  tests (integration, end-to-end), L2 driving the app like a user against each "done when"
  item, L3 taste. **Taste is always mine.** Shape writes every "done when" either as a
  machine-checkable scenario or tags it as a taste item.
- **A verification skill per project,** generated by `/make-verifier`: launch, doctor,
  drive, evidence, cleanup, helpers. Never-run means draft; environment failures fix the
  skill, not each worker.
- **One independent verifier per ticket** (fresh context, ticket + diff + running app, PR
  description ignored) runs L0–L2 on the exact commit; the worker's own verdict doesn't
  count. Instead of opinion-based code review, a mechanical tampering check (weakened or
  deleted tests, placeholders, files out of scope, skipped items). Risky tickets get extra
  scrutiny.
- **Two failed verification rounds → ticket blocked and reported to me.**
- Explore mode only needs a prototype that runs, with screenshots or a link.
**Why:** verification is the load-bearing part (Anthropic, Carlini, poteto); separate
checker beats self-review; poteto's view that opinion review wastes tokens.

## 2026-11-10: W7 evidence bundle (settled)
Every verified ticket produces one bundle:
1. **Header:** ticket, exact commit, date, duration, token cost, Doctor result.
2. **Per "done when" item:** the item, its layer, how it was checked, pass/fail, and proof
   (test names; app steps with before/after screenshots and console/network errors; API
   request and response).
3. **Formal checks summary:** what ran, pass/fail counts, failures.
4. **Tampering check:** changed or removed tests and weakened assertions, files out of
   scope, placeholders.
5. **Not verified:** what couldn't be checked and why.
6. **For me:** verdict with reasons; taste items with how to try them.
Rules: never secrets or personal data (test data, redaction); a fixed, machine-readable
format (`verdict.md` plus screenshots and logs) because the morning digest and the
verifier-trust analyst (B1) read it.
Where: a summary of at most ~15 lines in the PR; the full bundle in a run folder outside
the repo (per project, ticket and commit, kept ~30 days); key screenshots attached to the
ticket; nothing committed to git.

## 2026-11-10: W8 review and merge (settled)
- **Merge checklist (into dev):** independent verifier passed on the exact commit; rebased
  on the latest dev with CI green there; clean tampering check; no unresolved taste items
  unless flagged; only the ticket's own files touched.
- **One merge at a time,** through the coordinator: rebase onto the latest dev, re-run
  checks, then merge. Conflicts in the ticket's own files: its worker fixes them and
  verification runs again. Conflicts in another ticket's files: the coordinator decides.
- **Taste-sensitive tickets merge into dev flagged "taste pending";** production is blocked
  until I've reviewed them.
- **When dev breaks:** stop merging, one fix ticket, and if that doesn't land, revert the
  breaking merge; then resume. Every break is a B1 signal.
- **Branches:** each ticket works in its own worktree on its own branch. Agents may
  force-push their own branches and delete them (and their worktrees) after a successful
  merge. Dev itself is never force-pushed or rewritten: fixes there are new commits or
  reverts, because other workers build on dev.
- **Main/production is reached only through Ship,** which always needs my explicit approval.
- **Always stop for me** (unless I grant it in the conversation): deploying or releasing;
  merging into main/prod; force-pushing or rewriting dev, main or any branch that isn't the
  agent's own; deleting data, others' branches or infrastructure; changing secrets,
  permissions or CI settings; sending anything to people; spending over budget.
- **Branch names per project** come from the adapter; defaults are dev (integration) and
  main (production).
**Why:** verified work flows without waiting for me; merges in sequence keep dev green;
taste gates production, where it matters; irreversible actions stay mine.

## 2026-11-10: W2 intake and shaping (settled)
- **One inbox per project.** Sources: me, the project's ticket system, bug reports and
  feedback, agent findings (gardener B3, verifier-trust analyst B1, later QA sweeps).
  **Anything an agent finds arrives as "proposed" and is never built without my approval.**
- **Three sizes, three routes,** proposed by `/triage`, confirmed by me:
  - **Tiny** (typo, config, obvious bug with a reproducible signal): fixed in a direct
    session, no ticket, still verified and merged through the checklist.
  - **Small** (one clear change): one prototype, hardened directly into one ticket; Shape
    skipped.
  - **Large** (new feature or flow, unclear problem): Explore → Shape → tickets.
- **`/explore <question>`:** a short interview (at most 5 questions, one at a time,
  skippable with "go"); 2–3 genuinely different prototypes in parallel in throwaway
  worktrees; a one-page note per prototype (approach, trade-offs, what it would take,
  screenshots or a link); a side-by-side comparison. I pick, combine, or ask for another round.
- **`/shape`:** starts from the chosen prototype; interviews me on every open decision, one
  question at a time with a recommended answer; produces a short design note, decisions for
  the project's decision log, and the tickets. I approve the set in one go. Prototype code is
  a reference by default; a ticket may say "harden" to reuse it.
- **Every ticket brief:** goal, scope, done when (machine-checkable or tagged taste), owns,
  blocked by, out of scope, references, risk (normal/risky), size (fits one session, or split).
- **A `/help` command** that lists every command of the plugin with a one-line explanation.
**Why:** poteto's curated inbox and prototypes-as-spec; Matt Pocock's and Harper Reed's
one-question-at-a-time shaping; small tickets with checkable "done when" feed verification.

## 2026-11-10: W3 work units and tracking (settled)
- **States:** proposed → approved → ready (computed: approved and every blocker merged) →
  in progress → verifying → merged; plus taste pending (merged into dev, blocks production
  until my review), blocked (with reason, I'm notified) and dropped.
- **Claiming:** atomic (optimistic concurrency where the tracker supports it, a lock file
  otherwise). A claim is a **lease** renewed by every heartbeat: milestone logs, pushes, or
  a light heartbeat the worker sends every ~15 minutes during long steps. A claim is only
  stale when there has been no heartbeat for ~1 hour **and** the coordinator can't see the
  worker running; then it restarts the ticket from its branch. Long tickets are fine.
- **No predefined ticket system.** The stack ships without a tracker choice. Per project I
  tell Claude which tracker to use (a company tracker, GitHub Issues, Linear, Jira...) and it
  sets up and adapts the connection. Each project can use a different one. **Plain markdown
  files** (one per ticket in a folder) are the fallback when a project has none.
- **One parent ticket per Shape run,** its tickets as children; "what's next" = the ready
  children in order.
- **Workers log only at milestones** (claimed, built, verifying, verdict, merged); this feeds
  the morning digest and B1.
- **An `/onboard` command** explains how the whole system works and how to work with it
  (modes, states, gates, commands) and walks through the setup options for a project, such
  as choosing and connecting the ticket system. `/help` stays the one-line command list.
**Why:** portability across employers and projects; Beads-style ready work and atomic
claims; leases that survive long work without stuck tickets.

## 2026-11-10: W4 planning and decomposition (mostly settled)
- **Waves:** wave 0 foundations (contracts and shared types, schema, app shell, shared
  state), small and in sequence; wave 1 parallel tickets coded against the wave-0
  contracts; wave 2 one integration and polish ticket.
- **Exclusive ownership:** every file or folder belongs to one ticket at a time; Shape checks
  parallel tickets don't overlap. Shared hot files (router, global store, central config)
  belong to the wave-0 or integration ticket. Lockfiles and generated files are regenerated
  after a rebase, never hand-edited.
- **Parallel-safety check:** the plan is shown as waves; the coordinator only starts a ticket
  that is ready, owns nothing a running ticket owns, and fits the parallel limit.
- **Scope found mid-build:** the worker stops and reports. The coordinator may approve a
  follow-up itself only when it is strictly needed to finish an approved ticket, stays in the
  parent's scope and has no taste impact; anything new is proposed to me.
- **One UI ticket at a time per surface.** Every UI ticket has a `surface` field (a screen
  or flow). Shape makes tickets on the same surface block each other in a sensible order,
  and the coordinator never runs two tickets with the same surface at once, even when their
  files don't overlap. Shared UI parts (components, tokens) go in wave 0 or a small ticket
  before the screens that use them. Backend tickets have no surface; file ownership keeps
  them apart.
**Why:** contracts first made parallel work safe before; parallel agents on one screen make
conflicting taste choices, in sequence the second builds on the first.

## 2026-11-10: W5 execution (settled)
- **Isolation:** one git worktree per ticket from the latest dev, removed after the merge.
  Untracked files a worker needs (env files, local workspace files) are copied in, never
  committed; the adapter lists them. Each worker gets its own ports and test database from
  the verification skill.
- **Routine (one ticket per fresh session):** get up to speed → claim and worktree →
  baseline check on clean dev (Doctor + fast formal checks; report if dev is already
  broken) → build in small commits, tests first for "done when" behaviour → self-check
  L0–L2 → rebase, push, PR → verifier (at most two fix rounds) → after merge: hand-off
  note, delete branch and worktree. Hard rules: no placeholders; never edit or remove tests
  to pass; stay inside the ticket's files; stop and report out-of-scope needs.
- **Hand-off:** reads the brief, project instructions, linked decisions and earlier
  progress; writes milestone logs, the PR summary, a short hand-off note (built, not built,
  follow-ups, what the project docs need) and a report of at most 15 lines. When decisions,
  architecture or other project docs need updating, they are written to the project's
  **docs location**, which can be the repo, an Obsidian vault, Confluence, Notion, etc.
  `/onboard` sets that location up per project, like the ticket system. (Who may edit shared
  docs is W10.)
- **Model and effort per role** (Explore, Shape, coordinator, worker, verifier), set per
  project. Start with the strongest model and high effort; lower them only where data shows
  it's safe (see B1 and B7). A different model for the verifier is an option to test.
**Why:** isolation lets workers run the app side by side; the baseline check is from
Anthropic's long-running harness; docs locations differ per employer.

## 2026-11-10: W6 coordination (settled)
- **The coordinator** picks ready tickets (respecting ownership, surfaces and the parallel
  limit), starts workers, watches leases, starts a **separate verifier** when a worker is
  done, runs the merge queue one at a time, handles failures, approves strictly-needed
  follow-ups, updates shared docs, writes the morning digest and notifies me. It never writes
  product code, approves new scope, changes a ticket's "done when", edits a worker's branch
  or merges into main.
- **`/build <parent ticket>`** runs the coordinator, self-paced with `/loop`: it wakes when a
  worker or verifier finishes, with a 20–30 minute fallback check. All state lives in the
  tickets and a run log, reread every pass, so it can be stopped and restarted at any time.
  Workers and verifiers are background subagents, each in its own worktree.
- **It stops starting new work** (running tickets finish) when every ticket under the parent
  is merged or blocked, a budget is reached, dev is broken and the fix failed, I say stop,
  or at the end of my workday (a time I set).
- **Budgets:** a cap per ticket and per day; when hit, finish current work, start nothing
  new, report.
- **Push notifications** for: a blocked ticket, dev broken, a budget reached, a run finished,
  taste items ready to try.
- **`/pause` and `/resume`.** `/pause` is for when I have to leave the laptop or will lose
  the network: no new work starts; every running worker reaches a safe checkpoint (commits
  its work in progress to its own branch, pushes if the network allows, logs where it is);
  its ticket is marked **paused** so the lease never goes stale; the loop stops and a resume
  note is written to the run log. `/resume` rereads the run log and tickets, pushes anything
  committed offline, and continues each paused ticket from its branch.
- Gardener and trust analyst stay in the backlog; when added they only report into the inbox.
**Why:** a coordinator that only coordinates keeps its context small (Cognition, Gas Town's
Mayor); external state makes it restartable; I only run this while at work.

## 2026-11-10: W9 learning loop (settled)
- **Signals:** verifier failures by cause, my corrections in chat, reverts, recurring taste
  critiques, repeated interventions.
- **A mistake that happens twice gets a fix,** in this order: architecture (make it
  impossible) → types, lint or CI (catch it mechanically) → a behaviour test → the
  verification skill → an instruction line, as a last resort.
- **`/correct`:** I say what's wrong and why; it records it, checks for repeats and proposes
  a fix at the highest possible level, as a proposed ticket or a small immediate fix with my
  OK. Project lessons go into the project; lessons about the stack become a PR in this
  plugin's repo, which **always needs my approval** because it affects every project.
- **`/retro` weekly:** reads the week's run logs, evidence bundles and my interventions;
  reports the top repeated problems, proposed fixes and new skills worth drafting, all as
  proposed items.
- **Short instructions:** every instruction line names the mistake it prevents; a monthly
  prune removes lines no longer needed.
**Why:** pstack's `correct` and automate-me; Hashimoto, Klaassen and Cherny turning every
mistake into a rule; Ronacher's "delete what you don't use".

## 2026-11-10: W10 memory and docs (settled)
- **Four layers of memory:** the stack (this plugin, plus the personal `CLAUDE.md` in each
  Claude config); the domain (one Claude config per domain, holding identity, accounts,
  trusted repos, data rules and personal memory); the project (its docs location: start-here
  note, decisions, architecture, hand-off notes; agent instructions always in the repo next
  to the code); the ticket (brief and milestone logs). Run logs and evidence bundles are
  machine state in the run folder, not docs.
- **One start-here note per project:** status, how to run, rules, open threads, reading
  order. The project's `CLAUDE.md` points to it so every session starts there. It stays
  short (a size limit, checked by `/retro`) and links to detail instead of repeating it.
- **Who writes what:** workers write only their own hand-off note and the docs inside
  folders their ticket owns, in the same PR as the code. The coordinator is the only agent
  that writes shared notes (start-here status, decisions, architecture), applying what
  hand-off notes flag after each merge, in one write per note, re-read afterwards. Shape
  records decisions made with me. I can edit anything.
- **Freshness:** hand-off notes name the shared docs that are now out of date; the weekly
  `/retro` also looks for docs that drifted from the code.
- **Transcripts are not memory.** Anything worth keeping is written into a layer above;
  only `/retro` reads transcripts, to look for patterns.
**Why:** state in files, not chat (Anthropic, HumanLayer); a single writer avoids lost edits
in synced notes; short entry points keep context small.

## 2026-11-10: W11 human interface (settled; command names open)
- **Three ways to see:** push notifications (the 5 W6 events), a status command on demand,
  and the morning digest.
- **Status with an optional scope:** no argument gives the one-screen overview; a ticket key
  gives that ticket (state, worker, last milestones, evidence); `agents` gives every running
  worker and verifier (what, how long, budget); a parent, wave or goal gives the roll-up of
  its tickets (done, in flight, blocked, what's left, estimate). It reads tickets and the run
  log, so it works from any chat or a UI. It also lists open Explore and Shape sessions and
  Shape plans waiting for approval.
- **Morning digest**, written at the end-of-day stop or end of run, ≤5 minutes to read, kept
  in the docs location: needs me (blocked with their question, approvals) → taste to try
  (what, how to launch, screenshots) → merged (one line each, evidence link) → proposed →
  numbers (done, verifier failure rate, tokens and cost, slowest step).
- **Redirecting, per mode:** in Build I only talk to the coordinator; changes land in the
  tickets and workers pick them up at their next checkpoint (or get restarted). Explore and
  Shape are conversations with me, so I steer them directly in that chat; their subagents
  (rival prototypes, research) report back to that chat, never to me separately. Ship
  reports CI and deploy progress step by step and stops at each approval point.
- **Three stop levels:** `pause` (safe checkpoint, continue later); "stop <ticket>" (that
  worker stops, work in progress to its branch, ticket back to ready or dropped); `stop`
  (everything killed immediately, no merges, loop ends, run log records what was
  mid-flight, branches kept, nothing deleted).
- **Tone:** outcome first, then what it needs from me; failures and unverified parts said
  plainly.
**Why:** one place to steer keeps state in tickets, not chat; scoped status keeps reports
short.

## 2026-11-10: Command naming
- The plugin is named **`ax`** in `plugin.json` (the repo keeps its name). Commands are
  always typed with the prefix: `/ax:status`, `/ax:help`, `/ax:resume`, and so on.
- Each command exists once, as a skill; a future UI sends the same commands to a Claude
  session instead of defining its own.
**Why:** Claude Code already has built-in `/help`, `/status` and `/resume`; a prefix avoids
every present and future clash and groups the commands together.

## 2026-11-10: W12 safety, permissions and cost (settled)
- **Permissions:** unattended Build runs use auto mode plus a project allow-list. The W8
  always-stop list (deploys, pushing to main, rewriting dev, deleting data, messages to
  people) is enforced by hooks, not only instructions. In-conversation permission covers
  that one action and is logged.
- **Secrets and personal data:** agents never read env files, keys or recovery files (each
  domain config lists them); workers get only the test credentials they need, copied into
  their worktree; logs and evidence are scrubbed for tokens and personal data before they
  are saved; real client data never becomes a fixture, test data is generated. Secrets
  from a password manager per domain are backlog B9.
- **Budgets:** a ticket over budget is blocked and its worker stops at a checkpoint; at the
  daily budget no new work starts, running workers finish their current step, I get a push
  and it goes into the digest. Limits are set per project in `/onboard`.
- **Repo and account limits:** each domain config lists the GitHub orgs and repos agents
  may touch; anything else is blocked by a hook.
**Why:** rules that matter are enforced mechanically (Anthropic, poteto); separate configs
per domain already keep identities and data apart.

## 2026-11-10: Repo renamed to stax
- The repo is now `stax` (stack + ax). The plugin inside stays `ax`, so commands remain
  `/ax:...`.

## 2026-11-10: P1 packaging and distribution (settled)
- **Claude Code only for now.** Skills use the open Agent Skills format
  (`skills/<name>/SKILL.md`) so their text stays portable; anything specific to Claude
  Code lives in `agents/`, `hooks/` and clearly marked lines in skills (B4 covers other
  tools later).
- **Four axes, four places:** the process in `skills/`; the tool layer in `agents/` and
  `hooks/`; the domain in each Claude config (identity, accounts, allowed repos, never-read
  files); the project in its own repo (a small stax config file and its `verify` skill,
  both made by `/onboard`).
- **Install:** `claude --plugin-dir ~/Projects/stax` while building; a local marketplace
  (`/plugin marketplace add ~/Projects/stax`) for daily use in all three configs. GitHub
  marketplace only once it's public or shared.
- **Versions:** semver in `plugin.json`, a git tag per release, a short `CHANGELOG.md`;
  daily use runs tagged releases.
**Why:** keeps work days on a stable version while the plugin changes, needs no extra
account access, and keeps the path to other tools open.

## 2026-11-10: P2 skill inventory and conventions (settled)
- **14 commands, all `/ax:`:** help, onboard, make-verifier, triage, explore, shape, build,
  ship (new: dev → main → prod with CI/deploy updates and my approval at each step),
  status (scopes: ticket, agents, goal, digest), pause, resume, stop, correct, retro.
- **Five internal skills, hidden from the menu, written once and shared:** `work-ticket`,
  `verify-ticket`, `merge-ticket`, `tickets` (generic verbs routed to the adapter),
  `write-docs` (single-writer rules, start-here format).
- **Only I start work:** every skill that starts work or has side effects sets
  `disable-model-invocation`. Claude may use `help`, `status`, `triage` and `correct` on
  its own, since they only report or propose.
- **Conventions** (from Anthropic's skill authoring guidance, pstack and Pocock):
  - names: lowercase, hyphens, verb or verb-noun, folder = name;
  - descriptions: third person, what it does + when to use it, concrete trigger words,
    within the format's length limit; tested for triggering in P7;
  - `SKILL.md` aims for ~150 lines (hard ceiling 500, per Anthropic); detail goes in
    reference files linked directly from `SKILL.md` (one level deep), loaded on demand;
  - steps as a numbered checklist the agent can tick off; one example beats a paragraph;
  - anything deterministic is a script with a test (claim and heartbeat, secret scrub,
    evidence bundle, parallel-safety check, budget counter); scripts fail loudly with a
    clear message instead of letting the agent guess;
  - every instruction line names the mistake it prevents (W9); no line explaining what
    the model already knows;
  - Claude-specific lines are marked so a port knows what to replace (P1);
  - English, written for a stranger (P9).
**Why:** short skills with progressive disclosure keep context small; scripts make the
deterministic parts reliable; manual-only side-effect commands keep me in control of
when work starts.

## 2026-11-10: P3 agents (settled)
- **The coordinator is not a subagent:** it is my main chat running `/ax:build`.
- **Four subagents, no reviewer** (W7):
  - `worker` (build): everything inside its own worktree (edit, run, test, commit, push its
    branch); never other worktrees, dev or main, never merges.
  - `verifier` (build): runs the app, tests and browser, writes the evidence folder;
    **cannot edit source code, enforced by a hook**. It gets only the ticket brief, the
    commit and the project's `verify` skill, never the worker's reasoning or hand-off
    claims, and starts with fresh context each round.
  - `prototyper` (explore): one rival prototype in its own worktree plus trade-off notes;
    never merges, only proposes.
  - `researcher` (explore, shape, triage): reads code, docs and web, reports with sources;
    edits nothing.
- **Merge conflicts go back to the worker** with the conflict attached; the coordinator
  never resolves them, since it never writes code.
- **Agent files stay short:** role, tools, model, effort and a pointer to the internal
  skill (`worker` → `work-ticket`, `verifier` → `verify-ticket`). Process lives in skills,
  permissions in agent files.
- **All four start on the strongest model,** including the researcher, because what it
  finds shapes the plan and Shape is one of the most important steps. Lowered later only
  from data (W5, B7).
**Why:** a verifier that can't edit and doesn't see the worker's story stays independent
(Anthropic, Cognition); a coordinator that never writes code keeps its context small.

## 2026-11-10: P4 hooks (settled)
- **The hooks:** always-stop (deploys, pushing to main, rewriting dev, deleting data,
  messages to people → ask); never-read (secret files listed in the domain config → block);
  repo limits (orgs or repos outside the domain list → block); verifier can't edit (only
  its evidence folder is writable); no AI attribution (commit, PR and issue text → block);
  no finish without evidence (hand-off note or `verdict.md` in the right format); secret
  scrub before evidence or logs are written; session start (start-here note and run state);
  heartbeat and budget (lease renewal and token count, rate-limited).
- **Ask vs block:** "ask" for actions that are fine with my OK; Claude Code's own approval
  prompt is how I give permission mid-conversation, and an agent can't fake it. In an
  unattended run an unanswered ask blocks the ticket and goes into the digest. "Block" for
  what must never happen whatever is said in chat. No agent-writable "allowed" flag files.
- **When a hook crashes:** safety hooks fail closed, convenience hooks (session start,
  heartbeat) fail open. Every hook script has a test and runs well under a second.
- **Scripts in the plugin, lists outside it:** never-read files and allowed repos in the
  domain config; deploy commands and branch names in the project config.
**Why:** rules that must hold are enforced mechanically, not by instructions; real
permission has to come from me, through a prompt the agent can't answer itself.

## 2026-11-10: P5 adapters and project config (settled)
- **Generic verbs** are all skills ever use: tickets (find ready, get, create as proposed,
  claim with lease, heartbeat, set state, log milestone, attach evidence, link PR, close),
  docs (read start-here, write a note in one write and re-read, add a decision), code host
  (open PR, CI status, merge; `gh` first).
- **Adapters are mapping files** per backend: each verb mapped to that backend's MCP tools
  or CLI, scripts for the fiddly parts, and how to emulate missing features (for example a
  claim without atomic updates: assign, then re-read). Built in: plain files and GitHub
  Issues. `/ax:onboard` writes any other adapter from a template.
- **Company-specific adapters live in the domain config** (`~/.claude-<domain>/stax/adapters/`),
  never in the plugin.
- **Domain settings:** `~/.claude-<domain>/stax/domain.yml` (identity, allowed orgs and
  repos, never-read files, password manager, default tracker and docs location).
- **Project settings:** a committed `.stax/config.yml` where I own the repo or the team
  agrees; otherwise `~/.claude-<domain>/stax/projects/<repo>.yml`. `/ax:onboard` asks.
  Project settings override domain defaults.
- **How a session knows where it is:** domain from the Claude config it was started with,
  project from the repo it runs in.
**Why:** skills stay generic and portable; company details stay in their own domain; one
lookup order means every session finds its context the same way.

## 2026-11-10: B6 answered
- Each project's context lives in its docs location, found through the start-here pointer
  in the repo's `CLAUDE.md` (W10) and the project settings (P5).
- Domains are kept apart by one Claude config each: identity, memory, settings, domain.yml,
  company adapters. Hooks block repos outside the domain and secret files.
- Switching domain means starting Claude with that domain's config (the shell functions).
- Shared across all domains: only this plugin and my personal rules.
- A project used from two domains is onboarded in each; the project's own docs and
  `.stax/config.yml` are shared, the domain parts are not.

## 2026-11-10: P6 onboarding (settled as proposed)
- **Two levels:** domain setup once per Claude config (starts automatically when
  `domain.yml` is missing: identity, allowed orgs and repos, never-read files, default
  tracker and docs location, password manager placeholder), and project setup once per repo.
- **Reads the repo first,** then asks one question at a time with a recommended answer:
  tracker and space (tests the connection, writes an adapter if none exists), docs location
  and start-here, branch names, worktree setup, parallel limit, budgets, workday end, deploy
  commands, where project settings live.
- **Writes** the settings, the start-here pointer in `CLAUDE.md` and the hook lists, then
  runs `/ax:make-verifier` and a smoke test on a throwaway ticket (create proposed, claim,
  log, drop), and ends with a one-page "how to work here".
- **Re-runs** show a diff and ask before writing; `/ax:onboard tour` only explains how the
  system works.
- Accepted as a first version; revisited after real use (backlog B10).

## 2026-11-10: P7 testing the plugin (settled)
- **Unit tests for every script and hook,** fed fake payloads (AI trailer, push to main,
  verifier edit, crashed hook must fail closed), run in CI on this repo.
- **Skill evals** with Claude Code's plugin eval command: triggering (should and shouldn't
  use each skill; side-effect commands must never start on their own) and behaviour
  (triage routes correctly, shape briefs have every field).
- **Rehearsal project:** first backlog item (B11), not part of the first version.
- **Real use is measured on its own,** with no comparison to the old orchestrator: per
  ticket time, tokens, bugs caught by the verifier vs found later by me, and my
  interventions. The first trial's numbers become the baseline and feed B7 and B10.
- **Release gate:** a version is tagged only when the script tests and evals pass (plus the
  rehearsal run once B11 exists, when the build core changed).

## 2026-11-10: P8 reuse of others' work (settled)
- **Ideas only, no copied text or code, from any source,** whatever its license. Every
  skill is written from scratch to fit the decisions here. Ideas taken: pstack (verify
  skill structure, `correct`, autopilot-stack flow, report-only sweeps), Matt Pocock
  (grill-me interviews, skills as written-down process), HumanLayer (separate research,
  plan and implement; small context), Anthropic (skill authoring guidance; `skill-creator`
  as a tool while building).
- **No runtime dependencies on other plugins.** stax works on its own in every domain;
  other plugins can be installed alongside but are never relied on.
- **Credits section in the README** naming every source of ideas.
**Why:** the original pstack has no license, and copying anything means tracking notices;
writing our own keeps the repo clean to open-source and fitted to these decisions.

## 2026-11-10: P9 open-source readiness (agreed in principle, deferred)
- Direction: MIT license; a README for strangers written at publish time, with the design
  docs kept public; a light `CONTRIBUTING.md` and a `SECURITY.md` (hooks are guardrails,
  not a sandbox); a pre-public checklist (history and content scans, a secrets scan of all
  history, confirm the public commit email, no domain config or company adapter ever
  committed).
- **Not acted on now.** Open-sourcing is discussed again only once the system is finished
  and every backlog item is done.
- State at 2026-11-10: all commits from my personal email, no AI attribution, no employer
  or client names.

## 2026-11-10: v1 build setup (approved with the plan)
- **Scripts and hooks:** plain Node.js, ESM, no dependencies, Node >= 20, tests with
  `node --test`; CI on Node 22.
- **YAML:** stax reads a strict subset of YAML with its own parser (`scripts/lib/yaml.mjs`);
  anything outside the subset is rejected with an error naming the line, never guessed.
- **Run folder:** `<claude config dir>/stax/runs/<project>/` holds the run log and evidence
  bundles, outside the repo and never committed (W7, W10). This build uses it too; tickets
  and hand-off notes stay in `work/` and are committed.
- **Attach evidence for plain-files tickets:** the ≤15-line verdict summary goes into the
  ticket's milestone log with a pointer to the full bundle in the run folder; the bundle
  itself is not committed.
- **Morning digest format** is a shared contract (`docs/contracts/digest.md`) that
  `/ax:build` writes and `/ax:status digest` shows.
- **Merging without PRs here:** the coordinator rebases in a scratch worktree, re-runs the
  checks, fast-forwards `dev` and pushes it; ticket branches are deleted after merge.
**Why:** no install step anywhere; the YAML schemas from P5 stay as decided; the kickoff's
`work/` evidence and run log conflicted with W7 and W10, which win.

## 2026-11-10: Typed scalars in the stax YAML subset
- The only plain (unquoted) scalars that get a type are plain integers, `true`, `false`
  and `null`, in exact lowercase. Every other plain value that a YAML 1.1 or 1.2 reader
  would type as a number, boolean or null (`~`, `Null`, `yes`/`no`/`on`/`off`, `True`,
  floats, octal, hex, binary, `1_000`, `1:30`, `1,000`, `+1`...) is rejected with an
  error asking for quotes. Strings no reader types, such as `0.1.0-dev` and `2026-11-10`,
  stay plain.
- `null` stays because the contracts use it for "not set".
- The check follows the specs literally: bare versions such as `1.2.3` match the YAML 1.1
  float pattern, so they must be quoted (`"1.2.3"`); `0.1.0-dev` stays plain.
**Why:** the parser must never guess, and a file must mean the same thing to any YAML
reader. Two verification rounds of T00 failed on number forms the brief never listed;
briefs for parsers and validators now list their reject cases (W9).

## 2026-11-10: The stax YAML subset is a block-only allow-list grammar
- Block style only: no flow collections, anchors, aliases, tags, block scalars,
  multi-document markers or directives. The one flow form allowed is the exact token
  `[]` (nothing inside), meaning an empty list.
- Keys and plain scalars must match one written allow-list grammar (in
  `docs/conventions.md`); anything else must be quoted or is rejected with a clear error.
  Typed plain scalars remain only plain integers, `true`, `false` and `null`.
**Why:** three T00 verification rounds each found a new edge case in a parser that
rejected known-bad forms; an allow-list grammar ends that, and a verifier can check
against it mechanically.

## 2026-11-10: Proposed W9 fix (brief template)
Parser and validator tickets define the accepted grammar in their "done when", never a
list of bad cases. Status: proposed by the owner after the second occurrence of the
signal (T00); to be built into the Shape brief template (T34) and the `work-ticket`
skill's brief checks.

## 2026-11-10: Plain values are classified by first character
- A plain value starting with a digit, `+` or `-` is only a plain integer, a date
  (`YYYY-MM-DD`) or a suffixed version (`0.1.0-dev`); anything else starting that way must
  be quoted. A value starting with `.` needs a letter next and must not be an `.inf` or
  `.nan` spelling. Words keep the closed list (`true`/`false`/`null` typed; every other
  bool or null spelling quoted). U+0020 is the only whitespace outside quotes; one space
  after `key:` and `-`; no trailing spaces.
- The reader never matches YAML's own number patterns.
- T00 gets a final fix round 5; if it fails, T00 merges with a follow-up ticket and wave 1
  starts without asking again.
**Why:** four T00 rounds failed on corners of YAML's own patterns; classifying by first
character closes the class instead of patching it.

## 2026-11-10: Marking Claude-Code-specific lines in skills
Lines in a skill that only make sense in Claude Code end with `<!-- cc -->`; a passage of
several lines sits between `<!-- cc:begin -->` and `<!-- cc:end -->`. A port to another
agent replaces exactly those lines (P1). Details in `docs/conventions.md`.
**Why:** P1 asks for Claude-specific lines to be marked; one fixed marker makes them
mechanically findable.

## 2026-11-10: Plain-files tickets: evidence, readiness, location
- **Screenshots:** plain-files tickets get only the ≤15-line verdict summary and a pointer
  to the bundle in the run folder; trackers with attachments also get the key
  screenshots (refines W7 "attached to the ticket").
- **Ready (W3):** a blocker in **taste pending** counts as merged, since its code is on
  dev. **Exception:** if the dependent ticket has the same `surface` as the blocker, it
  waits until the taste check is cleared. A **dropped** blocker does not count: the
  dependent moves to **blocked** with the reason "blocker dropped, needs replanning", so
  it reaches the digest.
- **Location:** plain-files tickets live in the main checkout only and are committed by
  the coordinator to the integration branch. Workers read and update tickets only
  through the tickets script at the main checkout path, and never commit ticket files on
  their own branches.
**Why:** W7 forbids committing evidence; taste on a shared surface must settle before
the next ticket on it builds (W4); one copy of each ticket avoids divergent state across
worktrees.

## 2026-11-11: The project's verify skill is model-invocable (exception to P2)
- The `verify` skill that `/ax:make-verifier` generates does **not** set
  `disable-model-invocation`, so the verifier agent can load it directly (P3). This is an
  explicit exception to P2's manual-only rule for skills with side effects, allowed
  because its side effects are local and self-cleaning only.
- Its description is narrowed to verifying a ticket or change against its "done when"
  items, and it always uses its own ports and database (W5), never the project defaults.
- It links to the evidence format through a short `evidence-format.md` rendered into the
  generated skill's folder from the contracts, stamped with the stax version.
  `verify-ticket` compares that stamp with the installed stax version; if the evidence
  format changed since, the verdict notes say so and suggest re-running
  `/ax:make-verifier`.
**Why:** a verify skill the verifier can't load is friction on every ticket; a skill in
another repo can't link to this repo's contracts, so it carries the part it needs.

## 2026-11-11: Internal skills are hidden but preloadable (P2 refinement)
- The five internal skills (`work-ticket`, `verify-ticket`, `merge-ticket`, `tickets`,
  `write-docs`) set `user-invocable: false` (hidden from the `/` menu) and **not**
  `disable-model-invocation`, so the worker and verifier agents can preload them. Their
  descriptions are narrowed to their agent role so the main session doesn't pick them up.
- **Guard:** each internal skill's first step checks its context and stops with a clear
  message if it is missing: `merge-ticket` and `write-docs` need an active build run (run
  state in the run folder); `work-ticket` and `verify-ticket` need a claimed ticket;
  `tickets` needs a project with a configured or default tracker.
- User commands that start work or have side effects keep `disable-model-invocation`
  (P2 unchanged for them).
**Why:** per the current Claude Code docs, `disable-model-invocation` also stops a skill
from being preloaded into a subagent, so P2 as written would keep agents from loading
their own process; the guard keeps a misfire harmless.

## 2026-11-11: Agent models and effort (starting point for B7)
- All four agents use the model alias `fable` (not a pinned ID). The `verifier` runs on
  effort `xhigh`; `worker`, `prototyper` and `researcher` on `high`.
- These per-role settings are the starting point for B7 tuning, changed only from data.
**Why:** P3 says the strongest model for every role; the verifier carries the most
weight (W7), so it gets the most effort.

## 2026-11-11: W9 fix applied: briefs state their accepted grammar
Every ticket that parses or matches input (arguments, files, commands) states its
accepted grammar in "done when"; anything outside it gets a clear message and no action.
Applied to the remaining v1 briefs (T21, T24, T30–T40) before they start; the Shape brief
template (T34) and `work-ticket`'s brief checks carry it forward.
**Why:** third occurrence of the open-ended-pattern signal (T00 YAML, T14 repo limits,
T12 scrub): verification kept finding new bad cases because briefs listed bad cases
instead of the accepted set.

## 2026-11-11: The coordinator decides narrow verification failures itself (W7/W8 refinement)
- **When it applies:** a ticket has failed its verification rounds with tests and
  tampering clean, only a few narrow "done when" items failing, and a fix that closes the
  class (states the accepted grammar) without changing any decision or contract.
- **What the coordinator may do without asking:**
  - grant one extra grammar round, and log it;
  - if that round fails too: **merge with a follow-up ticket** when every remaining
    failure **fails safe** (over-cautious: asks instead of blocks, over-redacts,
    over-rejects); **block and ask the owner** when anything **fails open** (lets
    through what it should stop).
- Every such decision is listed in the morning digest under **"decided for you"**.
- **Always ask the owner** for: decision or contract changes, taste, and anything that
  fails open.
**Why:** T00, T12 and T14 each stalled on owner questions whose answer followed a clear
pattern; a fail-safe failure can wait for a follow-up, a fail-open one cannot.

## 2026-11-11: The coordinator claims; workers never do (W5 refinement)
- The **coordinator** claims a ticket (holder = the worker's `t/<id>-<slug>` branch) right
  before launching its worker. W5's "claim and worktree" step moves to the coordinator.
- `work-ticket`'s guard **only checks**: the ticket is `in progress` and held by this
  worker's branch; otherwise it stops and changes nothing. It never claims, and never
  makes up a branch name.
- The worker's **heartbeat hook still renews the lease**, matched on the holder branch.
- Supersedes the `work-ticket` part of 2026-11-11 "Internal skills are hidden but
  preloadable" ("needs a claimed ticket" now means: claimed by the coordinator for this
  worker's branch).
**Why:** T20's verification found that a guard which claims lets a misfire with only a
ticket id take work (fails open); keeping atomic claims in one place closes that.

## 2026-11-11: Nobody pushes without a passing check (W8/W9 fix)
1. **Nobody pushes any branch, the coordinator included, unless `node scripts/check.mjs`
   passes locally first.**
2. Made mechanical by a pre-push git hook that runs the check, installed by a setup
   script, with a test (ticket T09). Until it lands, the check is run by hand before
   every push.
3. The parallel-safety check runs whenever tickets are added or changed; overlaps are
   fixed before committing.
4. CI runs only on `dev`, `main` and pull requests; ticket branches are already checked by
   their verifier.
**Why:** CI on `dev` failed 7 times, always from the coordinator's own ticket and docs
commits ("the real work/tickets plan has no overlap inside any wave"), because `dev` was
pushed without running the check.

## 2026-11-11: Command hooks check accepted shapes; threat model stated (T14)
- **Threat model:** the safety hooks catch our own agents' mistakes, not a deliberately
  malicious agent. Verification checks the hooks against the accepted command shapes (the
  grammar), not against new evasion techniques beyond it.
- **Whole-command allow-list:** if a Bash command's raw text contains `git` or `gh`
  anywhere, the command must match one of a few accepted shapes (simple commands joined
  only by `&&` or `;`, literal arguments, no env prefixes, wrappers, variables or
  substitutions in git/gh arguments, no git config or remote changes before a network
  call; URLs normalised before checking). Anything else containing git/gh is blocked with
  a message saying how to rewrite it.
- **The real boundary is server-side:** branch protection or rulesets on main, and scoped
  credentials per domain (a fine-grained token limited to the allowed repos).
  `/ax:onboard` documents and helps set this up (follow-up ticket T26).
**Why:** three rounds showed that interpreting arbitrary shell has no end; accepted
shapes close the class for our own agents, and the server enforces what hooks can't.

## 2026-11-11: Precedence: ticket-specific instructions win; fail-open gaps gate activation
- A ticket-specific instruction from the owner beats a general rule.
- A fail-open gap may merge before release **only** when its follow-up ticket blocks
  activation: hook registration (T40) or Ship. Applied to T12: it merges with follow-up
  T27 (email in a URL query or fragment; password with an empty user), and T40 does not
  register the scrub hook until T27 is fixed and verified.
**Why:** the owner's earlier T12 instruction and the later general fail-open rule
conflicted; nothing reaches real use before activation, so gating activation keeps the
safety while unblocking the build.

## 2026-11-11: The coordinator applies the precedence rule itself
- When a fail-open gap's follow-up can block activation (hook registration in T40, or
  Ship) and nothing live uses the code yet, the coordinator merges with that follow-up
  without asking and lists it in the digest under "decided for you".
- The owner is asked only for fail-open gaps in code that is already live or has no
  activation gate.
- Applied first to T14 (follow-up T44 blocks T40) and T06 (follow-up T45 blocks Ship).
**Why:** the owner's answers to T12, T14 and T06 followed this pattern every time.

## 2026-11-11: "Running" comes from heartbeats, never from memory (W9 fix)
- In build and status, a claimed ticket with no heartbeat for ~10 minutes shows as
  "claimed, not running" and is flagged to the owner. Built into `/ax:build` (T35) and
  `/ax:status` (T37).
- Until then, the coordinator checks each "running" ticket for a recent heartbeat before
  every report.
**Why:** T09 was claimed and reported as running for hours with no worker ever launched.

## 2026-11-11: Follow-ups are sorted by failure direction; wave 2 goes first
- Fail-open follow-ups that block activation (T40 or Ship) stay in v1.
- Fail-safe follow-ups go to a v1.1 list in the backlog, built after Ship.
- Wave-2 tickets get priority for free worker slots.
**Why:** v1 should ship once nothing fails open; fail-safe polish can wait.

## 2026-11-11: Accepted forms for finding the main checkout (T46)

**Decision.** Skill and adapter commands never run git inside a command substitution. Git
commands use literal values (`git -C <MAIN> …`, with `<MAIN>` noted from an earlier step).
Non-git commands may use `$(node <plugin>/scripts/main-checkout.mjs [--tickets])`; the
script asks git itself (from node, with `GIT_DIR`, `GIT_WORK_TREE` and `GIT_COMMON_DIR`
dropped) and refuses with exit 1 whenever it can't prove the main checkout.

**Why.** The command hooks block git inside substitutions (2026-11-11 T14 entries), so
the skills must not need it; computing the path in node keeps one tested implementation.
Exotic layouts that still resolve wrongly are T51, which blocks T40 (precedence rule).

## 2026-11-11: Closing T36 and T37 after a fourth round; extra rounds enforced by the validator

**Decision (owner).** T36 merges at its round-4 commit and T37 at its round-4 commit;
round-4 checks count as evidence only. Their remaining fail-open gaps go to follow-ups
that block Ship (T53, T54; T54 includes the heartbeat rule). T43 returns to the front of
the queue as T52: extra rounds are enforced by the validator and a round gate, not by the
coordinator's memory.

**Why.** The coordinator granted fourth rounds the contract does not allow and wrote
grant lines outside its grammar. This is the second coordinator mistake with the same
cause as T09 (state kept in memory instead of checked mechanically).

## 2026-11-12: How the main checkout is found (T51), stated in the config contract

**Decision (owner).** `docs/contracts/config.md` states that `<MAIN>` is what
`scripts/main-checkout.mjs` prints, and that the script refuses when it cannot prove the main
checkout. The project-name rule (parent of the git common dir) is unchanged.

**Why.** The owner approved stating precisely how the main checkout is found, as long as no
decision and no relied-on behaviour changes. Ten components still derive the project name from
the common dir; switching them would change behaviour, so it was not done.

## 2026-11-12: Drop T56; no new gate, counter or validator tickets before Ship

**Decision (owner).** T56 is dropped; T52's round counting stays on dev. T56's three gaps and
the `record` format idea go to the v1.1 list with its design problem (it would block tickets
on log lines our own skills write). From here to Ship, no new tickets for gates, counters or
validators unless something fails open in live code; finish the remaining tickets and wave 3.

**Why.** The gate and validator tickets kept failing on rarer edge cases while the build
waited; the remaining risk is narrow and the coordinator writes round numbers on every line.

## 2026-11-12: Skill shell lines: no Skill hook; onboarding offers the setting, recommends off

**Decision (owner).** T40 merges without the `skill-shell` hook. Onboarding offers
`disableSkillShellExecution` with its trade-off (it closes the skill-shell gap, but disables
`!` lines in built-in and account skills) and recommends leaving it off for now; the README
documents the gap. The owner's smoke test checks that the setting blocks a `!` line when on.
The question is in backlog B10.

**Why.** A hook on `Skill` missed eight mistake-type forms live, cannot see a skill edited
after session start, and blocked every bundled skill and `/ax:resume`'s `/loop` step. No ax
skill uses `!` lines.

## 2026-11-13: Skill shell lines: onboarding recommends disableSkillShellExecution on

**Decision (owner).** Replaces the recommendation of 2026-11-12. Before asking, onboarding
scans user, project and installed plugin skills for `!` lines and lists exactly which would
stop working (or says none), then recommends turning `disableSkillShellExecution` on.

**Why.** The 2026-11-12 trade-off was wrong. The docs say the setting covers user, project,
plugin and additional-directory skills, "Bundled and managed skills are not affected", and
claude.ai-synced skills never run these lines locally. No ax skill uses them, so turning it on
closes the gap at a small, visible cost.
