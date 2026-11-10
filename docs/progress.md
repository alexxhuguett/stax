# Progress

## Where things stand (2026-11-10)

- Repo created (private). Plugin manifest only; no skills yet.
- Research done and written up in `research.md`.
- Principles decided in `decisions.md`.
- `design-map.md` lists every component to decide. Settled: W1 (operating model),
  W2 (intake and shaping), W3 (work units and tracking), W4 (planning), W5 (execution), W6 (coordination), W7 (verification), W8 (review
  and merge), W9 (learning loop), W10 (memory and docs), W11 (human interface).
- Ideas for after the first version are in `backlog.md`.

## Next

1. Work through `design-map.md` component by component, next W12 (safety,
   permissions, cost). Open questions below feed into it.
2. Build the first skill: `make-verifier` (generates a project's verification skill), since
   every source agrees verification matters most.
3. Try it on a real project's tickets and compare with the old way (time, tokens, what each
   catches).

## Open questions

- Command names: Claude Code already has built-in `/help`, `/status` and `/resume`.
  Decide a naming scheme (plugin namespace or distinct names) before P2.
- Loops: one coordinator mode used in several parallel chats (poteto), or separate build,
  QA and planning loops? Research leans towards fewer loops.
- Review: a separate adversarial reviewer agent (Cognition, Anthropic docs) or spend those
  tokens on running the app and on formal checks (poteto, Nov 2026)?
- Planning: written briefs/specs before building (HumanLayer, Harper Reed, spec-kit) or
  prototypes as the spec (poteto)? Probably depends on the task.
- How much of pstack to adopt (verification skill, `correct`, `autopilot-stack`) vs write my own.
- Which ticket systems the adapter supports first.
- Open-sourcing: license choice and a history check before making the repo public.
