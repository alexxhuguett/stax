// The owner's review page: build (fresh shots only, escaped text), the local server that
// saves verdicts, and reading them back for the coordinator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateManifest,
  validateVerdicts,
  build,
  read,
  renderPage,
  createServer,
  IMAGE_RE,
  ID_RE,
} from '../../skills/verify-ticket/scripts/review-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../../skills/verify-ticket/scripts/review-page.mjs');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function folder() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stax-review-')));
  fs.mkdirSync(path.join(dir, 'shots'));
  for (const f of ['a-design.png', 'a-app.png', 'b-app.png', 'b-f1.png', 'b-f2.png']) fs.writeFileSync(path.join(dir, 'shots', f), PNG);
  return dir;
}
const manifest = () => ({
  title: 'Review ACME-12 and ACME-14',
  demo: 'http://127.0.0.1:4400/',
  screens: [
    { id: 'orders-en', name: 'Orders <list>', ticket: 'ACME-12', language: 'en', design: 'shots/a-design.png', app: 'shots/a-app.png', try: 'open /orders' },
    { id: 'empty-state', name: 'Empty state', ticket: 'ACME-14', design: null, app: 'shots/b-app.png', frames: ['shots/b-f1.png', 'shots/b-f2.png'] },
  ],
});
function writeManifest(dir, m = manifest()) {
  const f = path.join(dir, 'manifest.json');
  fs.writeFileSync(f, JSON.stringify(m));
  return f;
}
const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('the accepted grammar: screen ids and image paths', () => {
  for (const ok of ['a', 'orders-en', 'x1-2']) assert.ok(ID_RE.test(ok), ok);
  for (const bad of ['', 'A', 'a_b', '-a', 'a-', 'a--b', 'a b', 'é']) assert.ok(!ID_RE.test(bad), bad);
  for (const ok of ['a.png', 'shots/a-1.jpg', 'x/y/z.webp', 'a.jpeg']) assert.ok(IMAGE_RE.test(ok), ok);
  for (const bad of ['/abs.png', '../a.png', 'a/../b.png', 'a/..', 'a.gif', 'a b.png', 'a.png\n', 'shots/a.PNG.txt', '']) assert.ok(!IMAGE_RE.test(bad), bad);
});

test('a bad manifest is refused with the field named', () => {
  const cases = [
    [{ ...manifest(), extra: 1 }, /unknown key "extra"/],
    [{ ...manifest(), screens: [] }, /non-empty list/],
    [{ ...manifest(), demo: 'https://example.org/' }, /local http URL/],
    [{ ...manifest(), screens: [manifest().screens[0], manifest().screens[0]] }, /used twice/],
    [{ ...manifest(), screens: [{ ...manifest().screens[0], app: '../x.png' }] }, /screens\[0\]\.app/],
    [{ ...manifest(), screens: [{ ...manifest().screens[0], name: 'a\nb' }] }, /screens\[0\]\.name/],
  ];
  for (const [m, re] of cases) assert.throws(() => validateManifest(m), re);
});

test('build writes the page and refuses old, missing or outside shots', () => {
  const dir = folder();
  const since = new Date(Date.now() - 60_000).toISOString();
  assert.equal(build({ manifest: writeManifest(dir), out: dir, since }), path.join(dir, 'index.html'));
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /Orders &lt;list&gt;/, 'text is escaped');
  assert.doesNotMatch(html, /Orders <list>/);
  assert.match(html, /src="shots\/a-design\.png"/);
  assert.match(html, /No design for this screen/);
  assert.match(html, /Open the demo/);
  assert.ok(fs.existsSync(path.join(dir, 'screens.json')));

  const later = new Date(Date.now() + 60_000).toISOString();
  assert.throws(() => build({ manifest: writeManifest(dir), out: dir, since: later }), /taken before .*fresh shot/);
  assert.throws(() => build({ manifest: writeManifest(dir), out: dir, since: 'yesterday' }), /--since/);
  fs.rmSync(path.join(dir, 'shots', 'b-f2.png'));
  assert.throws(() => build({ manifest: writeManifest(dir), out: dir, since }), /b-f2\.png is missing/);
  const outside = folder();
  fs.writeFileSync(path.join(dir, 'shots', 'b-f2.png'), PNG);
  fs.rmSync(path.join(dir, 'shots', 'b-app.png'));
  fs.symlinkSync(path.join(outside, 'shots', 'b-app.png'), path.join(dir, 'shots', 'b-app.png'));
  assert.throws(() => build({ manifest: writeManifest(dir), out: dir, since }), /not a regular file|outside the review folder/);
});

