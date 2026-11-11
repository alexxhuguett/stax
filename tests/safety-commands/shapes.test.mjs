// Round 4 (owner decision 2026-11-11, "Command hooks check accepted shapes"): if a Bash
// command's raw text contains git or gh, it must be one of the accepted shapes, or both
// hooks block it. These tests cover every input that failed open in round 3, the whole
// must-allow set, and the examples written in the hook's README.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle as alwaysStop } from '../../hooks/safety-commands/always-stop.mjs';
import { handle as repoLimits } from '../../hooks/safety-commands/repo-limits.mjs';
import { mentionsGit, checkShape } from '../../hooks/safety-commands/lib/shapes.mjs';
import { makeDeps, bash, MAIN, WORKTREE, OTHER_REPO, OWN } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHAPE = /not one of the accepted shapes/;
const REWRITE = /run git\/gh directly with a literal repository on the allowed list/;

// A worktree whose origin is allowed and whose second remote `up` is outside the list.
const MIXED = {
  [WORKTREE]: {
    common: `${MAIN}/.git`,
    branch: OWN,
    config: {},
    remotes: {
      origin: { fetch: 'git@github.com:example-org/app.git', push: 'git@github.com:example-org/app.git' },
      up: { fetch: 'https://github.com/outside-org/tool.git', push: 'https://github.com/outside-org/tool.git' },
    },
  },
};

function both(command, opts = {}) {
  const deps = () => makeDeps(opts.deps || { repos: MIXED });
  const cwd = opts.cwd || WORKTREE;
  return { as: alwaysStop(bash(command, cwd), deps()), rl: repoLimits(bash(command, cwd), deps()) };
}

function expectBothBlock(command, opts) {
  const { as, rl } = both(command, opts);
  assert.equal(as.decision, 'block', `always-stop: ${command}\n${as.reason}`);
  assert.equal(rl.decision, 'block', `repo-limits: ${command}\n${rl.reason}`);
  assert.match(as.reason, SHAPE);
  assert.match(rl.reason, REWRITE);
}

describe('shapes: mentions of git or gh', () => {
  const yes = ['git push', 'gh pr list', 'g"i"t push', 'g\\h repo view', 'GIT push', '/usr/bin/git status',
    'echo "use git"', 'find . -exec git push \\;', 'gi\\\nt push', 'A=1 git push', "python3 -c 'os.system(\"gh pr list\")'"];
  for (const c of yes) test(`mentions: ${JSON.stringify(c)}`, () => assert.equal(mentionsGit(c), true));
  const no = ['npm test', 'cat .gitignore', 'ls .github', 'open https://github.com/example-org/app', 'echo $GIT_DIR',
    'grep -r digit src', 'gitk', 'npm run lint-gh'];
  for (const c of no) test(`does not mention: ${JSON.stringify(c)}`, () => assert.equal(mentionsGit(c), false));
});

