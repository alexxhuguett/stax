// always-stop lets a worker open and mark ready its own ticket PR into the integration
// branch (decision 2026-11-24, "Field run 1 debrief": headless workers can't answer an
// ask, so their PRs stalled), and keeps asking for everything else: merges, PRs into the
// production branch or from another branch, and any job record it can't trust.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../hooks/safety-commands/always-stop.mjs';
import { makeDeps, bash, MAIN, ON_MAIN, WORKTREE, OTHER_WORKTREE, CONFIG_DIR, HOME, OWN, PROJECT_YML } from './helpers.mjs';

const BATCH_WT = '/work/app/.claude/worktrees/b11';
const BATCH = 'b/ACME-11-orders';
const RT = `${CONFIG_DIR}/stax/runs/example-app/runtime`;
const jobFile = (id, dir = RT) => `${dir}/jobs/${id}.json`;
const record = (fields) => JSON.stringify({ id: 'build-acme-12', kind: 'build', tickets: ['ACME-12'], pr: null, branch: OWN, state: 'running', ...fields });
const batchRepo = { [BATCH_WT]: { common: `${MAIN}/.git`, branch: BATCH, config: {}, remotes: { origin: { fetch: 'git@github.com:example-org/app.git', push: 'git@github.com:example-org/app.git' } } } };

function decide(command, opts = {}) {
  return handle(bash(command, opts.cwd || WORKTREE), makeDeps({ repos: batchRepo, ...(opts.deps || {}) }));
}

function expectAllow(command, opts) {
  const r = decide(command, opts);
  assert.equal(r.decision, 'allow', `expected allow for: ${command}\ngot ${r.decision}: ${r.reason}`);
}

function expectAsk(command, opts, re) {
  const r = decide(command, opts);
  assert.equal(r.decision, 'ask', `expected ask for: ${command}\ngot ${r.decision}: ${r.reason}`);
  if (re) assert.match(r.reason, re);
}

const withJob = (id, text, extra = {}) => ({ env: { STAX_JOB: id, ...(extra.env || {}) }, files: { [jobFile(id, extra.dir)]: text, ...(extra.files || {}) } });

describe('always-stop: a worker opens and readies its own ticket PR', () => {
  const cases = [
    ['create into dev', `gh pr create --base dev --title "ACME-12: Search box" --body "Adds the search box."`],
    ['create a draft, every name given', `gh pr create --draft --base dev --head ${OWN} --title "ACME-12: Search" --body "x"`],
    ['short options', 'gh pr create -d -B dev -t "ACME-12: Search" -b "x"'],
    ['base as a full ref', 'gh pr create --base refs/heads/dev --fill'],
    ['the adapter form, with --repo and a body file', `gh pr create --repo example-org/app --head ${OWN} --base dev --title "ACME-12: Search" --body-file pr.md`],
    ['--base=dev and --fill-first', 'gh pr create --base=dev --fill-first --label frontend'],
    ['create with --head from another folder', `cd ${OTHER_WORKTREE} && gh pr create --base dev --head ${OWN} --fill`],
    ['ready, no argument', 'gh pr ready'],
    ['ready, own branch by name', `gh pr ready ${OWN}`],
    ['ready with --repo', 'gh pr ready -R example-org/app'],
    ['a job with no record falls back to the t/ pattern', 'gh pr create --base dev --fill', { deps: { env: { STAX_JOB: 'build-acme-12' } } }],
    ['a job record naming this branch', 'gh pr create --base dev --fill', { deps: withJob('build-acme-12', record({})) }],
    ['a job record with no branch falls back to the t/ pattern', 'gh pr ready', { deps: withJob('build-acme-12', record({ branch: null })) }],
    ['ready by the PR number the job record names', 'gh pr ready 34', { deps: withJob('build-acme-12', record({ pr: 34 })) }],
    ['batch branch named by the job record: draft', 'gh pr create --draft --base dev --title "ACME-11, ACME-12: Orders" --body "Tickets: ACME-11 ACME-12"',
      { cwd: BATCH_WT, deps: withJob('batch-acme-11', record({ id: 'batch-acme-11', kind: 'batch', branch: BATCH })) }],
    ['batch branch named by the job record: ready', 'gh pr ready', { cwd: BATCH_WT, deps: withJob('batch-acme-11', record({ id: 'batch-acme-11', branch: BATCH })) }],
    ['batch branch: push it', `git push -u origin ${BATCH}`, { cwd: BATCH_WT, deps: withJob('batch-acme-11', record({ id: 'batch-acme-11', branch: BATCH })) }],
    ['job record in $STAX_RUNTIME_DIR', 'gh pr ready', { cwd: BATCH_WT, deps: withJob('batch-acme-11', record({ id: 'batch-acme-11', branch: BATCH }), { dir: '/srv/rt', env: { STAX_RUNTIME_DIR: '/srv/rt' } }) }],
    ['job record under run_folder', 'gh pr ready', {
      cwd: BATCH_WT,
      deps: withJob('batch-acme-11', record({ id: 'batch-acme-11', branch: BATCH }), {
        dir: `${HOME}/runs/app/runtime`, files: { [`${MAIN}/.stax/config.yml`]: `${PROJECT_YML}run_folder: "~/runs/app"\n` },
      }),
    }],
    ['job record under ~/.claude while the job runs on a pool account', 'gh pr ready', {
      cwd: BATCH_WT, deps: withJob('batch-acme-11', record({ id: 'batch-acme-11', branch: BATCH }), { dir: `${HOME}/.claude/stax/runs/example-app/runtime` }),
    }],
  ];
  for (const [name, command, opts] of cases) test(name, () => expectAllow(command, opts));
});

