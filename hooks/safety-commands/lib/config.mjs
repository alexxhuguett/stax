// Reads the two settings files the safety-command hooks need, through the shared stax
// YAML reader. Any problem throws ConfigError with a message that says which file is wrong
// and what to do; the hooks turn that into a block (fail closed).
//
// - Project settings (docs/contracts/config.md): branches.integration,
//   branches.production, deploy.commands. Read by always-stop.
// - Domain settings: allowed.orgs, allowed.repos. Read by repo-limits.

import path from 'node:path';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** No project settings file at all (not a broken one): the bootstrap list applies. */
export class MissingSettingsError extends ConfigError {
  constructor(message) {
    super(message);
    this.name = 'MissingSettingsError';
  }
}

export const DEFAULT_BRANCHES = Object.freeze({ integration: 'dev', production: 'main' });

// Keys that only domain.yml may set; a project file that sets them would widen what
// agents may touch, so it is rejected (docs/contracts/config.md, "Lookup order").
const DOMAIN_ONLY_KEYS = ['identity', 'allowed', 'never_read', 'password_manager'];

const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const OWNER_RE = /^[A-Za-z0-9_.-]+$/;
const SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The Claude config dir: $CLAUDE_CONFIG_DIR if set, else ~/.claude. */
export function configDir(deps) {
  const env = deps.env || {};
  if (typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR !== '') return env.CLAUDE_CONFIG_DIR;
  if (typeof deps.homedir !== 'string' || deps.homedir === '') {
    throw new ConfigError('cannot find the Claude config dir: neither CLAUDE_CONFIG_DIR nor a home folder is set');
  }
  return path.join(deps.homedir, '.claude');
}