test('a script in a screen name cannot run on the page', () => {
  const m = validateManifest({ ...manifest(), screens: [{ ...manifest().screens[0], name: '</script><script>alert(1)</script>' }] });
  const html = renderPage(m);
  assert.equal(html.match(/<script>/g).length, 1, 'only the page script');
});

test('verdicts: right, change with a note, unsure; anything else refused', () => {
  const ids = ['orders-en', 'empty-state'];
  assert.deepEqual(validateVerdicts({ screens: { 'orders-en': { verdict: 'right' } } }, ids).screens, { 'orders-en': { verdict: 'right', note: '' } });
  assert.throws(() => validateVerdicts({ screens: { 'orders-en': { verdict: 'change', note: ' ' } } }, ids), /needs a note/);
  assert.throws(() => validateVerdicts({ screens: { 'orders-en': { verdict: 'ok' } } }, ids), /right, change or unsure/);
  assert.throws(() => validateVerdicts({ screens: { other: { verdict: 'right' } } }, ids), /not a screen/);
  assert.throws(() => validateVerdicts([], ids), /"screens"/);
});

test('read reports waiting screens, then complete', () => {
  const dir = folder();
  build({ manifest: writeManifest(dir), out: dir, since: new Date(Date.now() - 60_000).toISOString() });
  let r = read({ dir });
  assert.equal(r.complete, false);
  assert.deepEqual(r.lines, ['orders-en waiting ACME-12', 'empty-state waiting ACME-14', 'review: waiting on 2 screen(s)']);
  const file = path.join(dir, 'downloaded.json');
  fs.writeFileSync(file, JSON.stringify({ screens: { 'orders-en': { verdict: 'right' }, 'empty-state': { verdict: 'change', note: 'Bigger\nbutton' } } }));
  r = read({ dir, file });
  assert.equal(r.complete, true);
  assert.deepEqual(r.lines, ['orders-en right ACME-12', 'empty-state change ACME-14: Bigger button', 'review: complete']);
  const c = cli('read', '--dir', dir, '--file', file);
  assert.equal(c.status, 0);
  assert.equal(cli('read', '--dir', dir).status, 1);
});

test('the server serves the page, saves valid verdicts and refuses the rest', async () => {
  const dir = folder();
  build({ manifest: writeManifest(dir), out: dir, since: new Date(Date.now() - 60_000).toISOString() });
  const server = createServer(dir);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Save verdicts/);
    assert.equal((await fetch(`${base}/shots/a-app.png`)).status, 200);
    assert.equal((await fetch(`${base}/..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await fetch(`${base}/.verdicts-1.tmp`)).status, 404);
    const bad = await fetch(`${base}/verdicts`, { method: 'POST', body: JSON.stringify({ screens: { 'orders-en': { verdict: 'change' } } }) });
    assert.equal(bad.status, 400);
    assert.ok(!fs.existsSync(path.join(dir, 'verdicts.json')), 'nothing saved on a refused post');
    const ok = await fetch(`${base}/verdicts`, { method: 'POST', body: JSON.stringify({ screens: { 'orders-en': { verdict: 'unsure', note: 'colour?' } } }) });
    assert.equal(ok.status, 200);
    assert.deepEqual(read({ dir }).lines.slice(0, 1), ['orders-en unsure ACME-12: colour?']);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('bad usage exits 2 with one line', () => {
  for (const args of [[], ['nope'], ['build', '--manifest'], ['read', '--dir', '/x', '--dir', '/y'], ['build', '--out', '/x']]) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
    assert.match(r.stderr, /^review-page: /);
  }
});
