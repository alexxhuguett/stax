// A job's result counts only if the job ended normally (runtime.md, "A result counts only if
// the job ended normally"). In the field run an API-error report was once counted as a
// finished fix round and a PR merged with its finding open.

const AUTH_RE = /failed to authenticate|login (has )?(expired|reached its time limit)|please run \/login|invalid api key|oauth token/i;
const LIMIT_RE = /(hit your|reached your|usage) ?\S* ?limit|rate limit|5-hour limit|weekly limit/i;
const NETWORK_RE = /ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network (error|is unreachable)|fetch failed|connection error/i;
const API_ERROR_RE = /^(api error|error:|request failed|overloaded)/i;

/**
 * Classify a headless session's report.
 * @param {string|null} text the raw contents of out/<id>.json, or null when missing
 * @returns {{outcome: 'ok'|'auth'|'limit'|'network'|'error'|'empty', result: string, resetsAt: string|null, resetsTz: string|null, cost_usd: number|null, turns: number|null, duration_ms: number|null}}
 */
export function classifyReport(text) {
  const none = { result: '', resetsAt: null, resetsTz: null, cost_usd: null, turns: null, duration_ms: null };
  if (text === null || text === undefined || text.trim() === '') return { outcome: 'empty', ...none };
  let d;
  try {
    d = JSON.parse(text);
  } catch {
    const head = text.slice(0, 500);
    return { outcome: kindOf(head) ?? 'error', ...none, result: head };
  }
  if (d === null || typeof d !== 'object') return { outcome: 'error', ...none };
  const result = typeof d.result === 'string' ? d.result : '';
  const base = {
    result,
    resetsAt: resetTime(result),
    resetsTz: resetZone(result),
    cost_usd: typeof d.total_cost_usd === 'number' ? d.total_cost_usd : null,
    turns: Number.isInteger(d.num_turns) ? d.num_turns : null,
    duration_ms: Number.isInteger(d.duration_ms) ? d.duration_ms : null,
  };
  const head = result.slice(0, 300);
  const kind = kindOf(head);
  if (kind) return { outcome: kind, ...base };
  if (d.is_error === true || d.subtype && d.subtype !== 'success') return { outcome: 'error', ...base };
  if (API_ERROR_RE.test(head.trim())) return { outcome: 'error', ...base };
  if (result.trim() === '') return { outcome: 'empty', ...base };
  return { outcome: 'ok', ...base };
}

function kindOf(head) {
  if (AUTH_RE.test(head)) return 'auth';
  if (LIMIT_RE.test(head)) return 'limit';
  if (NETWORK_RE.test(head)) return 'network';
  return null;
}

/** "resets 3pm", "resets at 15:40", "resets 2026-11-20T15:40Z" -> the text after "resets", or null. */
function resetTime(result) {
  const m = /resets?\s+(?:at\s+)?([0-9][^\s·,.)]*(?:\s?[ap]m)?)/i.exec(result.slice(0, 400));
  return m ? m[1] : null;
}

/** "resets 3pm (Europe/Amsterdam)" -> the time zone named after the reset time, or null. */
function resetZone(result) {
  const m = /resets?\s+(?:at\s+)?[0-9][^()\n]{0,20}\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+|UTC)\)/i.exec(result.slice(0, 400));
  return m ? m[1] : null;
}

/**
 * The verdict of a review: its first non-empty line, matched exactly (case-insensitive, trimmed,
 * markdown emphasis and trailing punctuation allowed): "merge" -> 'merge', "fix first" or
 * "fix-first" -> 'fix'. Anything else is no verdict (null), never a merge: a review that said
 * "Not ready to merge" was once read as merge.
 */
export function reviewVerdict(result) {
  const first = String(result ?? '').split('\n').map((l) => l.trim()).find((l) => l !== '');
  if (!first) return null;
  const word = first.toLowerCase()
    .replace(/^#+\s*/, '')
    .replace(/^[*_`]+|[*_`]+$/g, '')
    .replace(/[.!:;,]+$/, '')
    .replace(/^[*_`]+|[*_`]+$/g, '')
    .trim();
  if (word === 'merge') return 'merge';
  if (word === 'fix first' || word === 'fix-first') return 'fix';
  return null;
}
