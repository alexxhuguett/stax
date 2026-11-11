# Progress

## Where things stand (2026-11-10)

- Repo created (private). Plugin manifest only; no skills yet.
- Research done and written up in `research.md`.
- Principles decided in `decisions.md`.
- The design map is complete: W1–W12 (the workflow) and P1–P8 (the plugin) are settled
  in `decisions.md`. P9 (open-sourcing) is deferred until the system is finished and the
  backlog is done.
- Ideas for after the first version are in `backlog.md`.

## v1 build (in progress, started 2026-11-10)

Run by hand from `docs/kickoff-v1.md`. Tickets are in `work/tickets/` (parent V1), hand-off
notes in `work/handoffs/`, and the run log and evidence in the run folder
(`~/.claude/stax/runs/stax/`).

- Wave 0 merged: T01 contracts (`docs/contracts/`) and T00 skeleton, check script
  (`node scripts/check.mjs`), CI, YAML reader and `docs/conventions.md`. T00 took five
  verification rounds on the YAML reader; it merged over the last FAIL by the owner's
  decision, with follow-up T03. The YAML grammar is now block-only and allow-listed
  (`decisions.md`).
- Wave 1 started. Merged: T02 (contract fixes: G1–G10, YAML grammar, plain-files ticket
  decisions), T15 (never-read and no-attribution hooks), T03 (YAML reader follow-up;
  the reader now matches its written grammar exactly), T04 (ticket contract gaps: `stale`,
  actors, lease renewal on resume), T11 (plain-files ticket script), T19 (GitHub Issues adapter
  and adapter template; first real use should run its `check` and one create/get on a
  scratch repo), T18 (plain-files adapter), T16 (agent hooks: verifier can't edit, no
  finish without evidence), **T10 (`/ax:make-verifier`)**, T13
  (parallel-safety check and budget counter), T05 (tickets script follow-ups), T17
  (session hooks), T23 (`tickets` skill), T25 (agents: worker,
  verifier, prototyper, researcher), T20 (`work-ticket` skill), T12 (secret scrub and evidence bundler;
  merged with follow-up T27, which gates the scrub hook's registration), T22
  (`merge-ticket` skill), T08 (digest "decided for you" and coordinator claims in the
  contracts), T07 (timing tests robust under load; no leaked test servers), T27 (scrub gaps
  closed; the scrub hook may now be registered), T14 and T06 (with gated follow-ups T44
  and T45), T21 (`verify-ticket` skill), T24 (`write-docs` skill), T29 (timing table, extra-round
  grammar). All original wave-1 tickets are merged; wave 2 has started. Fail-safe
  follow-ups T28 and T43 moved to the v1.1 backlog. T44 (command-hook gaps) merged, so the
  hooks may now be registered in T40.
- Wave 2 merged so far: T31 (`/ax:onboard`), T33 (`/ax:explore`) and T30 (`/ax:help`), all **taste
  pending** (the owner tries them before Ship); T35 (`/ax:build`, follow-up T47 blocks Ship). Follow-ups approved: T03 (YAML reader), T04 (ticket contract gaps).
- README layout update is left to T42 (it owns `README.md`).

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
