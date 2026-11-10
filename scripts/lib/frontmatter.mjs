// Split a Markdown file into YAML frontmatter (stax YAML subset) and body.
//
// The file must start with a line "---" and the frontmatter ends at the next
// line "---". Errors carry the line number in the whole file.

import { parseYaml } from './yaml.mjs';

export class FrontmatterError extends Error {
  constructor(line, message) {
    super(`line ${line}: ${message}`);
    this.name = 'FrontmatterError';
    this.line = line;
    this.reason = message;
  }
}

/**
 * @param {string} text the whole Markdown file
 * @returns {{ data: Record<string, unknown>, body: string, bodyLine: number }}
 *   data: the parsed frontmatter mapping ({} when empty); body: the text after the
 *   closing "---" line; bodyLine: the file line number where the body starts.
 * @throws {FrontmatterError} when the frontmatter is missing, unterminated or not a mapping
 * @throws {YamlError} when the frontmatter is outside the stax YAML subset
 */
export function parseFrontmatter(text) {
  const src = String(text).replace(/^﻿/, '');
  const lines = src.split('\n');
  const isMarker = (l) => l.replace(/\r$/, '').trimEnd() === '---';
  if (!isMarker(lines[0] ?? '')) {
    throw new FrontmatterError(1, 'missing frontmatter: the file must start with a "---" line');
  }
  const close = lines.findIndex((l, i) => i > 0 && isMarker(l));
  if (close === -1) {
    throw new FrontmatterError(1, 'unterminated frontmatter: no closing "---" line');
  }
  // CRLF files: drop the "\r" of each line, or the YAML reader sees a control character.
  const yaml = lines.slice(1, close).map((l) => l.replace(/\r$/, '')).join('\n');
  const data = parseYaml(yaml, { startLine: 2 });
  if (data !== null && (typeof data !== 'object' || Array.isArray(data))) {
    throw new FrontmatterError(2, 'frontmatter must be a mapping of "key: value" lines');
  }
  return {
    data: data ?? {},
    body: lines.slice(close + 1).join('\n'),
    bodyLine: close + 2,
  };
}
