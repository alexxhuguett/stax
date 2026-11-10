// Claude Code hook protocol values used by the scrub hook, in one place.
// Source: the Claude Code hooks reference (code.claude.com/docs/en/hooks), PreToolUse,
// "PreToolUse decision control" and "PreToolUse updatedInput in auto mode".
//
// - The payload arrives as JSON on stdin, with `tool_name`, `tool_input` and `cwd`.
// - Exit code 0 with nothing on stdout lets the call go on through the normal permission flow.
// - Exit code 0 with one JSON object on stdout applies its fields. Under
//   `hookSpecificOutput` (with `hookEventName: "PreToolUse"`), `updatedInput` replaces the
//   whole tool input, so it carries every field, changed or not. Leaving out
//   `permissionDecision` keeps the normal permission flow (no auto-approval).
// - Exit code 2 blocks the call; stderr is shown to Claude as the reason.
// - Any other exit code is a non-blocking error, so this safety hook never uses one.

export const EXIT_ALLOW = 0;
export const EXIT_BLOCK = 2;

export const EVENT = 'PreToolUse';

export const FIELD_TOOL_NAME = 'tool_name';
export const FIELD_TOOL_INPUT = 'tool_input';
export const FIELD_CWD = 'cwd';

export const OUT_SPECIFIC = 'hookSpecificOutput';
export const OUT_EVENT = 'hookEventName';
export const OUT_UPDATED_INPUT = 'updatedInput';
export const OUT_CONTEXT = 'additionalContext';

// tool_input fields, per tool. Write and Edit are scrubbed; Bash is blocked.
export const TOOL_FIELDS = {
  Write: { path: 'file_path', text: 'content' },
  Edit: { path: 'file_path', text: 'new_string' },
  Bash: { command: 'command' },
};
