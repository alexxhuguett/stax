# Design map

Everything that has to be decided before building, split into the **workflow** (how work
flows between me and agents) and the **plugin** (how that is packaged in this repo). Each
component lists the questions to settle. Answers go to `decisions.md`; this file tracks
status.

Status: ⬜ open · 🟨 in discussion · ✅ decided

## Part 1: the workflow

### W1. Operating model ✅ (decide first: everything depends on it)
- What a normal day looks like: steering parallel chats myself, a coordinator working
  through tickets, or a mix?
- Where I step in: approving work before it starts, reviewing before merge, both?
- Autonomy levels and how they grow: daytime only → unattended runs → overnight merges?
- How many parallel threads I can actually review (research says 3–5).

### W2. Intake and shaping ✅
- Where work comes from: my own ideas, tickets, bug reports, findings from sweep agents.
- How a vague idea becomes buildable: an interview ("grill me"), a written brief, a
  prototype, signatures with empty bodies? Per kind of task?
- The minimum a brief must contain (goal, scope, done-when, owned files, out of scope).

### W3. Work units and tracking ✅
- The unit: ticket, issue, or file in the repo?
- Ticket format: owns, blocked-by, done-when, links to designs/specs.
- States, including whether there is a "proposed" state that needs my approval.
- How agents claim work without collisions.
- Sizing rule (one session, ~30 min of my review).

### W4. Planning and decomposition ✅
- Who breaks big work into tickets (me, a planning agent, together), and when I approve.
- Dependency graph: what must be serial (foundations, contracts) vs parallel.
- How shared files are owned so parallel work doesn't collide.

### W5. Execution (one worker) ✅
- Isolation: worktree per worker, clone, or shared folder.
- The worker's routine: get up to speed → build → verify → hand off.
- Context handoff: what a worker reads at start and writes at the end.
- Model and effort per role (worker, verifier, coordinator).

### W6. Coordination ✅
- Is there a coordinator at all, or one shared mode in parallel chats?
- If yes: what it does and must not do (no code writing?), how it runs (`/loop`,
  self-paced, interval), concurrency cap, stop conditions, budgets.
- Loops beyond building (QA sweeps, triage): report-only or allowed to create work?

### W7. Verification ✅ (the load-bearing part)
- The per-project verification skill: launch, health check, drive the app like a user,
  collect evidence, clean up.
- What counts as proof of done (screenshots, test output, logs) and where it's kept.
- Formal checks (types, lint, tests) vs empirical checks (running the app): what each
  covers.
- Who verifies: the worker itself, a separate verifier, or both.

### W8. Review and merge ✅
- Separate adversarial reviewer or not (experts disagree).
- Who merges what: agent into an integration branch, me into main? A PR stack I review?
- What blocks a merge (CI, verification evidence, my approval).
- Irreversible actions that always stop for me (deploys, force-push, data deletion,
  messages to people).

### W9. Learning loop ✅
- How a repeated mistake becomes a fix, and in which order (architecture → types/lint →
  tests → docs).
- How often I review transcripts for repeated interventions, and who drafts new skills.

### W10. Memory and docs ✅
- What persists between sessions: progress log, decisions/ADRs, dev logs per ticket.
- Where: in the project repo, in a separate vault, in the ticket system?
- Who may edit shared notes (only the coordinator? me?).

### W11. Human interface ✅
- How I'm kept informed: short status reports, notifications, a morning summary.
- How I interrupt, redirect or stop everything (escape hatch).

### W12. Safety, permissions and cost ✅
- Permission mode for unattended runs and what is allowed without asking.
- Rules for secrets and personal data.
- Token/cost budgets per run and per day; what happens when one is hit.

### W13. Runtime ✅ direction decided 2026-11-24; design open
- A deterministic layer under every command for jobs, launching, capacity, accounts, budgets,
  liveness and recovery, schedules and event logs; flow rules per command as tested code (the
  build autopilot); the coordinator for judgment only. See `decisions.md` 2026-11-24.
- To design: the job record and its storage, the capacity settings in the project config, the
  account pool, budget enforcement, the autopilot rules and their tests, and how each command
  hands work to the runtime. Reference implementation: the field-run machinery.

## Part 2: the plugin (this repo)

### P1. Packaging and distribution ✅
- Claude Code plugin only, or also other agents (Codex, Cursor) via Agent Skills?
- How it's installed into each of my Claude configurations; versioning and updates.

### P2. Skill inventory and conventions ✅
- Which skills exist (follows from Part 1). So far: `/help`, `/onboard`, `/triage`,
  `/explore`, `/shape`, `/build`, `/pause`, `/resume`, `/make-verifier`,
  `/correct`, `/retro`, `/status`, `/stop`, all typed with the `/ax:` prefix.
- Conventions: naming, maximum length, descriptions that trigger reliably, scripts inside
  skills for anything deterministic.

### P3. Agents ✅
- Subagent definitions (worker, verifier, reviewer?), their tools and models.

### P4. Hooks ✅
- Which rules are enforced by hooks rather than instructions (e.g. no finishing without
  verification evidence, no AI attribution, session-start context).

### P5. Adapters and project config ✅
- The generic verbs (find ready work, claim, log, link PR, close; write docs; merge
  policy) and which backends implement them first (GitHub Issues, Linear, Jira, a
  company tracker, plain files).
- Format and location of the per-project config file.

### P6. Project onboarding ✅
- What `/onboard` asks and generates in a new repo (agent instructions, verification
  skill, adapter config), including the ticket system and the docs location (repo,
  Obsidian, Confluence, Notion...).

### P7. Testing the plugin itself ✅
- How skills are evaluated (eval suites, dogfooding on real projects, before/after
  comparisons of time, tokens and bugs caught).

### P8. Reuse of others' work ✅
- pstack, Matt Pocock's skills, others: depend on them, copy parts (licenses), or only
  take ideas?

### P9. Open-source readiness ✅ (deferred until the backlog is done)
- License, README for strangers, contributing notes, history check before going public.

## Suggested order

1. **W1** operating model: it shapes all the rest.
2. **W7** verification and **W8** review/merge: the parts experts agree matter most.
3. **W2–W6**: intake, tickets, planning, execution, coordination.
4. **W9–W12**: learning, memory, interface, safety.
5. **P1–P9**: packaging follows from the workflow.