function isMapping(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function parseFile(file, text) {
  try {
    return parseYaml(text);
  } catch (err) {
    if (err && err.name === 'YamlError') throw new ConfigError(`${file}: ${err.message}; fix the file`);
    throw err;
  }
}

/**
 * Find the project for a working folder: the main checkout is the parent of the git
 * common dir, so a ticket worktree resolves to the same project.
 * Returns { mainCheckout, name } or null when the folder is not inside a git repo.
 */
export function findProject(cwd, deps) {
  const r = deps.git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (r.code !== 0) return null;
  const common = r.stdout.trim();
  if (!common) return null;
  const mainCheckout = path.dirname(common);
  return { mainCheckout, name: path.basename(mainCheckout) };
}

/**
 * Load project settings for the session folder.
 * Returns { integration, production, deployCommands, source }.
 * Outside a git repo there is no project, so the built-in defaults apply.
 * Inside a repo, missing settings throw MissingSettingsError: without them the hook can't
 * know the project's deploy commands. A file that is there but wrong throws ConfigError.
 */
export function loadProjectSettings(cwd, deps) {
  const project = findProject(cwd, deps);
  if (!project) {
    return { ...DEFAULT_BRANCHES, deployCommands: [], source: 'built-in defaults (not in a git repo)' };
  }
  const repoFile = path.join(project.mainCheckout, '.stax', 'config.yml');
  const userFile = path.join(configDir(deps), 'stax', 'projects', `${project.name}.yml`);
  let file = repoFile;
  let text = deps.readFile(repoFile);
  if (text === null) {
    file = userFile;
    text = deps.readFile(userFile);
  }
  if (text === null) {
    throw new MissingSettingsError(
      `no project settings for "${project.name}": looked for ${repoFile} and ${userFile}; run /ax:onboard to create them`,
    );
  }
  const data = parseFile(file, text);
  if (!isMapping(data)) throw new ConfigError(`${file}: project settings must be a mapping; fix the file`);
  if (data.version !== 1) throw new ConfigError(`${file}: "version" must be 1; fix the file`);
  for (const key of DOMAIN_ONLY_KEYS) {
    if (Object.hasOwn(data, key)) {
      throw new ConfigError(`${file}: "${key}" may only be set in domain.yml, never in project settings; remove it`);
    }
  }

  const branches = { ...DEFAULT_BRANCHES };
  if (Object.hasOwn(data, 'branches') && data.branches !== null) {
    if (!isMapping(data.branches)) throw new ConfigError(`${file}: "branches" must be a mapping; fix the file`);
    for (const k of ['integration', 'production']) {
      if (!Object.hasOwn(data.branches, k) || data.branches[k] === null) continue;
      const v = data.branches[k];
      if (typeof v !== 'string' || !BRANCH_RE.test(v) || v.startsWith('-')) {
        throw new ConfigError(`${file}: "branches.${k}" must be a branch name; fix the file`);
      }
      branches[k] = v;
    }
  }
  if (branches.integration === branches.production) {
    throw new ConfigError(`${file}: "branches.integration" and "branches.production" must differ; fix the file`);
  }

  let deployCommands = [];
  if (Object.hasOwn(data, 'deploy') && data.deploy !== null) {
    if (!isMapping(data.deploy)) throw new ConfigError(`${file}: "deploy" must be a mapping; fix the file`);
    if (Object.hasOwn(data.deploy, 'commands') && data.deploy.commands !== null) {
      const list = data.deploy.commands;
      if (!Array.isArray(list)) throw new ConfigError(`${file}: "deploy.commands" must be a list; fix the file`);
      deployCommands = list.map((v, n) => {
        if (typeof v !== 'string' || v.trim() === '') {
          throw new ConfigError(`${file}: "deploy.commands" item ${n + 1} must be a non-empty command; fix the file`);
        }
        const words = v.trim().split(/ +/);
        // A script path is compared as a normalized, checkout-relative path.
        if (words[0].includes('/')) words[0] = path.normalize(words[0]);
        return words;
      });
    }
  }
  const projectName = typeof data.project === 'string' && data.project !== '' ? data.project : project.name;
  const runFolder = Object.hasOwn(data, 'run_folder') ? data.run_folder : null;
  return { ...branches, deployCommands, source: file, root: project.mainCheckout, project: projectName, runFolder };
}

// A job id as the runtime writes it (docs/contracts/runtime.md, "Job record").
const JOB_ID_RE = /^[a-z0-9][a-z0-9-]{0,199}$/;

/**
 * The runtime's record of the job this session runs, named by $STAX_JOB
 * (docs/contracts/runtime.md: the launcher sets it). Looked up in the runtime folders the
 * runtime may have used: $STAX_RUNTIME_DIR, else `<run_folder>/runtime`, else
 * `<config dir>/stax/runs/<project>/runtime` for the session's config dir and for
 * `~/.claude` (a job launched on a pool account has that account's config dir, while the
 * runtime ran with the owner's).
 * Returns { state: 'none' } when there is no job or no record (callers fall back to the
 * t/ pattern), { state: 'ok', job } for a valid record, and { state: 'error', reason }
 * for anything wrong: an id outside the grammar, a read error, a record that is not JSON
 * or names another job. Never throws, so callers can fail closed without blocking
 * unrelated commands.
 */
export function loadJobRecord(settings, deps) {
  try {
    const env = deps.env || {};
    const id = env.STAX_JOB;
    if (id === undefined || id === '') return { state: 'none' };
    if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return { state: 'error', reason: `STAX_JOB "${String(id)}" is not a job id` };
    if (!settings || typeof settings.project !== 'string') return { state: 'none' };
    const dirs = [];
    if (typeof env.STAX_RUNTIME_DIR === 'string' && env.STAX_RUNTIME_DIR !== '') {
      if (!path.isAbsolute(env.STAX_RUNTIME_DIR)) return { state: 'error', reason: 'STAX_RUNTIME_DIR is not an absolute path' };
      dirs.push(env.STAX_RUNTIME_DIR);
    }
    const home = typeof deps.homedir === 'string' ? deps.homedir : '';
    if (settings.runFolder !== null && settings.runFolder !== undefined) {
      if (typeof settings.runFolder !== 'string' || settings.runFolder === '') return { state: 'error', reason: '"run_folder" is not a path' };
      const rf = settings.runFolder.replace(/^~(?=\/|$)/, home);
      if (!path.isAbsolute(rf)) return { state: 'error', reason: '"run_folder" is not an absolute path' };
      dirs.push(path.join(rf, 'runtime'));
    } else {
      const roots = [];
      if (typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR !== '') roots.push(env.CLAUDE_CONFIG_DIR);
      if (home) roots.push(path.join(home, '.claude'));
      for (const r of roots) dirs.push(path.join(r, 'stax', 'runs', settings.project, 'runtime'));
    }
    for (const dir of [...new Set(dirs)]) {
      const file = path.join(dir, 'jobs', `${id}.json`);
      const text = deps.readFile(file);
      if (text === null) continue;
      let job;
      try {
        job = JSON.parse(text);
      } catch {
        return { state: 'error', reason: `${file} is not valid JSON` };
      }
      if (!isMapping(job) || job.id !== id) return { state: 'error', reason: `${file} is not the record of job "${id}"` };
      if (job.branch !== null && job.branch !== undefined && (typeof job.branch !== 'string' || !BRANCH_RE.test(job.branch))) {
        return { state: 'error', reason: `${file} has a "branch" that is not a branch name` };
      }
      return { state: 'ok', job, file };
    }
    return { state: 'none' };
  } catch (err) {
    return { state: 'error', reason: `could not read the job record: ${err && err.message ? err.message : String(err)}` };
  }
}

/**
 * Load the allowed orgs and repos from <config dir>/stax/domain.yml.
 * Returns { orgs: Set<lowercase owner>, repos: Set<lowercase owner/repo>, source }.
 */
export function loadDomainAllowed(deps) {
  const file = path.join(configDir(deps), 'stax', 'domain.yml');
  const text = deps.readFile(file);
  if (text === null) {
    throw new ConfigError(`no domain settings at ${file}: the allowed orgs and repos are unknown; set up the domain first`);
  }
  const data = parseFile(file, text);
  if (!isMapping(data)) throw new ConfigError(`${file}: domain settings must be a mapping; fix the file`);
  if (data.version !== 1) throw new ConfigError(`${file}: "version" must be 1; fix the file`);
  if (!Object.hasOwn(data, 'allowed') || !isMapping(data.allowed)) {
    throw new ConfigError(`${file}: "allowed" must be a mapping with an "orgs" list; fix the file`);
  }
  const allowed = data.allowed;
  if (!Object.hasOwn(allowed, 'orgs') || !Array.isArray(allowed.orgs)) {
    throw new ConfigError(`${file}: "allowed.orgs" must be a list (it may be []); fix the file`);
  }
  const orgs = new Set();
  allowed.orgs.forEach((v, n) => {
    if (typeof v !== 'string' || !OWNER_RE.test(v)) {
      throw new ConfigError(`${file}: "allowed.orgs" item ${n + 1} must be an org name; fix the file`);
    }
    orgs.add(v.toLowerCase());
  });
  const repos = new Set();
  if (Object.hasOwn(allowed, 'repos') && allowed.repos !== null) {
    if (!Array.isArray(allowed.repos)) throw new ConfigError(`${file}: "allowed.repos" must be a list; fix the file`);
    allowed.repos.forEach((v, n) => {
      if (typeof v !== 'string' || !SLUG_RE.test(v)) {
        throw new ConfigError(`${file}: "allowed.repos" item ${n + 1} must be "owner/repo"; fix the file`);
      }
      repos.add(v.toLowerCase());
    });
  }
  return { orgs, repos, source: file };
}
