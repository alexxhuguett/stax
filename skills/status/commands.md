# Commands

The exact commands for the steps of this skill. Each shell starts afresh, so
set `ST` in every command that uses it; otherwise it runs an empty command.

<!-- cc:begin -->
```sh
ST="${CLAUDE_SKILL_DIR}/scripts/status.mjs"
```
<!-- cc:end -->

## Step 1: check the argument

```sh
node "$ST" scope 'wave 2'      # exit 0: {"kind":"wave","wave":2}
node "$ST" scope 'T1 T2'       # exit 2: the usage on stderr, nothing read
node "$ST" scope ''            # exit 0: {"kind":"overview"}
```

## Step 2: find the project

```sh
node "$ST" where
```

Run it from the project's repo or any of its worktrees: the script resolves the main
checkout itself, so every worktree reads the same tickets and run log. Use its `main`
and `tickets_folder` values as literal paths in the next commands; never compute them
with git inside a command substitution, which the command hooks block. The fields used
next are `adapter`, `adapter_file`, `adapter_found`, `tickets_folder`, `space`, `github`
and `digests`.

## Step 4: the ticket flags

Copy the commands from `adapter_file`'s Tickets table. For the two built-in adapters they are
the following; put the values from `where` in place of the angle brackets, quoted.

**plain-files** (the default). `TP` is the plugin's tickets script; when the project is
stax itself, use the main checkout's copy (`<main>/scripts/tickets-plain.mjs`), as the
adapter says, so that a ticket branch never reads tickets with its own edited copy.

<!-- cc:begin -->
```sh
TP="${CLAUDE_PLUGIN_ROOT}/scripts/tickets-plain.mjs"
TICKETS=(--tickets '<tickets_folder>')
READY="node '$TP' find-ready --json --dir '<tickets_folder>'"
```
<!-- cc:end -->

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
TICKETS=(--get "node '$TG' get {id} --repo '<space>' --trust '<github>'")
READY="node '$TG' find-ready --repo '<space>' --trust '<github>'"
```
<!-- cc:end -->

The GitHub adapter prints JSON by default. A company adapter: copy its `get` and
`find ready` rows the same way, adding whatever its rows say makes the output JSON.

## Step 5: render

```sh
node "$ST" show ''        "${TICKETS[@]}" --find-ready "$READY"   # overview
node "$ST" show 'ACME-12' "${TICKETS[@]}" --find-ready "$READY"   # one ticket, or a subtree's roll-up
node "$ST" show 'agents'  "${TICKETS[@]}" --find-ready "$READY"
node "$ST" show 'wave 2'  "${TICKETS[@]}" --find-ready "$READY"
node "$ST" show 'digest'                                          # no ticket flags needed
```

Exit codes: 0 printed the view; 1 a failure, with one message on stderr naming the file
or ticket (stop and show it); 2 the argument or an option is outside the grammar.
`--now <UTC timestamp>` and `--run-folder <dir>` exist for tests; never pass them when
answering the owner, since a view at another time or from another folder is not status.
