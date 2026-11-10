// Claude Code hook protocol values used by the safety-content hooks, in one place.
// Source: the Claude Code hooks reference (code.claude.com/docs/en/hooks), PreToolUse.
//
// - The payload arrives as JSON on stdin, with `tool_name`, `tool_input` and `cwd`.
// - Exit code 0 lets the tool call run.
// - Exit code 2 blocks the tool call; stderr is shown to Claude as the reason.
// - Any other exit code is a non-blocking error, so a safety hook must never use one:
//   every failure path exits with EXIT_BLOCK.

export const EXIT_ALLOW = 0;
export const EXIT_BLOCK = 2;

export const EVENT = 'PreToolUse';

export const FIELD_TOOL_NAME = 'tool_name';
export const FIELD_TOOL_INPUT = 'tool_input';
export const FIELD_CWD = 'cwd';

// tool_input fields, per tool.
export const TOOL_FIELDS = {
  Read: { path: 'file_path' },
  Grep: { path: 'path', glob: 'glob' },
  Glob: { pattern: 'pattern', path: 'path' },
  Bash: { command: 'command' },
};

// MCP tools are named mcp__<server>__<tool>.
export const MCP_PREFIX = 'mcp__';
