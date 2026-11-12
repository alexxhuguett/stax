// Shared setup for the hook registration tests: the registered set read from
// hooks/hooks.json, a throwaway project and Claude config dir in the system temp folder,
// and a way to run a registered command the way Claude Code does (shell form, with
// ${CLAUDE_PLUGIN_ROOT} substituted). Nothing here installs or enables the plugin.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROJECT_YML, DOMAIN_YML } from '../safety-commands/helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const HOOKS_JSON = path.join(ROOT, 'hooks', 'hooks.json');

const COMMAND_RE = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9_./-]+\.mjs)"(?: ([a-z-]+))?$/;
const HANDLER_KEYS = new Set(['type', 'command', 'onFailure', 'timeout']);
const ENTRY_KEYS = new Set(['matcher', 'hooks']);

/**
 * The registered set in a parsed hooks.json, one row per handler:
 * { script, arg, event, matcher, onFailure }. matcher is null when the entry has none;
 * onFailure is null when unset. Throws on anything outside the accepted shape: the
 * top-level wrapper, command handlers only, the command written as
 * node "${CLAUDE_PLUGIN_ROOT}/<path>.mjs" [hook-name], and no keys beyond those used.
 */
export function registeredSet(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('hooks.json must be an object');
  for (const k of Object.keys(json)) if (k !== 'hooks' && k !== 'description') throw new Error(`unknown top-level key "${k}"`);
  const events = json.hooks;
  if (!events || typeof events !== 'object' || Array.isArray(events)) throw new Error('"hooks" must map events to entries');
  const rows = [];
  for (const [event, entries] of Object.entries(events)) {
    if (!Array.isArray(entries)) throw new Error(`${event}: entries must be a list`);
    for (const entry of entries) {
      for (const k of Object.keys(entry)) if (!ENTRY_KEYS.has(k)) throw new Error(`${event}: unknown entry key "${k}"`);
      if (Object.hasOwn(entry, 'matcher') && (typeof entry.matcher !== 'string' || entry.matcher === '')) throw new Error(`${event}: matcher must be a non-empty string or left out`);
      if (!Array.isArray(entry.hooks) || entry.hooks.length === 0) throw new Error(`${event}: an entry needs at least one handler`);
      for (const h of entry.hooks) {
        for (const k of Object.keys(h)) if (!HANDLER_KEYS.has(k)) throw new Error(`${event}: unknown handler key "${k}"`);
        if (h.type !== 'command') throw new Error(`${event}: only command handlers are used`);
        const m = COMMAND_RE.exec(h.command);
        if (!m) throw new Error(`${event}: command not in the accepted form: ${h.command}`);
        if (Object.hasOwn(h, 'onFailure') && h.onFailure !== 'block') throw new Error(`${event}: onFailure is "block" or left out`);
        rows.push({
          script: m[1],
          arg: m[2] ?? null,
          event,
          matcher: entry.matcher ?? null,
          onFailure: h.onFailure ?? null,
        });
      }
    }
  }
  return rows;
}

export const readRegistered = () => registeredSet(JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8')));

/** Every handler object in a parsed hooks.json, with its event, for spawning. */
export function handlers(json) {
  const out = [];
  for (const [event, entries] of Object.entries(json.hooks)) {
    for (const entry of entries) for (const h of entry.hooks) out.push({ event, matcher: entry.matcher ?? null, ...h });
  }
  return out;
}

/**
 * How Claude Code reads a matcher (hooks reference, "Matcher patterns"): "*", "" or none
 * match all; only letters, digits, _, -, spaces, "," and "|" is a list of exact names;
 * anything else is an unanchored JavaScript regular expression.
 */
export function matcherMatches(matcher, name) {
  if (matcher === null || matcher === '' || matcher === '*') return true;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) return matcher.split(/[|,]/).map((s) => s.trim()).includes(name);
  return new RegExp(matcher).test(name);
}

// Git without the user's global settings, hooks or signing.
export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.org',
};
delete GIT_ENV.CLAUDE_PLUGIN_ROOT;

export function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * A scratch world: a repo `example-app` on the worker branch with project settings, a
 * Claude config dir with domain settings, a home folder, and `link`, a symlink to the
 * real plugin root (this checkout).
 */
export function makeWorld() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ax-hooks-symlink-')));
  const repo = path.join(base, 'example-app');
  const home = path.join(base, 'home');
  const configDir = path.join(base, 'claude-config');
  const link = path.join(base, 'plugin-link');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, '.stax'));
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(configDir, 'stax'), { recursive: true });
  git(base, 'init', '-q', '-b', 'dev', repo);
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, '.stax', 'config.yml'), PROJECT_YML);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Initial commit');
  git(repo, 'checkout', '-q', '-b', 't/ACME-12-search-box');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:example-org/app.git');
  fs.writeFileSync(path.join(configDir, 'stax', 'domain.yml'), DOMAIN_YML);
  fs.symlinkSync(ROOT, link, 'dir');
  return {
    base,
    repo,
    home,
    configDir,
    link,
    run: path.join(configDir, 'stax', 'runs', 'example-app'),
    env(root) {
      return { ...GIT_ENV, HOME: home, CLAUDE_CONFIG_DIR: configDir, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: repo };
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

/**
 * Runs one registered handler as Claude Code does in shell form: ${CLAUDE_PLUGIN_ROOT}
 * substituted into the command, run by sh, the payload as JSON on stdin, the variable
 * also exported. Returns { code, stdout, stderr }.
 */
export function runRegistered(handler, root, payload, env) {
  const command = handler.command.split('${CLAUDE_PLUGIN_ROOT}').join(root);
  const r = spawnSync('/bin/sh', ['-c', command], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env,
    cwd: os.tmpdir(),
    timeout: 20000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
