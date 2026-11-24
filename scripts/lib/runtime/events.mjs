// Events written by the runtime itself (runtime.md, "Events"), so every run can be measured.
// In the field run the event log was written by hand and went almost silent for the last days.

import fs from 'node:fs';
import path from 'node:path';

export const TYPES = ['queue', 'launch', 'end', 'park', 'resume', 'merge', 'review', 'fix', 'catchup', 'alert', 'capacity', 'cleanup', 'account', 'decision', 'handover'];

export function appendEvent(rt, type, text, extra = {}, now = new Date()) {
  if (!TYPES.includes(type)) throw new Error(`unknown event type ${type}`);
  fs.mkdirSync(rt, { recursive: true });
  const line = JSON.stringify({ t: now.toISOString(), type, text, ...extra });
  fs.appendFileSync(path.join(rt, 'events.jsonl'), line + '\n');
}

export function readEvents(rt) {
  const file = path.join(rt, 'events.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l, i) => {
    try {
      return JSON.parse(l);
    } catch {
      throw new Error(`${file}:${i + 1}: malformed event line`);
    }
  });
}
