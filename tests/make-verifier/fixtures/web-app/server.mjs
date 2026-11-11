// A tiny web app for the make-verifier tests: an orders page and a health check.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

// Test harness only (see tests/make-verifier/helpers.mjs): record this pid so a test can
// always stop the app, and exit once the test process that started it is gone.
const pidDir = process.env.FIXTURE_PID_DIR;
const pidFile = pidDir ? path.join(pidDir, String(process.pid)) : null;
if (pidFile) fs.writeFileSync(pidFile, '');
const watched = Number(process.env.FIXTURE_WATCH_PID);
process.on('exit', () => { if (pidFile) fs.rmSync(pidFile, { force: true }); });
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
if (watched > 1) {
  setInterval(() => {
    try {
      process.kill(watched, 0);
    } catch (err) {
      if (err.code === 'ESRCH') process.exit(0);
    }
  }, 250).unref();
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
