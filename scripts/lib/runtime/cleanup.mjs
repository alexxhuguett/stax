// Cleanup (runtime.md, "Cleanup"; decision 2026-11-24). A worktree is freed when its PR is
// merged or closed and no live job uses it; old briefs that mention it do not pin it, and dead
// jobs never do. In the field run dead and finished briefs pinned about 20 worktrees. A
// stopped job, and a superseded one nothing resumed yet, are live work: /ax:resume continues
// them from that worktree, uncommitted files included.

/**
 * Which worktrees may be removed.
 * @param {object[]} worktrees {path, branch, head, protected}
 * @param {object[]} jobs runtime job records
 * @param {(wt: object) => {prState: string|null, headInDev: boolean, dirty: boolean, unpushed: boolean, inUse: boolean}} facts
 * @returns {{remove: object[], keep: {wt: object, why: string}[]}}
 */
export function worktreeCandidates(worktrees, jobs, facts) {
  const remove = [];
  const keep = [];
  const resumed = new Set(jobs.map((j) => j.resume_of).filter(Boolean));
  const live = jobs.filter((j) => ['running', 'queued', 'parked', 'stopped'].includes(j.state)
    || (j.state === 'superseded' && !resumed.has(j.resume_of ?? j.id) && !resumed.has(j.id)));
  for (const wt of worktrees) {
    if (wt.protected) { keep.push({ wt, why: 'protected' }); continue; }
    const user = live.find((j) => (j.worktree && samePath(j.worktree, wt.path)) || (j.branch && j.branch === wt.branch));
    if (user) { keep.push({ wt, why: `job ${user.id} (${user.state})` }); continue; }
    const f = facts(wt);
    if (f.inUse) { keep.push({ wt, why: 'a process uses it' }); continue; }
    if (f.dirty) { keep.push({ wt, why: 'uncommitted or untracked files' }); continue; }
    if (f.unpushed) { keep.push({ wt, why: 'unpushed commits' }); continue; }
    if (!(f.headInDev || f.prState === 'MERGED' || f.prState === 'CLOSED')) { keep.push({ wt, why: `PR ${f.prState ?? 'none'}` }); continue; }
    remove.push(wt);
  }
  return { remove, keep };
}

function samePath(a, b) {
  const n = (p) => p.replace(/\/+$/, '');
  return n(a) === n(b);
}

/** Parse `git worktree list --porcelain`. */
export function parseWorktreeList(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), branch: null, head: null, bare: false, detached: false }; out.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'bare') cur.bare = true;
    else if (line === 'detached') cur.detached = true;
  }
  return out;
}

/** Job outputs older than keepDays, by their record's `ended` time. */
export function staleOutputs(jobs, keepDays, now) {
  const limit = now.getTime() - keepDays * 86400000;
  return jobs.filter((j) => j.ended && Date.parse(j.ended) < limit && !['queued', 'running', 'parked'].includes(j.state));
}
