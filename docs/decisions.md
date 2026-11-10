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
Still open: the exact modes, each mode's gates, the coordinator's definition, and how much
review remains (see `progress.md`).
