// The /ax:build flow rules (runtime.md, "Autopilot"). Pure: given the PRs, the jobs and CI it
// returns actions; the CLI carries them out. Each rule below names the field-run bug it fixes.

/** True when a path falls under one of the risky prefixes (CI config, migrations, storage). */
export function isRisky(file, prefixes) {
  return prefixes.some((p) => file === p || file.startsWith(p.endsWith('/') ? p : `${p}/`) || (p.includes('/') === false && file.split('/').includes(p)));
}

/**
 * May a branch merge without containing the integration branch?
 * Two PRs that were each green broke the integration branch together (a new table, and a new
 * CI job running database tests): a change to a risky path on either side needs the branch
 * to contain the integration branch and pass CI on that.
 * @param {{containsDev: boolean, mine: string[], theirs: string[]}} info files changed since the merge base
 */
export function mayMergeAsIs(info, riskyPaths) {
  if (info.containsDev) return true;
  if ([...info.mine, ...info.theirs].some((f) => isRisky(f, riskyPaths))) return false;
  const theirs = new Set(info.theirs);
  return !info.mine.some((f) => theirs.has(f));
}

const ACTIVE = new Set(['queued', 'running', 'parked']);
const okEnded = (j) => j.state === 'finished' && j.outcome === 'ok' && j.ended;

/**
 * Decide this pass's actions.
 * @param {object} input
 * @param {object[]} input.prs open PRs into the integration branch: {number, title, branch, isDraft, author, mergeable, ci, head, tickets}
 * @param {object[]} input.jobs runtime job records (reviews carry `verdict`)
 * @param {'green'|'red'|'running'} input.devCi the integration branch's latest CI
 * @param {(pr: object) => {containsDev: boolean, mine: string[], theirs: string[]}} input.branchInfo
 * @param {string} input.identity the build's own code-host login
 * @param {string[]} input.riskyPaths
 * @param {Set<string>} input.alerted keys already alerted (the caller keeps them)
 * @returns {object[]} actions: {type: 'review'|'fix'|'catchup'|'merge'|'alert', ...}
 */
export function decide({ prs, jobs, devCi, branchInfo, identity, riskyPaths, alerted }) {
  const actions = [];
  const alert = (key, text) => {
    if (!alerted.has(key)) actions.push({ type: 'alert', key, text });
  };
  if (devCi === 'red') alert(`dev-red`, 'integration CI is red: no merges until it is green; revert or fix forward');
  let merged = false;
  for (const pr of [...prs].sort((a, b) => a.number - b.number)) {
    if (pr.isDraft || pr.author !== identity || /^revert/i.test(pr.title)) continue;
    const mine = jobs.filter((j) => j.pr === pr.number || (j.branch && j.branch === pr.branch));
    if (pr.ci === 'red') { alert(`ci-red-${pr.number}-${pr.head}`, `PR #${pr.number} CI is red`); continue; }

    const reviews = mine.filter((j) => j.kind === 'review');
    const done = reviews.filter((j) => okEnded(j) && j.verdict).sort((a, b) => a.ended.localeCompare(b.ended));
    if (done.length === 0) {
      if (pr.ci === 'green' && !reviews.some((j) => ACTIVE.has(j.state))) actions.push({ type: 'review', pr: pr.number, branch: pr.branch, tickets: pr.tickets });
      continue;
    }
    const latest = done[done.length - 1];
    if (latest.verdict === 'fix') {
      // Only a fix job for this PR that ended ok after the review counts. A resumed builder once
      // counted as the fix round and a PR merged with its finding open; an API-error report once
      // counted as a finished fix round.
      const fixes = mine.filter((j) => j.kind === 'fix' && j.pr === pr.number && j.created > latest.ended);
      if (!fixes.some(okEnded)) {
        if (fixes.some((j) => ACTIVE.has(j.state))) continue; // fix round under way
        // A fix round on a branch where another job still works would collide with it.
        if (mine.some((j) => j.state === 'running')) continue;
        actions.push({ type: 'fix', pr: pr.number, branch: pr.branch, tickets: pr.tickets, review: latest.id });
        continue;
      }
    }
    if (merged || pr.ci !== 'green' || devCi !== 'green') continue;
    if (mine.some((j) => j.state === 'running')) continue; // never merge under a live writer
    if (pr.mergeable === 'CONFLICTING' || !mayMergeAsIs(branchInfo(pr), riskyPaths)) {
      if (!mine.some((j) => j.kind === 'catchup' && ACTIVE.has(j.state))) {
        actions.push({ type: 'catchup', pr: pr.number, branch: pr.branch, tickets: pr.tickets });
      }
      continue;
    }
    if (pr.mergeable !== 'MERGEABLE') continue; // still computing
    actions.push({ type: 'merge', pr: pr.number, branch: pr.branch, tickets: pr.tickets });
    merged = true;
  }
  return actions;
}

/** Ticket ids named in a PR's title and branch (a batch names several). */
export function ticketsOf(pr, idRe = /\b[A-Z][A-Z0-9]+-\d+\b/g) {
  const found = new Set([...(pr.title.match(idRe) ?? []), ...((pr.body ?? '').split('\n')[0].match(idRe) ?? [])]);
  const fromBranch = /([a-z][a-z0-9]+)-(\d+)/i.exec(pr.branch ?? '');
  if (found.size === 0 && fromBranch) found.add(`${fromBranch[1].toUpperCase()}-${fromBranch[2]}`);
  return [...found];
}

/** CI state from a code host's check rollup: green, red, running or none. */
export function ciState(checks) {
  if (!checks || checks.length === 0) return 'none';
  const s = checks.map((c) => String(c.conclusion || c.status || c.state || '').toUpperCase());
  if (s.some((x) => ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'ERROR'].includes(x))) return 'red';
  if (s.every((x) => ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(x))) return 'green';
  return 'running';
}
