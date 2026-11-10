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
  const calls = [];
  function git(dir, args) {
    calls.push([dir, ...args]);
    const repo = repos[dir];
    const a = args.join(' ');
    if (a === 'rev-parse --path-format=absolute --git-common-dir') {
      return repo ? { code: 0, stdout: `${repo.common}\n` } : { code: 128, stdout: '' };
    }
    if (!repo) {
      if (args[0] === 'ls-remote' && args[1] === '--get-url') return { code: 0, stdout: `${args[2]}\n` };
      return { code: 128, stdout: '' };
    }
    if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: `${dir}\n` };
    if (a === 'symbolic-ref --quiet --short HEAD') return repo.branch ? { code: 0, stdout: `${repo.branch}\n` } : { code: 1, stdout: '' };
    if (args[0] === 'config' && args[1] === '--get') {
      const v = repo.config[args[2]];
      return v === undefined ? { code: 1, stdout: '' } : { code: 0, stdout: `${v}\n` };
    }
    if (args[0] === 'config' && args[1] === '--get-regexp') {
      const lines = Object.entries(repo.config).filter(([k]) => /^remote\..*\.gh-resolved$/.test(k)).map(([k, v]) => `${k} ${v}`);
      return lines.length ? { code: 0, stdout: `${lines.join('\n')}\n` } : { code: 1, stdout: '' };
    }
    if (a === 'remote') return { code: 0, stdout: Object.keys(repo.remotes).map((n) => `${n}\n`).join('') };
    if (args[0] === 'remote' && args[1] === 'get-url') {
      const name = args[args.length - 1];
      const r = repo.remotes[name];
      if (!r) return { code: 2, stdout: '' };
      return { code: 0, stdout: `${args.includes('--push') ? r.push : r.fetch}\n` };
    }
    if (args[0] === 'ls-remote' && args[1] === '--get-url') {
      const r = repo.remotes[args[2]];
      return { code: 0, stdout: `${r ? r.fetch : args[2]}\n` };
    }
    throw new Error(`fake git: unexpected call in ${dir}: git ${a}`);
  }
  return {
    readFile: (p) => (Object.hasOwn(files, p) && files[p] !== null ? files[p] : null),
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
