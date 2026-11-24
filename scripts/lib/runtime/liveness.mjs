// Liveness and status words (runtime.md, "Liveness and status"). In the field run a dashboard
// showed 10 builders when 4 ran because pids are reused, and "13 tickets being built" alarmed
// the owner when most were queued or in review.

/** True when a process command line is a headless agent session. */
export function isAgentCommand(cmd) {
  if (typeof cmd !== 'string') return false;
  return /^(\S*\/)?claude(\s|$)/.test(cmd.trim());
}

/** Grade a job from its state, process and last activity (ms since epoch). */
export function grade(job, { alive, lastActivity, now }) {
  if (job.state === 'finished') return 'finished';
  if (job.state !== 'running') return job.state;
  if (!alive) return 'stopped';
  const idleMin = (now - (lastActivity ?? Date.parse(job.started))) / 60000;
  if (idleMin >= 45) return 'stalled';
  if (idleMin >= 15) return 'quiet';
  return 'working';
}

/**
 * The five owner-facing words for a ticket (tickets.md, "What the owner sees"). `t`: the stored
 * `state` plus facts from the runtime and the code host: `building` (a live job builds it),
 * `built` (pushed, no live build job), `inReview` (a review started on its PR, or a fix round).
 * A blocked or paused ticket shows the word of where its work is; the state becomes a mark.
 */
export function statusWord(t) {
  if (['merged', 'taste pending'].includes(t.state)) return 'Done';
  if (t.inReview) return 'In review';
  if (t.building) return 'In progress';
  if (t.built) return 'Built';
  if (t.state === 'verifying') return 'Built'; // pushed, no review started yet
  if (t.state === 'in progress') return 'In progress';
  return 'Not started'; // proposed, approved, and blocked, paused or dropped before any work
}

/** Marks shown next to the word. */
export function marks(t, g) {
  const m = [];
  for (const s of ['taste pending', 'blocked', 'paused', 'dropped']) if (t.state === s) m.push(s);
  if (g === 'stalled' || g === 'stopped') m.push(g);
  return m;
}

/** True when wall-clock time jumped past what the loop interval explains (the machine slept). */
export function slept(prevTickMs, nowMs, intervalMs) {
  return prevTickMs !== null && nowMs - prevTickMs > Math.max(intervalMs * 3, 5 * 60000);
}
