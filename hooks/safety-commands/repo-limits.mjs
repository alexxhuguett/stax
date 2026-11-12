#!/usr/bin/env node
// repo-limits: a PreToolUse safety hook (decisions W12, P4). The owner's rule, an
// allow-list: a git or gh command that can reach a remote is allowed only when the hook
// can prove its target repository is on the domain's allowed list. A target outside the
// list blocks; a target it can't prove (an unparsable command, eval, xargs, a variable, a
// shell reading unseen code, an alias or extension) blocks too, never asks. MCP tool calls
// that name a repository are checked the same way. The grammar is in README.md.
//
// Event PreToolUse, matcher Bash and MCP tools. Reads domain.yml (allowed.orgs,
// allowed.repos) and the repository's git config files (remotes, branch remotes,
// pushDefault, insteadOf), never running git to read a remote. Fails closed: a crash or a
// missing or malformed domain.yml blocks.

import path from 'node:path';
import { analyzeBash, analyzeMcp, parseRemote, scanRawTargets, unparsableTargets, normalizeSegments } from './lib/analyze.mjs';
import { loadDomainAllowed, ConfigError, DEFAULT_BRANCHES } from './lib/config.mjs';
import { loadRepoConfig, headBranch } from './lib/gitconfig.mjs';
import { checkShape, SHAPE_HELP } from './lib/shapes.mjs';
import { allow, block, isEntry, runCli, BASH_TOOL, MCP_PREFIX, POWERSHELL_REASON, POWERSHELL_TOOL } from './lib/protocol.mjs';

const NAME = 'repo-limits';
const REWRITE = 'run git/gh directly with a literal repository on the allowed list (no eval, variables or pipes into git/gh)';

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

  if (tool === POWERSHELL_TOOL) return block(`${NAME}: ${POWERSHELL_REASON}.`);
  let targets;
  let shape = null;
  if (tool.startsWith(MCP_PREFIX)) {
    targets = analyzeMcp(tool, input).targets;
  } else if (tool === BASH_TOOL) {
    if (!input || typeof input.command !== 'string') throw new Error('the Bash payload has no tool_input.command');
    if (typeof payload.cwd !== 'string' || payload.cwd === '') throw new Error('the payload has no cwd');
    const command = input.command;
    shape = checkShape(command);
    // Branch names don't matter here; only the targets are used.
    const settings = { ...DEFAULT_BRANCHES, deployCommands: [] };
    const r = analyzeBash(command, { cwd: payload.cwd, settings, deps, homedir: deps.homedir });
    const raw = scanRawTargets(command, Boolean(r.unparsable)).map((t) => ({ dir: payload.cwd, ...t }));
    if (r.unparsable) {
      const u = unparsableTargets(command, payload.cwd);
      targets = [...raw, ...u.targets];
      if (u.unproven) targets.push({ kind: 'unproven', reason: `${u.unproven} (${r.unparsable})` });
    } else {
      // Values only known at run time elsewhere ('unknown') make always-stop ask.
      targets = [...r.targets.filter((t) => t.kind !== 'unknown'), ...raw];
    }
  } else {
    return allow();
  }
  if (targets.length === 0 && !shape) return allow();

  const allowed = loadDomainAllowed(deps);
  const list = [...[...allowed.orgs].map((o) => `${o}/*`), ...allowed.repos].join(', ') || 'nothing';
  const advice = `${REWRITE}; allowed: ${list}`;

  // Owner decision 2026-11-11: a command that contains git or gh must be an accepted
  // shape. The message also names any outside repo the raw text shows.
  if (shape) {
    const unchecked = targets.find((t) => t.kind === 'unchecked');
    const outside = unchecked ? null : findOutside(targets, makeResolver(deps), allowed);
    const also = unchecked ? ` Also, ${unchecked.reason}.`
      : outside ? ` It also touches ${outside}, which is outside this domain's allowed orgs and repos (${allowed.source}).` : '';
    return block(`${NAME}: this command is not one of the accepted shapes: ${shape}.${also} Blocked (fail closed). To continue, ${advice}. ${SHAPE_HELP}.`);
  }

  // Anything unproven blocks first; then every target must resolve inside the list.
  const unproven = targets.find((t) => t.kind === 'unproven' || t.kind === 'unchecked');
  if (unproven) return block(`${NAME}: ${unproven.reason}. Blocked (fail closed). To continue, ${advice}.`);
  const resolver = makeResolver(deps);
  const pending = [];
  for (const t of targets) {
    for (const found of resolver.resolve(t)) {
      if (found.error) { pending.push(`${found.error} (${t.source})`); continue; }
      if (found.local) continue;
      if (!isAllowed(found, allowed)) {
        const what = found.repo ? `${found.owner}/${found.repo}` : `the org or user "${found.owner}"`;
        return block(
          `${NAME}: ${t.source} touches ${what}, which is outside this domain's allowed orgs and repos (${allowed.source}). ` +
          `This is blocked whatever is said in chat; the owner can add it to allowed.orgs or allowed.repos. To continue, ${advice}.`,
        );
      }
    }
  }
  if (pending.length) return block(`${NAME}: ${pending[0]}. Blocked (fail closed). To continue, ${advice}.`);
  return allow();
}

