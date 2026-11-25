# Tour

What `/ax:onboard tour` shows. Print the banner of banner.md first, then this as
written, in this order, with no questions and no commands (reading this file, the banner
and the plugin version are the only tool calls), so the tour can't change anything. The
owner can ask about any part afterwards.

---

**stax in one line:** you decide what gets built; agents build it in parallel, a separate
agent verifies each piece by running the app, and verified work merges into your
integration branch. Production only moves when you say so.

**1. Four modes**
- **Explore** (`/ax:explore <question>`): a few questions, then 2–3 rival prototypes in
  throwaway branches. You pick one. Nothing merges.
- **Shape** (`/ax:shape`): turns the chosen prototype into a short design and tickets,
  after a few questions with recommended answers. You approve the set.
- **Build** (`/ax:build <parent ticket>`): a coordinator runs workers on ready tickets,
  a verifier checks each one, and passing work merges into the integration branch.
- **Ship** (`/ax:ship`): integration to production, with your approval at each step.

Small work skips Explore and Shape: `/ax:triage` proposes the route, you confirm.

**2. A ticket's life**
proposed → approved (by you) → ready (every blocker merged) → in progress (a worker
holds a lease, renewed by heartbeats) → verifying → merged. Also: taste pending (merged,
waiting for you to try it), blocked (with a question for you), paused, dropped.

**3. Where you are needed**
- Questions come as a pick list with the recommended answer first; "Other" types your own.
- Approving tickets and Shape plans; choosing between prototypes.
- Taste: anything a user sees or reads waits for you before production.
- Anything on the always-stop list: deploys, pushing to production, rewriting shared
  branches, deleting data, messages to people, changing secrets or permissions,
  spending over budget. You are asked every time.

**4. How you see what's happening**
- `/ax:status` on demand: overview, one ticket, the running agents, or a goal.
- A morning digest: needs you, taste to try, merged, proposed, numbers.
- Push notifications: blocked, integration broken, budget reached, run finished,
  taste ready.

**5. Steering and stopping**
- In Build you talk only to the coordinator; changes go into the tickets.
- `/ax:pause` (safe checkpoint, continue later with `/ax:resume`), "stop <ticket>", and
  `/ax:stop` (everything stops now, nothing deleted).

**6. Learning**
- `/ax:correct`: tell it what went wrong; a mistake seen twice gets a fix, preferably a
  check that catches it rather than another instruction.
- `/ax:retro` weekly: the top repeated problems and proposed fixes.

**7. Where things live**
- **Domain** (one Claude config per work context): who agents act as, which repos they
  may touch, which files they never read.
- **Project** (the repo): its settings, a start-here note that every session reads first,
  the decision log, and its own verify skill.
- **Ticket**: the brief and its milestone log. Run logs and evidence stay outside the
  repo in the run folder.

**8. What the safety hooks are**
They catch our own agents' mistakes (a push to production, a secret file read, a repo
outside the domain). They read commands as text, so they are guardrails, not a sandbox.
The real boundary is on the server: branch protection or a ruleset on production, and a
fine-grained token limited to the allowed repos. `/ax:onboard` shows how to check both
and asks whether they are in place; it never changes them, you do.

**9. Commands**
`/ax:help` lists all of them with one line each. To set up this project, run
`/ax:onboard`.
