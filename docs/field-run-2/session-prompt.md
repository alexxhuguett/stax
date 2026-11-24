> The opening prompt for a Claude Code session in a project that runs on stax v2 (field run 2).
> Paste everything below the line as that session's first message. Its notes land in
> `notes.md` next to this file, for the stax session to review.

---

I'll be running this project with stax v2: the `ax` plugin from `~/Projects/stax`, `dev` branch.
This is its first real run, so keep notes for me as you go.

## Setup (do this first, and tell me what you did)

1. Check the plugin is installed for this repo. If it isn't, show me how to install it
   (`/plugin marketplace add ~/Projects/stax`, then `/plugin install ax@stax`, local scope)
   and let me run it myself. If the marketplace is already added, run
   `/plugin marketplace update stax` so we're on the latest `dev`.
2. If the repo has no stax settings yet, we onboard with `/ax:onboard`. I answer the
   questions; you don't make up answers for me.
3. Read `/ax:help` and the plugin's `README.md`, `docs/contracts/runtime.md` and
   `docs/progress.md` (the "v2 build" section and its known limits), so you know how the
   runtime, the autopilot, batches, verification, guard mode and pause/stop/resume/clean are
   meant to work.

## How we work

- Use the stax commands for the work: shape, build, verify, status, pause, stop, resume,
  clean, ship. Don't improvise a parallel system: no hand-rolled queues, cron loops or
  scripts that replace what the runtime does. If stax can't do something we need, stop, tell
  me, and write it down. Only then do we work around it, and the workaround goes in the notes
  too.
- Nothing goes to `main` without my word. Merges to the integration branch follow stax's
  autopilot rules.
- No AI or agent attribution in commits, PRs or anything else.

## The notes document (the main deliverable)

Keep a running log at `~/Projects/stax/docs/field-run-2/notes.md`, in the stax repo, not this
project. Never commit it, here or in stax; the stax session reviews and commits it. Update it as
things happen, not at the end, so a crash loses nothing. Use these sections:

1. **Run info.** Date, project type (generic: stack and size, no client or company names),
   stax commit (`git -C ~/Projects/stax rev-parse --short HEAD`), Claude Code version, the
   machine limits we set.
2. **Worked.** What did its job as designed. One line each, with the command involved.
3. **Didn't work.** Each item gets:
   - what we ran;
   - what we expected, per stax's docs;
   - what actually happened, with the exact error text or output;
   - how often it happened;
   - the workaround, if any;
   - how bad it was: blocking, slow, or annoying.
4. **Docs vs reality.** Every place where a skill, a contract or the README says one thing and
   the plugin does another. Name the file and section.
5. **Missing.** Things we needed that stax doesn't do, and what we did instead.
6. **Friction.** Too many questions, unclear output, permission prompts, slow steps, confusing
   status words.
7. **Numbers.** Tickets and PRs merged, fix rounds, catch-ups, reverts, red CI on the
   integration branch, usage-limit stops, crashes or stuck jobs, and roughly how long from
   PR to merge. Take them from the runtime's `events.jsonl` and `/ax:status` where you can.
8. **Suggestions.** Concrete changes to stax, each tied to an item above.

Rules for the notes:
- Keep them generic. No client names, colleagues' names, secrets or customer data. Use
  placeholders like `ACME-12` for ticket IDs.
- When stax misbehaves, record it before you work around it. Point to the runtime folder,
  the job id and the `events.jsonl` lines, so the stax session can reproduce it.
- If something is unclear, write it down as a question instead of guessing.

Start with the setup checks, then tell me what's ready and what you need from me.
