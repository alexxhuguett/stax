# Research: how expert practitioners run coding agents

Compiled 2026-11-06. Mostly engineering blog posts and in-house experiments, not controlled
studies; the only hard numbers are Anthropic's harness experiments and Cognition's reviewer
data. Marked **[unverified]** where only secondary summaries could be read.

## Where they converge

1. **Verification is the load-bearing part.** A near-perfect checker matters more than the
   orchestration around it. End-to-end checks in a real browser catch what unit tests and
   curl miss. "Give Claude a way to verify its work" is worth 2–3x quality (Boris Cherny
   [unverified]).
2. **Minimal orchestration.** Remove scaffolding as models improve (Anthropic). Unstructured
   swarms are "mostly a distraction" (Cognition). Delete automations you stop using (Ronacher).
3. **Small units of work.** One feature per session (Anthropic), one item per loop (Huntley),
   ~30-minute reviewable threads (Osmani).
4. **One isolated checkout per writer** (worktrees, clones or VMs), small commits, continuous
   integration.
5. **State lives in files and tickets, not chat.** Progress logs, plans, git history; each
   session starts with a get-up-to-speed routine and a smoke test. Agents hand off through
   files, not messages.
6. **Short agent instructions grown from real failures.** Every repeated mistake becomes a
   rule, a lint check, a test or a script (Hashimoto, Klaassen, Cherny, poteto).
7. **The engineer's review capacity sets the pace.** "The right number of parallel agents is
   how many you can actually code review properly", usually 3–5 (Osmani, Willison).
8. **Humans step in where it has most leverage:** approving plans or prototypes, and merging.

## Where they disagree

- **Parallel writers or one.** Cognition and Ronacher: keep writing single-threaded; use
  other agents for search and review. Carlini (16 peers) and Yegge (swarms) make many writers
  work, but only with a near-perfect checker and a big budget.
- **Separate adversarial reviewer.** Yes: Claude Code docs, Cognition (~2 real bugs per PR),
  Every. No: poteto (Nov 2026), "mostly a waste of tokens"; spend them on empirical plus
  formal verification instead [secondhand].
- **Planning.** Written spec and plan first (HumanLayer, Harper Reed, spec-kit, Anthropic's
  planner) vs "the best spec is code": prototypes and sketches (poteto).
- **Isolation.** Worktrees vs separate clones vs one shared folder (Steinberger).

## Known failure modes

- Agents duplicate work or pile onto the same bug (Carlini).
- Parallel writers make conflicting hidden decisions (Cognition).
- Over-spawning; multi-agent runs cost ~15x the tokens of chat (Anthropic).
- Declaring victory early, editing or deleting tests, placeholder code.
- A weak checker means the wrong problem gets solved.
- Reviewers asked to find problems always find something, which leads to over-engineering.
- Loops feeding each other without end; the engineer's review becomes shallow.

## poteto (Lauren Tan) and pstack

Livestream with Matt Pocock, ~2 Oct 2026: "shipping 1,000's of PR's a month". Numbers are
self-reported; most PRs are maintenance ("gardening"), not features.

- **Verification first.** She stopped being a "meat proxy" between agent and browser by
  giving the agent a skill that runs and drives the app. Done means an observable result.
- **Coordinators ("chiefs of staff")** per area write no code; they split, delegate, track,
  and group related reports before dispatching. Work comes in from Slack, Linear, email.
- **Sweep agents report, don't fix.** She curates their findings every few days.
- **Environment over prompts.** One folder per feature, one way to do each thing, enforced
  by lint. "Can I turn this into a lint rule?"
- **Day vs night.** During the day she steers parallel chats in `poteto-mode`; reversible
  work proceeds, irreversible work stops for her. Overnight runs merge, or leave a stack for
  morning review (`autopilot-stack`).
- **Planning:** "i don't believe in planning. the best spec is code." Prototypes, or
  signatures with empty bodies first.