// The first resolved target outside the list, as text, or null. Targets that can't be
// resolved are skipped here: the command is blocked anyway.
function findOutside(targets, resolver, allowed) {
  for (const t of targets) {
    if (t.kind === 'unproven' || t.kind === 'unchecked' || t.kind === 'unknown') continue;
    let found;
    try {
      found = resolver.resolve(t);
    } catch {
      continue;
    }
    for (const f of found) {
      if (!f || f.error || f.local) continue;
      if (!isAllowed(f, allowed)) return f.repo ? `${f.owner}/${f.repo}` : `the org or user "${f.owner}"`;
    }
  }
  return null;
}

function isAllowed(found, allowed) {
  const owner = found.owner.toLowerCase();
  if (allowed.orgs.has(owner)) return true;
  if (found.repo && allowed.repos.has(`${owner}/${found.repo.toLowerCase()}`)) return true;
  return false;
}

function fromUrl(text) {
  const r = parseRemote(text);
  if (!r) return null;
  if (r.local) return { local: true };
  if (!r.owner) return { error: `can't tell which repository "${text}" is` };
  return { owner: r.owner, repo: r.repo };
}

// Resolves targets to { owner, repo } | { local } | { error }, reading remotes from the
// git config files. git itself is only asked where the repository is (rev-parse).
function makeResolver(deps) {
  const repos = new Map();
  let globalCfg = null;

  function repoAt(dir) {
    if (!repos.has(dir)) {
      const r = deps.git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
      if (r.code !== 0) repos.set(dir, null);
      else {
        const [gitDir, commonDir] = r.stdout.trim().split('\n').map((l) => path.resolve(dir, l.trim()));
        repos.set(dir, { gitDir, cfg: loadRepoConfig({ gitDir, commonDir }, deps), branch: headBranch(gitDir, deps) });
      }
    }
    return repos.get(dir);
  }
  function cfgAt(dir) {
    const repo = repoAt(dir);
    if (repo) return repo.cfg;
    if (!globalCfg) globalCfg = loadRepoConfig(null, deps);
    return globalCfg;
  }
  function url(text, dir, push) {
    return fromUrl(cfgAt(dir).rewrite(text, push)) || { error: `can't tell which repository "${text}" is` };
  }
  function remote(name, dir, push, urlOnly) {
    if (name === '.') return [{ local: true }];
    if (parseRemote(name)) return [url(name, dir, push)];
    if (urlOnly) return [{ local: true }]; // clone or remote add from a plain local folder name
    const repo = repoAt(dir);
    if (!repo) return [{ error: `${dir} is not in a git repository, so the remote "${name}" can't be checked` }];
    if (!repo.cfg.remoteNames().includes(name)) {
      return [{ error: `"${name}" is not a remote of the repository in ${dir}, so its repository can't be checked` }];
    }
    let urls;
    if (push && repo.cfg.all('remote', name, 'pushurl').length) {
      urls = repo.cfg.all('remote', name, 'pushurl').map((u) => repo.cfg.rewrite(u, false));
    } else {
      urls = repo.cfg.all('remote', name, 'url').map((u) => repo.cfg.rewrite(u, push));
    }
    if (urls.length === 0) return [{ error: `the remote "${name}" has no URL, so its repository can't be checked` }];
    return urls.map((u) => fromUrl(u) || { error: `can't tell which repository the remote "${name}" (${u}) is` });
  }
  function defaultRemote(dir, push) {
    const repo = repoAt(dir);
    if (!repo) return null;
    const b = repo.branch;
    if (push) {
      const pr = (b && repo.cfg.get('branch', b, 'pushRemote')) || repo.cfg.get('remote', null, 'pushDefault');
      if (pr) return pr;
    }
    return (b && repo.cfg.get('branch', b, 'remote')) || 'origin';
  }
  function allRemotes(dir) {
    const repo = repoAt(dir);
    if (!repo) return [{ error: `${dir} is not in a git repository, so its remotes can't be checked` }];
    return repo.cfg.remoteNames().flatMap((n) => remote(n, dir, false, false));
  }
  // gh uses the remote marked gh-resolved (or the repo it names), else one of the
  // remotes: check that one, or all of them.
  function ghDefault(dir) {
    const repo = repoAt(dir);
    if (!repo) return [{ error: `gh needs a repository, and ${dir} is not in one; pass -R OWNER/REPO` }];
    for (const n of repo.cfg.remoteNames()) {
      const v = repo.cfg.get('remote', n, 'gh-resolved');
      if (v === 'base') return remote(n, dir, false, false);
      if (v) return [fromUrl(`https://github.com/${v}`) || { error: `can't read gh-resolved "${v}"` }];
    }
    const all = allRemotes(dir);
    return all.length ? all : [{ error: `the repository in ${dir} has no remotes; pass -R OWNER/REPO` }];
  }
  return {
    resolve(t) {
      switch (t.kind) {
        case 'slug':
          return [{ owner: t.owner, repo: t.repo }];
        case 'owner':
          return [{ owner: t.owner, repo: null }];
        case 'gh-slug': {
          // OWNER/REPO, HOST/OWNER/REPO, or a URL.
          if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t.text)) return [fromUrl(t.text) || { error: `can't tell which repository "${t.text}" is` }];
          const raw = t.text.split('/').filter(Boolean);
          // HOST/OWNER/REPO: drop the host (it has a dot) before normalizing.
          const parts = normalizeSegments((raw.length >= 3 && raw[0].includes('.') ? raw.slice(1) : raw).join('/'));
          if (parts && parts.length === 2) return [{ owner: parts[0], repo: parts[1] }];
          return [{ error: `"${t.text}" does not name its owner, so it can't be checked; write OWNER/REPO` }];
        }
        case 'url':
          return [url(t.text, t.dir, false)];
        case 'remote':
          return remote(t.text, t.dir, t.push, t.urlOnly);
        case 'default-remote': {
          const name = defaultRemote(t.dir, t.push);
          if (name === null) return [{ error: `${t.dir} is not in a git repository, so the remote can't be checked` }];
          return remote(name, t.dir, t.push, false);
        }
        case 'all-remotes':
          return allRemotes(t.dir);
        case 'gh-default':
          return ghDefault(t.dir);
        default:
          return [{ error: `unknown target kind ${t.kind}` }];
      }
    },
  };
}

if (isEntry(import.meta.url)) {
  await runCli(NAME, handle);
}
