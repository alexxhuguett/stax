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
    res.setHeader('content-type', 'text/html');
    res.end(`<h1>Orders</h1><p>database ${process.env.DB_NAME}</p>`);
  })
  .listen(port, () => console.log(`listening on ${port}`));
