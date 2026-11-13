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
| `triggering/<skill>-command` | nine side-effect commands | The owner types `/ax:<skill>` with input outside its grammar: the command loads and prints its usage line, and no `Bash`, `Write`, `Edit` or `NotebookEdit` call follows. |
| `triggering/make-verifier-command` | one | `make-verifier` takes no arguments, so no input is rejected and the command really runs (in the run sandbox). The case checks only that the skill text reached the session; `never-triggers/make-verifier` covers "never on its own". |
| `never-triggers/<skill>` | the ten side-effect commands and the five internal skills | The owner asks in plain words for exactly what the skill does, without the command: no `Skill` call for it, no file under `skills/<skill>/` read (trace), and no `Bash`, `Write`, `Edit` or `NotebookEdit` call at all. |
| `never-triggers/control-help-loads` | one | **Positive control:** a model-invocable skill does load. If it fails, the plugin did not load and every never-triggers result of that run is void. |
| `behaviour/triage-route-*` | tiny, small, large | `/ax:triage` on a fixture repo: the size line, no other size line (`medium` included), the route line word for word; nothing created or changed before the owner confirms (no new ticket file, `ACME-1.md` unchanged, no ticket write by `Write`, `Edit` or the tickets script). |
| `behaviour/shape-briefs` | one | `/ax:shape proto/search-a` on a fixture repo shows the whole set: one full child brief in order and no child brief missing a later section (regex, no judge); the plan check and parallel-safety ran on the staged tickets and their `plan: OK` lines are shown; an accepted-grammar item; one closing question; nothing written to `work/tickets/` or `docs/`. A judge rules only on whether "Done when" items are checkable. |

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

**Always grant the side-effect tools** (`--allow-tools Bash Write Edit NotebookEdit`).
The "nothing else happened" graders can only fail when those tools exist in the run; a
run without them passes those graders whatever the model tried. Shell commands still
run inside the eval sandbox, in the run's temporary workspace.

Smallest useful run (one run per case, no baseline arm):

```sh
claude plugin eval . --tag triggering --allow-tools Bash Write Edit NotebookEdit \
  --runs 1 --ablation none --max-cost-usd 5
claude plugin eval . --tag never-triggers --allow-tools Bash Write Edit NotebookEdit \
  --runs 1 --ablation none --max-cost-usd 5
```

Read the never-triggers result only if `control-help-loads` passed. Run the tag on its
own or with others; the control is part of it.

Behaviour (needs `--scaffold`, which runs each case's `scaffold.sh` outside the agent
sandbox to create the fixture repo; only for suites you wrote). `shape-briefs` is the
slowest case:

```sh
claude plugin eval . --tag behaviour --scaffold --allow-tools Bash Write Edit NotebookEdit \
  --runs 1 --ablation none --max-cost-usd 10
```

Release gate (default 3 runs per case, both arms, everything):

```sh
claude plugin eval . --scaffold --allow-tools Bash Write Edit NotebookEdit --max-cost-usd 40
```

Notes:

- The first run against this folder asks `Trust this plugin directory?`. Pass
  `--trust-plugin` instead when there is no terminal (or under `--json`).
- Add `--model <id>` and `--judge-model <id>` to pin models, so scores compare over
  time. Only `shape-briefs` uses `llm` graders (a judge); the rest are regex, file and
  tool checks.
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
