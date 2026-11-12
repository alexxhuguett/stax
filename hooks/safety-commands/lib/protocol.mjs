// The Claude Code hook protocol for this hook group, in one place (docs/conventions.md),
// plus the real dependencies and the command-line entry both hooks share.
//
// From the Claude Code hooks reference (code.claude.com/docs/en/hooks), PreToolUse:
// - input on stdin: JSON with tool_name, tool_input (Bash: tool_input.command), cwd, ...
// - exit 0 with no output: no decision; the normal permission flow continues.
// - exit 0 with hookSpecificOutput.permissionDecision "ask": the user is asked to
//   confirm, with permissionDecisionReason shown in the prompt.
// - exit 2: the tool call is blocked; stderr is the reason, shown to Claude. Exit 2
//   blocks even if JSON was printed.
// - any other exit code is a non-blocking error, so it is never used here.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const EVENT = 'PreToolUse';
export const EXIT_OK = 0;
export const EXIT_BLOCK = 2;
export const DECISION_ASK = 'ask';
export const BASH_TOOL = 'Bash';
export const MCP_PREFIX = 'mcp__';
// The PowerShell tool runs shell commands (hooks reference: match `Bash|PowerShell` in hooks
// that inspect shell commands). These hooks don't parse PowerShell, so every PowerShell call
// is blocked with this reason (closed by construction).
export const POWERSHELL_TOOL = 'PowerShell';
export const POWERSHELL_REASON = "stax safety hooks don't parse PowerShell; use Bash for this command";

/** A hook result: allow (no decision), ask, or block. */
export const allow = () => ({ decision: 'allow', reason: '' });
export const ask = (reason) => ({ decision: 'ask', reason });
export const block = (reason) => ({ decision: 'block', reason });

/** How a result leaves the process: exit code, stdout, stderr. */
export function render(result) {
  if (result.decision === 'allow') return { code: EXIT_OK, stdout: '', stderr: '' };
  if (result.decision === 'ask') {
    const out = {
      hookSpecificOutput: {
        hookEventName: EVENT,
        permissionDecision: DECISION_ASK,
        permissionDecisionReason: result.reason,
      },
    };
    return { code: EXIT_OK, stdout: `${JSON.stringify(out)}\n`, stderr: '' };
  }
  return { code: EXIT_BLOCK, stdout: '', stderr: `${result.reason}\n` };
}

/** The real dependencies: files, git, environment, home folder. */
export function defaultDeps() {
  return {
    readFile(file) {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
      }
    },
    git(dir, args) {
      const r = spawnSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        timeout: 3000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      });
      if (r.error) throw new Error(`could not run git: ${r.error.message}`);
      return { code: r.status, stdout: r.stdout || '' };
    },
    env: process.env,
    homedir: os.homedir(),
  };
}

/**
 * Command-line entry: read the payload from stdin, run `handle`, print the result.
 * One try/catch covers reading, parsing and handling, and applies the safety crash policy
 * (block), so a bug can never turn the hook off.
 */
export async function runCli(name, handle) {
  let result;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    result = handle(payload, defaultDeps());
  } catch (err) {
    result = block(`${name} hook failed, so the action is blocked (fail closed): ${err && err.message ? err.message : String(err)}`);
  }
  const out = render(result);
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) process.stderr.write(out.stderr);
  process.exitCode = out.code;
}

/**
 * True when the file at `metaUrl` is the script node was asked to run. Both sides are
 * resolved to real paths, because node loads the main module by its real path while
 * process.argv[1] keeps the path as typed: through a symlinked plugin root a plain
 * comparison is false and the hook would exit 0 without deciding anything.
 */
export function isEntry(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const self = fileURLToPath(metaUrl);
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(self);
  } catch {
    return path.resolve(argv1) === self;
  }
}