describe('always-stop: everything else about PRs still asks', () => {
  const cases = [
    ['merge, even on the own branch', 'gh pr merge 12 --merge --delete-branch', /gh pr merge/],
    ['merge in a job', 'gh pr merge --merge', /gh pr merge/, { deps: withJob('build-acme-12', record({ pr: 12 })) }],
    ['no --base', 'gh pr create --fill', /names no "--base"/],
    ['base is production', 'gh pr create --base main --fill', /production branch "main"/],
    ['base is another branch', 'gh pr create --base release/2 --fill', /not the integration branch/],
    ['head is another branch', 'gh pr create --base dev --head t/T99-other --fill', /head "t\/T99-other"/],
    ['head names a fork', `gh pr create --base dev --head someone:${OWN} --fill`, /is not your own/],
    ['reviewers notify people', 'gh pr create --base dev --fill --reviewer someone', /--reviewer/],
    ['assignees notify people', 'gh pr create --base dev --fill -a someone', /-a/],
    ['--web', 'gh pr create --base dev --web', /--web/],
    ['a positional argument', 'gh pr create dev --fill', /does not take/],
    ['an option before the subcommand', 'gh pr --verbose create --base dev --fill', /before the subcommand/],
    ['from the integration branch', 'gh pr create --base dev --fill', /not on its own ticket branch/, { cwd: MAIN }],
    ['from the production branch', 'gh pr create --base dev --fill', /not on its own ticket branch/, { cwd: ON_MAIN }],
    ['from another agent folder', `cd ${OTHER_WORKTREE} && gh pr create --base dev --fill`, /folder whose branch/],
    ['create from a non-t/ branch with no job', 'gh pr create --base dev --fill', /not on its own ticket branch/, { cwd: BATCH_WT }],
    ['ready from a non-t/ branch with no job', 'gh pr ready', /not on its own ticket branch/, { cwd: BATCH_WT }],
    ['ready by number with no job', 'gh pr ready 12', /not the PR your job record names/],
    ['ready by another number than the job record', 'gh pr ready 12', /job record/, { deps: withJob('build-acme-12', record({ pr: 34 })) }],
    ['ready by number when the record names no PR', 'gh pr ready 34', /job record/, { deps: withJob('build-acme-12', record({})) }],
    ['ready another branch', 'gh pr ready t/T99-other', /not your own/],
    ['ready --undo', 'gh pr ready --undo', /--undo/],
    ['ready two PRs', 'gh pr ready 1 2', /more than one/],
    ['ready from another agent folder', `cd ${OTHER_WORKTREE} && gh pr ready`, /folder whose branch/],
    ['ready a URL', 'gh pr ready https://github.com/example-org/app/pull/3', /not your own/],
    ['job record names another branch', 'gh pr create --base dev --fill', /not on its own ticket branch/, { deps: withJob('build-acme-12', record({ branch: 't/ACME-99-x' })) }],
    ['job record names another branch: pushes ask too', `git push origin ${OWN}`, /not your own/, { deps: withJob('build-acme-12', record({ branch: 't/ACME-99-x' })) }],
    ['job record names the integration branch', 'gh pr create --base dev --fill', /not on its own ticket branch/, { cwd: MAIN, deps: withJob('build-acme-12', record({ branch: 'dev' })) }],
  ];
  for (const [name, command, re, opts] of cases) test(name, () => expectAsk(command, opts, re));
});

