// Briefs are validated when queued (runtime.md, "Job record"; backlog B18). In the field run
// text substitution produced two empty briefs, a reviewer told to diff the wrong PR three
// times, and an audit brief that would have overwritten the previous audit's folder.

const PLACEHOLDER_RE = /\{\{[^}]*\}\}|<TODO>|\bTBD\b|\bXXX\b/;

/**
 * Problems with a brief for a job, as strings; empty when it may be queued.
 * @param {string} text
 * @param {{pr?: number|null, branch?: string|null, tickets?: string[]}} job
 * @param {{exists?: (p: string) => boolean}} deps
 */
export function briefProblems(text, job, deps = {}) {
  const p = [];
  if (typeof text !== 'string' || text.trim().length < 40) {
    p.push('brief is empty or too short to act on');
    return p;
  }
  const ph = PLACEHOLDER_RE.exec(text);
  if (ph) p.push(`brief still holds a placeholder: ${ph[0]}`);
  if (job.pr) {
    const named = [...text.matchAll(/(?:PR|pull request)\s*#(\d+)/gi)].map((m) => Number(m[1]));
    const other = named.filter((n) => n !== job.pr);
    if (named.length && !named.includes(job.pr)) p.push(`brief names PR #${other[0]}, the job is for #${job.pr}`);
  }
  if (job.branch && /\bbranch\b/i.test(text) && !text.includes(job.branch)) {
    p.push(`brief names a branch but not the job's branch ${job.branch}`);
  }
  for (const t of job.tickets ?? []) {
    if (!text.includes(t)) p.push(`brief does not name ticket ${t}`);
  }
  const out = /(?:write|save)[^\n]{0,60}?(?:into|to|in)\s+`([^`]+\/)`/i.exec(text);
  if (out && deps.exists && deps.exists(out[1])) p.push(`brief writes into an existing folder: ${out[1]}`);
  return p;
}

/** The brief of a job that resumes another (runtime.md, "A result counts only if ..."). */
export function resumingBrief(job, briefPath, reason) {
  const lines = [
    `RESUMING ${job.id}: the previous run stopped (${reason}). Continue the same work.`,
    '',
    `1. Read the original brief in full: ${briefPath}`,
  ];
  if (job.worktree) {
    lines.push(`2. Work in the same worktree: ${job.worktree}. If it is missing, recreate it from the branch \`${job.branch}\`.`);
    lines.push('3. Read `git status` and `git log` there first. Continue from where it stopped; do not redo committed work.');
  } else {
    lines.push('2. Check what was already done (files, PR, tickets) before doing anything; do not redo it.');
  }
  lines.push('', 'Everything else in the original brief still applies, including its final report format.');
  return lines.join('\n') + '\n';
}
