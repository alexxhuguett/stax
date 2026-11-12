# Session hooks

Two convenience hooks (P4, W3, W6, W10, W12):

- **session start**: every session starts with a short context (at most 20 lines): the
  project's start-here pointer and the run state from the run folder (in-flight, paused
  and blocked tickets, the last run-log lines). Without project settings it says to run
  `/ax:onboard`.
- **heartbeat and budget**: on tool use by a worker, at most once every 5 minutes, it
  renews the lease of the ticket the worker holds and records the worker's token count.
  When a budget is reached it tells the worker to stop at a checkpoint.

**Both fail open.** A crash, bad input, a missing module or a script that fails never
blocks anything: the hook exits 0, prints nothing on stdout and notes the error on
stderr. No flag or variable changes that.

## Registration (in `hooks/hooks.json`, T40)

| Hook | Event | Matcher | Command |
|---|---|---|---|
| session start | `SessionStart` | `^(startup\|resume\|clear\|compact)$` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/session/run.mjs" session-start` |
| heartbeat and budget | `PostToolUse` | none (every tool) | `node "${CLAUDE_PLUGIN_ROOT}/hooks/session/run.mjs" heartbeat` |

- **Minimum Claude Code version.** The safety hooks need v2.1.314 or later (`onFailure`
  from v2.1.295, Bash hooks on Monitor commands from v2.1.314). A plugin can't declare a
  minimum version and SessionStart can't block, so session start puts a warning first in
  the context ("tell the owner first ...") when the running version is lower. The version
  comes from `AI_AGENT` (`claude-code_2-1-322_agent`), which Claude Code sets but doesn't
  document; when it is missing or in another form, nothing is said.
- Always register `run.mjs` with the hook name, never the hook file itself: `run.mjs`
  imports only Node built-ins at the top and loads the hook inside its `try`, so a
  missing or broken module still exits 0.
- Don't set `"onFailure": "block"` on either entry; these hooks must never block.
- A `timeout` of 10 seconds is plenty. Each script call is cut off after 4 seconds
  (`SCRIPT_TIMEOUT_MS`); a typical heartbeat takes about 150 ms, a rate-limited call or
  a session start about 30 to 40 ms.
- `fork` is left out of the session-start matcher on purpose: a forked session already
  carries the parent's context.
- SessionStart doesn't fire in subagents. Workers get their context from their brief,
  not from this hook. If they need it later, the same command can be registered on
  `SubagentStart`; it would then have to print the `additionalContext` JSON, because
  SubagentStart doesn't read plain stdout.
- `PostToolUse` fires for every tool call in every agent, including subagents. The hook
  returns at once, before any file or git access, unless `agent_type` is the worker.

## Payload fields and output

From the [Claude Code hooks reference](https://code.claude.com/docs/en/hooks), read on
2026-11-11 (`constants.mjs` holds the values):

- Common fields: `session_id`, `transcript_path`, `cwd`, `hook_event_name`. `agent_type`
  is present inside a subagent (plugin-scoped: `ax:worker`) or when the session runs with
  `--agent`; `agent_id` names the subagent.
- **SessionStart**: plain stdout on exit 0 is added to Claude's context. The hook prints
  plain lines.
- **PostToolUse**: plain stdout only goes to the debug log, so the heartbeat prints
  `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"..."}}` when
  it has something to say, and nothing otherwise.
- Inside a subagent, `transcript_path` is the main session's transcript. The worker's own
  transcript is `<transcript_path without .jsonl>/subagents/agent-<agent_id>.jsonl`, the
  same file SubagentStop reports as `agent_transcript_path`. Without `agent_id` (a session
  started as the worker), `transcript_path` is the worker's own.

## Where things are

The project is found from the payload's `cwd` with one `git rev-parse`: the checkout top,
the main checkout (the folder holding the shared `.git`, so a ticket worktree resolves to
the same project) and the branch. Settings follow
[`config.md`](../../docs/contracts/config.md): `<checkout>/.stax/config.yml`, else
`<config dir>/stax/projects/<main checkout>.yml`, with `defaults.docs` from
`<config dir>/stax/domain.yml` under them. The config dir is `$CLAUDE_CONFIG_DIR`, else
`~/.claude`. The run folder is `run_folder`, else `<config dir>/stax/runs/<project>`
([`run-folder.md`](../../docs/contracts/run-folder.md)).

## session start

Output, one line each, cut to 20 lines of at most 200 characters:

1. `stax (ax): project <name>, tickets in <adapter>.`
2. The start-here pointer: `docs.start_here` (default `<docs.path>/start-here.md`). With
   `docs.location: repo` it checks that the note exists and otherwise says to run
   `/ax:onboard`.
3. From `run-log.md` ([`run-log.md`](../../docs/contracts/run-log.md)): whether the run is
   paused (`paused -` with no `resumed -` after it), the tickets in flight with their last
   event (`started`, `built`, `verifying`, `verified`, `failed`, `resumed`), each paused
   ticket with its resume note (at most 4 lines), the blocked tickets, and the last 5
   event lines. `merged` and `dropped` take a ticket off every list; `stopped` takes it
   off the in-flight and paused lists. Lines that don't parse are skipped here;
   `/ax:status` is where they get reported.

No project settings: two lines saying to run `/ax:onboard`. Outside a git repo: nothing.

## heartbeat and budget

On `PostToolUse`, when `agent_type` is `worker` or `ax:worker`:

1. **Rate limit.** One stamp file per worker (`session_id` plus `agent_id`) in
   `<system temp>/stax-session-hooks/`. If the last stamp is less than 5 minutes old, it
   stops here. Otherwise it writes a new stamp first, so parallel tool calls don't both
   go on, and a failed heartbeat waits for the next window.
2. **The claim.** The branch must be a ticket branch `t/<id>-<slug>`. Each `<id>` it may
   name (every prefix before a `-`: `ACME`, `ACME-12`, ...) that has a ticket file is
   read with `tickets-plain.mjs get`; the ticket the worker holds is the one with
   `state: in progress` and `claimed_by` equal to the branch. No such ticket: nothing
   more happens.
3. **Lease and budget, in parallel:**
   - `tickets-plain.mjs heartbeat <id> --holder <branch> --dir <main checkout>/<tickets
     folder>`. The holder is the worker's own branch, because only the holder's writes
     renew a lease. The tickets folder is always the main checkout's (`tickets.md`,
     Location). If the script says the worker is no longer the claimant, the hook tells
     the worker it has lost the claim and must stop.
   - `budget.mjs record --transcript <worker transcript> --ticket <id> --role worker
     --run-folder <run folder> --config <project settings>`, then `budget.mjs report
     --json --ticket <id>` with the same folder and settings. If any per-ticket or
     per-day cap is `over`, the hook tells the worker to stop at a checkpoint: finish the
     current step only, commit its work in progress, push, and report to the coordinator.

## Limits

- **Plain-files tickets only.** With another `tracker.adapter`, the heartbeat is skipped
  (noted on stderr) until adapters provide a heartbeat command the hook can run.
- **USD caps need prices.** `budget.mjs` has no price table and the settings have no
  prices key yet, so cost is recorded as unknown and only token caps can trigger the
  stop message.
- **Rate-limit stamps live in the system temp folder.** If it is cleared, the next tool
  call sends a heartbeat early, which does no harm.
- **The stop message is a message.** The worker is expected to act on it; the
  coordinator's own budget check (W6) is what blocks the ticket.
