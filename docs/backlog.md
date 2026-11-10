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
