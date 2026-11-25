// Lint rules for skills/<name>/SKILL.md (see docs/conventions.md, "Skills").
// Each problem is { file, line, severity: 'error' | 'warning', message }, with
// `file` relative to the repo root and using forward slashes.

import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.mjs';

export const LIMITS = {
  descriptionChars: 1024,
  targetLines: 150,
  maxLines: 500,
};

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const USE_WHEN_RE = /\buse when\b/i;

/**
 * Lint every skills/<name>/SKILL.md under `root`.
 * @returns {{ skills: number, problems: Array<{file: string, line: number, severity: string, message: string}> }}
 */
export function lintSkills(root) {
  const skillsDir = path.join(root, 'skills');
  const problems = [];
  if (!fs.existsSync(skillsDir)) return { skills: 0, problems };
  const folders = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  for (const folder of folders) {
    problems.push(...lintSkill(root, folder));
  }
  return { skills: folders.length, problems };
}

export function lintSkill(root, folder) {
  const rel = `skills/${folder}/SKILL.md`;
  const abs = path.join(root, 'skills', folder, 'SKILL.md');
  const problems = [];
  const report = (line, severity, message) => problems.push({ file: rel, line, severity, message });

  if (!fs.existsSync(abs)) {
    report(1, 'error', 'missing SKILL.md in a skill folder');
    return problems;
  }
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();

  // Size: an error above the hard limit, a warning above the target.
  if (lines.length > LIMITS.maxLines) {
    report(LIMITS.maxLines + 1, 'error', `SKILL.md is ${lines.length} lines; the limit is ${LIMITS.maxLines} (move detail into reference files)`);
  } else if (lines.length > LIMITS.targetLines) {
    report(LIMITS.targetLines + 1, 'warning', `SKILL.md is ${lines.length} lines; aim for about ${LIMITS.targetLines} (move detail into reference files)`);
  }

  // Frontmatter.
  let data = null;
  try {
    ({ data } = parseFrontmatter(text));
  } catch (err) {
    report(err.line ?? 1, 'error', err.reason ?? err.message);
  }
  if (data) {
    const keyLine = (key) => {
      const i = lines.findIndex((l, idx) => idx > 0 && new RegExp(`^${key}:`).test(l));
      return i === -1 ? 1 : i + 1;
    };
    const { name, description } = data;
    if (typeof name !== 'string' || name === '') {
      report(keyLine('name'), 'error', 'frontmatter has no "name"');
    } else if (!NAME_RE.test(name)) {
      report(keyLine('name'), 'error', `name "${name}" must use only lowercase letters, digits and hyphens`);
    } else if (name !== folder) {
      report(keyLine('name'), 'error', `name "${name}" does not match its folder "${folder}"`);
    }
    if (typeof description !== 'string' || description.trim() === '') {
      report(keyLine('description'), 'error', 'frontmatter has no "description"');
    } else {
      const chars = [...description].length;
      if (chars > LIMITS.descriptionChars) {
        report(keyLine('description'), 'error', `description is ${chars} characters; the limit is ${LIMITS.descriptionChars}`);
      }
      if (!USE_WHEN_RE.test(description)) {
        report(keyLine('description'), 'error', 'description has no "Use when" clause saying when to use the skill');
      }
    }
  }

  // Relative links must point to files that exist.
  const dir = path.dirname(abs);
  for (const { line, target } of relativeLinks(lines)) {
    if (!fs.existsSync(path.resolve(dir, target))) {
      report(line, 'error', `link target "${target}" does not exist`);
    }
  }

  // A skill that asks the owner questions names the question tool (docs/conventions.md,
  // "Asking the owner"), on a line marked as Claude-Code-specific.
  const asking = firstFileWith(dir, RECOMMENDED);
  if (asking && !hasMarkedLine(lines, QUESTION_TOOL)) {
    const where = path.relative(dir, asking).split(path.sep).join('/');
    report(1, 'error', `skill asks the owner questions ("${RECOMMENDED}" in ${where}) but SKILL.md has no ${QUESTION_TOOL} line marked <!-- cc -->`);
  }
  return problems;
}

export const RECOMMENDED = '(Recommended)';
export const QUESTION_TOOL = 'AskUserQuestion';

/** The first .md file under `dir` (sorted, recursive, SKILL.md first) containing `needle`, or null. */
function firstFileWith(dir, needle) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) files.push(p);
    }
  };
  walk(dir);
  files.sort((x, y) => (path.basename(y) === 'SKILL.md' && path.dirname(y) === dir) - (path.basename(x) === 'SKILL.md' && path.dirname(x) === dir));
  return files.find((f) => fs.readFileSync(f, 'utf8').includes(needle)) ?? null;
}

/** True when a line containing `word` ends in `<!-- cc -->` or sits inside a cc block. */
export function hasMarkedLine(lines, word) {
  let inBlock = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === '<!-- cc:begin -->') inBlock = true;
    else if (line === '<!-- cc:end -->') inBlock = false;
    else if (line.includes(word) && (inBlock || line.endsWith(' <!-- cc -->'))) return true;
  }
  return false;
}

/**
 * Relative Markdown link targets with their line numbers. Skips fenced code
 * blocks, inline code, URLs with a scheme, absolute paths and in-page anchors;
 * drops "#fragment" and "?query" from targets.
 */
export function relativeLinks(lines) {
  const out = [];
  let fence = null;
  lines.forEach((raw, idx) => {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fenceMatch) {
      const mark = fenceMatch[1];
      if (fence === null) fence = mark[0];
      else if (mark[0] === fence) fence = null;
      return;
    }
    if (fence !== null) return;
    const line = raw.replace(/(`+)[^`]*?\1/g, '');
    const targets = [];
    for (const m of line.matchAll(/!?\[[^\]]*\]\(([^)]*)\)/g)) targets.push(m[1]);
    const def = /^\s{0,3}\[[^\]]+\]:\s*(\S+)/.exec(line);
    if (def) targets.push(def[1]);
    for (const t of targets) {
      const target = cleanTarget(t);
      if (target) out.push({ line: idx + 1, target });
    }
  });
  return out;
}

function cleanTarget(raw) {
  let t = raw.trim();
  if (t.startsWith('<')) t = t.slice(1, t.indexOf('>') === -1 ? undefined : t.indexOf('>'));
  else t = t.split(/\s+/)[0];
  if (!t || t.startsWith('#') || t.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(t)) return null;
  t = t.replace(/[?#].*$/, '');
  if (!t) return null;
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
}
