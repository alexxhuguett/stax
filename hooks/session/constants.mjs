// Claude Code hook protocol values and limits used by the session hooks, in one place.
// Source: the Claude Code hooks reference, https://code.claude.com/docs/en/hooks
//
// - The payload arrives as JSON on stdin, with the common fields `session_id`,
//   `transcript_path`, `cwd` and `hook_event_name` (#common-input-fields).
// - `agent_type` is "Present when the session uses `--agent` or the hook fires inside a
//   subagent"; for a plugin's subagent it is the plugin-scoped name, such as `ax:worker`
//   (#common-input-fields, #subagentstart). `agent_id` identifies the subagent.
// - Inside a subagent, `transcript_path` is the main session's transcript; the
//   subagent's own transcript is `<session transcript without .jsonl>/subagents/
//   agent-<agent_id>.jsonl` (#subagentstop-input, `agent_transcript_path`).
// - SessionStart: "Claude Code adds a SessionStart hook's plain-text stdout to Claude's
//   context" (#sessionstart). Matchers: startup, resume, clear, compact, fork.
// - PostToolUse: plain stdout only goes to the debug log; context for Claude goes in
//   `{"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "..."}}`
//   on stdout with exit 0 (#posttooluse, #add-context-for-claude).
// - Context strings over 10,000 characters are replaced by a file path and a preview.
// - Exit 0 lets everything go ahead. These hooks never block, so they exit 0 on every
//   path, including a crash (P4: convenience hooks fail open).

export const EXIT_OK = 0;

// The lowest Claude Code version the safety hooks are complete on: "onFailure": "block"
// needs v2.1.295 (#block-the-action-when-a-hook-fails) and Bash-matched hooks run on
// Monitor commands from v2.1.314 (#match-monitor-commands). A plugin can't declare a
// minimum Claude Code version and SessionStart can't block, so session start warns.
export const MIN_CLAUDE_CODE = [2, 1, 314];
// Where the running version is read from: Claude Code sets AI_AGENT in the processes it
// spawns, for example "claude-code_2-1-322_agent". Not in the docs; when it is missing or
// in another form the version is unknown and nothing is said.
export const ENV_AGENT = 'AI_AGENT';

export const EVENT_SESSION_START = 'SessionStart';
export const EVENT_POST_TOOL_USE = 'PostToolUse';

export const FIELD_AGENT_TYPE = 'agent_type';
export const FIELD_AGENT_ID = 'agent_id';
export const FIELD_SESSION_ID = 'session_id';
export const FIELD_TRANSCRIPT = 'transcript_path';
export const FIELD_CWD = 'cwd';

// The worker this plugin ships (agents/worker.md, plugin `ax`), bare and plugin-scoped.
export const WORKER_TYPES = ['worker', 'ax:worker'];

// Session start: at most this many lines of context, each at most LINE_MAX characters.
export const MAX_LINES = 20;
export const LINE_MAX = 200;
export const LAST_LOG_LINES = 5;

// Heartbeat: at most one heartbeat and budget update per worker inside this window. The
// lease is one hour (tickets.md), so a few minutes keeps it fresh with little overhead.
export const RATE_WINDOW_MS = 5 * 60 * 1000;
// Each script call is cut off after this long, so a stuck call can't hold up the tool.
export const SCRIPT_TIMEOUT_MS = 4000;

/** The documented PostToolUse output that adds context for Claude. */
export function postToolUseContext(text) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: EVENT_POST_TOOL_USE, additionalContext: text } });
}
