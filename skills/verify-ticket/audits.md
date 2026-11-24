# Whole-system audits and pre-demo runs

Per-PR verification cannot find cross-cutting problems: in one run, a two-hour audit of the
whole system found 16 issues that every per-PR check had passed (personal data, scale,
styles leaking into the host page). These two jobs cover that. Neither is a verifier's job
on a ticket; the coordinator queues them through the runtime.

## The scheduled audit (runtime job kind `audit`)

- **When:** every few days while a build runs (the project sets the interval), and in
  guard mode as approved idle work. Queued as a job of kind `audit`, so the capacity gate,
  budgets and quiet hours apply like any other job.
- **What it checks**, on the latest integration branch, never a ticket branch:
  - the rules list against the whole system: every route, export, log and job, not only
    what changed (the same attack shapes as [backend.md](backend.md), section 3);
  - the spec and the design against the running app: every screen in every language,
    side by side ([frontend.md](frontend.md), section 2);
  - cross-cutting concerns: data that reaches a place no single ticket owned, styles or
    scripts leaking into a host page, behaviour at a realistic data size.
- **Who:** an audit agent with a fresh context, or an external agent the owner trusts. It
  reads and runs; it changes nothing.
- **Output:** a report in `<run folder>/audits/<date>/report.md`, one finding per section
  with its reproduction (a command and its output, a screenshot or a measurement), the
  same evidence rule as verification. A finding with no reproduction is a note.
- **Then:** findings are **new input, not follow-ups**: they go through triage, count
  against the parent's ticket cap, and become tickets only once confirmed.

## Before a demo or a delivery: real-model and real-scale runs

Per-ticket checks use a fake model and small test data. Before a demo or delivery, one run
of the main flows with:
- the **real model** (with the budget the owner set for it), to catch prompts, timeouts and
  output shapes the fake never produces;
- **realistic scale**: data volume and concurrency at the expected size (synthetic data
  shaped like the real thing; never real people's data unless the rules list allows it),
  timing each main route and screen.
Queued as an `audit` job with the purpose "pre-demo run"; its report follows the format
above. Anything that fails is a blocker for the demo, raised to the owner at once
(respecting quiet hours).
