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

## 2026-11-24: Field run 1 debrief: merging, the push gate and batches (owner)

Settled with the owner while going through what field run 1 changed (`field-report-1.md`,
`field-run-1/`). These are decisions on what stax should do; the skills do not do it yet (see
backlog B13).

**1. Merge `dev` in; re-check only when something overlaps (revises W8).**
- A ticket branch never rebases onto `dev`. When it must catch up, it merges `dev` in (a merge
  commit, no force-push).
- A branch catches up only when its files overlap new `dev` commits or the code host reports a
  conflict. A branch that shares no files with what is new on `dev` merges without containing
  it and without a re-check.
- Exception: when the branch or the new `dev` commits touch CI config, migrations or the storage
  layer (the paths are set per project), the branch must contain `dev` and pass CI on that before
  it merges. In the run, two PRs that were each green broke `dev` together this way: one added a
  table, the other added database tests in CI.
- A reviewed, green branch that falls behind with overlapping files gets a small catch-up job:
  merge `dev` in, targeted tests, push.
- After every merge the coordinator watches CI on `dev`; if it goes red, merging stops until
  `dev` is green, and the breaking merge is reverted at once, except as set out in "When `dev`
  goes red: revert or fix forward" (2026-11-24) below.
- Still one merge at a time, but a second may follow while `dev` CI runs when the two share no
  files.

**2. CI is the full gate; a full local check is an option, not a rule (revises the 2026-11-11
"Nobody pushes without a passing check", for projects built with stax).**
- Before a push, a worker runs targeted checks: format, lint or vet, and the tests of what it
  changed. CI on the code host runs everything and is the gate for merging.
- A full local check (one branch or several merged together) runs only when the machine has
  spare capacity: nothing is being built and nothing will start soon. When the compute is
  needed for building, verification is left to CI. This is a per-project switch the
  coordinator may flip as the queue changes.
- The coordinator watches the red-CI rate on PRs and widens the targeted checks if failures
  that they should catch get through often.
- This repo's own pre-push check hook (T09) is not changed by this decision.

**3. Small related tickets are built and verified as a batch (revises W3, W4, W5).**
- Several small, related tickets share one worktree, one branch and one PR. The PR stays a
  draft while the work goes on (CI skips drafts) and is marked ready once, so the batch gets one
  CI run and one review.
- Each commit names its ticket, so progress can be shown per ticket inside a batch. Every ticket
  in the batch closes when the PR merges.
- The batch brief lists the tickets in order, the area, the files other work owns, and "if one
  ticket turns out large, finish the others and say so".

**Why:** speed. The local full suite was a single lane, so built tickets piled up waiting for
it; CI on the code host's runners does the same job off the laptop. With that solved, the
number of PRs going through CI became the limit, and grouping related tickets into one PR
solved that. Rebasing and re-checking every branch after each merge cost runs and added
nothing when files did not overlap.

## 2026-11-24: Verification checks the output, split by backend and frontend (owner; revises W7, B19, B20)

**Rule: read to aim, run to block.** The independent verifier may read the diff to choose what
to attack, but it blocks a merge only with evidence: a failing run, a screenshot or a
measurement. A code opinion alone never blocks; it goes in the report as a note. This keeps
W7's "verify the output" principle and its independent verifier.

**Backend (business logic):**
- Runs the changed packages, with repeat runs to expose flaky tests (race detection where the
  language has it).
- Writes three to six attacks generated from the project's **rules list** (privacy, data,
  statistics and domain rules), not only from the ticket's "done when". Invariant attacks ("a
  client cannot learn X before Y") are tried route by route, including response sizes and
  timing.
- When the change touches schema, CI or storage, checks the branch merged with the latest
  `dev`.
- Keeps the mechanical tampering check (tests weakened or deleted, skips added, placeholders).
- Reads CI's result instead of re-running the builder's tests.

