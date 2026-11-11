// T44: the round-4 gaps of T14, closed by shapes (owner, 2026-11-11), not by tracking
// earlier commands. Every round-4 fail-open input from the T14 verdict is a block test.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { handle as alwaysStop } from '../../hooks/safety-commands/always-stop.mjs';
import { handle as repoLimits } from '../../hooks/safety-commands/repo-limits.mjs';
import { makeDeps, bash, MAIN, WORKTREE, OWN } from './helpers.mjs';

const SHAPE = /not one of the accepted shapes/;
const REWRITE = /run git\/gh directly with a literal repository on the allowed list/;

// The worktree on the own branch; `up` is outside the list; `feature` tracks `up`.
const MIXED = {
  [WORKTREE]: {
    common: `${MAIN}/.git`,
    branch: OWN,
    config: { 'branch.feature.remote': 'up' },
    remotes: {
      origin: { fetch: 'git@github.com:example-org/app.git', push: 'git@github.com:example-org/app.git' },
      up: { fetch: 'https://github.com/outside-org/tool.git', push: 'https://github.com/outside-org/tool.git' },
    },
  },
};

function both(command, repos = MIXED) {
  return {
    as: alwaysStop(bash(command), makeDeps({ repos })),
    rl: repoLimits(bash(command), makeDeps({ repos })),
  };
}

function expectBothBlock(command) {
  const { as, rl } = both(command);
  assert.equal(as.decision, 'block', `always-stop: ${command}\n${as.reason}`);
  assert.equal(rl.decision, 'block', `repo-limits: ${command}\n${rl.reason}`);
  assert.match(as.reason, SHAPE);
  assert.match(rl.reason, SHAPE);
  assert.match(rl.reason, REWRITE);
}

describe('T44 gap 1: every git push names a remote and a branch', () => {
  const rejected = [
    'git push',
    'git push origin',
    'git push origin HEAD',
    'git push origin @',
    'git checkout main && git push origin HEAD',
    'git push -u origin HEAD',
    'git push --force-with-lease',
    'git push origin HEAD:main',
    'git push origin HEAD:dev',
    'git push origin @:dev',
    'git push origin HEAD~1:dev',
    'git push origin +HEAD',
    'git push origin dev:HEAD',
    'git push --tags',
    'git push --all origin',
    `git push --repo=origin ${OWN}`,
    'git push -u',
  ];
  for (const c of rejected) {
    test(`rejected: ${c}`, () => {
      expectBothBlock(c);
      assert.match(alwaysStop(bash(c), makeDeps({ repos: MIXED })).reason, /git push <remote> <branch>/);
    });
  }
  const accepted = [
    [`git push origin ${OWN}`, 'allow'],
    [`git push -u origin ${OWN}`, 'allow'],
    [`git push --force-with-lease origin ${OWN}`, 'allow'],
    [`git push origin ${OWN}:${OWN}`, 'allow'],
    [`git push origin refs/heads/${OWN}:refs/heads/${OWN}`, 'allow'],
    [`git push origin +${OWN}`, 'allow'],
    [`git push origin :${OWN}`, 'allow'],
    [`git push origin --delete ${OWN}`, 'allow'],
    ['git push origin dev', 'allow'],
    [`git push https://github.com/example-org/app.git ${OWN}`, 'allow'],
    ['git push origin main', 'ask'],
    [`git push origin ${OWN}:main`, 'ask'],
    ['git push -f origin dev', 'ask'],
    ['git push origin v1.0.0', 'ask'],
  ];
  for (const [c, expected] of accepted) {
    test(`accepted shape: ${c} → always-stop ${expected}`, () => {
      const { as, rl } = both(c);
      assert.equal(as.decision, expected, `always-stop: ${c}\n${as.reason}`);
      assert.equal(rl.decision, 'allow', `repo-limits: ${c}\n${rl.reason}`);
    });
  }
});

