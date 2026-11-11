#!/usr/bin/env node
// One-time setup for a clone of this repo: installs the pre-push hook that runs
// `node scripts/check.mjs` on every pushed commit (decision 2026-11-11, "Nobody pushes
// without a passing check").
//
// "Installed" has one definition, in scripts/git-hooks/install-state.mjs:
// core.hooksPath equals <current git common dir>/stax-hooks, and pre-push and pre-push.mjs
// there exist, are executable and match the tracked scripts/git-hooks/ files. An absolute
// path in the shared config covers the clone and every linked worktree, whatever commit
// each is on (git-config(1), git-worktree(1)).
//
// Setup repairs any drift of its own install: missing folder or file, lost executable bit,
// stale copy, or a core.hooksPath left by an earlier install (the relative
// `scripts/git-hooks`, or a `.../stax-hooks` path into another common dir, as after the
// clone is moved or copied). It refuses a foreign core.hooksPath (one not ending in
// `/stax-hooks`). A core.hooksPath given several times in the local config (only possible
// with `git config --add`; git uses the last one) is replaced by the one install path when
// every value is ours, and refused, naming the foreign values, when any is not. Git runs no hook at all while the install has drifted, so re-run setup
// whenever --check reports a problem.
//
// It acts on the repository that contains this script, never on the current directory.
//
// Usage:
//   node scripts/setup.mjs           install or repair (idempotent; prints what it did)
//   node scripts/setup.mjs --check   report whether it is installed (exit 0 yes, 1 no)
// Exit 2 on any other argument, with nothing changed.

import fs from 'node:fs';
import path from 'node:path';
import { HOOK_FILES, OLD_RELATIVE, git, installState, isOurs } from './git-hooks/install-state.mjs';

const USAGE = 'usage: node scripts/setup.mjs [--check]\n';

// Synchronous, complete writes, so nothing is lost when process.exit follows on a pipe.
function writeAll(fd, text) {
  const buf = Buffer.from(text);
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off);
    } catch (err) {
      if (err.code !== 'EAGAIN') throw err;
    }
  }
}

function fail(message, code = 1) {
  writeAll(2, `setup: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  if (argv.length === 0) return { check: false };
  if (argv.length === 1 && argv[0] === '--check') return { check: true };
  writeAll(2, `setup: unexpected argument(s): ${argv.map((a) => JSON.stringify(a)).join(' ')}\n${USAGE}`);
  process.exit(2);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const state = installState();
  const { root, common, target, source, local, localAll } = state;

  if (opts.check) {
    if (state.problems.length === 0) {
      writeAll(1, `setup: installed: core.hooksPath is "${target}" and the pre-push hook there is current and executable\n`);
      process.exit(0);
    }
    writeAll(1, `setup: not installed: ${state.problems.join('; ')}. Run: node scripts/setup.mjs\n`);
    process.exit(1);
  }

  const foreign = localAll.filter((v) => !isOurs(v));
  if (localAll.length > 1 && foreign.length > 0) {
    fail(`core.hooksPath is set ${localAll.length} times in this repository (${localAll.map((v) => JSON.stringify(v)).join(', ')}) and ${foreign.map((v) => JSON.stringify(v)).join(', ')} ${foreign.length === 1 ? 'is' : 'are'} not a stax-hooks install; setup will not replace ${foreign.length === 1 ? 'it' : 'them'}. Remove them all (git config --local --unset-all core.hooksPath) and run setup again`);
  }
  if (local !== null && local !== target && !isOurs(local)) {
    fail(`core.hooksPath is already set to "${local}" in this repository, which is not a stax-hooks install; setup will not replace it. Remove it (git config --local --unset core.hooksPath) and run setup again`);
  }

  const done = [];
  fs.mkdirSync(target, { recursive: true });
  for (const f of HOOK_FILES) {
    const p = path.join(target, f);
    if (!fs.existsSync(p) || !fs.readFileSync(p).equals(source[f])) {
      fs.writeFileSync(p, source[f]);
      done.push(`copied ${f} to ${target}`);
    }
    if ((fs.statSync(p).mode & 0o777) !== 0o755) {
      fs.chmodSync(p, 0o755);
      done.push(`made ${f} executable`);
    }
  }
  if (localAll.length > 1) {
    // A plain `git config` refuses to overwrite several values.
    git(root, ['config', '--local', '--replace-all', 'core.hooksPath', target]);
    done.push(`replaced the ${localAll.length} values of core.hooksPath (${localAll.map((v) => JSON.stringify(v)).join(', ')}) with the one value "${target}"`);
  } else if (local !== target) {
    git(root, ['config', '--local', 'core.hooksPath', target]);
    done.push(`set core.hooksPath to "${target}"${local === null ? '' : ` (was "${local}"${local === OLD_RELATIVE ? '' : ', a stale install'})`}`);
    if (local === null) {
      // Hooks in the default folder stop running once core.hooksPath is set.
      const oldHooks = path.join(common, 'hooks');
      const ignored = fs.existsSync(oldHooks) ? fs.readdirSync(oldHooks).filter((n) => !n.endsWith('.sample')) : [];
      if (ignored.length > 0) done.push(`note: these hooks in ${oldHooks} no longer run: ${ignored.join(', ')}`);
    }
  }

  // Verify with the same definition --check uses.
  const after = installState();
  if (after.problems.length > 0) {
    fail(`still not installed after repair: ${after.problems.join('; ')}. If core.hooksPath is overridden for this worktree, git config --show-origin --get core.hooksPath shows where`);
  }
  if (done.length === 0) {
    writeAll(1, `setup: already installed: core.hooksPath is "${target}"; nothing changed\n`);
  } else {
    for (const line of done) writeAll(1, `setup: ${line}\n`);
    writeAll(1, 'setup: pushes from this clone and all its worktrees now run node scripts/check.mjs on each pushed commit and are refused if it fails\n');
  }
}

try {
  main();
} catch (err) {
  fail(`${err && err.message ? err.message.split('\n')[0] : String(err)}`);
}
