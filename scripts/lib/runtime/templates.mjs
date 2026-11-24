// Briefs the autopilot queues (runtime.md, "Autopilot"), generated from the job record, never
// by text substitution into another brief. Each points at the ax skill that holds the process.

const COMMON = `Rules: no AI or agent attribution anywhere. Never merge a PR, never force-push, never use
\`--no-verify\` or a bare \`git stash\`, never remove a lane or lock you did not take, never kill a
process you did not start. Test locally only what you changed, inside a test slot (\`node
"\${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" lane take <slot>\`; it is held by this job, from
\`STAX_JOB\`; \`lane release <slot>\` after, pass or fail); CI is the full gate.`;

// The runtime credits this job with a head only from this line, and only while it is still the
// branch head on origin, so a push that lands while the job runs is never taken for its work.
const PUSHED = `Its last line is exactly
\`Pushed: <full SHA of the head you pushed, from git rev-parse HEAD after the push>\`, or
\`Pushed: none\` when you pushed nothing.`;

export function reviewBrief(job, pr) {
  const side = job.reviewer === 'frontend'
    ? `You are the frontend verifier: drive every "done when" item in the real app, take side-by-side
   shots against the design, one keyboard and focus pass. A backend verifier checks the rest.`
    : `You are the backend verifier: write three to six attacks from the rules list and the diff,
   run them (repeat runs for anything timing-dependent), and the tampering check.${job.reviewer === 'backend' ? '' : `
   Frontend changes: drive every "done when" item in the real app, take side-by-side shots
   against the design, one keyboard and focus pass.`}`;
  const where = job.worktree
    ? `Work in the worktree the runtime made for you at \`origin/${job.branch}\`: ${job.worktree}. Do not
   create, move or remove worktrees; the runtime removes this one when you finish.`
    : `Work in a checkout of \`origin/${job.branch}\` that no other session uses; do not edit the branch.`;
  return `You are the independent verifier of PR #${job.pr} (${job.tickets.join(', ') || 'no ticket'}, "${pr.title}"),
branch \`${job.branch}\`, job ${job.id}. Follow the ax \`verify-ticket\` process: read to aim, run to
block. You decide "merge" or "fix first"; you do not merge, push or edit the branch.

1. Read every ticket the PR names (all notes; the owner's notes are decisions), the project's
   rules list and data rules, then the diff (\`gh pr diff ${job.pr}\`). Do not re-run CI's tests;
   read CI's result on the PR.
2. ${side}
3. Only evidence blocks: a failing run, a screenshot or a measurement showing a real problem from
   the ticket's list. A code opinion alone is a note.
4. ${where}

${COMMON}

The first line of your final message is the verdict alone, exactly \`merge\` or \`fix first\`
(anything else counts as no verdict); then findings with file:line and their evidence, blocking
first.
`;
}

export function fixBrief(job, reviewPath) {
  return `You continue ${job.tickets.join(', ') || 'the ticket'} on PR #${job.pr}, branch \`${job.branch}\`
(job ${job.id}). Its independent verification says FIX FIRST; read it in full: ${reviewPath}

1. Worktree: ${job.worktree ?? `create one from \`origin/${job.branch}\``}. First check no other session
   works in it; if one does, stop and say so.
2. Fix every blocking finding, each with a test written first and shown failing. Non-blocking
   findings: fix the one-liners, write off the rest in the PR body with the reason. Never create a
   ticket.
3. Merge the integration branch in only if the code host reports a conflict or your files overlap
   its new commits (merge, never rebase).
4. Targeted tests, push, add a "Review fixes" section to the PR body, watch the PR checks to the
   end and fix any red check.

${COMMON}

Your final message: each finding and its fix with file:line, the push and the CI result. ${PUSHED}
`;
}

export function catchupBrief(job, base) {
  return `Catch-up for PR #${job.pr} (${job.tickets.join(', ') || 'no ticket'}), branch \`${job.branch}\` (job ${job.id}).
The PR passed verification and CI but is behind \`${base}\` with overlapping files, a conflict, or a
change to a risky path. Do not merge any PR.

1. Worktree: ${job.worktree ?? `create one from \`origin/${job.branch}\``}; check no other session works in it.
2. \`git fetch origin\`, then merge \`origin/${base}\` into the branch (a merge commit; never a rebase or
   force-push). Resolve conflicts so both sides' behaviour stays.
3. Run the targeted tests for what the merge touched, push, watch the PR checks to the end; fix
   anything the merge broke.
4. Add a "Catch-up with ${base}" line to the PR body: what overlapped and how you resolved it.

${COMMON}

Your final message: what overlapped, how it was resolved, the push and the CI result. ${PUSHED}
`;
}