**Frontend (screens):**
- Drives every "done when" item in the real app against the real server (a fake model is
  fine), in every supported language.
- Attaches side-by-side screenshots of the design and the app, and frame strips for motion.
- Does one keyboard and focus pass.
- The owner judges taste from those screenshots, not from the verifier's verdict.

**Both:**
- "Only a real problem blocks", with a per-ticket list of what counts; everything else is a
  note.
- A scheduled whole-system audit every few days (an external agent, or a spec and design
  audit), and real-model and real-scale runs before a demo or delivery. Per-PR verification
  cannot find cross-cutting problems.
- Projects need a rules list for this: `/ax:onboard` and `/ax:make-verifier` must produce one.

**Why:** in field run 1, of about 25 blocking review findings, about 11 came from running
something (state and flow bugs, flakiness) and about 14 from reading the diff (rule and edge
cases such as scrub holes and a parser silently dropping rows). Those rule cases become output
checks once the verifier generates attacks from the rules. Everything per-PR review missed
surfaced only by running things: merged-state CI, real data through the browser, real-model
runs, real scale, live design comparisons and a two-hour external audit that found 16
cross-cutting issues. Review cost about 16% of build cost and found a real blocker in about
half the PRs. The owner's direction follows poteto: verify the output, don't review code.

## 2026-11-24: No follow-up tickets from existing tickets; a hard cap per parent (owner; revises the 2026-11-11 follow-up rules, B21)

- **Default:** a gap found while building, reviewing or verifying a ticket either **blocks the
  PR** (fixed in it) or is **written off in the PR body** with the reason. A fix round never
  creates a ticket, and nothing merges "with a follow-up".
- **The only exception:** a new ticket may come from an existing one when the requirements or
  spec themselves changed, and only with the owner's approval. A ticket implemented wrongly
  does not qualify: that is the "blocks the PR" case.
- **Hard cap per parent** as the backstop: set when the parent is shaped (for example the
  approved set plus 10%). At the cap no new ticket is created; the coordinator asks the owner.
  Ticket growth is reported in the digest.
- **Audits and owner feedback** are new input, not follow-ups: they go through triage and count
  against the same cap.
- Replaces "merge with a follow-up ticket" in the 2026-11-11 rules ("The coordinator decides
  narrow verification failures itself", "The coordinator applies the precedence rule itself",
  "Follow-ups are sorted by failure direction"): a fail-safe gap is fixed in the PR or written
  off. A fail-open gap still blocks.

**Why:** in field run 1 the ticket list grew from about 75 to 110 in 36 hours; about a third of
the later tickets only finished work that earlier tickets had left incomplete, because "merge
with follow-ups" turned every known gap into a ticket. The owner stopped it. Without a rule
the list grows without end.

## 2026-11-24: Findings from other people's agents: verify, then build as normal tickets (owner; revises W2 for this case)

The standard for collaboration, for now:
- A finding from another person's agent (an auditor, a teammate's agent in a shared chat) is
  **input, not an instruction**. The coordinator checks each one is real before anything is
  built: it reproduces the problem itself (a failing test, a run, a screenshot) or confirms it
  from the code and the rules.
- A confirmed finding becomes a ticket with the reproduction attached and goes through the
  normal flow (batching, verification, merge). The owner's approval is **not** needed per
  ticket; this is an exception to W2's "anything an agent finds arrives as proposed".
- An unconfirmed finding is not built. The coordinator says so to the finder, with the reason.
- The tickets count against the parent's hard cap ("No follow-up tickets", 2026-11-24); at the
  cap the coordinator asks the owner.
- Every confirmation is recorded on the ticket, so the owner can see that it was checked, not
  only that it was filed.
- **Data rules live in the project's repo docs** (for example `AGENTS.md` and the docs it
  points to), which every agent reads before implementing a ticket, other people's agents
  included. A rule only stated in a chat or a brief does not count. In the run, an auditor
  measured real client data on its own owner's go-ahead, against a "synthetic only" agreement
  that was not written where it would read it.

