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
    const finished = reviews.filter(okEnded).sort((a, b) => a.ended.localeCompare(b.ended));
    const latest = finished[finished.length - 1];
    const sameHead = (h) => !h || !pr.head || h === pr.head; // an unknown head counts as the same
    if (!latest || (!latest.verdict && !sameHead(latest.head))) {
      if (pr.ci === 'green' && !reviews.some((j) => ACTIVE.has(j.state))) actions.push({ type: 'review', pr: pr.number, branch: pr.branch, tickets: pr.tickets, head: pr.head ?? null });
      continue;
    }
    if (!latest.verdict) {
      // A finished review without a verdict is not a merge and not a reason to review the same
      // head again (that would loop); the coordinator reads it.
      alert(`no-verdict-${pr.number}-${latest.head ?? pr.head}`, `review of #${pr.number} gave no verdict`);
      continue;
    }
    if (latest.verdict === 'fix') {
      // Only a fix job for this PR that ended ok after the review AND moved the PR head counts.
      // A resumed builder once counted as the fix round, an API-error report once counted as a
      // finished one, and a fix round that pushed nothing let the rejected head merge.
      const reviewed = latest.head ?? null;
      const fixes = mine.filter((j) => j.kind === 'fix' && j.pr === pr.number && j.created > latest.ended);
      const okFixes = fixes.filter(okEnded);
      const moved = Boolean(reviewed && pr.head && pr.head !== reviewed);
      if (!(okFixes.length && moved)) {
        if (fixes.some((j) => ACTIVE.has(j.state))) continue; // fix round under way
        // A fix round on a branch where another job still works would collide with it.
        if (mine.some((j) => ACTIVE.has(j.state))) continue;
        if (okFixes.length >= 2) {
          alert(`fix-stuck-${pr.number}-${reviewed}`, `PR #${pr.number}: ${okFixes.length} fix rounds ended without moving the reviewed head ${reviewed ?? '(unknown)'}; no merge, waiting for the coordinator`);
          continue;
        }
        if (okFixes.length === 1) alert(`fix-nopush-${pr.number}-${reviewed}`, `PR #${pr.number}: the fix round ended without moving the reviewed head ${reviewed ?? '(unknown)'}; one more fix round, no merge`);
        actions.push({ type: 'fix', pr: pr.number, branch: pr.branch, tickets: pr.tickets, review: latest.id, head: reviewed ?? pr.head ?? null });
        continue;
      }
    }
    if (merged || pr.ci !== 'green' || devCi !== 'green') continue;
    if (mine.some((j) => ACTIVE.has(j.state))) continue; // never merge with work queued, running or parked on the branch
    if (pr.mergeable === 'CONFLICTING' || !mayMergeAsIs(branchInfo(pr), riskyPaths)) {
      // At most two catch-ups per PR head (a resume is the same round); then the coordinator.
      const rounds = mine.filter((j) => j.kind === 'catchup' && !j.resume_of && j.head && j.head === pr.head);
      if (rounds.length >= 2) {
        alert(`catchup-stuck-${pr.number}-${pr.head}`, `PR #${pr.number}: two catch-ups left head ${pr.head} behind; waiting for the coordinator`);
        continue;
      }
      actions.push({ type: 'catchup', pr: pr.number, branch: pr.branch, tickets: pr.tickets, head: pr.head ?? null });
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
