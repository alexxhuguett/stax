// Where a session is (docs/contracts/config.md): its git checkout, the project settings
// file and the few keys the session hooks read, and the run folder (run-folder.md).
// Everything outside the process comes through `deps`, so tests can feed fake answers.
//
// deps: env, homedir(), readFile(path), exists(path), git(args, cwd) -> stdout

import path from 'node:path';
import { parseYaml } from '../../scripts/lib/yaml.mjs';

export const ID_RE = /^[A-Za-z0-9_-]+$/;
export const HOLDER_RE = /^[A-Za-z0-9._/-]+$/;

/**
 * The checkout at `cwd`: its top folder, the main checkout (the folder holding the shared
 * .git, so a ticket worktree resolves to the same project) and the branch (null when
 * detached). Returns null when `cwd` is not inside a git work tree.
 */
export function gitContext(cwd, deps) {
  let out;
  try {
    out = deps.git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--abbrev-ref', 'HEAD'], cwd);
  } catch {
    return null;
  }
  const lines = String(out).split('\n').map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length !== 3) return null;
  const [top, commonDir, abbrev] = lines;
  const main = path.dirname(commonDir);
  return { top, main, mainName: path.basename(main), branch: abbrev === 'HEAD' ? null : abbrev };
}

export function configDir(deps) {
  return deps.env.CLAUDE_CONFIG_DIR ? deps.env.CLAUDE_CONFIG_DIR : path.join(deps.homedir(), '.claude');
}

function readYaml(file, deps) {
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

function mapping(obj, key, where) {
  if (!Object.hasOwn(obj, key) || obj[key] === null) return {};
  const v = obj[key];
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${where}: "${key}" must be a mapping`);
  return v;
}

function optString(obj, key, where) {
  if (!Object.hasOwn(obj, key) || obj[key] === null) return null;
  if (typeof obj[key] !== 'string' || obj[key] === '') throw new Error(`${where}: "${key}" must be a non-empty string`);
  return obj[key];
}

/**
 * The project settings, after the lookup order in config.md: `<repo>/.stax/config.yml`,
 * else `<config dir>/stax/projects/<main checkout>.yml`, with `defaults.docs` from domain.yml (`defaults.tracker` only seeds new projects). Returns null when neither project file
 * exists. A file that exists but can't be read or parsed throws.
 */
export function loadProject(git, deps) {
  const cdir = configDir(deps);
  const repoFile = path.join(git.top, '.stax', 'config.yml');
  const userFile = path.join(cdir, 'stax', 'projects', `${git.mainName}.yml`);
  let file = repoFile;
  let data = readYaml(repoFile, deps);
  if (data === undefined) {
    file = userFile;
    data = readYaml(userFile, deps);
  }
  if (data === undefined) return null;

  const domainFile = path.join(cdir, 'stax', 'domain.yml');
  const domain = readYaml(domainFile, deps) ?? {};
  const domainDefaults = mapping(domain, 'defaults', domainFile);
  const domainDocs = mapping(domainDefaults, 'docs', `${domainFile} defaults`);

  const tracker = mapping(data, 'tracker', file);
  const docs = mapping(data, 'docs', file);
  const docsPick = (key) => optString(docs, key, `${file} docs`) ?? optString(domainDocs, key, `${domainFile} defaults.docs`);
  const docsPath = docsPick('path') ?? 'docs';

  return {
    file,
    project: optString(data, 'project', file) ?? git.mainName,
    adapter: optString(tracker, 'adapter', `${file} tracker`) ?? 'plain-files',
    ticketsFolder: optString(tracker, 'tickets_folder', `${file} tracker`) ?? 'work/tickets',
    docs: {
      location: docsPick('location') ?? 'repo',
      path: docsPath,
      startHere: docsPick('start_here') ?? `${docsPath}/start-here.md`,
    },
    runFolderOverride: optString(data, 'run_folder', file),
  };
}

/** The run folder: `run_folder` if set, else <config dir>/stax/runs/<project>. */
export function runFolder(project, deps) {
  let rf = project.runFolderOverride;
  if (rf !== null) {
    if (rf === '~' || rf.startsWith('~/')) rf = path.join(deps.homedir(), rf.slice(1));
    if (!path.isAbsolute(rf)) throw new Error(`run_folder in ${project.file} must be an absolute path`);
    return path.resolve(rf);
  }
  if (/[/\\]/.test(project.project) || project.project === '.' || project.project === '..') {
    throw new Error(`project name "${project.project}" can't be used as a folder name`);
  }
  return path.join(configDir(deps), 'stax', 'runs', project.project);
}
