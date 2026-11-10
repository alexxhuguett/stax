#!/usr/bin/env node
// repo-limits: a PreToolUse safety hook (decisions W12, P4). It blocks git and gh actions,
// and MCP tool calls that name a repository, on orgs or repos outside the domain's
// allowed list. The grammar is in README.md.
//
// Event PreToolUse, matcher Bash and MCP tools. Reads domain.yml (allowed.orgs,
// allowed.repos), only when a command touches a hosted repo. Fails closed: a crash, a
// missing or malformed domain.yml, a remote it can't resolve, or a repo named by a variable
// blocks. Repo references are found both by the command grammar and by a scan of the raw
// text, so a command the shell reader can't parse is still checked.

import { pathToFileURL } from 'node:url';
import { analyzeBash, analyzeMcp, parseRemote, scanRawTargets } from './lib/analyze.mjs';
import { loadDomainAllowed, ConfigError, DEFAULT_BRANCHES } from './lib/config.mjs';
import { allow, block, runCli, BASH_TOOL, MCP_PREFIX } from './lib/protocol.mjs';

const NAME = 'repo-limits';

/**
 * Decide one PreToolUse payload. deps: { readFile, git, env, homedir }.
 * Returns { decision: 'allow' | 'block', reason }. Never throws: any error blocks.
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

  let targets;
  if (tool.startsWith(MCP_PREFIX)) {
    targets = analyzeMcp(tool, input).targets;
  } else if (tool === BASH_TOOL) {
    if (!input || typeof input.command !== 'string') throw new Error('the Bash payload has no tool_input.command');
    if (typeof payload.cwd !== 'string' || payload.cwd === '') throw new Error('the payload has no cwd');
    // Branch names don't matter here; only the targets are used.
    const settings = { ...DEFAULT_BRANCHES, deployCommands: [] };
    const r = analyzeBash(input.command, { cwd: payload.cwd, settings, deps, homedir: deps.homedir });
    // Other values only known at run time make always-stop ask; repo positions are
    // reported as `unchecked` and block here.
    const parsed = r.unparsable ? [] : r.targets.filter((t) => t.kind !== 'unknown');
    const raw = scanRawTargets(input.command, Boolean(r.unparsable)).map((t) => ({ dir: payload.cwd, ...t }));
    targets = [...parsed, ...raw];
    const unchecked = targets.find((t) => t.kind === 'unchecked');
    if (unchecked) return block(`${NAME}: ${unchecked.reason}. Blocked (fail closed).`);
  } else {
    return allow();
  }
  if (targets.length === 0) return allow();

  const allowed = loadDomainAllowed(deps);
  const cache = new Map();
  for (const t of targets) {
    for (const found of resolve(t, deps, cache)) {
      if (found.error) return block(`${NAME}: ${found.error} (${t.source}). Blocked (fail closed).`);
      if (found.local) continue;
      if (!isAllowed(found, allowed)) {
        const what = found.repo ? `${found.owner}/${found.repo}` : `the org or user "${found.owner}"`;
        return block(
          `${NAME}: ${t.source} touches ${what}, which is outside this domain's allowed orgs and repos (${allowed.source}). ` +
          'This is blocked whatever is said in chat; the owner can add it to allowed.orgs or allowed.repos.',
        );
      }
    }
  }
  return allow();
}

function isAllowed(found, allowed) {
  const owner = found.owner.toLowerCase();
  if (allowed.orgs.has(owner)) return true;
  if (found.repo && allowed.repos.has(`${owner}/${found.repo.toLowerCase()}`)) return true;
  return false;
}

function git(deps, cache, dir, args) {
  const k = `${dir}\0${args.join('\0')}`;
  if (!cache.has(k)) cache.set(k, deps.git(dir, args));
  return cache.get(k);
}

function fromUrl(text) {
  const r = parseRemote(text);
  if (!r) return null;
  if (r.local) return { local: true };
  if (!r.owner) return { error: `can't tell which repository "${text}" is` };
  return { owner: r.owner, repo: r.repo };
}

// Resolve a target to a list of { owner, repo } | { local } | { error }.
function resolve(t, deps, cache) {
  switch (t.kind) {
    case 'slug':
      return [{ owner: t.owner, repo: t.repo }];
    case 'owner':
      return [{ owner: t.owner, repo: null }];
    case 'gh-slug': {
      // OWNER/REPO, HOST/OWNER/REPO, or a URL.
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t.text)) return [fromUrl(t.text)];
      const parts = t.text.split('/').filter(Boolean);
      if (parts.length === 2) return [{ owner: parts[0], repo: parts[1].replace(/\.git$/, '') }];
      if (parts.length === 3) return [{ owner: parts[1], repo: parts[2].replace(/\.git$/, '') }];
      return [{ error: `"${t.text}" does not name its owner, so it can't be checked; write OWNER/REPO` }];
    }
    case 'url':
      return [expandUrl(t.text, t.dir, deps, cache)];
    case 'remote':
      return resolveRemote(t.text, t.dir, t.push, t.urlOnly, deps, cache);
    case 'default-remote':
      return resolveRemote(defaultRemote(t.dir, t.push, deps, cache), t.dir, t.push, false, deps, cache);
    case 'all-remotes':
      return allRemotes(t.dir, deps, cache);
    case 'gh-default':
      return ghDefault(t.dir, deps, cache);
    default:
      return [{ error: `unknown target kind ${t.kind}` }];
  }
}

// Apply url.<base>.insteadOf rewrites to a URL, as git would.
function expandUrl(text, dir, deps, cache) {
  const r = git(deps, cache, dir, ['ls-remote', '--get-url', text]);
  const url = r.code === 0 && r.stdout.trim() ? r.stdout.trim() : text;
  return fromUrl(url) || { error: `can't tell which repository "${text}" is` };
}

function resolveRemote(text, dir, push, urlOnly, deps, cache) {
  if (text === '.') return [{ local: true }];
  if (parseRemote(text)) return [expandUrl(text, dir, deps, cache)];
  if (urlOnly) return [{ local: true }]; // clone or remote add from a plain local folder name
  const args = ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), text];
  const r = git(deps, cache, dir, args);
  if (r.code !== 0 || !r.stdout.trim()) return [{ error: `"${text}" is not a remote of the repository in ${dir}, so its repository can't be checked` }];
  return r.stdout.trim().split('\n').map((u) => fromUrl(u.trim()) || { error: `can't tell which repository the remote "${text}" (${u.trim()}) is` });
}

function config(deps, cache, dir, key) {
  const r = git(deps, cache, dir, ['config', '--get', key]);
  return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

function defaultRemote(dir, push, deps, cache) {
  const b = git(deps, cache, dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = b.code === 0 ? b.stdout.trim() : '';
  if (push) {
    const pr = (branch && config(deps, cache, dir, `branch.${branch}.pushRemote`)) || config(deps, cache, dir, 'remote.pushDefault');
    if (pr) return pr;
  }
  return (branch && config(deps, cache, dir, `branch.${branch}.remote`)) || 'origin';
}

function remoteNames(dir, deps, cache) {
  const r = git(deps, cache, dir, ['remote']);
  if (r.code !== 0) return null;
  return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

function allRemotes(dir, deps, cache) {
  const names = remoteNames(dir, deps, cache);
  if (names === null) return [{ error: `can't list the remotes of the repository in ${dir}` }];
  return names.flatMap((n) => resolveRemote(n, dir, false, false, deps, cache));
}

// gh picks the remote marked gh-resolved, else one of the remotes; check that one, or all.
function ghDefault(dir, deps, cache) {
  const r = git(deps, cache, dir, ['config', '--get-regexp', '^remote\\..*\\.gh-resolved$']);
  if (r.code === 0 && r.stdout.trim()) {
    const m = /^remote\.(.+)\.gh-resolved\s+(\S+)/.exec(r.stdout.trim().split('\n')[0]);
    if (m && m[2] === 'base') return resolveRemote(m[1], dir, false, false, deps, cache);
    if (m && m[2] !== 'base') return [{ ...fromUrl(`https://github.com/${m[2]}`) }];
  }
  const names = remoteNames(dir, deps, cache);
  if (names === null) return [{ error: `can't find the repository gh would use in ${dir}; pass -R OWNER/REPO` }];
  return names.flatMap((n) => resolveRemote(n, dir, false, false, deps, cache));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli(NAME, handle);
}
