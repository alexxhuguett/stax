---
name: tickets
description: 'Routes the generic ticket, docs and code-host verbs (find ready, get, claim, heartbeat, set state, log milestone, attach evidence, link PR, close, stale, read start-here, write note, add decision, open PR, CI status) to the adapter the project uses, and stops when a verb has no mapping. Use when a stax worker, verifier or coordinator agent needs to read or change a ticket, a shared note or a pull request during a build run; not for requests the owner types in the main session.'
user-invocable: false
---

# Tickets

The one way stax agents reach tickets, docs and the code host. Skills name a generic verb
(contract: `docs/contracts/verbs.md` in the stax plugin); this skill finds the project's
adapter and runs that verb's mapping from it, word for word. It adds no rules of its own:
inputs, outputs and failures are the contract's, calls are the adapter's.

The commands that find the settings and the adapter are in [lookup.md](lookup.md).

## Shell setup

Shell variables do not carry over between commands, so start every shell that runs
lookup or adapter commands with these lines; otherwise the adapter's commands run with an
empty plugin path:
<!-- cc:begin -->
```sh
export CLAUDE_PLUGIN_ROOT="${CLAUDE_PLUGIN_ROOT}"
```
<!-- cc:end -->
followed by the "Context" block of [lookup.md](lookup.md).

## Steps

1. **Check the context (guard).** Run the "Context" block of [lookup.md](lookup.md). If
   it prints `tickets: no project here`, stop and report that line, so that a misfire
   outside a project changes nothing. A settings file that does not parse also stops
   here, with the file and line ("Settings files" in [lookup.md](lookup.md)).
2. **Resolve the tracker adapter** in this order (decision P5, `config.md` "Lookup
   order"), taking the first that is set, so that a domain default never beats the
   project's own choice:
   1. `tracker.adapter` in the project settings: `<main checkout>/.stax/config.yml`,
      else `<config dir>/stax/projects/<project>.yml`. If both exist, the repo file wins;
      say which file was ignored.
   2. `defaults.tracker` in `<config dir>/stax/domain.yml`.
   3. `plain-files`, the built-in default.
3. **Find the adapter file.** The built-in names `plain-files` and `github-issues` are
   `adapters/<name>/ADAPTER.md` in the stax plugin; any other name is a company adapter
   at `<config dir>/stax/adapters/<name>/ADAPTER.md` (`<config dir>` is usually
   `~/.claude-<domain>`). Never fall back to another adapter when the file is missing,
   because tickets written to the wrong tracker are lost to everyone else. Stop with:
   `tickets: adapter <name> not found at <path>; run /ax:onboard` <!-- cc -->
4. **Finish the guard, then read the adapter file in full** before the first verb.
   - Plain files: the tickets folder (`tracker.tickets_folder`, default `work/tickets`)
     must exist in the main checkout ("Plain-files guard" in [lookup.md](lookup.md)).
     If it does not, no tracker is configured and the default does not apply. Stop with:
     `tickets: no tracker set up for <project>: no tickets folder at <path>; run /ax:onboard` <!-- cc -->
   - `github-issues` needs `tracker.space` from the project settings and
     `identity.github` from `domain.yml`; a company adapter lists its own in "Settings".
   - A required setting that is missing stops with `tickets: <adapter> needs <key>; set
     it in <settings file>`, so that no call runs against a guessed repo or folder.
5. **Pick the section for the verb's group** (table below), then the verb's row.
6. **Run the row exactly**, with the inputs the contract lists for the verb. Pass the
   actor on every write that takes one (your ticket branch, `coordinator` or `owner`),
   so that the milestone line records who wrote it. Text sent to a tracker or code host
   goes through the secret scrub and the no-AI-attribution rule first (`verbs.md`,
   Common rules).
7. **Check the result.** A non-zero exit or an error is a failure: report it with the
   message, naming the ticket, file or ref. Never report a failure as an empty result,
   so that "tracker unreachable" is never read as "nothing ready".
8. **Return the verb's output** in the shape the contract gives (for example the lease
   for `claim`, the stored link for `link PR`).

## Which section answers which verb

| Group | Verbs | Where the mapping is |
|---|---|---|
| Tickets | `find ready`, `get`, `create`, `claim`, `heartbeat`, `set state`, `log milestone`, `attach evidence`, `link PR`, `close`, `stale` | the tracker adapter's "Tickets" section (plain files: also "Attach evidence") |
| Docs | `read start-here`, `write note`, `add decision` | `docs.location: repo` (the default): the tracker adapter's "Docs" section. Any other value: the docs adapter of that name, found as in step 3. |
| Code host | `open PR`, `CI status` | the tracker adapter's code-host section, with one exception below |
| Code host | `merge` | never from an adapter row: see "Merge" below |

**Plain files and a code host.** The plain-files adapter covers only projects without a
code host. If `gh repo view --json nameWithOwner --jq .nameWithOwner` succeeds in the
main checkout, the project is on GitHub: use the "Code host" section of the
`github-issues` adapter, with `<space>` set to that output, as the plain-files adapter
says. Otherwise use plain files' "Code host: local merge, no PR". This keeps PRs on the
host where the code lives.

## Merge

Do not run the `merge` rows of `verbs.md` or of any adapter. They describe the worker
rebasing and then merging, which conflicts with W8 as settled: the coordinator merges one
ticket at a time, rebasing in a scratch worktree, re-running the checks and
fast-forwarding the integration branch. A contract follow-up will fix the rows; until
then, `merge` routes to the `merge-ticket` skill's procedure.
- A coordinator asked to `merge`: follow the `merge-ticket` skill. If it is not
  available, stop: `tickets: merge goes through merge-ticket (W8), which is not installed`.
- A worker or verifier asked to `merge`: stop, `tickets: workers and verifiers never
  merge (W8); hand the ticket to the coordinator`, so that two merges never race.

## When a verb has no mapping

Stop and report; never improvise. This covers a verb that is not in the contract, a
verb whose adapter row is missing or blank, a row that says "stop and report", and a row
that needs an input the contract does not give you. Report in one line, then do nothing
else for that verb:

```text
tickets: no mapping for "<verb>" in <adapter path> (<section>); the adapter needs a row for it
```

Improvising (a raw tracker call, editing a ticket file by hand, a `gh` command the
adapter does not list) skips the lock, the actor and the state checks, so another agent
can then read a ticket that is wrong without knowing it. The only plain file actions
allowed are the ones an adapter row spells out (for example the parent ticket file and
the evidence summary append in the plain-files adapter).

## Example

A worker on `ACME-12`, plain files, no project settings, `work/tickets/` present, the
repo on GitHub:

```text
step 1  inside a repo; main checkout /src/example-app; tickets folder exists
step 2  no .stax/config.yml, no projects/example-app.yml, no defaults.tracker -> plain-files
step 3  adapter: <stax plugin>/adapters/plain-files/ADAPTER.md
claim ACME-12 t/ACME-12-search-box
        -> node "$TP" claim ACME-12 --holder t/ACME-12-search-box --dir "$DIR"
open PR t/ACME-12-search-box dev "ACME-12: Search box" <summary>
        -> on GitHub (example-org/example-app): github-issues "Code host", open PR row
merge t/ACME-12-search-box
        -> stop: workers and verifiers never merge (W8)
```
