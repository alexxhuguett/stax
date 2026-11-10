# stax

My personal Claude Code plugin (`ax`, commands typed as `/ax:...`): the way I work with coding agents, packaged so I can
bring it to every new project or job.

**Status:** design complete. No skills yet; building starts with `make-verifier`. See [`docs/progress.md`](docs/progress.md).

## Idea in one paragraph

Minimal orchestration, maximal verification. I decide what gets built and approve
plans; agents build, check and fix on their own, in parallel, and leave their work for
me to review. The effort goes into making work checkable (a verification skill per
project, mistakes turned into lint rules and tests), not into elaborate pipelines. The
research behind this is in [`docs/research.md`](docs/research.md).

## Layout

| Path | What |
|---|---|
| `.claude-plugin/plugin.json` | Plugin manifest |
| `skills/` | The workflow skills (to be designed) |
| `docs/progress.md` | Where things stand and what's next. **Read first.** |
| `docs/design-map.md` | Every component to decide, with status |
| `docs/backlog.md` | Ideas to pick up after the first version |
| `docs/decisions.md` | Decisions with their reasons |
| `docs/research.md` | What expert practitioners recommend, with sources |
| `docs/kickoff-v1.md` | The prompt that starts the v1 build session |

## Rules for this repo

- Generic only: nothing about a specific employer, client, codebase or dataset.
  Project-specific settings live in each project, through adapters.
- Every design decision goes into `docs/decisions.md`; progress into `docs/progress.md`.

## Credits

The ideas here come from people who shared how they work with coding agents. No text or
code is copied; everything is written from scratch. Sources, with links, are in
[`docs/research.md`](docs/research.md). In particular:

- Lauren Tan (poteto) and pstack: the verification skill, `correct`, autopilot flows,
  report-only sweeps.
- Matt Pocock: interviewing before building ("grill me"), skills as written-down process.
- HumanLayer: separating research, planning and implementation; keeping context small.
- Anthropic: guidance on writing skills and agent harnesses.
