// Guard mode schedules (runtime.md, "Schedules"; decision 2026-11-24, "Runs outside work
// hours"). The machinery works at any hour; only messages to the owner wait.

function minutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** Minutes since midnight in an IANA time zone (or the system zone when tz is null). */
export function localMinutes(now, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz ?? undefined });
  const [h, m] = f.format(now).split(':').map(Number);
  return (h % 24) * 60 + m;
}

/** True when `now` falls inside "HH:MM-HH:MM" (which may wrap past midnight). */
export function inQuietHours(now, window, tz = null) {
  if (!window) return false;
  const [a, b] = window.split('-').map(minutes);
  const t = localMinutes(now, tz);
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

/** May this message reach the owner now? Alerts inside quiet hours wait for the digest. */
export function mayNotify(guard, now, tz = null) {
  return guard.mode !== 'quiet' || !inQuietHours(now, guard.quiet_hours, tz);
}

/** Idle: nothing queued, running or waiting on CI. Report schedules then slow down. */
export function isIdle(jobs, openPrs) {
  const active = jobs.some((j) => j.state === 'queued' || j.state === 'running' || j.state === 'parked');
  return !active && openPrs === 0;
}
