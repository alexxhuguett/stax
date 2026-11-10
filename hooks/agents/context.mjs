// Where an agent is working: its git checkout and the few project settings the agent
// hooks need (docs/contracts/config.md, run-folder.md, handoff.md). Everything outside
// the process comes through `deps`, so tests can feed fake answers and crashes.
//
// deps: env, homedir(), readFile(path), git(args, cwd) -> stdout, realpath(path)

import path from 'node:path';
import { parseYaml } from '../../scripts/lib/yaml.mjs';

export const ID_RE = /^[A-Za-z0-9_-]+$/;
export const SHA_RE = /^[0-9a-f]{40}$/;

/** The checkout the hook runs in. Throws when cwd is not inside a git work tree. */
export function gitContext(cwd, deps) {
  let out;
  try {
    out = deps.git(
      ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', 'HEAD', '--abbrev-ref', 'HEAD'],
      cwd,
    );
  } catch (err) {
    throw new Error(`cannot read the git checkout at ${cwd} (${err && err.message ? err.message.trim() : err})`);
  }
  const lines = String(out).split('\n').map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length !== 4 || !SHA_RE.test(lines[2])) {
    throw new Error(`unexpected answer from git rev-parse in ${cwd}`);
  }
  const [top, commonDir, head, abbrev] = lines;
  return {
    top,
    // The main checkout is the folder holding the shared .git (config.md, "Where a session is").
    mainName: path.basename(path.dirname(commonDir)),
    head,
    branch: abbrev === 'HEAD' ? null : abbrev,
  };
}

export function configDir(deps) {
  return deps.env.CLAUDE_CONFIG_DIR ? deps.env.CLAUDE_CONFIG_DIR : path.join(deps.homedir(), '.claude');
}

function readYamlIfExists(file, deps) {
  let text;
  try {
    text = deps.readFile(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return undefined;
    throw new Error(`cannot read ${file}: ${err && err.message ? err.message : err}`);
  }
  let data;
  try {
    data = parseYaml(text);
  } catch (err) {
    throw new Error(`${file} is outside the stax YAML subset: ${err.message}`);
  }
  if (data === null) return {};
  if (typeof data !== 'object' || Array.isArray(data)) throw new Error(`${file} must be a mapping`);
  return data;
}

function mapping(value, what) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what} must be a mapping`);
  return value;
}

function optString(obj, key, what) {
  if (!Object.hasOwn(obj, key) || obj[key] === null) return null;
  if (typeof obj[key] !== 'string' || obj[key] === '') throw new Error(`${what}.${key} must be a non-empty string`);
  return obj[key];
}

/**
 * The settings the agent hooks read, after the lookup order in config.md: built-in
 * defaults, then `defaults.docs` in domain.yml, then the project file
 * (`<repo>/.stax/config.yml`, else `<config dir>/stax/projects/<main checkout>.yml`).
 * A file that exists but can't be read or parsed throws, so the hook fails closed.
 */
export function loadSettings(git, deps) {
  const cdir = configDir(deps);
  const domainFile = path.join(cdir, 'stax', 'domain.yml');
  const domain = readYamlIfExists(domainFile, deps) ?? {};
  const domainDocs = mapping(mapping(domain.defaults, `defaults in ${domainFile}`).docs, `defaults.docs in ${domainFile}`);

  const repoFile = path.join(git.top, '.stax', 'config.yml');
  let projectFile = repoFile;
  let project = readYamlIfExists(repoFile, deps);
  if (project === undefined) {
    projectFile = path.join(cdir, 'stax', 'projects', `${git.mainName}.yml`);
    project = readYamlIfExists(projectFile, deps) ?? {};
  }
  const projectDocs = mapping(project.docs, `docs in ${projectFile}`);

  const pick = (key) => {
    const p = optString(projectDocs, key, `docs in ${projectFile}`);
    return p !== null ? p : optString(domainDocs, key, `defaults.docs in ${domainFile}`);
  };
  const location = pick('location') ?? 'repo';
  const docsPath = pick('path') ?? 'docs';
  const handoffs = pick('handoffs') ?? (location === 'repo' ? 'work/handoffs' : `${docsPath}/handoffs`);

  return {
    configDir: cdir,
    project: optString(project, 'project', projectFile) ?? git.mainName,
    runFolderOverride: optString(project, 'run_folder', projectFile),
    docs: { location, path: docsPath, handoffs },
    projectFile,
  };
}

/** The run folder (run-folder.md): `run_folder` if set, else <config dir>/stax/runs/<project>. */
export function runFolder(settings, deps) {
  let rf = settings.runFolderOverride;
  if (rf !== null) {
    if (rf === '~' || rf.startsWith('~/')) rf = path.join(deps.homedir(), rf.slice(1));
    if (!path.isAbsolute(rf)) throw new Error(`run_folder in ${settings.projectFile} must be an absolute path`);
    return path.resolve(rf);
  }
  if (/[/\\]/.test(settings.project) || settings.project === '.' || settings.project === '..') {
    throw new Error(`project name "${settings.project}" can't be used as a folder name`);
  }
  return path.join(settings.configDir, 'stax', 'runs', settings.project);
}

/**
 * The real path of `p` as far as it exists: the deepest existing ancestor goes through
 * realpath (so symlinks and aliases such as /tmp -> /private/tmp resolve), the rest is
 * appended as written.
 */
export function realish(p, deps) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(deps.realpath(cur), ...rest);
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) throw err;
      const parent = path.dirname(cur);
      if (parent === cur) throw err;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}
