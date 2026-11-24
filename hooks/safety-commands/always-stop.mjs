#!/usr/bin/env node
// always-stop: a PreToolUse safety hook (decisions W8, W12, P4). It asks the owner
// before the always-stop actions: deploy commands, pushing or merging into the production
// branch, force-pushing or rewriting the integration branch or any branch that is not the
// agent's own ticket branch, deleting such branches, tags and releases, destructive data
// commands, merging pull requests, and sending messages to people. A worker's own ticket
// PR into the integration branch (gh pr create, gh pr ready) does not ask. The grammar is
// in README.md.
//
// Event PreToolUse, matcher Bash and MCP tools. Reads project settings
// (branches.integration, branches.production, deploy.commands, project, run_folder) and
// the runtime's job record named by $STAX_JOB. Fails closed: a crash or a malformed
// settings file blocks; a job record it can't trust means no own branch. In a repo with
// no settings file at all, only onboarding's read-only commands run (lib/bootstrap.mjs,
// decision 2026-11-25); everything else blocks until /ax:onboard has written them.

import { analyzeBash, analyzeMcp } from './lib/analyze.mjs';
import { loadProjectSettings, ConfigError, MissingSettingsError } from './lib/config.mjs';
import { checkBootstrap, pluginRoots } from './lib/bootstrap.mjs';
import { checkShape, SHAPE_HELP } from './lib/shapes.mjs';
import { allow, ask, block, isEntry, runCli, BASH_TOOL, MCP_PREFIX, POWERSHELL_REASON, POWERSHELL_TOOL } from './lib/protocol.mjs';

const NAME = 'always-stop';

/**
 * Decide one PreToolUse payload. deps: { readFile, git, env, homedir }.
 * Returns { decision: 'allow' | 'ask' | 'block', reason }. Never throws: any error
 * blocks (fail closed).
 */
export function handle(payload, deps) {
  try {
    return decide(payload, deps);
  } catch (err) {
    if (err instanceof ConfigError) return block(`${NAME}: ${err.message}. Blocked until the settings are fixed (fail closed).`);
    return block(`${NAME} hook failed, so the action is blocked (fail closed): ${err && err.message ? err.message : String(err)}`);
  }
}

function decide(payload, deps) {
  if (!payload || typeof payload !== 'object') throw new Error('the payload is not a JSON object');
  const tool = payload.tool_name;
  if (typeof tool !== 'string') throw new Error('the payload has no tool_name');
  const input = payload.tool_input;

  if (tool === POWERSHELL_TOOL) return block(`${NAME}: ${POWERSHELL_REASON}.`);
  if (tool.startsWith(MCP_PREFIX)) {
    const r = analyzeMcp(tool, input);
    return r.asks.length ? ask(summary(r.asks)) : allow();
  }
  if (tool !== BASH_TOOL) return allow();

  if (!input || typeof input.command !== 'string') throw new Error('the Bash payload has no tool_input.command');
  if (typeof payload.cwd !== 'string' || payload.cwd === '') throw new Error('the payload has no cwd');

  // Owner decision 2026-11-11: a command that contains git or gh must be an accepted
  // shape, so an always-stop action can never hide behind a prefix or wrapper.
  const shape = checkShape(input.command);
  if (shape) {
    return block(`${NAME}: this command is not one of the accepted shapes: ${shape}. Blocked. ${SHAPE_HELP}.`);
  }

  let settings;
  try {
    settings = loadProjectSettings(payload.cwd, deps);
  } catch (err) {
    if (!(err instanceof MissingSettingsError)) throw err;
    const why = checkBootstrap(input.command, { roots: pluginRoots(deps) });
    if (why === null) return allow();
    return block(`${NAME}: ${err.message}. Until then only onboarding's read-only commands run, and this one is not one of them: ${why}. Blocked (fail closed).`);
  }
  const r = analyzeBash(input.command, { cwd: payload.cwd, settings, deps, homedir: deps.homedir });
  if (r.unparsable) return ask(`${NAME}: this command can't be fully read (${r.unparsable}), so it needs your OK.`);
  if (r.asks.length) return ask(summary(r.asks));
  return allow();
}

function summary(asks) {
  const unique = [...new Set(asks)];
  return `${NAME}: this is on the always-stop list and needs your OK: ${unique.join('; ')}.`;
}

if (isEntry(import.meta.url)) {
  await runCli(NAME, handle);
}
