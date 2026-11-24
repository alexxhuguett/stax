# Commands

The exact commands for the steps of this skill. Each shell starts afresh, so
set `ST` in every command that uses it; otherwise it runs an empty command.

<!-- cc:begin -->
```sh
ST="${CLAUDE_SKILL_DIR}/scripts/status.mjs"
RT="${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs"
```
<!-- cc:end -->

## Step 1: check the argument

No command runs in this step, so typed text never reaches a shell. Match the trimmed
argument against the table in SKILL.md. `wave 2`, `ACME-12`, `agents` and nothing at all
match; `wave x`, `T1 T2`, `--json`, `it's` and `$(id)` do not. On no match, print this
usage as is and stop:

```text
usage: /ax:status [scope]
  (nothing)     one-screen overview
  <ticket id>   one ticket: state, worker, last milestones, evidence   (ACME-12)
  <parent id>   roll-up of a parent ticket's children                  (ACME-10)
  agents        runtime jobs, queue, accounts, capacity, lanes, workers
  wave <n>      roll-up of one wave                                    (wave 2)
  digest        the latest morning digest, and "Decided for you" since it
```

A matched value holds only `[A-Za-z0-9 _-]`, so it is safe in single quotes in step 6.
`node "$ST" scope '<value>'` checks the same grammar for direct callers and tests.

## Step 2: find the project

```sh
node "$ST" where
```

Run it from the project's repo or any of its worktrees: the script resolves the main
checkout itself, so every worktree reads the same tickets and run log. Use its `main`
and `tickets_folder` values as literal paths in the next commands; never compute them
with git inside a command substitution, which the command hooks block. The fields used
next are `adapter`, `adapter_file`, `adapter_found`, `tickets_folder`, `space`, `github`,
`digests`, `settings_file` and `runtime_dir`.

## Step 4: the ticket flags

Copy the commands from `adapter_file`'s Tickets table. For the two built-in adapters they are
the following; put the values from `where` in place of the angle brackets, quoted. The
result is `<ticket flags>` for step 6, written out in full (no shell arrays: the command
hooks cannot read them and block the call).

**plain-files** (the default). `TP` is the plugin's tickets script; when the project is
stax itself, use the main checkout's copy (`<main>/scripts/tickets-plain.mjs`), as the
adapter says, so that a ticket branch never reads tickets with its own edited copy.

<!-- cc:begin -->
```sh
TP="${CLAUDE_PLUGIN_ROOT}/scripts/tickets-plain.mjs"
READY="node '$TP' find-ready --json --dir '<tickets_folder>'"
```
<!-- cc:end -->

`<ticket flags>` is `--tickets '<tickets_folder>'`.

With plain files the script reads every entry of the tickets folder itself, read-only,
exactly as `/ax:ship`'s gate does, so a ticket linked only by its `parent` field is
seen and a stray entry (`C2.MD`, a folder, a lock file) is named; no `--get` is needed.

**github-issues** (and any other tracker: no list verb, so tickets are reached through
`get`). `space` is the project's `tracker.space`; `github` is
`identity.github` from `domain.yml`. If either is `null`, stop with
`status: github-issues needs <key>; set it in <settings file>`, so that no call runs
against a guessed repo.

<!-- cc:begin -->
```sh
TG="${CLAUDE_PLUGIN_ROOT}/adapters/github-issues/tickets-gh.mjs"
GET="node '$TG' get {id} --repo '<space>' --trust '<github>'"
READY="node '$TG' find-ready --repo '<space>' --trust '<github>'"
```
<!-- cc:end -->

`<ticket flags>` is `--get "$GET"`.

The GitHub adapter prints JSON by default. A company adapter: copy its `get` and
`find ready` rows the same way, adding whatever its rows say makes the output JSON.

## Step 5: the runtime flags

The runtime reports which jobs run, from their process and lease activity (never from a
pattern match on process names, since pids are reused). Pass it the runtime folder from
`where`, so the runtime and status read the same folder from any worktree, and the
settings file when `where` names one:

```sh
JOBS="node '$RT' status --json --runtime-dir '<runtime_dir>' --config '<settings_file>'"
SAMPLE="node '$RT' sample --runtime-dir '<runtime_dir>' --config '<settings_file>'"
```

Leave out `--config '<settings_file>'` when `settings_file` is `null`. `<runtime flags>`
is `--jobs "$JOBS" --runtime-dir '<runtime_dir>'`; for `agents` add `--sample "$SAMPLE"`.
`sample` exits 1 when the capacity gate says stop: that is an answer, shown as printed.

## Step 6: render

```sh
node "$ST" show ''        <ticket flags> --find-ready "$READY" <runtime flags>   # overview
node "$ST" show 'ACME-12' <ticket flags> --find-ready "$READY" <runtime flags>   # one ticket, or a subtree's roll-up
node "$ST" show 'agents'  <ticket flags> --find-ready "$READY" <runtime flags> --sample "$SAMPLE"
node "$ST" show 'wave 2'  <ticket flags> --find-ready "$READY" <runtime flags>
node "$ST" show 'digest'                                                         # no other flags
```

Without `--jobs` the views still render, from ticket heartbeats alone; the skill always
passes it, so that a running job is never missed.

Exit codes: 0 printed the view; 1 a failure, with one message on stderr naming the file
or ticket (stop and show it); 2 the argument or an option is outside the grammar.
`--now <UTC timestamp>` and `--run-folder <dir>` exist for tests; never pass them when
answering the owner, since a view at another time or from another folder is not status.