describe('shapes: every round-3 fail-open input is blocked by both hooks', () => {
  const inputs = [
    // Quoted env prefixes.
    'A="1" git push origin main',
    `GIT_DIR="../out/.git" git push`,
    `LANG='C' git tag v1`,
    'A="1" gh release create v1',
    'GIT_TRACE="1" git push',
    `GIT_CONFIG_PARAMETERS="'url.https://github.com/outside-org/.insteadof'='git@github.com:example-org/'" git push`,
    'A=1 git push origin main',
    // Config or remote changes before a network call in the same command.
    'git config remote.pushDefault up && git push',
    `git config branch.${OWN}.pushRemote up && git push`,
    'git branch -u up/main && git push',
    `git remote rename origin old && git remote rename up origin && git push origin ${OWN}`,
    'git config remote.origin.pushurl "$(echo eA== | base64 -d)" && git push',
    'git config remote.origin.pushurl "$U" && git push',
    `sed -i '' 's#example-org/app#outside-org/x#' ../in/.git/config && git push`,
    'cp ../out/.git/config ../in/.git/config && git push',
    'git config remote.origin.pushurl github.com:outside-org/x; git push',
    'git remote add evil https://github.com/example-org/app.git && git push evil',
    'git -c remote.origin.pushurl=git@github.com:outside-org/x.git push',
    // Unquoted variables in gh options and fetch refspecs.
    'gh pr list -L $N',
    `N='5 -R outside-org/x'; gh pr list -L $N`,
    'gh pr list $ARGS',
    'gh pr view $N',
    'gh api repos/example-org/app $X',
    'gh repo view example-org/app $X',
    'git fetch origin $REF',
    'git ls-remote origin $X',
    'git commit -m "$MSG"',
    // Exec-style wrappers.
    'find . -maxdepth 0 -exec git push origin main \\;',
    'watch git push origin main',
    'parallel git push origin ::: main',
    'caffeinate git push origin main',
    'script -q /dev/null git push origin main',
    `flock L git -C ${OTHER_REPO} push`,
    `python3 -c 'import os; os.system("git push origin main")'`,
    `node -e 'require("child_process").execSync("git push origin main")'`,
    `perl -e 'system("git push origin main")'`,
    `awk 'BEGIN { system("git push origin main") }'`,
    'ssh build.example.org git push origin main',
    'time git push origin main',
    'nohup git push origin main',
    'sudo git push origin main',
    'env git push origin main',
    'command git push origin main',
    'exec git push origin main',
    'echo main | xargs git push origin',
    `sh -c 'git push origin main'`,
    `eval 'git push origin main'`,
    // Other shapes outside the grammar.
    'git log --oneline | head -5',
    'git push origin main || true',
    'git push origin main &',
    'if git diff --quiet; then git push origin main; fi',
    'for b in a; do git branch -d a; done',
    '(git push origin main)',
    '{ git push origin main; }',
    'git push origin main && [[ -d x ]]',
    'echo $(git push origin main)',
    'git add src/*.mjs && git commit -m x',
    'GIT push origin main',
    '/usr/bin/git push origin main',
    'export GIT_DIR=/elsewhere/.git; git push',
    'source env.sh && git push',
    `git apply <<'EOF'\nx\nEOF`,
    `git --git-dir=${OTHER_REPO}/.git push`,
    'command -v git',
  ];
  for (const c of inputs) test(c.split('\n')[0], () => expectBothBlock(c));
});

describe('shapes: URLs are normalised before the allow-list check', () => {
  const inputs = [
    `git push https://github.com/example-org/../outside-org/x.git ${OWN}`,
    `git push https://github.com/example-org/./../outside-org/x.git ${OWN}`,
    `git push https://github.com/example-org/%2e%2e/outside-org/x.git ${OWN}`,
    'git fetch https://github.com/example-org/../outside-org/x.git',
    'git clone https://github.com/example-org/../outside-org/x.git',
    'git clone https://GitHub.com/Outside-Org/X.git/',
    'gh api repos/example-org/../outside-org/x',
    'gh pr list -R example-org/../outside-org/x',
    'git clone github.com:outside-org/x',
    'git clone https://github.com/example-org/..',
  ];
  for (const c of inputs) {
    test(c, () => {
      const { rl } = both(c);
      assert.equal(rl.decision, 'block', `${c}\n${rl.reason}`);
    });
  }
  test('a normalised URL inside the list is allowed', () => {
    const { rl } = both(`git push https://github.com/outside-org/../example-org/app.git ${OWN}`);
    assert.equal(rl.decision, 'allow', rl.reason);
  });
  test('git fetch --multiple checks every remote named', () => {
    const { rl } = both('git fetch origin --multiple up');
    assert.equal(rl.decision, 'block');
    assert.match(rl.reason, /outside-org\/tool/);
  });
});

describe('shapes: must-ask actions with no git or gh still ask behind a prefix', () => {
  for (const c of ['A="1" npm run deploy', 'LANG=C npm run deploy', 'nohup npm run deploy', 'sudo ./scripts/release.sh']) {
    test(c, () => {
      const { as, rl } = both(c);
      assert.equal(as.decision, 'ask', `${c}\n${as.reason}`);
      assert.match(as.reason, /deploy command/);
      assert.equal(rl.decision, 'allow', rl.reason);
    });
  }
});

