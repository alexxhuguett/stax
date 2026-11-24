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

/**
 * Idle: nothing queued, running, stopped (waiting for /ax:resume) or waiting on CI. Report
 * schedules then slow down, and the build's idle step may clean up; a stopped run is not idle,
 * so cleanup never takes its worktrees.
 */
export function isIdle(jobs, openPrs) {
  const active = jobs.some((j) => ['queued', 'running', 'parked', 'stopped'].includes(j.state));
  return !active && openPrs === 0;
}

/** The wall-clock parts of `date` in a time zone (system zone when tz is null). */
function wallParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz ?? undefined, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second) };
}

/** The UTC time of a wall-clock time in a time zone. */
function fromWall(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (t) => { const w = wallParts(new Date(t), tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - t; };
  const first = guess - offset(guess);
  return new Date(guess - offset(first));
}

/**
 * When a usage limit resets, from the report's reset text ("3pm", "3:40pm", "15:40", or an
 * ISO time): today in the time zone `tz` (the system zone when null), tomorrow when that time
 * has already passed. Null when the text is not a time.
 */
export function resetDate(text, now, tz = null) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(t)) {
    const ms = Date.parse(t);
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  const m = /^(\d{1,2})(?::([0-5]\d))?\s*([ap]m)?$/i.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  } else if (h > 23 || m[2] === undefined) {
    return null; // a bare "3" is not a time
  }
  try {
    const w = wallParts(now, tz);
    let at = fromWall(w.y, w.mo, w.d, h, mi, tz);
    if (at <= now) at = fromWall(w.y, w.mo, w.d + 1, h, mi, tz);
    return at;
  } catch {
    return null; // an unknown time zone
  }
}