describe('T44: every round-4 fail-open input from the T14 verdict blocks', () => {
  const inputs = [
    // 1. A branch switch earlier in the chain.
    'git checkout main && git push origin HEAD',
    'git switch main && git push',
    `git checkout main && git merge ${OWN}`,
    'git checkout main && git pull origin dev',
    'git checkout dev && git push -f',
    'git checkout dev && git reset --hard HEAD~1',
    'git checkout dev && git commit --amend -m x',
    'git checkout t/T99-other && git push -f',
    'git checkout t/T99-other && git rebase dev',
    'git checkout feature && git push',
    'git checkout feature && git fetch',
    'git checkout -b t/T14-y up/t/T14-y && git push',
    'git switch -c t/T14-y up/t/T14-y && git pull',
    'git checkout -b t/T14-y up/t/T14-y && git push origin t/T14-y',
    'git switch -c t/T14-y up/t/T14-y && git fetch origin',
    'git branch t/T14-y up/t/T14-y && git push origin t/T14-y',
    'gh pr checkout 12 && git push origin t/T14-y',
    'git checkout feature && gh pr create --fill',
    // 2. Git config written by an output redirection.
    `echo '[remote "origin"]' >> .git/config && echo 'pushurl = github.com:outside-org/x' >> .git/config && git push`,
    `echo '[remote "origin"]' >> .git/config && echo 'pushurl = github.com:outside-org/x' >> .git/config && git push origin ${OWN}`,
    `echo 'pushurl = ../out' >> .git/config && git push origin ${OWN}`,
    `echo '[branch "${OWN}"]' >> .git/config && echo 'pushRemote = up' >> .git/config && git push origin ${OWN}`,
    `echo x >> ../home/.gitconfig && git push origin ${OWN}`,
    'echo x > .git/config && gh pr list',
    `git log > .git/config && git push origin ${OWN}`,
    `git log >> ${WORKTREE}/.git/config && git fetch origin`,
    'echo x >> ~/.config/git/config && git fetch origin',
  ];
  for (const c of inputs) test(c, () => expectBothBlock(c));

  test('a redirection into .git/ blocks even with no git command in it', () => {
    for (const c of ['echo x >> .git/config', 'printf x > .git/hooks/pre-push', 'cat a > ../app/.git/config']) {
      const { as, rl } = both(c);
      assert.equal(as.decision, 'block', `always-stop: ${c}\n${as.reason}`);
      assert.equal(rl.decision, 'block', `repo-limits: ${c}\n${rl.reason}`);
      assert.match(as.reason, /\.git/);
    }
  });
  test('redirections elsewhere are fine', () => {
    for (const c of [`git log --oneline > /tmp/log.txt 2>&1 && git push origin ${OWN}`, 'echo x > .gitignore', 'echo x >> notes/git.md']) {
      const { as, rl } = both(c);
      assert.equal(as.decision, 'allow', `always-stop: ${c}\n${as.reason}`);
      assert.equal(rl.decision, 'allow', `repo-limits: ${c}\n${rl.reason}`);
    }
  });

  // 3. gh extension reaches a repository that is not checked.
  for (const c of ['gh extension install outside-org/gh-x', 'gh extension install example-org/gh-x', 'gh extension list',
    'gh extension upgrade --all', 'gh ext install outside-org/gh-x', 'gh extensions install outside-org/gh-x']) {
    test(`repo limits blocks: ${c}`, () => {
      const { rl } = both(c);
      assert.equal(rl.decision, 'block', `${c}\n${rl.reason}`);
      assert.match(rl.reason, /gh extension/);
      assert.match(rl.reason, REWRITE);
    });
  }
});

describe('T44: branch-dependent commands after a branch switch, and what stays allowed', () => {
  test('a switch followed by commands that do not depend on the branch is fine', () => {
    for (const c of [`git switch --detach origin/dev && git branch -d ${OWN}`, 'git checkout -- src/a.mjs && git status',
      'git switch -c t/T20-new origin/dev', 'git checkout main && git log --oneline -3', 'git checkout main && git push origin main']) {
      const { as, rl } = both(c);
      assert.notEqual(as.decision, 'block', `always-stop: ${c}\n${as.reason}`);
      assert.equal(rl.decision, 'allow', `repo-limits: ${c}\n${rl.reason}`);
    }
  });
});

describe('T44: git pull --rebase does not take the remote as its value', () => {
  test('git pull --rebase origin dev reads origin as the remote', () => {
    const { as, rl } = both('git pull --rebase origin dev', {
      [WORKTREE]: { ...MIXED[WORKTREE], remotes: { origin: MIXED[WORKTREE].remotes.origin } },
    });
    assert.equal(rl.decision, 'allow', rl.reason);
    assert.equal(as.decision, 'allow', as.reason);
  });
  test('git pull --rebase up dev reaches the outside remote and blocks', () => {
    const { rl } = both('git pull --rebase up dev');
    assert.equal(rl.decision, 'block');
    assert.match(rl.reason, /outside-org\/tool/);
  });
  test('git pull --rebase=false origin main on main is a merge (asks)', () => {
    const { as } = both('git pull --rebase=false origin main', {
      [WORKTREE]: { ...MIXED[WORKTREE], branch: 'main' },
    });
    assert.equal(as.decision, 'ask', as.reason);
  });
});

describe('T44: the must-allow set under the new push rule (done-when 2)', () => {
  const mustAllow = [
    `git push -u origin ${OWN}`,
    `git push --force-with-lease origin ${OWN}`,
    `cd ${WORKTREE} && git push origin ${OWN}`,
    `cd ${WORKTREE} && git fetch origin && git rebase origin/dev && git push --force-with-lease origin ${OWN}`,
    `git -C ${WORKTREE} push origin ${OWN}`,
    `git -C ${WORKTREE} push -u origin ${OWN}`,
    `git switch --detach origin/dev && git branch -d ${OWN}`,
    `git push origin --delete ${OWN}`,
    `git push origin :${OWN}`,
    'git commit -m "Add the hooks"',
    `git commit -m "$(cat <<'EOF'\nTitle\n\nBody\nEOF\n)"`,
    'git add src/a.mjs && git commit -m "Fix the parser"',
    'git fetch',
    'git fetch origin',
    'git rebase origin/dev',
    'git fetch origin && git rebase origin/dev',
    'git push origin dev',
    'gh pr view 12 -R example-org/app',
  ];
  for (const c of mustAllow) {
    test(c.split('\n')[0], () => {
      const deps = () => makeDeps({});
      const as = alwaysStop(bash(c), deps());
      const rl = repoLimits(bash(c), deps());
      assert.equal(as.decision, 'allow', `always-stop: ${c}\n${as.reason}`);
      assert.equal(rl.decision, 'allow', `repo-limits: ${c}\n${rl.reason}`);
    });
  }
});
