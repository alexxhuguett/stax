// Claude Code hook protocol values used by the agent hooks, in one place.
// Source: the Claude Code hooks reference, https://code.claude.com/docs/en/hooks
//
// - The payload arrives as JSON on stdin (#common-input-fields).
// - `agent_type` names the agent the hook fires in: "Present when the session uses
//   `--agent` or the hook fires inside a subagent. For subagents, the subagent's type
//   takes precedence over the session's `--agent` value" (#common-input-fields). For a
//   subagent shipped by a plugin it is the plugin-scoped name, such as `ax:verifier`
//   (#subagentstart). In the main conversation without `--agent` it is absent.
// - PreToolUse adds `tool_name` and `tool_input` (#pretooluse-input). For Write and Edit,
//   `tool_input.file_path` is always absolute.
// - Stop and SubagentStop add `stop_hook_active` and `last_assistant_message`;
//   SubagentStop also always carries `agent_type`, which is an empty string for Claude
//   Code's internal agents (#subagentstop-input, #stop-input).
// - Exit code 0 lets the action go ahead; exit code 2 blocks it, with stderr as the
//   reason (#exit-code-2). On Stop and SubagentStop, exit 2 keeps the agent working and
//   the reason becomes its next instruction (#exit-code-2-behavior-per-event,
//   #stop-decision-control).
// - Any other exit code is a non-blocking error, so these hooks never use one.
// - Stop and SubagentStop treat "exit 2, empty stdout, stderr saying a file is missing"
//   as a non-blocking error (#exit-code-output). The stop hook therefore also prints the
//   documented `{"decision":"block","reason":...}` object on stdout when it blocks.

export const EXIT_ALLOW = 0;
export const EXIT_BLOCK = 2;

export const EVENT_PRE_TOOL_USE = 'PreToolUse';
export const EVENT_STOP = 'Stop';
export const EVENT_SUBAGENT_STOP = 'SubagentStop';

export const FIELD_EVENT = 'hook_event_name';
export const FIELD_AGENT_TYPE = 'agent_type';
export const FIELD_TOOL_NAME = 'tool_name';
export const FIELD_TOOL_INPUT = 'tool_input';
export const FIELD_CWD = 'cwd';

// Agent names this plugin ships (agents/<name>.md, plugin `ax`), bare and plugin-scoped.
// The bare name is matched too, so a session started with that agent name is covered.
// The verifier is split by side (backend-verifier, frontend-verifier); `verifier` stays for
// launches that still name the combined agent. All three get the same write limits.
export const VERIFIER_NAMES = ['verifier', 'backend-verifier', 'frontend-verifier'];
export const VERIFIER_TYPES = VERIFIER_NAMES.flatMap((n) => [n, `ax:${n}`]);
export const WORKER_TYPES = ['worker', 'ax:worker'];

// Tools that write files, and the tool_input field holding the path. NotebookEdit's
// field is from its tool input schema; the hooks reference does not list it.
export const FILE_TOOLS = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};
export const SHELL_TOOL = 'Bash';
// Commands we can't read as POSIX shell; blocked outright for the verifier.
export const OTHER_SHELL_TOOLS = ['PowerShell'];

// The documented JSON a Stop or SubagentStop hook prints to keep the agent working.
export function stopBlockJson(reason) {
  return JSON.stringify({ decision: 'block', reason });
}