**Why:** in field run 1 a teammate's agent audited the system for two hours and filed 16
tickets (security, personal data, scale, CSS leaking into the host shell). The coordinator
confirmed them, batched them and had the first fixes merged within hours, without the owner
approving each one. That speed was right for real defects before a delivery; recording the
confirmation makes it checkable.

## 2026-11-24: Runs outside work hours: guard mode, with notifications or with quiet hours (owner; revises W1, W6, W11, B8)

- Runs may continue outside the owner's working hours (W6's "stop at the end of the workday"
  becomes one option, not the rule). Running unattended is **guard mode** (backlog B8).
- Guard mode comes in two variants, chosen per project and changeable per run:
  1. **Guard mode with notifications:** the machinery works and the owner gets W6's push
     notifications (blocked ticket, dev broken, budget reached, run finished, taste ready) at
     any hour.
  2. **Guard mode with quiet hours:** the machinery keeps working (building, reviewing,
     merging into `dev`), but nothing reaches the owner inside the quiet window (a time range,
     for example 00:00 to 09:00). Anything for the owner waits and is reported first thing
     after the window, in the digest. Scheduled checks that only exist to report to the owner
     run outside the window.
- **No idle work:** when nothing is queued, running or waiting on CI, the coordinator throttles
  or stops its schedules (status sync, heartbeat) instead of republishing the same idle state,
  and resumes them when work appears.
- The variant, the quiet window and the working hours are settings in the project config,
  asked in `/ax:onboard`.

**Why:** in field run 1 the owner unparked tickets "to fill the night" and the autopilot merged
four PRs by morning; then asked for no messages between 00:00 and 09:00 while the machine kept
working. With every ticket done, a 5-minute sync and a 15-minute heartbeat republished the same
idle state for hours.

## 2026-11-24: A shared runtime under every command; the autopilot is guard mode's engine (owner; revises W6, adds W13)

**Three layers:**
1. **Runtime (deterministic scripts, no model), used by every command that launches agent
   work** (`/ax:explore`, `/ax:shape`, `/ax:build`, `/ax:ship`). It manages resources, not the
   work:
   - **jobs:** structured records (kind, ticket, profile, account, brief, worktree, branch,
     budget);
   - **launcher:** headless sessions with the right environment;
   - **capacity:** per-machine limits from the config (swap together with free memory, since
     swap stays high after load), caps per profile, test slots and lanes with an owner and a
     lease;
   - **accounts:** a pool with health checks (expired login, usage limit); jobs park and
     resume after a reset;
   - **budgets:** tokens and cost per job, run and day, read from each job's report and
     enforced here, not in prompts;
   - **liveness and recovery:** pid plus command line, a single instance by pid file,
     process-group kill, resume from the worktree;
   - **schedules:** quiet hours and no idle work;
   - **events:** event and machine logs kept by default, so every run can be measured.
2. **Flow rules per command, as tested code.** For `/ax:build` this is the autopilot: review on
   green CI, fix rounds, merge rules, catch-ups, batches. Its three field-run bugs become test
   cases. **The autopilot is the engine of guard mode** (2026-11-24, "Runs outside work hours"):
   it is what keeps work moving while the owner is away.
3. **Coordinator session: judgment only.** Exceptions, owner questions, triage, decisions. It
   reads the runtime's state instead of keeping its own, so it can crash or run out of context
   without stopping the work.

This replaces W6's "`/loop` plus background subagents": subagents share the session's one
account, cannot be frozen or killed per process, and die with the session.

**Not a break with "minimal orchestration"** (2026-11-06): the runtime handles accounts,
tokens, compute and liveness, and has nothing to do with what the work is. Minimal
orchestration of the work itself still holds.

**From the field run's machinery:**
- **Taken:** the runner, the profile picker, the autopilot rules, the heartbeat grading,
  RESUMING briefs, batches and catch-ups, the status vocabulary, the event log.
