// A tiny web app for the make-verifier tests: an orders page and a health check.
import http from 'node:http';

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
