// A tiny web app for the make-verifier tests: an orders page and a health check.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

// Test harness only (see tests/make-verifier/helpers.mjs): record this pid so a test can
// always stop the app, and exit as soon as any process of the test run that started it
// (the test process or any ancestor of it, listed in FIXTURE_WATCH_PIDS) is gone.
const pidDir = process.env.FIXTURE_PID_DIR;
const pidFile = pidDir ? path.join(pidDir, String(process.pid)) : null;
if (pidFile) fs.writeFileSync(pidFile, '');
process.on('exit', () => { if (pidFile) fs.rmSync(pidFile, { force: true }); });
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
const watched = String(process.env.FIXTURE_WATCH_PIDS ?? '').split(',').map(Number).filter((p) => p > 1);
if (watched.length > 0) {
  setInterval(() => {
    const r = spawnSync('ps', ['-o', 'pid=,stat=', '-p', watched.join(',')], { encoding: 'utf8' });
    if (r.error || r.stdout === undefined) return; // cannot tell: keep running
    const live = new Set(r.stdout.trim().split('\n').map((l) => l.trim().split(/\s+/)).filter(([, st]) => st && !st.startsWith('Z')).map(([p]) => Number(p)));
    if (watched.some((p) => !live.has(p))) process.exit(0);
  }, 500).unref();
}

const port = Number(process.env.PORT);
if (!port) {
  console.error('PORT is not set');
  process.exit(1);
}

http
  .createServer((req, res) => {
    if (req.url === '/health') {
      res.end('ok');
      return;
    }
    // Answers 200 only to the test token the helpers loaded into this app's environment.
    if (req.url === '/whoami') {
      const token = process.env.TEST_API_TOKEN;
      res.statusCode = token && req.headers.authorization === `Bearer ${token}` ? 200 : 401;
      res.end(res.statusCode === 200 ? 'test user' : 'unauthorized');
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(`<h1>Orders</h1><p>database ${process.env.DB_NAME}</p>`);
  })
  .listen(port, () => console.log(`listening on ${port}`));