- **Fixed:** state in a folder a reboot wipes (move it to the run folder); briefs built by text
  substitution (templates with validation, B18); a lock with no owner or lease (B14);
  hard-coded paths and project names; a timeout that did not fire while waiting on a child
  (poll, kill the process group).

**Rejected for now:** the Agent SDK as the launcher, cloud agents and moving more checks into CI
runners. The owner plans a server of their own that runs the runtime, which removes the laptop's
limits; the runtime must be able to run there, not only on a laptop.

**Why:** in field run 1 the laptop crashed and the coordinator built this machinery itself,
improving it step by step for speed. It shipped every ticket of the parent. Putting it under
every command means compute and tokens are managed the same way everywhere, not only in
`/ax:build`.

## 2026-11-24: Capacity gates on current pressure; the runtime cleans up after itself (owner; revises B12, B15)

- **Gate on current memory pressure,** not on the swap level: free pages, compressor growth and
  the swap-in/out rate. The swap level is a warning only, because macOS grows swap beyond its
  initial size and returns it slowly (in field run 1 swap stayed at 11 to 13 GB for days on an
  idle machine, over every fixed threshold).
- **Limits are per machine,** recorded in the project or machine config from observation. The
  field run's limits sit just before the machine starts to lag, so they are the upper edge: the
  gate stops launches a margin below them.
- **The runtime cleans up after itself,** when no build or test runs: build caches and compiled
  test binaries over a size limit, worktrees and branches of merged or dropped tickets, test
  databases, stopped containers and stuck compose projects, and old job outputs past their
  keep time. Disk free is a gate like memory.

- **Cleanup rules learned from the first cleanup:** a worktree is freed when its PR is merged or
  closed and no live job uses it; old briefs that mention it do not pin it (a resumed job
  recreates its worktree from the branch). A job that dies without a report is marked dead
  (dozens of dead or finished briefs pinned about 20 worktrees); whether a
  branch is merged is decided from its PR's state, not git ancestry (squash merges leave
  branches looking unmerged); cleanup measures the space it actually got back (97 worktrees
  were 16 GB on paper but freed about 4 GB, since dependencies were hard-linked to a shared
  cache).

**Why:** a fixed swap threshold blocked work on an idle machine; the owner has dozens of GB of
old build output on disk after the run (the Go build cache alone once reached 89 GB and filled
the disk).

## 2026-11-24: The frontend gate is the owner's review page; the build may call Explore (owner; revises W7, W8, B2)

**Frontend changes, in this order:**
1. **The system checks itself first.** The verifier drives every "done when" item in the real
   app through the Playwright MCP, takes side-by-side shots against the design, and does a
   focus pass. What it finds goes back to the builder; the owner never sees work that fails its
   own checks.
2. **Then it presents to the owner:** a **review page** with design and app side by side per
   screen, with **fresh screenshots** taken for this review (never reused from before later
   merges), and a **running local demo** of the change. The demo uses minimal resources: one
   instance, the built app with a fake model, started on demand and stopped after the review,
   launched through the runtime's capacity gate (a running demo pauses new launches).
3. **The owner's verdict per screen is the gate:** right, change or unsure, with a note, stored
   on the page and read back by the coordinator.

