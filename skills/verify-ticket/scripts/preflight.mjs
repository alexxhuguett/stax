#!/usr/bin/env node
// verify-ticket's deterministic parts: the accepted input grammar (W9), where the run folder
// and the project's verify skill are (config.md, run-folder.md), and the evidence-format
// stamp check (decision 2026-11-11, "The project's verify skill is model-invocable").
//
// Command line (run from the root of the checkout under test):
//   node preflight.mjs inputs <ticket id> <full commit sha>
//       Exit 0 and "inputs: ok <id> <sha>" when both match the accepted grammar below;
//       otherwise one usage line on stderr and exit 2. Nothing else is read or changed.
//   node preflight.mjs review <PR number> <branch> <job id> <ticket id>...
//       The inputs of a review job the runtime queued (its brief names them). Exit 0 and
//       "review: ok <pr> <branch> <job> <tickets...>" when all match the grammar below;
//       otherwise one usage line on stderr and exit 2.
//   node preflight.mjs context
//       Prints JSON: repo_root, project, run_folder (absolute), verify_skill,
//       verify_skill_abs, verify_installed, integration, settings_file, warnings.
//   node preflight.mjs stamp <verify skill folder>
//       Compares the stax version stamped in <folder>/evidence-format.md, and its text,
//       with the installed stax. Prints one line: "stamp: current ..." or
//       "stamp: outdated: ..." (exit 0 either way); exit 1 when stax itself can't be read.
//
// Accepted grammar (whole argument, nothing trimmed):
//   ticket id   ID_RE  = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
//               the ids that both docs/contracts/tickets.md (/^[A-Za-z0-9_-]+$/) and
//               scripts/evidence.mjs (/^[A-Za-z0-9][A-Za-z0-9._-]*$/) accept, so that an id
//               accepted here is never refused when the evidence folder is created
//   commit      SHA_RE = /^[0-9a-f]{40}$/     (full lowercase SHA, as git rev-parse prints it)
//   PR number   PR_RE  = /^[1-9][0-9]{0,8}$/
//   branch      BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/, with no "..", "//", "@{",
//               no "/" or "." at the end and no ".lock" at the end (a subset of what git allows)
//   job id      JOB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/  (the runtime's job ids)
//   tickets     one or more ticket ids (ID_RE); a PR that names none has nothing to verify

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseYaml } from '../../../scripts/lib/yaml.mjs';
import {
  readSettings,
  configDir,
  staxVersion,
  renderEvidenceFormat,
  STAMP_RE,
  CONTRACTS,
  PLUGIN_JSON,
} from '../../make-verifier/scripts/render.mjs';

export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const SHA_RE = /^[0-9a-f]{40}$/;
export const PR_RE = /^[1-9][0-9]{0,8}$/;
export const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
export const JOB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const REVIEW_USAGE =
  'usage: verify-ticket review <PR number> <branch> <job id> <ticket id>..., for example: verify-ticket review 42 t/ACME-12-search review-acme-12 ACME-12';
export const USAGE =
  'usage: verify-ticket <ticket id> <full 40-character lowercase commit SHA>, for example: verify-ticket ACME-12 3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a';

/**
 * A rejected value as the one-line message shows it: every character outside printable
 * ASCII becomes \u{hex}, and the result is cut at 60 characters, so that no input can
 * spread the message over several lines.
 */
export function shown(v) {
  const text = typeof v === 'string' ? v : String(v);
  const safe = [...text].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join('');
  return safe.length > 60 ? `${safe.slice(0, 57)}...` : safe;
}

/** Checks the two launch inputs against the accepted grammar. Returns null when accepted, else the reason. */
export function checkInputs(args) {
  if (!Array.isArray(args) || args.length !== 2) return `expected exactly 2 inputs, got ${Array.isArray(args) ? args.length : 0}`;
  const [id, sha] = args;
  if (typeof id !== 'string' || !ID_RE.test(id)) return `"${shown(id)}" is not a ticket id (a letter or digit, then letters, digits, "_" and "-")`;
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) return `"${shown(sha)}" is not a full 40-character lowercase commit SHA`;
  return null;
}