describe('always-stop: a job record it cannot trust fails closed (asks)', () => {
  const cases = [
    ['record is not JSON', withJob('build-acme-12', '{ not json')],
    ['record names another job', withJob('build-acme-12', record({ id: 'build-acme-99' }))],
    ['record is a list', withJob('build-acme-12', '[]')],
    ['record has a branch that is not a name', withJob('build-acme-12', record({ branch: 'a b' }))],
    ['STAX_JOB outside the id grammar', { env: { STAX_JOB: '../../etc/passwd' } }],
    ['STAX_RUNTIME_DIR is relative', { env: { STAX_JOB: 'build-acme-12', STAX_RUNTIME_DIR: 'rt' } }],
    ['run_folder is not a path', { env: { STAX_JOB: 'build-acme-12' }, files: { [`${MAIN}/.stax/config.yml`]: `${PROJECT_YML}run_folder: 5\n` } }],
  ];
  for (const [name, deps] of cases) {
    test(name, () => {
      expectAsk('gh pr create --base dev --fill', { deps }, /not on its own ticket branch/);
      expectAsk('gh pr ready', { deps }, /not on its own ticket branch/);
    });
  }

  test('reading the job record throws: asks, never allows', () => {
    const deps = makeDeps({ repos: batchRepo, env: { STAX_JOB: 'build-acme-12' } });
    const readFile = deps.readFile;
    deps.readFile = (p) => {
      if (p.includes('/jobs/')) throw new Error('EACCES: permission denied');
      return readFile(p);
    };
    const r = handle(bash('gh pr ready'), deps);
    assert.equal(r.decision, 'ask', r.reason);
    assert.match(r.reason, /not on its own ticket branch/);
  });
});

describe('always-stop: crash paths for PR commands block', () => {
  test('git throws while reading the branch: blocks', () => {
    const deps = makeDeps();
    deps.git = () => { throw new Error('could not run git: spawn failed'); };
    const r = handle(bash('gh pr create --base dev --fill'), deps);
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /fail closed/);
  });

  test('settings can not be read: blocks', () => {
    const deps = makeDeps();
    deps.readFile = () => { throw new Error('EIO: i/o error'); };
    const r = handle(bash('gh pr ready'), deps);
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /fail closed/);
  });

  test('a PR command with a variable is outside the accepted shapes: blocks', () => {
    const r = decide('gh pr create --base $BASE --fill');
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /not one of the accepted shapes/);
  });

  test('a job lookup reads only the job file: no extra git calls', () => {
    const deps = makeDeps({ repos: batchRepo, ...withJob('build-acme-12', record({ pr: 34 })) });
    const r = handle(bash('gh pr ready 34 && gh pr create --base dev --fill'), deps);
    assert.equal(r.decision, 'allow', r.reason);
    assert.ok(deps.calls.length <= 4, `git ran ${deps.calls.length} times`);
  });
});
