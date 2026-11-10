# Progress

## Where things stand (2026-11-10)

- Repo created (private). Plugin manifest only; no skills yet.
- Research done and written up in `research.md`.
- Principles decided in `decisions.md`.
- The design map is complete: W1–W12 (the workflow) and P1–P8 (the plugin) are settled
  in `decisions.md`. P9 (open-sourcing) is deferred until the system is finished and the
  backlog is done.
- Ideas for after the first version are in `backlog.md`.

## Next

Start the build by giving a new session `docs/kickoff-v1.md`.

1. Build the first skill: `make-verifier` (generates a project's verification skill), since
   every source agrees verification matters most.
2. Then the rest of the first version (the P2 inventory, agents, hooks, adapters).
3. Try it on a real project's tickets and measure it (time, tokens, bugs caught by the
   verifier vs found later, interventions); those numbers become the baseline.
4. After that, the backlog one by one, starting with B11.

## Open questions

Most were settled in the design; kept for the post-launch review (B10).

- Loops: one coordinator mode used in several parallel chats (poteto), or separate build,
  QA and planning loops? Research leans towards fewer loops.
- Review: a separate adversarial reviewer agent (Cognition, Anthropic docs) or spend those
  tokens on running the app and on formal checks (poteto, Nov 2026)?
- Planning: written briefs/specs before building (HumanLayer, Harper Reed, spec-kit) or
  prototypes as the spec (poteto)? Probably depends on the task.
- How much of pstack to adopt (verification skill, `correct`, `autopilot-stack`) vs write my own.
- Which ticket systems the adapter supports first.
- Open-sourcing: license choice and a history check before making the repo public.
