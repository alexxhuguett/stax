# Backlog: ideas to pick up after the system is built

Not part of the first version. Each item says why it matters and what to decide when we
pick it up.

## B1. Verifier-trust analyst
An agent that runs periodically, analyses how well the system is working, and sends me a
report on the current bottlenecks and what to improve.
- **Signals:** how often merged work is reverted or fixed later; how often the verifier
  catches real bugs vs false alarms; bugs I find that verification missed; merge conflicts;
  time and tokens per ticket; tickets that failed or were retried; how long work waits for me.
- **Output:** a short report: where trust is earned (raise the parallel limit or autonomy),
  where it isn't (what to tighten), and the biggest bottleneck right now.
- **To decide then:** where the signals come from (git, CI, the ticket system, run logs),
  how often it runs, and where the report goes.
- Added 2026-11-10.

## B2. Taste review: me as the verifier of experience
A process that lets me try out what the system built and critique its experience and taste
(UI, flows, wording, how a system feels to use), whenever something is ready, not only in
the morning.
- I am the verifier for every user-experience choice. Agents can check that things work;
  only I judge whether they're good.
- **Ideas:** a ready-to-try link or command per change (running app, preview build, or
  prototype); a short guide of what changed and what to look at; my critique captured in a
  structured way and turned straight into follow-up tickets or prototype rounds; taste
  items held back from merging, or flagged, until I've looked.
- **To decide then:** how it notifies me, how to capture critique quickly (voice, comments,
  screenshots), and which changes count as taste-sensitive.
- Added 2026-11-10.

## B3. Codebase gardener
An agent that regularly reviews the codebase on its own and cleans up or refactors: dead
code, duplication, inconsistent patterns, anti-patterns, outdated docs, missing lint rules.
- Inspired by poteto's sweep agents (report-only, findings grouped before anything is done)
  and "gardening" PRs.
- **To decide then:** report-only vs opening small PRs; how findings are grouped and
  prioritised; which changes it may merge after verification vs which need my approval
  (large refactors, anything touching taste); how often it runs; how a repeated finding
  becomes a lint rule instead of a recurring fix.
- Added 2026-11-10.

## B4. Portability beyond Claude Code
Analyse how tightly the stack is coupled to how Claude Code works (skills, subagents,
hooks, `/loop`, permission modes, plugin format) and how it could work with other agents
such as Cursor or GitHub Copilot.
- **To decide then:** which parts are plain Agent Skills that port as-is, which need
  per-agent adapters, and whether cross-agent support is worth it (pstack's ports are a
  reference).
- Added 2026-11-10.

## B5. A UI for the system
Once the system is up and running, build a UI for it so it's more pleasant to work with:
the inbox, ticket states and waves, running workers, evidence bundles, the morning digest,
taste reviews, and the trust report from B1.
- **To decide then:** what it shows first, whether it's read-only or also lets me approve,
  pick prototypes and give taste feedback, and where it runs.
- Added 2026-11-10.

## B6. Context across projects, accounts and domains (question)
How will we keep the context of each project, and manage several projects that belong to
different accounts or domains (several projects for one employer, plus other
organisations I work with)?
- **Questions:** where each project's context lives and how a session finds it; how
  per-domain settings are kept apart (Claude configuration, git identity, GitHub account,
  ticket system, trusted repos, data rules); how nothing leaks between domains; how to
  switch domains; what is shared across all of them (this plugin, my personal rules).
- Partly answered by W10 (memory and docs) and P5 (adapters); revisit together.
- Added 2026-11-10.
