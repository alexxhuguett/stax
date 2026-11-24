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
 * Is a held lane stale? The lease ran out, its job's record says the job is not running, or a
 * recorded pid is gone. The owner is a job, not a process: an agent's Bash tool runs the CLI
 * from a short-lived shell, so a lane owned by that shell's pid was reaped at the next tick.
 * A job id with no record (a coordinator's own id) is held by the lease alone.
 * A lane with no owner file is stale once it is older than the lease (a crash between mkdir and write).
 * @param {{alive: (pid: number) => boolean, jobState?: (id: string) => string|null, leaseS: number, now: number}} o
 */
export function isStale(dir, { alive, jobState = () => null, leaseS, now }) {
  const o = readOwner(dir);
  if (!o) {
    const age = (now - fs.statSync(dir).mtimeMs) / 1000;
    return age > leaseS;
  }
  if ((now - Date.parse(o.renewed)) / 1000 > leaseS) return true;
  const state = o.job ? jobState(o.job) : null;
  if (state !== null && state !== 'running') return true;
  return Boolean(o.pid) && !alive(o.pid);
}
