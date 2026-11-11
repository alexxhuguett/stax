// Shared fixture helpers for the tree tests: plain-files ticket folders, read by both
// /ax:status and /ax:ship's gate, so that one fixture shows whether they agree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const NOW = Date.UTC(2026, 10, 11, 12, 0); // 2026-11-11T12:00Z

/** A fresh scratch root with tickets/ and run/ folders. */
export function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-tree-'));
  fs.mkdirSync(path.join(root, 'tickets'));
  fs.mkdirSync(path.join(root, 'run'));
  fs.writeFileSync(path.join(root, 'run', 'run-log.md'), '# Run log\n2026-11-11T08:00Z run-start P1 go\n');
  return { root, dir: path.join(root, 'tickets'), runFolder: path.join(root, 'run') };
}

/**
 * Writes one ticket file. `o`: state, parent, wave, reason (blocked_reason), extra
 * frontmatter lines (`fm`), `children` (text placed between "## Goal" and "## Done when"),
 * and `after` (text placed after the Children section, in a "## Scope" section).
 */
export function tk(dir, id, o, file = `${id}.md`) {
  const fm = [`id: ${id}`, `title: "T ${id}"`, `state: ${o.state}`, `wave: ${o.wave ?? 1}`];
  if (o.parent) fm.push(`parent: ${o.parent}`);
  fm.push('owns: []', 'blocked_by: []', 'size: S', 'risk: normal', 'taste: false');
  if (o.reason) fm.push(`blocked_reason: "${o.reason}"`);
  fm.push(...(o.fm ?? []));
  const middle = [o.children ?? '', o.after === undefined ? '' : `## Scope\nS\n\n${o.after}\n`].filter(Boolean).join('\n\n');
  const body = `## Goal\nG\n\n${middle ? `${middle}\n\n` : ''}## Done when\n1. x\n\n## Milestone log\n- 2026-11-10 approved\n`;
  fs.writeFileSync(path.join(dir, file), `---\n${fm.join('\n')}\n---\n\n# ${id}: T ${id}\n\n${body}`);
}

export const merged = (dir, ids, parent = 'P1') => ids.forEach((id) => tk(dir, id, { state: 'merged', parent }));
export const parent = (dir, children, o = {}) => tk(dir, o.id ?? 'P1', { state: 'in progress', wave: 0, children, ...o });

/** Options for status's `show` over a scratch root. */
export function statusOpts(s, extra = {}) {
  return {
    tickets: s.dir,
    now: NOW,
    where: { main: s.root, run_folder: s.runFolder, digests: path.join(s.root, 'digests'), digests_setting: 'digests', docs_location: 'repo', budgets: { per_ticket_usd: null, per_ticket_tokens: null } },
    ...extra,
  };
}

/** A hash of every entry under `dir`: path, size, mode, mtime and content. */
export function hashTree(dir) {
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      const st = fs.lstatSync(p);
      h.update(`${p} ${st.size} ${st.mode} ${st.mtimeMs}\n`);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) h.update(fs.readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex');
}
