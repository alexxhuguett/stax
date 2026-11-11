// Fake payloads and fake dependencies for the safety-command hook tests. Nothing here
// touches the real file system or a real git repository.

export const MAIN = '/work/app';
export const WORKTREE = '/work/app/.claude/worktrees/t14';
export const OTHER_WORKTREE = '/work/app/.claude/worktrees/t99';
export const ON_MAIN = '/work/app-main';
export const OTHER_REPO = '/work/other';
export const NOT_A_REPO = '/tmp/scratch';
export const CONFIG_DIR = '/home/user/.claude-example';
export const HOME = '/home/user';
export const OWN = 't/T14-safety-commands';

export const PROJECT_YML = [
  'version: 1',
  'project: example-app',
  'branches:',
  '  integration: dev',
  '  production: main',
  'deploy:',
  '  commands:',
  '    - npm run deploy',
  '    - npm run migrate:prod',
  '    - "./scripts/release.sh"',
  '',
].join('\n');

export const DOMAIN_YML = [
  'version: 1',
  'domain: example-work',
  'identity:',
  '  name: Jane Example',
  '  email: jane@example.com',
  '  github: jane-example',
  'allowed:',
  '  orgs:',
  '    - example-org',
  '  repos:',
  '    - partner-org/shared-config',
  'never_read:',
  '  - "**/.env"',
  '',
].join('\n');

/**
 * Build fake deps. Options override the default world:
 * - files: { path: text } (null value = missing)
 * - repos: { dir: { common, branch, config: {key: value}, remotes: {name: {fetch, push}} } }
 */
export function makeDeps(opts = {}) {
  const files = {
    [`${MAIN}/.stax/config.yml`]: PROJECT_YML,
    [`${CONFIG_DIR}/stax/domain.yml`]: DOMAIN_YML,
    ...(opts.files || {}),
  };
  const originRemotes = {
    origin: { fetch: 'git@github.com:example-org/app.git', push: 'git@github.com:example-org/app.git' },
  };
  const repos = {
    [WORKTREE]: { common: `${MAIN}/.git`, branch: OWN, config: {}, remotes: originRemotes },
    [MAIN]: { common: `${MAIN}/.git`, branch: 'dev', config: {}, remotes: originRemotes },
    [ON_MAIN]: { common: `${MAIN}/.git`, branch: 'main', config: {}, remotes: originRemotes },
    [OTHER_WORKTREE]: { common: `${MAIN}/.git`, branch: 't/T99-other', config: {}, remotes: originRemotes },
    [OTHER_REPO]: {
      common: `${OTHER_REPO}/.git`,
      branch: 'main',
      config: {},
      remotes: { origin: { fetch: 'https://github.com/outside-org/tool.git', push: 'https://github.com/outside-org/tool.git' } },
    },
    ...(opts.repos || {}),
  };
  // The git files on disk, as git writes them: HEAD, worktree pointers and the shared
  // config with every remote and setting of the repos that share it.
  const gitFiles = {};
  const commonConfig = {};
  // Repos given in opts come last, so their remotes win in a shared config.
  const order = [...Object.keys(repos).filter((d) => !(opts.repos && Object.hasOwn(opts.repos, d))), ...Object.keys(opts.repos || {})];
  for (const dir of order) {
    const repo = repos[dir];
    const head = repo.branch ? `ref: refs/heads/${repo.branch}\n` : '8be41d0c0ffee0000000000000000000000000ab\n';
    if (repo.common === `${dir}/.git`) {
      gitFiles[`${dir}/.git/HEAD`] = head;
    } else {
      const wt = `${repo.common}/worktrees/${dir.split('/').pop()}`;
      gitFiles[`${dir}/.git`] = `gitdir: ${wt}\n`;
      gitFiles[`${wt}/HEAD`] = head;
      gitFiles[`${wt}/commondir`] = '../..\n';
      if (!gitFiles[`${repo.common}/HEAD`]) gitFiles[`${repo.common}/HEAD`] = 'ref: refs/heads/dev\n';
    }
    const cfg = (commonConfig[repo.common] ||= new Map());
    for (const [name, r] of Object.entries(repo.remotes)) {
      cfg.set(`remote "${name}"`, { ...(cfg.get(`remote "${name}"`) || {}), url: r.fetch, ...(r.push !== r.fetch ? { pushurl: r.push } : {}) });
    }
    for (const [key, value] of Object.entries(repo.config)) {
      const parts = key.split('.');
      const section = parts.length > 2 ? `${parts[0]} "${parts.slice(1, -1).join('.')}"` : parts[0];
      cfg.set(section, { ...(cfg.get(section) || {}), [parts[parts.length - 1]]: value });
    }
  }
  for (const [common, cfg] of Object.entries(commonConfig)) {
    let text = '[core]\n\trepositoryformatversion = 0\n';
    for (const [section, kv] of cfg) {
      text += `[${section}]\n`;
      for (const [k, v] of Object.entries(kv)) text += `\t${k} = ${v}\n`;
    }
    gitFiles[`${common}/config`] = text;
  }
  const allFiles = { ...gitFiles, ...files };

  const calls = [];
  function git(dir, args) {
    calls.push([dir, ...args]);
    const repo = repos[dir];
    const a = args.join(' ');
    // Remotes are resolved from the files above; running git for them is a bug.
    if (args[0] === 'remote' || args[0] === 'ls-remote' || (args[0] === 'config' && args[1] === '--get-regexp')) {
      throw new Error(`fake git: remotes must be read from the config files, not with "git ${a}"`);
    }
    if (a === 'rev-parse --path-format=absolute --git-common-dir') {
      return repo ? { code: 0, stdout: `${repo.common}\n` } : { code: 128, stdout: '' };
    }
    if (a === 'rev-parse --path-format=absolute --git-dir --git-common-dir') {
      // Like git, look in the folder and then its parents.
      const top = Object.keys(repos).filter((d) => dir === d || dir.startsWith(`${d}/`)).sort((x, y) => y.length - x.length)[0];
      if (!top) return { code: 128, stdout: '' };
      const r = repos[top];
      const gitDir = r.common === `${top}/.git` ? r.common : `${r.common}/worktrees/${top.split('/').pop()}`;
      return { code: 0, stdout: `${gitDir}\n${r.common}\n` };
    }
    if (!repo) return { code: 128, stdout: '' };

    if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: `${dir}\n` };
    if (a === 'symbolic-ref --quiet --short HEAD') return repo.branch ? { code: 0, stdout: `${repo.branch}\n` } : { code: 1, stdout: '' };
    if (args[0] === 'config' && args[1] === '--get') {
      const v = repo.config[args[2]];
      return v === undefined ? { code: 1, stdout: '' } : { code: 0, stdout: `${v}\n` };
    }
    throw new Error(`fake git: unexpected call in ${dir}: git ${a}`);
  }
  return {
    readFile: (p) => (Object.hasOwn(allFiles, p) && allFiles[p] !== null ? allFiles[p] : null),
    git,
    env: { CLAUDE_CONFIG_DIR: CONFIG_DIR, ...(opts.env || {}) },
    homedir: HOME,
    calls,
  };
}

export function bash(command, cwd = WORKTREE) {
  return { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd, session_id: 'test', tool_use_id: 'toolu_test' };
}

export function mcp(toolName, toolInput, cwd = WORKTREE) {
  return { hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput, cwd, session_id: 'test', tool_use_id: 'toolu_test' };
}
