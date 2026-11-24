// Heavy-work lanes and test slots with an owner and a lease (runtime.md, "Lanes and slots";
// backlog B14). In the field run a lock with no owner was held 48 minutes while Docker would
// not start, 84 minutes by a frozen builder, and dead builders left stale locks behind.

import fs from 'node:fs';
import path from 'node:path';

/** Try to take a lane. Returns true when taken. */
export function acquire(dir, owner, now = new Date()) {
  try {
    fs.mkdirSync(dir);
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ ...owner, started: now.toISOString(), renewed: now.toISOString() }) + '\n');
  return true;
}

/** Renew a lane's lease; only its owner may. */
export function renew(dir, job, now = new Date()) {
  const o = readOwner(dir);
  if (!o || o.job !== job) throw new Error(`${dir} is not held by ${job}`);
  o.renewed = now.toISOString();
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify(o) + '\n');
}

/** Release a lane; only its owner may (a builder once removed another session's lock). */
export function release(dir, job) {
  const o = readOwner(dir);
  if (o && o.job !== job) throw new Error(`${dir} is held by ${o.job}, not ${job}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

export function readOwner(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Is a held lane stale? Its owner process is gone, or the lease ran out.
 * A lane with no owner file is stale once it is older than the lease (a crash between mkdir and write).
 */
export function isStale(dir, { alive, leaseS, now }) {
  const o = readOwner(dir);
  if (!o) {
    const age = (now - fs.statSync(dir).mtimeMs) / 1000;
    return age > leaseS;
  }
  if (o.pid && !alive(o.pid)) return true;
  return (now - Date.parse(o.renewed)) / 1000 > leaseS;
}
