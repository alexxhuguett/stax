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
// Read, Write, Edit, Grep and Glob fields are in the hooks reference (PreToolUse input).
// NotebookEdit and LSP are not documented there; their fields come from the tools' input
// schemas, and a payload without an expected field blocks (fail closed).
export const TOOL_FIELDS = {
  Read: { path: 'file_path' },
  Grep: { path: 'path', glob: 'glob' },
  Glob: { pattern: 'pattern', path: 'path' },
  LSP: { paths: ['filePath', 'file_path', 'path', 'uri'] },
  Bash: { command: 'command' },
};

// Tools that write file content, and the field that holds the new text (hooks reference,
// PreToolUse input; the tools reference says Edit(...) rules cover Edit, Write, NotebookEdit).
export const WRITE_FIELDS = {
  Write: { path: 'file_path', text: 'content' },
  Edit: { path: 'file_path', text: 'new_string' },
  NotebookEdit: { path: 'notebook_path', text: 'new_source' },
};

// The PowerShell tool runs shell commands (hooks reference: match `Bash|PowerShell` in hooks
// that inspect shell commands). These hooks don't parse PowerShell, so every PowerShell call
// is blocked with this reason (closed by construction).
export const POWERSHELL_TOOL = 'PowerShell';
export const POWERSHELL_REASON = "stax safety hooks don't parse PowerShell; use Bash for this command";

// MCP tools are named mcp__<server>__<tool>.
export const MCP_PREFIX = 'mcp__';
