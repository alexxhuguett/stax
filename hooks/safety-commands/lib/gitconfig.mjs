// Reads a repository's remotes from git's own config files, without running git, so the
// repo-limits hook can resolve an implicit remote (`git push`, `gh pr list`) to the
// repository it really reaches. Covers what decides that: remote.<name>.url/pushurl,
// branch.<b>.remote/pushRemote, remote.pushDefault, url.<base>.insteadOf and
// pushInsteadOf, in the repo, worktree, global and system config files, following
// include and includeIf paths (all of them, whatever their condition: a superset only
// makes the check stricter).

import path from 'node:path';

export class GitConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GitConfigError';
  }
}

/** The branch checked out in a git dir, or null when HEAD is detached. */
export function headBranch(gitDir, deps) {
  const head = deps.readFile(path.join(gitDir, 'HEAD'));
  if (head === null) return null;
  const m = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(head);
  return m ? m[1] : null;
}

/** Parse one config file (and its includes) into entries { section, sub, key, value }. */
function readConfig(file, deps, home, out, depth, seen) {
  if (depth > 10 || seen.has(file)) return;
  seen.add(file);
  const text = deps.readFile(file);
  if (text === null) return;
  const lines = text.replace(/\\\r?\n/g, '').split(/\r?\n/);
  let section = null;
  let sub = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const m = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]\s*(.*)$/.exec(line);
      if (!m) throw new GitConfigError(`${file}: can't read the section line "${line}"`);
      const name = m[1].toLowerCase();
      if (m[2] !== undefined) { section = name; sub = m[2].replace(/\\(.)/g, '$1'); }
      else if (name.includes('.')) { section = name.slice(0, name.indexOf('.')); sub = name.slice(name.indexOf('.') + 1); }
      else { section = name; sub = null; }
      const rest = m[3].trim();
      if (rest && !rest.startsWith('#') && !rest.startsWith(';')) parseEntry(rest);
      continue;
    }
    parseEntry(line);
  }

  function parseEntry(line) {
    if (section === null) throw new GitConfigError(`${file}: a setting outside any section`);
    const m = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (!m) throw new GitConfigError(`${file}: can't read the line "${line}"`);
    const key = m[1].toLowerCase();
    const value = m[2] === undefined ? 'true' : unquote(m[2]);
    out.push({ section, sub, key, value });
    if ((section === 'include' || section === 'includeif') && key === 'path') {
      let p = value;
      if (p.startsWith('~/')) p = path.join(home, p.slice(2));
      readConfig(path.resolve(path.dirname(file), p), deps, home, out, depth + 1, seen);
    }
  }
}

function unquote(v) {
  let out = '';
  let quoted = false;
  for (let i = 0; i < v.length; i += 1) {
    const c = v[i];
    if (c === '"') { quoted = !quoted; continue; }
    if (c === '\\' && i + 1 < v.length) {
      const n = v[++i];
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n;
      continue;
    }
    if (!quoted && (c === '#' || c === ';')) break;
    out += c;
  }
  return out.trim();
}

/**
 * Load every config file that applies to a repo: system, global, the repo's common
 * config and the worktree config. Returns a reader over the entries.
 */
export function loadRepoConfig(dirs, deps) {
  const env = deps.env || {};
  const home = deps.homedir || '';
  const files = ['/etc/gitconfig'];
  if (env.GIT_CONFIG_GLOBAL) files.push(env.GIT_CONFIG_GLOBAL);
  else {
    files.push(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config'));
    files.push(path.join(home, '.gitconfig'));
  }
  if (dirs) {
    files.push(path.join(dirs.commonDir, 'config'));
    files.push(path.join(dirs.gitDir, 'config.worktree'));
  }
  const entries = [];
  const seen = new Set();
  for (const f of files) readConfig(f, deps, home, entries, 0, seen);
  return {
    entries,
    /** All values of section.sub.key, in file order. */
    all(section, sub, key) {
      return entries.filter((e) => e.section === section && e.sub === sub && e.key === key.toLowerCase()).map((e) => e.value);
    },
    /** The last value (git's "last one wins"), or null. */
    get(section, sub, key) {
      const v = this.all(section, sub, key);
      return v.length ? v[v.length - 1] : null;
    },
    remoteNames() {
      return [...new Set(entries.filter((e) => e.section === 'remote' && e.sub !== null).map((e) => e.sub))];
    },
    /** Apply url.<base>.insteadOf (or pushInsteadOf for pushes), longest match first. */
    rewrite(url, push) {
      const pick = (key) => {
        let best = null;
        for (const e of entries) {
          if (e.section !== 'url' || e.sub === null || e.key !== key) continue;
          if (url.startsWith(e.value) && (!best || e.value.length > best.value.length)) best = e;
        }
        return best;
      };
      const hit = (push && pick('pushinsteadof')) || pick('insteadof');
      return hit ? hit.sub + url.slice(hit.value.length) : url;
    },
  };
}