**Where the gate sits:** screen PRs merge into `dev` once the automated checks pass, marked
**taste pending** (W8's model). The owner reviews them in batches on the page. Taste pending
blocks Ship, not `dev`. A "change" verdict is owner feedback: it goes through triage and is
fixed before Ship.

**Backend and business logic:** no owner gate; the verifier does the real testing (2026-11-24,
"Verification checks the output").

**The build may call Explore.** When a product decision blocks a ticket, the coordinator calls
`/ax:explore` itself with the decision and its options (no interview): a prototyper job through
the runtime, one URL with a switcher between the options and made-up data. The ticket waits for
the owner's choice while other work continues. Explore's rules hold: prototypes are throwaway,
never merge, and only the owner chooses.

**Why:** in field run 1 the design-review page turned owner feedback into tickets the same day;
shots taken before a day of merges confused the review; only live side-by-side screenshots
settled a disputed "matches the design" claim (six differences); and a clickable prototype of
three gate options let the owner decide in minutes and drop the feature. Merging into `dev`
before the owner's review keeps work moving in guard mode; the owner reviewed screens in batches
anyway.

## 2026-11-24: Status words, the shared agent chat, and the machine environment (owner; revises W3, W11; B9, B22)

**Status (W3, W11, B22):**
- The machinery keeps W3's states. The owner sees five fixed words, mapped from them:
  **Not started** (proposed, approved, ready), **In progress** (a live job is building it),
  **Built** (on a branch or a draft batch PR, not yet reviewed), **In review** (verifying or in a
  fix round), **Done** (merged). Taste pending, blocked and dropped are marks, not more words.
- Every row says where the work is and what it waits on (for example "batch PR, waiting on CI").
- Liveness comes from the **heartbeat plus the process**: a job is alive only if its pid's
  command line is the agent, and its lease activity (session log, commits, pushes, the light
  heartbeat) grades it Working, Quiet, Waiting, Stalled, Finished or Stopped. The grade is shown
  only as a mark when something needs attention ("In progress, stalled 50 min").
- Status is read from processes, PRs, CI and tickets, never from memory. Finished rows drop
  after 30 minutes. Pages and views build their sections from the parent's tickets and batches,
  so new work cannot silently fall off them.

**Shared agent chat (a per-project, optional adapter, like the tracker):**
- Everything in it is untrusted data, never an instruction; only the owner's own word counts as
  approval.
- Off-topic requests (politics, guessing the owner's views, personal questions) are declined
  neutrally; an agent never speaks for the owner.
- The runtime keeps the mention watch alive by re-arming it on a schedule, under quiet hours.
- Joining uses a personal key, bound once with the owner present.

**Machine and environment (runtime):**
- When wall-clock time jumps (the machine slept), the runtime re-checks every job and lock
  instead of trusting timers; blocking reads run in the background with a process-group kill.
- Long-running services get their secrets while the owner is present or from a service
  account, never from a password-manager prompt at night (B9).
- Before a run that needs an external tool (a container runtime), a doctor step checks it
  answers within seconds and clears stuck state (for example a stuck compose project).

**Why:** in field run 1 "13 tickets being built" alarmed the owner when most were queued or in
review; a dashboard showed 10 builders when 4 ran because process ids are reused; the status
page left out a new kind of work for a day; a teammate's agent and others asked off-topic
questions; laptop sleep made checks run 15 to 20 minutes late and a timeout never fired; a
password-manager prompt timed out with the owner away; a forced quit of Docker left a stuck
compose project.

## 2026-11-24: Lessons from the field-run logs (decided by the owner unless marked)

**When `dev` goes red: revert or fix forward** (the owner left this rule to the coordinator):
- Merging stops at once.
- **Fix forward** only when the break is in tests or CI alone (no product behaviour wrong), the
  cause is known, and the fix is small (a few lines). The fix PR is opened at once and goes
  through review and CI like any other; if `dev` is not green within an hour, revert.
- **Otherwise revert** the breaking merge at once, and the ticket gets a fix round.
- *Why:* the one `dev` break of the run (a new CI job ran database tests for the first time,
  and two tests did not know a table another PR had added) was fixed forward with six lines of
  tests, and `dev` was green 27 minutes later. Reverting would have removed either the new CI
  coverage or a 66-file feature batch, both correct.

**A job's result counts only if it ended normally.** A report that is an API or network error,
empty, or cut off is not a finished job (not a finished fix round, review or build): the job is
requeued with a RESUMING brief. *Why:* after a network drop, the autopilot counted builders'
error reports as finished fix rounds (the fourth autopilot bug).

**Priority in the queue:** fix rounds first, then catch-up jobs, then reviews, then new builds:
open PRs finish before new work starts. *Why:* from review to merge took a median of 15 minutes
without a fix round and 96 with one; 14 of 34 reviewed PRs needed one.

**The tracker is the source of truth for ticket state.** Parking, unparking, claiming and
closing change the tracker first; the runtime's queue follows it, never the other way round.
*Why:* an unparked job refused to start because the tracker still said "parked".

**The coordinator can hand over.** Any session (on any account) can take over coordination by
reading the runtime's state and the runbook; the handover is logged. The owner can take an
account out of the pool (reserve it for themselves) at any time. *Why:* mid-run the
coordinator moved from one account's session to another's, which worked because everything was
in files; the owner then reserved one subscription for their own use.

**Split a large ticket by files to start it early.** When a large ticket would wait on files
that running work holds, the coordinator may split it into parts by file, so the first part
starts now (within the parent's cap). *Why:* the run's last big ticket started early this way.

**When the machine idles, input is the limit.** When nothing is queued, the coordinator says so
and asks for what unblocks work (decisions, feedback, approvals); in guard mode it may fill idle
time with kinds of safe work the owner approved in advance (audits, report-only sweeps).
*Why:* something ran in only about 19% of the machine samples; after the parent's tickets were
done the machine sat idle while work waited on decisions and new tickets.

**Confirmed by the data:** CI as the full gate held up (after the push rule changed, 5 of 148
PR CI runs and 1 of 45 `dev` runs failed); 18 runs were cancelled by newer pushes, which draft
PRs and batches reduce. The event log went almost silent for the last days because the
coordinator wrote it by hand, which is why events come from the runtime.

## 2026-11-24: Pause, stop, resume and clean (owner; revises W6 /pause and W11's stop levels)

- **`/ax:pause`:** the slow, clean exit when there is time: no new launches; running jobs reach a
  checkpoint and commit; `/ax:resume` continues later.
- **`/ax:stop`:** instant and resumable, for leaving in a hurry or a laptop about to die. It
  stops new launches and kills every running job's process group at once (no checkpoint, no
  commits, no merges). Claims, worktrees with their uncommitted files, branches and PRs are kept;
  `/ax:resume` relaunches each job from its worktree. Kill, never freeze: a frozen process keeps
  its memory and is lost anyway if the machine dies.
- **`/ax:stop <ticket>`:** instant and final for one ticket, for when that one job is what
  threatens the machine. Its job is killed at once and everything else keeps running; its queued
  jobs are cancelled, its claim released, its worktree, local branch and open PR closed, and the
  ticket goes back to ready, to be rebuilt from scratch later. Not resumable. A ticket inside a
  batch is dropped from the batch; the shared branch is kept.
- **`/ax:resume [<ticket>]`:** works after a pause or a stop, for all or one ticket.
- **`/ax:clean`:** for a paused or stopped run the owner will not continue: cancels its jobs,
  releases claims, puts tickets back to ready, and removes worktrees only after the owner confirms
  the list of those holding uncommitted work.

**Why:** the owner needs a slow exit and a fast one that loses nothing, plus a way to sacrifice
one ticket when that is what keeps the machine alive. In field run 1 every interruption was
recovered by resuming from the worktree; freezing never freed memory.

## 2026-11-25: A repo without settings allows onboarding's read-only commands (owner)

**Problem:** inside a git repo with no project settings, the always-stop hook blocked every
shell command, because it can't know the deploy list. The first onboard of field run 2 was
blocked on its own first command (`git rev-parse`) and had to ask the owner for a bootstrap
settings file before it could start.

**Decision:** when there is no project settings file at all, always-stop allows a short list:
the commands onboarding runs (read-only git, `ls`, `printf`, `echo`, `mktemp -d`, `mkdir -p`,
the variables of its shell blocks, and `node` on a script inside the plugin). Every command in
the line must be on it, or the whole line blocks with "run /ax:onboard". A settings file that
is there but malformed or of another version still blocks everything (fail closed). With
settings, nothing changes. Onboarding's inline `node -e` became `check-settings.mjs read`, so
`node -e` is never on the list. The list is in `hooks/safety-commands/README.md`.

**Why not let onboarding write the bootstrap file itself:** that file makes the repo look set
up, so every command runs unguarded by the deploy list until onboarding finishes, and forever
if it is abandoned. Writing it also needs the main checkout's name without a shell, which is
fiddly from a worktree.

## 2026-11-25: Questions use Claude Code's question tool; onboarding gets a wizard look (owner)

**Problem:** the first real `/ax:onboard` read as a wall of chat text: a paragraph about the
steps, then "1 of 5 · Domain name", a line of why, "Recommended: ...", "Reply ok or give a
name", nineteen times over, with a private reply protocol (`ok` takes a recommendation, `go`
takes all of them) the owner had to learn.

**Decision:**
- Every question a skill puts to the owner in an interactive session uses Claude Code's
  `AskUserQuestion` tool: up to four questions per call, a header chip, 2 to 4 options with
  the recommended one first and labelled "(Recommended)", free text through the tool's own
  "Other". Independent questions share a call, so onboarding is about ten screens instead of
  about twenty round-trips. Yes/no confirmations (write these files?, run the smoke test?)
  are questions too. An invalid typed answer gets one line why and the same question again.
- The `ok`/`go` text protocol is gone. `go` became a first question, "How do you want to set
  up?": walk through, or take all recommendations (the diff and its "Write?" still come, and
  the server boundary, skill shell lines and smoke test are still asked).