/** Checks a review job's inputs against the accepted grammar. Returns null when accepted, else the reason. */
export function checkReview(args) {
  if (!Array.isArray(args) || args.length < 3) return `expected a PR number, a branch and a job id, got ${Array.isArray(args) ? args.length : 0} input(s)`;
  const [pr, branch, job, ...tickets] = args;
  if (typeof pr !== 'string' || !PR_RE.test(pr)) return `"${shown(pr)}" is not a PR number`;
  if (typeof branch !== 'string' || !BRANCH_RE.test(branch) || /\.\.|\/\/|@\{|[/.]$|\.lock$/.test(branch)) return `"${shown(branch)}" is not a branch name`;
  if (typeof job !== 'string' || !JOB_RE.test(job)) return `"${shown(job)}" is not a job id`;
  if (tickets.length === 0) return 'the PR names no ticket, so there is nothing to verify against; name the ticket in the PR title';
  for (const t of tickets) if (typeof t !== 'string' || !ID_RE.test(t)) return `"${shown(t)}" is not a ticket id (a letter or digit, then letters, digits, "_" and "-")`;
  if (new Set(tickets).size !== tickets.length) return 'a ticket id is given twice';
  return null;
}

/** The run folder, as the verifier-cant-edit hook computes it (run-folder.md). */
export function resolveRunFolder(runFolder, project, env = process.env, home = os.homedir()) {
  if (runFolder !== null && runFolder !== undefined) {
    let rf = runFolder;
    if (rf === '~' || rf.startsWith('~/')) rf = path.join(home, rf.slice(1));
    if (!path.isAbsolute(rf)) throw new Error(`run_folder "${runFolder}" must be an absolute path`);
    return path.resolve(rf);
  }
  if (/[/\\]/.test(project) || project === '.' || project === '..') throw new Error(`project name "${project}" can't be used as a folder name`);
  return path.join(configDir(env), 'stax', 'runs', project);
}

/** Settings the verifier needs, from the checkout at `repo`. */
export function context(repo, env = process.env) {
  const s = readSettings(repo, env);
  let integration = 'dev';
  if (s.settings_file) {
    const data = parseYaml(fs.readFileSync(s.settings_file, 'utf8')) ?? {};
    const b = Object.hasOwn(data, 'branches') ? data.branches : null;
    if (b && typeof b === 'object' && Object.hasOwn(b, 'integration') && b.integration !== null) {
      if (typeof b.integration !== 'string') throw new Error(`${s.settings_file}: branches.integration must be a branch name`);
      integration = b.integration;
    }
  }
  return {
    repo_root: s.repo_root,
    project: s.project,
    run_folder: resolveRunFolder(s.run_folder, s.project, env),
    verify_skill: s.verify_skill,
    verify_skill_abs: s.verify_skill_abs,
    verify_installed: s.installed,
    integration,
    settings_file: s.settings_file,
    warnings: s.warnings,
  };
}

/**
 * Compares a verify skill's evidence-format.md with the installed stax: the stamped version
 * and the text the current contracts would render. Returns { current, line }.
 */
export function checkStamp(skillDir, { contractsDir = CONTRACTS, pluginJson = PLUGIN_JSON } = {}) {
  const installed = staxVersion(pluginJson);
  const file = path.join(skillDir, 'evidence-format.md');
  const advice = 're-run make-verifier so that its evidence follows the current format';
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { current: false, line: `stamp: outdated: ${file} is missing; installed stax is ${installed}; ${advice}` };
  }
  const m = STAMP_RE.exec(text);
  if (!m) return { current: false, line: `stamp: outdated: ${file} has no stax-version stamp; installed stax is ${installed}; ${advice}` };
  if (m[1] !== installed) return { current: false, line: `stamp: outdated: evidence-format.md is stamped ${m[1]}, installed stax is ${installed}; ${advice}` };
  const now = renderEvidenceFormat({ contractsDir, pluginJson });
  if (now !== text) return { current: false, line: `stamp: outdated: evidence-format.md is stamped ${m[1]} like the installed stax, but the evidence contracts changed since; ${advice}` };
  return { current: true, line: `stamp: current (stax ${installed})` };
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'inputs') {
    const why = checkInputs(rest);
    if (why) {
      process.stderr.write(`verify-ticket: ${why}; nothing was done. ${USAGE}\n`);
      return 2;
    }
    process.stdout.write(`inputs: ok ${rest[0]} ${rest[1]}\n`);
    return 0;
  }
  if (cmd === 'review') {
    const why = checkReview(rest);
    if (why) {
      process.stderr.write(`verify-ticket: ${why}; nothing was done. ${REVIEW_USAGE}\n`);
      return 2;
    }
    process.stdout.write(`review: ok ${rest.join(' ')}\n`);
    return 0;
  }
  if (cmd === 'context' && rest.length === 0) {
    process.stdout.write(`${JSON.stringify(context(process.cwd()), null, 2)}\n`);
    return 0;
  }
  if (cmd === 'stamp' && rest.length === 1) {
    process.stdout.write(`${checkStamp(path.resolve(rest[0])).line}\n`);
    return 0;
  }
  process.stderr.write('preflight: usage: preflight.mjs inputs <ticket id> <full sha> | review <pr> <branch> <job id> <ticket id>... | context | stamp <verify skill folder>\n');
  return 2;
}

// Run as a script: compare real paths, so a symlinked plugin folder still runs main()
// instead of importing the module and printing nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`preflight: ${err.message}\n`);
    process.exit(1);
  }
}