- **pstack structure** [unverified, from a write-up of the repo]: `create-verification-skill`
  (launch, doctor, drive, evidence, cleanup, helpers; "a generated skill that was never
  executed is a draft"); `correct` (fix order: architecture, types/lint/CI, behaviour tests,
  docs last); one owner per PR whose own verdict doesn't count; independent verifiers on the
  exact commit; overnight runs need "a goal, a finish condition, permissions and an escape
  hatch" ("a duration is not a finish condition").
- **Reviews of pstack by others:** no measured first-hand reviews found. Opinion: valuable
  verification-first idea, expensive in tokens, overkill for small changes, built for
  Cursor; start with the verification skill alone (Copes, The Agent Daily, codesook).
- **On Matt Pocock's skills** (her words): they're "great for building understanding and
  helping you think clearly about what you want"; pstack "is more code oriented".

## Matt Pocock

"Grill me" (the model interviews you before building), skills as written-down process,
test-first so agents aim at behaviour, asking agents for proof their code works. Skills repo:
github.com/mattpocock/skills.

## Sources

- Anthropic, Effective harnesses for long-running agents: https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Anthropic, Harness design for long-running application development: https://www.anthropic.com/engineering/harness-design-long-running-apps
- Anthropic, Building a C compiler with a team of parallel Claudes: https://www.anthropic.com/engineering/building-c-compiler
- Anthropic, How we built our multi-agent research system: https://www.anthropic.com/engineering/multi-agent-research-system
- Anthropic, Effective context engineering for AI agents: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Anthropic, Equipping agents with Agent Skills: https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills
- Claude Code best practices: https://code.claude.com/docs/en/best-practices
- Cognition, Don't Build Multi-Agents: https://cognition.com/blog/dont-build-multi-agents
- Cognition, Multi-Agents: What's Actually Working: https://cognition.com/blog/multi-agents-working
- Simon Willison, Embracing the parallel coding agent lifestyle: https://simonwillison.net/2025/Oct/5/parallel-coding-agents/
- Simon Willison, Vibe engineering: https://simonwillison.net/2025/Oct/7/vibe-engineering/
- Geoffrey Huntley, Ralph Wiggum as a software engineer: https://ghuntley.com/ralph/
- HumanLayer, Advanced context engineering for coding agents: https://github.com/humanlayer/advanced-context-engineering-for-coding-agents/blob/main/ace-fca.md
- Harper Reed, My LLM codegen workflow: https://harper.blog/2025/02/16/my-llm-codegen-workflow-atm/
- Mitchell Hashimoto, My AI adoption journey: https://mitchellh.com/writing/my-ai-adoption-journey
- Kieran Klaassen (Every): https://every.to/source-code/my-ai-had-already-fixed-the-code-before-i-saw-it
- Armin Ronacher, Agentic coding things that didn't work: https://lucumr.pocoo.org/2025/7/30/things-that-didnt-work/
- Addy Osmani, The orchestration tax: https://addyosmani.com/blog/orchestration-tax/
- Steve Yegge, Beads: https://github.com/steveyegge/beads ; Maggie Appleton on Gas Town: https://maggieappleton.com/gastown
- poteto livestream with Matt Pocock: https://www.youtube.com/watch?v=MN9dGgmLyso
- Write-ups: https://atlasnote.ai/en/articles/poteto-pstack-ai-agent-verification , https://developer.tenten.co/pstack-verification-agent-merge , https://note.com/ccc3663/n/n0f05fe97e57d?hl=en
- pstack: https://github.com/cursor/plugins/tree/main/pstack ; Claude Code port: https://github.com/backnotprop/pstack
- On pstack: https://flaviocopes.com/poteto-mode/ , https://the-agent-daily.org/agentnews-experimental/deep-dives/pstack-is-agent-overkill-use-it-anyway , https://codesook.dev/en/posts/pstack-the-right-way/ , https://aicoder.com/news/news-20261103-x-discussion-poteto-adversarial-code-review-waste-of-tokens-empirical-formal-verification-pstack