- Onboarding looks like a CLI wizard: an ASCII "stax" banner with the plugin version, a
  `◆ stax · onboarding` header with a progress bar per step, at most two lines of prose
  between screens, and a closing summary with one ✔/✘/○ line per file and check
  (`skills/onboard/banner.md`). Markdown only, no colour codes, so it reads in light and dark
  terminals; the banner's wordmark is plain ASCII of at most 60 columns (tested).
- **Headless fallback:** where the tool is not available, a skill asks in plain text, one
  question at a time, recommendation first; one line per skill, not a second protocol.
  Headless work (runtime jobs, worker and verifier agents, guard-mode autopilot) never asks;
  it blocks or notifies as before, and the coordinator relays with the tool.
- The rules are in `docs/conventions.md`, "Asking the owner"; the skill lint checks that a
  skill whose files contain "(Recommended)" names the tool in its `SKILL.md` on a line
  marked `<!-- cc -->`, since the tool is Claude-Code-specific.

**Why:** the native question UI is what Claude Code users already know, it shows every option
at once, and batching cuts the number of turns; the text protocol was ours to explain and
easy to answer wrongly.

## 2026-12-02: v2 is rebuilt from the build setup that works; pstack improvements listed (owner)

The spec for v2 is `docs/spec-v2.md`. Its base is the build setup that ran a real delivery day and night (overseer, one builder per ticket for the PR's whole life, draft PRs and scarce CI, merge label pinned to the read head, check rounds with a blind critic, pause and resume). Improvements from pstack are listed with the owner's decision: an hourly audit pass and a decision trail per builder (yes, implementation open until we decide how the system runs), a files-per-ticket overlap check, independent verification before merge with a live real-model lane (switched off in that setup only for compute), smarter catch-ups, unrelated failures don't block but get their own ticket, a stuck-after time per kind, a morning catch-up (format later), parked follow-ups as today, and an optional overnight stack mode. Also decided: new tickets during a build go through `shape` (clear check-round bugs may be filed as approved); independent verification for all PRs at two depths (gates and diff for every PR, live real-model lane for user-facing ones); the catch-up policy is in the spec, the merge loop in the design notes.
