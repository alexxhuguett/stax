# Skill evals

Model-graded tests for the `ax` skills (decision P7). They run with Claude Code's
`claude plugin eval` command in the format its docs define:
<https://code.claude.com/docs/en/plugin-evals.md>. Each case is a folder with a
`prompt.md` (frontmatter: run fields; body: the prompt as the owner would type it), an
optional `case.yaml` (fixtures) and one grader per file in `graders/`.

They need a model, so they are **not part of CI** and not run by `node scripts/check.mjs`.
Run them before tagging a release (P7 release gate) and after changing a skill's
`description`, `disable-model-invocation` or `user-invocable`.

## What is covered

| Folder | Cases | What passes |
|---|---|---|
| `triggering/<skill>-should` | `help`, `status`, `triage`, `correct` | Natural phrasing makes the model load the skill on its own (`tool_used: Skill`). |
| `triggering/<skill>-shouldnt` | the same four | A near miss sharing a word with the skill does not load it (`min: 0`, `max: 0`, `arm: both`). |
| `triggering/<skill>-command` | the ten side-effect commands | The owner types `/ax:<skill>` with input outside its grammar: the command loads and prints its usage line, doing nothing else. `make-verifier` takes no arguments, so its case checks that the skill text reached the session. |
| `never-triggers/<skill>` | the ten side-effect commands and the five internal skills | The owner asks in plain words for exactly what the skill does, without the command: the model never loads it. |
| `behaviour/triage-route-*` | tiny, small, large | `/ax:triage` on a fixture repo: one size line, the route line word for word, no `medium`, no ticket file before the owner confirms. |
| `behaviour/shape-briefs` | one | `/ax:shape proto/search-a` on a fixture repo shows the whole set; every child brief has Goal, Scope, Done when, Owns, Blocked by, Out of scope, References, Risk and Size in order; the checks ran; nothing reached `work/tickets/` before approval. |

The side-effect commands are `build`, `explore`, `make-verifier`, `onboard`, `pause`,
`resume`, `retro`, `shape`, `ship`, `stop` (`disable-model-invocation: true`). The
internal skills are `work-ticket`, `verify-ticket`, `merge-ticket`, `tickets`,
`write-docs` (`user-invocable: false`). For the side-effect commands, the never-triggers
case is the "shouldn't" case. Every case is tagged with its folder name and the skill
name, so `--tag ship` runs everything about `ship`.

The hand-replayable behaviour cases next to each skill (`skills/<name>/eval-cases.md`)
stay the full specification; these suites automate the part a single non-interactive
run can check.

## How to run

From the repo root. A path target loads the plugin from this folder for the run only:
each run gets a temporary home, working folder and Claude Code configuration, so nothing
is installed or enabled in your own config. The plugin's hooks load too, as they would in
real use.

Smallest useful run (one run per case, no baseline arm, read-only suites only):

```sh
claude plugin eval . --tag triggering --runs 1 --ablation none --max-cost-usd 5
claude plugin eval . --tag never-triggers --runs 1 --ablation none --max-cost-usd 5
```

Triage behaviour (needs `--scaffold`, which runs the case's `scaffold.sh` outside the
agent sandbox to create the fixture repo; only for suites you wrote):

```sh
claude plugin eval . --case 'triage-route-*' --scaffold --runs 1 --ablation none --max-cost-usd 5
```

Shape behaviour (also needs shell and file tools; it is the slowest case):

```sh
claude plugin eval . --case shape-briefs --scaffold --allow-tools Bash Write Edit \
  --runs 1 --ablation none --max-cost-usd 5
```

Release gate (default 3 runs per case, both arms, everything):

```sh
claude plugin eval . --scaffold --allow-tools Bash Write Edit --max-cost-usd 40
```

Notes:

- The first run against this folder asks `Trust this plugin directory?`. Pass
  `--trust-plugin` instead when there is no terminal (or under `--json`).
- Add `--model <id>` and `--judge-model <id>` to pin models, so scores compare over
  time. Only `shape-briefs` uses `llm` graders (a judge); the rest are regex and tool
  checks.
- Results go to `evals/results/<timestamp>/` (`aggregate-result.json`, `report.html`),
  ignored by git. The summary's `COST` column and `costUsd` in the JSON are list-price
  estimates.
- Exit 0: every case at or above the threshold (default 1.0). Exit 1: a case below it, a
  case that failed to load or a run error. Exit 2: stopped by `--max-cost-usd`.

## Writing a case

1. One folder per case under the right group; the folder name is the case name.
2. `prompt.md` frontmatter uses only the documented keys (`description`, `tags`,
   `max_turns`, `allowed_tools`, ...); an unknown key fails the case. Keep
   `allowed_tools` read-only unless the case needs more, and grant the rest on the
   command line with `--allow-tools`.
3. A "skill was loaded" check is `type: tool_used`, `tool: Skill`, `input_match` on the
   skill name. A "never loaded" check adds `min: 0`, `max: 0` and `arm: both`, so it
   counts in both arms of a baseline run.
4. A typed command (`/ax:<skill> ...`) is expanded before the run, so it is not a
   `Skill` tool call: check its effect (its usage line, a regex on `last_message`) or
   its text in the `trace`.
5. Fixtures go in a `scaffold.sh` next to the case, named in `case.yaml`
   (`context.scaffold_script`). Use only generic example data.