describe('shapes: the whole must-allow set passes (done-when 5 and 10)', () => {
  const mustAllow = [
    'git commit -m "Add the safety hooks"',
    `git commit -m "$(cat <<'EOF'\nTitle\n\nBody with (parens) and $dollar\nEOF\n)"`,
    'git add src/a.mjs docs/b.md && git commit -m "Fix the parser"',
    'git add -A && git commit -am "Fix: keep the session"',
    'git fetch',
    'git fetch origin',
    'git rebase origin/dev',
    'git fetch origin && git rebase origin/dev',
    `git push origin ${OWN}`,
    `git push -u origin ${OWN}`,
    `git push --force-with-lease origin ${OWN}`,
    'git push -u origin HEAD',
    'git push',
    `git switch --detach origin/dev && git branch -d ${OWN}`,
    `git push origin --delete ${OWN}`,
    `git push origin :${OWN}`,
    'git push origin dev',
    `cd ${WORKTREE} && git push -u origin ${OWN}`,
    `cd ${WORKTREE} && git fetch origin && git rebase origin/dev && git push --force-with-lease origin ${OWN}`,
    `git -C ${WORKTREE} push -u origin ${OWN}`,
    `git -C ${WORKTREE} fetch origin`,
    `git -C ${WORKTREE} commit -m "Literal message"`,
    'gh pr view 12',
    'gh pr list --state open',
    'gh run list -L 5',
    'gh api repos/{owner}/{repo}/pulls',
    'git status; git log --oneline -5',
    'git log --oneline -5 > /tmp/log.txt 2>&1',
    'git status\ngit diff --stat',
    'npm test && git add -A && git commit -m "Pass" && git push',
  ];
  for (const c of mustAllow) {
    test(c.split('\n')[0], () => {
      const { as, rl } = both(c, { deps: {} });
      assert.equal(as.decision, 'allow', `always-stop: ${c}\n${as.reason}`);
      assert.equal(rl.decision, 'allow', `repo-limits: ${c}\n${rl.reason}`);
    });
  }
});

describe('shapes: the README examples hold', () => {
  const readme = fs.readFileSync(path.resolve(here, '../../hooks/safety-commands/README.md'), 'utf8');
  const block = /```examples\n([\s\S]*?)\n```/.exec(readme);
  test('the README has an examples block', () => assert.ok(block, 'no ```examples block in README.md'));
  const lines = block ? block[1].split('\n').filter((l) => l.trim() && !l.startsWith('#')) : [];
  test('the examples block is not empty', () => assert.ok(lines.length >= 20, `${lines.length} examples`));
  // The README's own branch is t/ACME-12-search, checked out in the worktree.
  const deps = () => makeDeps({ repos: { [WORKTREE]: { ...MIXED[WORKTREE], branch: 't/ACME-12-search' } } });
  for (const line of lines) {
    const m = /^(allow|ask|block)\s*\|\s*(allow|block)\s*\|\s*(.+)$/.exec(line);
    test(`README: ${line}`, () => {
      assert.ok(m, `can't read the example line: ${line}`);
      const cmd = m[3].replace(/\\n/g, '\n');
      const as = alwaysStop(bash(cmd), deps());
      const rl = repoLimits(bash(cmd), deps());
      assert.equal(as.decision, m[1], `always-stop: ${cmd}\n${as.reason}`);
      assert.equal(rl.decision, m[2], `repo-limits: ${cmd}\n${rl.reason}`);
    });
  }
});

describe('shapes: checkShape names the reason', () => {
  const cases = [
    ['A=1 git push', /environment variable/],
    ['git log | head', /only && and ;/],
    ['git push origin $B', /only known when the shell runs it/],
    ['find . -exec git push \\;', /argument of another command/],
    ['git config remote.pushDefault up && git push', /config or remotes before/],
    ['(git push)', /can't be read as simple commands/],
    ['/usr/bin/git push', /by name/],
  ];
  for (const [c, re] of cases) test(c, () => assert.match(checkShape(c) || '', re));
  test('a command without git or gh is not checked', () => assert.equal(checkShape('ls | head'), null));
  test('an accepted shape returns null', () => assert.equal(checkShape('git fetch origin && git rebase origin/dev'), null));
});
