#!/usr/bin/env node
// scrub-notebook: the secret scrub for NotebookEdit (P4, W12). scrub-writes
// (hooks/scrub/) scrubs Write and Edit into the run folder; NotebookEdit also writes file
// content (tools reference: Edit(...) rules cover Edit, Write and NotebookEdit), so a cell
// written into the run folder gets the same treatment: its `new_source` is scrubbed and
// the call goes on with the scrubbed text (updatedInput, no permissionDecision). It reuses
// the scrub hook's run-folder rules and output, so the two can't disagree.
//
// Event: PreToolUse. Matcher: NotebookEdit. Fails closed: invalid JSON, a missing or
// wrong-typed field, or any error blocks with exit 2.

import path from 'node:path';
import { scrub, loadDomainPatterns } from '../../scripts/scrub.mjs';
import { isProtectedPath, protectedRoots, defaultDeps } from '../scrub/handler.mjs';
import { runHook } from '../scrub/run.mjs';
import { FIELD_CWD, FIELD_TOOL_INPUT, FIELD_TOOL_NAME, WRITE_FIELDS } from './constants.mjs';
import { isEntry } from './run.mjs';

const NAME = 'scrub-notebook';
const TOOL = 'NotebookEdit';

export function handle(payload, deps) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('the payload is not a JSON object');
  const tool = payload[FIELD_TOOL_NAME];
  const input = payload[FIELD_TOOL_INPUT];
  if (typeof tool !== 'string') throw new Error('the payload has no tool_name');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('the payload has no tool_input object');
  if (tool !== TOOL) return { decision: 'allow' };

  const f = WRITE_FIELDS[TOOL];
  const file = input[f.path];
  if (typeof file !== 'string' || file === '') throw new Error(`${TOOL} tool_input.${f.path} is missing or not a string`);
  const text = input[f.text];
  // A cell delete carries no text; any other edit must.
  if (text === undefined && input.edit_mode === 'delete') return { decision: 'allow' };
  if (typeof text !== 'string') throw new Error(`${TOOL} tool_input.${f.text} is missing or not a string`);

  const cwd = typeof payload[FIELD_CWD] === 'string' && payload[FIELD_CWD] ? payload[FIELD_CWD] : deps.cwd();
  const abs = path.resolve(cwd, file);
  if (!isProtectedPath(abs, protectedRoots(cwd, deps))) return { decision: 'allow' };
  const r = scrub(text, { extra: loadDomainPatterns(deps) });
  if (r.report.length === 0) return { decision: 'allow' };
  const ids = [...new Set(r.report.map((x) => x.id))].join(', ');
  return {
    decision: 'rewrite',
    updatedInput: { ...input, [f.text]: r.text },
    context: `${NAME}: ${r.report.length} secret${r.report.length === 1 ? '' : 's'} (${ids}) redacted from the ${TOOL} to ${abs}; the cell holds [REDACTED:<pattern>] markers instead. Keep secrets out of evidence and logs.`,
  };
}

export { defaultDeps };

if (isEntry(import.meta.url)) runHook(NAME, handle, defaultDeps);
