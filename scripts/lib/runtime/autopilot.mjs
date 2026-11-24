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
const FRONTEND_AGENT = 'ax:frontend-verifier';
const reviewerOf = (j) => (j.agent === FRONTEND_AGENT ? 'frontend' : 'backend');

/**
 * Which verifiers a PR needs, in order, from its changed files: a file under one of
 * `runtime.frontend_paths` needs the frontend verifier, any other file the backend one. No
 * frontend paths configured (the default) = backend only.
 */
export function reviewersFor(files, frontendPaths) {
  if (!frontendPaths.length || !files.length) return ['backend'];
  const fe = (f) => frontendPaths.some((p) => f === p || f.startsWith(p.endsWith('/') ? p : `${p}/`));
  const out = [];
  if (files.some((f) => !fe(f))) out.push('backend');
  if (files.some(fe)) out.push('frontend');
  return out;
}
const okEnded = (j) => j.state === 'finished' && j.outcome === 'ok' && j.ended;

/**
 * Decide this pass's actions.
 * @param {object} input
 * @param {object[]} input.prs open PRs into the integration branch: {number, title, branch, isDraft, author, mergeable, ci, head, tickets, reviewers?}
 *   reviewers: from reviewersFor (default backend only)
 * @param {object[]} input.jobs runtime job records (reviews carry `verdict`)
 * @param {'green'|'red'|'running'} input.devCi the integration branch's latest CI
 * @param {(pr: object) => {containsDev: boolean, mine: string[], theirs: string[]}} input.branchInfo
 * @param {string} input.identity the build's own code-host login
 * @param {string[]} input.riskyPaths
 * @param {Set<string>} input.alerted keys already alerted (the caller keeps them)
 * @param {number|null} [input.fixForward] a PR the coordinator lets merge while integration CI is red
 * @param {Set<string>} [input.blocked] tickets the coordinator marked blocked
 * @returns {object[]} actions: {type: 'review'|'fix'|'catchup'|'merge'|'alert', ...}
 */
export function decide({ prs, jobs, devCi, branchInfo, identity, riskyPaths, alerted, fixForward = null, blocked = new Set() }) {
  const actions = [];
  const alert = (key, text) => {
    if (!alerted.has(key)) actions.push({ type: 'alert', key, text });
  };
  if (devCi === 'red') alert(`dev-red`, 'integration CI is red: no merges until it is green; revert or fix forward');
  let merged = false;
  for (const pr of [...prs].sort((a, b) => a.number - b.number)) {
    if (pr.isDraft || pr.author !== identity || /^revert/i.test(pr.title)) continue;
    const mine = jobs.filter((j) => j.pr === pr.number || (j.branch && j.branch === pr.branch));
    const held = (pr.tickets ?? []).filter((t) => blocked.has(t));
    if (held.length) { alert(`blocked-${pr.number}-${held.join(',')}`, `PR #${pr.number} names ${held.join(', ')}, marked blocked: left alone`); continue; }
    if (pr.ci === 'red') { alert(`ci-red-${pr.number}-${pr.head}`, `PR #${pr.number} CI is red`); continue; }

    const reviews = mine.filter((j) => j.kind === 'review');
    const finished = reviews.filter(okEnded).sort((a, b) => a.ended.localeCompare(b.ended));
    const latest = finished[finished.length - 1];
    const sameHead = (h) => !h || !pr.head || h === pr.head; // an unknown head counts as the same
    const review = (reviewer) => {
      if (pr.ci === 'green') actions.push({ type: 'review', reviewer, pr: pr.number, branch: pr.branch, tickets: pr.tickets, head: pr.head ?? null });
    };
    if (reviews.some((j) => ACTIVE.has(j.state))) continue; // a review under way
    // Backend first, then frontend (runtime.md, "Autopilot"): the PR merges when both said merge.
    const needed = pr.reviewers?.length ? pr.reviewers : ['backend'];
    if (!latest) { review(needed[0]); continue; }
    if (!latest.verdict && !sameHead(latest.head)) { review(reviewerOf(latest)); continue; }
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
        // At most two fix rounds per PR (W7); a resume is part of its round, a cancelled one is not.
        const rounds = mine.filter((j) => j.kind === 'fix' && j.pr === pr.number && !j.resume_of && j.state !== 'cancelled');
        if (rounds.length >= 2) {
          alert(`fix-cap-${pr.number}`, `PR #${pr.number}: two fix rounds and the review still says fix first (head ${pr.head ?? 'unknown'}); no merge, waiting for the coordinator`);
          continue;
        }
        if (okFixes.length === 1) alert(`fix-nopush-${pr.number}-${reviewed}`, `PR #${pr.number}: the fix round ended without moving the reviewed head ${reviewed ?? '(unknown)'}; one more fix round, no merge`);
        actions.push({ type: 'fix', pr: pr.number, branch: pr.branch, tickets: pr.tickets, review: latest.id, head: reviewed ?? pr.head ?? null });
        continue;
      }
    }
    // Fix forward: the coordinator names one PR that may merge while integration CI is red.
    const devOk = devCi === 'green' || (devCi === 'red' && fixForward === pr.number);
    const missing = needed.find((k) => !finished.some((r) => reviewerOf(r) === k && r.verdict));
    if (missing) { review(missing); continue; }
    // A merge verdict holds for the head it reviewed. A head that moved since, with no fix round
    // or catch-up of this PR ending ok after that review, is an unreviewed push: review it again.
    if (latest.verdict === 'merge' && latest.head && pr.head && latest.head !== pr.head
      && !mine.some((j) => (j.kind === 'fix' || j.kind === 'catchup') && okEnded(j) && j.ended > latest.ended)) {
      review(reviewerOf(latest));
      continue;
    }
    if (merged || pr.ci !== 'green' || !devOk) continue;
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
    // `head` is the head this pass checked (CI, review, overlap); the merge is refused if it moved.
    actions.push({ type: 'merge', pr: pr.number, branch: pr.branch, tickets: pr.tickets, head: pr.head ?? null });
    merged = true;
  }
  return actions;
}

export const DEFAULT_TICKET_ID = '[A-Z][A-Z0-9]+-\\d+|T\\d+';

/**
 * Ticket ids a PR names. A first body line `Tickets: A, B` (batches write it) is the list;
 * else the ids in the title and the first body line; else the first id in the branch name
 * (upper-cased). `pattern` is the project's `runtime.ticket_id_pattern`.
 */
export function ticketsOf(pr, pattern = DEFAULT_TICKET_ID) {
  const idRe = () => new RegExp(`(?<![A-Za-z0-9])(?:${pattern})(?![A-Za-z0-9])`, 'g');
  const first = (pr.body ?? '').split('\n')[0].trim();
  const listed = /^tickets:\s*(.*)$/i.exec(first);
  if (listed) {
    const ids = listed[1].split(/[\s,]+/).filter((x) => x && new RegExp(`^(?:${pattern})$`).test(x));
    if (ids.length) return [...new Set(ids)];
  }
  const found = new Set([...(pr.title.match(idRe()) ?? []), ...(first.match(idRe()) ?? [])]);
  if (found.size === 0 && pr.branch) {
    const m = String(pr.branch).toUpperCase().match(idRe());
    if (m) found.add(m[0]);
  }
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
