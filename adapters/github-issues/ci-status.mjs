#!/usr/bin/env node
// The `CI status` verb (docs/contracts/verbs.md, Code host) through `gh`.
//
// Usage: node ci-status.mjs --repo <owner/repo> (<PR number | PR URL | branch> | --commit <sha>)
// Prints { "status": "pending|pass|fail|none", "failing": [check names] } on stdout.
// Fails loudly (stderr, exit 1) when the host is unreachable; exit 2 on bad usage.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const EXIT_PENDING = 8; // `gh pr checks --help`: "Additional exit codes: 8: Checks pending"

class UsageError extends Error {}

function runGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run gh (${r.error.code || r.error.message}); install the GitHub CLI and run "gh auth login"`);
  return r;
}

function parse(stdout, what) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`${what} returned output that is not JSON`);
  }
}

// Rolls check results up into one status. `bucket` is gh's own grouping of a check's
// state: pass, fail, pending, skipping or cancel.
export function rollUp(checks) {
  if (checks.length === 0) return { status: 'none', failing: [] };
  const failing = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel').map((c) => c.name);
  if (failing.length) return { status: 'fail', failing };
  if (checks.some((c) => c.bucket === 'pending')) return { status: 'pending', failing: [] };
  return { status: 'pass', failing: [] };
}

// REST check runs (GET /repos/{owner}/{repo}/commits/{ref}/check-runs) as gh buckets.
const FAIL_CONCLUSIONS = ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'];
export function bucketOfRun(run) {
  if (run.status !== 'completed') return 'pending';
  if (FAIL_CONCLUSIONS.includes(run.conclusion)) return 'fail';
  if (run.conclusion === 'skipped' || run.conclusion === 'neutral') return 'skipping';
  if (run.conclusion === 'success') return 'pass';
  return 'fail'; // an unknown conclusion is never a pass
}

export function ciStatus({ repo, target, commit }) {
  if (commit) {
    const r = runGh(['api', `repos/${repo}/commits/${commit}/check-runs`, '--paginate', '--slurp']);
    if (r.status !== 0) throw new Error(`gh api check-runs for ${commit} failed (exit ${r.status}): ${(r.stderr || '').trim().split('\n')[0]}`);
    const pages = parse(r.stdout, 'gh api check-runs');
    const runs = pages.flatMap((p) => p.check_runs || []);
    return rollUp(runs.map((run) => ({ name: run.name, bucket: bucketOfRun(run) })));
  }
  const r = runGh(['pr', 'checks', target, '--repo', repo, '--json', 'name,bucket']);
  if (r.status === 0 || r.status === EXIT_PENDING) return rollUp(parse(r.stdout, 'gh pr checks'));
  if (/no checks reported/i.test(r.stderr || '')) return { status: 'none', failing: [] };
  // gh may also exit 1 when a check failed; a JSON list on stdout is still the answer.
  if (r.status === 1) {
    let list = null;
    try {
      list = JSON.parse(r.stdout);
    } catch {
      // not a check list: a real gh error, reported below
    }
    if (Array.isArray(list) && list.length > 0) return rollUp(list);
  }
  throw new Error(`gh pr checks ${target} failed (exit ${r.status}): ${(r.stderr || '').trim().split('\n')[0]}`);
}

function parseArgs(argv) {
  const o = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo' || a === '--commit') {
      if (argv[i + 1] === undefined) throw new UsageError(`${a} needs a value`);
      o[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) throw new UsageError(`unknown option "${a}"`);
    else o.positional.push(a);
  }
  if (!o.repo || !REPO_RE.test(o.repo)) throw new UsageError('--repo <owner/repo> is required');
  if (o.commit !== undefined && !/^[0-9a-f]{7,40}$/.test(o.commit)) throw new UsageError(`--commit "${o.commit}" is not a commit SHA`);
  if ((o.commit ? 1 : 0) + o.positional.length !== 1) throw new UsageError('give exactly one PR, branch or --commit');
  return { repo: o.repo, target: o.positional[0], commit: o.commit };
}

function main() {
  try {
    process.stdout.write(`${JSON.stringify(ciStatus(parseArgs(process.argv.slice(2))))}\n`);
  } catch (err) {
    const usage = err instanceof UsageError;
    process.stderr.write(`ci-status: ${err.message}\n${usage ? 'usage: node ci-status.mjs --repo <owner/repo> (<PR|branch> | --commit <sha>)\n' : ''}`);
    process.exit(usage ? 2 : 1);
  }
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) main();
