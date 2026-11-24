#!/usr/bin/env node
// The owner's review page (decision 2026-11-24, "The frontend gate is the owner's review
// page"; docs/contracts/evidence.md, "Backend and frontend"). Builds a static page with the
// design and the app side by side per screen, serves it on this machine only so the owner's
// verdicts are saved next to it, and reads those verdicts back for the coordinator.
//
// Command line:
//   node review-page.mjs build --manifest <screens.json> --out <review folder> --since <ISO time>
//       Validates the manifest, checks every image is inside the review folder and was
//       written at or after --since (fresh shots for this review, never older ones), then
//       writes <out>/index.html and <out>/screens.json. Prints the page path.
//   node review-page.mjs serve --dir <review folder> [--port <n>]
//       Serves the folder on 127.0.0.1 (port 0 = any free port; the default) and saves the
//       owner's verdicts, posted by the page, to <dir>/verdicts.json. Prints the URL, then
//       runs until stopped.
//   node review-page.mjs read --dir <review folder> [--file <verdicts.json>]
//       Prints one line per screen ("<id> <right|change|unsure|waiting> <ticket>: <note>"),
//       then "review: complete" (exit 0) or "review: waiting on <n> screen(s)" (exit 1).
//       --file reads a verdicts file the owner downloaded from a page opened without the
//       server.
// Exit 2: bad usage or invalid input, with one line on stderr.
//
// Accepted grammar:
//   screen id     ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, unique in the manifest
//   image path    a relative path inside the review folder: no "..", no leading "/",
//                 characters [A-Za-z0-9._/-] only, ending in .png, .jpg, .jpeg or .webp
//   verdict       right | change | unsure; a "change" needs a note (what to change)
//   note          text of at most 2000 characters

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const IMAGE_RE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+\.(?:png|jpe?g|webp)$/;
export const VERDICTS = ['right', 'change', 'unsure'];
const NOTE_MAX = 2000;
const TEXT_MAX = 300;

export class ReviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReviewError';
  }
}
const fail = (m) => {
  throw new ReviewError(m);
};
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneLine = (v, where, { optional = false } = {}) => {
  if (optional && (v === undefined || v === null)) return null;
  if (typeof v !== 'string' || v.trim() === '' || /[\r\n]/.test(v) || v.length > TEXT_MAX) fail(`${where}: one line of text, at most ${TEXT_MAX} characters`);
  return v;
};
const image = (v, where) => {
  if (typeof v !== 'string' || !IMAGE_RE.test(v)) fail(`${where}: a relative image path inside the review folder (.png, .jpg or .webp; no "..")`);
  return v;
};

/** Validates the manifest; returns it in canonical form. */
export function validateManifest(m) {
  if (!isObj(m)) fail('manifest: must be a JSON object with "title" and "screens"');
  for (const k of Object.keys(m)) if (!['title', 'demo', 'screens'].includes(k)) fail(`manifest: unknown key "${k}"`);
  const title = oneLine(m.title, 'title');
  const demo = m.demo === undefined || m.demo === null ? null : oneLine(m.demo, 'demo');
  if (demo !== null && !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]+)?(?:\/\S*)?$/.test(demo)) fail('demo: a local http URL (http://127.0.0.1:<port>/...) or null');
  if (!Array.isArray(m.screens) || m.screens.length === 0) fail('screens: a non-empty list');
  const seen = new Set();
  const screens = m.screens.map((s, i) => {
    const w = `screens[${i}]`;
    if (!isObj(s)) fail(`${w}: must be an object`);
    for (const k of Object.keys(s)) if (!['id', 'name', 'ticket', 'language', 'design', 'app', 'frames', 'try', 'note'].includes(k)) fail(`${w}: unknown key "${k}"`);
    if (typeof s.id !== 'string' || !ID_RE.test(s.id)) fail(`${w}.id: lowercase letters, digits and single "-" only`);
    if (seen.has(s.id)) fail(`${w}.id: "${s.id}" is used twice`);
    seen.add(s.id);
    const frames = s.frames === undefined ? [] : s.frames;
    if (!Array.isArray(frames)) fail(`${w}.frames: a list of image paths`);
    return {
      id: s.id,
      name: oneLine(s.name, `${w}.name`),
      ticket: oneLine(s.ticket, `${w}.ticket`),
      language: oneLine(s.language, `${w}.language`, { optional: true }),
      design: s.design === null ? null : image(s.design, `${w}.design`),
      app: image(s.app, `${w}.app`),
      frames: frames.map((f, j) => image(f, `${w}.frames[${j}]`)),
      try: oneLine(s.try, `${w}.try`, { optional: true }),
      note: oneLine(s.note, `${w}.note`, { optional: true }),
    };
  });
  return { title, demo, screens };
}

/** Every image of the manifest exists in `dir` as a regular file written at or after `since`. */
export function checkImages(manifest, dir, since) {
  const t = Date.parse(since);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(String(since)) || Number.isNaN(t)) fail(`--since: an ISO time such as 2026-11-24T10:00:00Z, got "${since}"`);
  const realDir = fs.realpathSync(dir);
  for (const s of manifest.screens) {
    for (const rel of [s.design, s.app, ...s.frames].filter(Boolean)) {
      const p = path.join(dir, rel);
      let st;
      try {
        st = fs.lstatSync(p);
      } catch {
        fail(`${s.id}: ${rel} is missing from ${dir}`);
      }
      if (!st.isFile()) fail(`${s.id}: ${rel} is not a regular file`);
      const real = fs.realpathSync(p);
      if (!real.startsWith(realDir + path.sep)) fail(`${s.id}: ${rel} is outside the review folder`);
      if (st.mtimeMs < t) fail(`${s.id}: ${rel} was taken before ${since}; take a fresh shot for this review`);
    }
  }
}

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The page. All text is escaped; the screens' data is embedded as JSON for the script. */
export function renderPage(manifest) {
  const cards = manifest.screens.map((s) => {
    const design = s.design ? `<img src="${esc(s.design)}" alt="Design: ${esc(s.name)}">` : '<p class="none">No design for this screen.</p>';
    const frames = s.frames.length ? `<div class="frames">${s.frames.map((f, i) => `<img src="${esc(f)}" alt="Frame ${i + 1}">`).join('')}</div>` : '';
    const radios = VERDICTS.map((v) => `<label><input type="radio" name="v-${esc(s.id)}" value="${v}"> ${v}</label>`).join(' ');
    return `<section class="screen" id="s-${esc(s.id)}">
<h2>${esc(s.name)} <small>${esc(s.ticket)}${s.language ? ` · ${esc(s.language)}` : ''}</small></h2>
${s.try ? `<p class="try">Try it: ${esc(s.try)}</p>` : ''}${s.note ? `<p class="note">Verifier: ${esc(s.note)}</p>` : ''}
<div class="pair"><figure><figcaption>Design</figcaption>${design}</figure><figure><figcaption>App (fresh)</figcaption><img src="${esc(s.app)}" alt="App: ${esc(s.name)}"></figure></div>
${frames}
<fieldset><legend>Your verdict</legend>${radios}
<textarea data-id="${esc(s.id)}" maxlength="${NOTE_MAX}" placeholder="Note (required for change)"></textarea></fieldset>
</section>`;
  });
  const data = JSON.stringify(manifest.screens.map((s) => s.id)).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(manifest.title)}</title>
<style>
:root{--bg:#fff;--fg:#1a1a1a;--muted:#666;--line:#ddd}
@media (prefers-color-scheme: dark){:root{--bg:#161616;--fg:#eee;--muted:#aaa;--line:#333}}
body{margin:0 auto;max-width:1400px;padding:16px;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
.screen{border-top:1px solid var(--line);padding:16px 0}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media (max-width:800px){.pair{grid-template-columns:1fr}}
figure{margin:0}figcaption,small,.none,.note,.try{color:var(--muted)}
img{max-width:100%;border:1px solid var(--line)}
.frames{display:flex;gap:4px;overflow-x:auto}.frames img{max-height:180px}
fieldset{border:1px solid var(--line);margin-top:8px}textarea{width:100%;min-height:3em;box-sizing:border-box}
#bar{position:sticky;top:0;background:var(--bg);padding:8px 0;border-bottom:1px solid var(--line)}
</style></head><body>
<div id="bar"><strong>${esc(manifest.title)}</strong>${manifest.demo ? ` · <a href="${esc(manifest.demo)}">Open the demo</a>` : ''}
<button id="save">Save verdicts</button> <span id="status"></span></div>
${cards.join('\n')}
<script>
const ids = ${data};
function collect() {
  const out = {};
  for (const id of ids) {
    const v = document.querySelector('input[name="v-' + id + '"]:checked');
    const note = document.querySelector('textarea[data-id="' + id + '"]').value.trim();
    if (v) out[id] = { verdict: v.value, note };
  }
  return { screens: out, saved: new Date().toISOString() };
}
document.getElementById('save').onclick = async () => {
  const body = collect();
  const st = document.getElementById('status');
  for (const [id, r] of Object.entries(body.screens)) if (r.verdict === 'change' && !r.note) { st.textContent = 'A "change" needs a note: ' + id; return; }
  if (location.protocol === 'http:') {
    const res = await fetch('verdicts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    st.textContent = res.ok ? 'Saved ' + Object.keys(body.screens).length + ' of ' + ids.length + ' screen(s).' : 'Not saved: ' + await res.text();
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }));
    a.download = 'verdicts.json';
    a.click();
    st.textContent = 'Downloaded verdicts.json; give its path to the coordinator.';
  }
};
</script>
</body></html>
`;
}

/** Validates posted or saved verdicts against the screens. Returns the canonical form. */
export function validateVerdicts(v, screenIds) {
  if (!isObj(v) || !isObj(v.screens)) fail('verdicts: a JSON object with "screens"');
  const out = {};
  for (const [id, r] of Object.entries(v.screens)) {
    if (!screenIds.includes(id)) fail(`verdicts: "${id}" is not a screen of this review`);
    if (!isObj(r) || !VERDICTS.includes(r.verdict)) fail(`verdicts.${id}: verdict must be right, change or unsure`);
    const note = r.note === undefined || r.note === null ? '' : r.note;
    if (typeof note !== 'string' || note.length > NOTE_MAX) fail(`verdicts.${id}: note must be text of at most ${NOTE_MAX} characters`);
    if (r.verdict === 'change' && note.trim() === '') fail(`verdicts.${id}: a "change" needs a note saying what to change`);
    out[id] = { verdict: r.verdict, note: note.trim() };
  }
  return { screens: out, saved: typeof v.saved === 'string' ? v.saved : null };
}

function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`${what} ${file}: ${err.code === 'ENOENT' ? 'not found' : `not valid JSON (${err.message})`}`);
  }
}

export function build({ manifest: manifestFile, out, since }) {
  const m = validateManifest(readJson(manifestFile, 'manifest'));
  if (!fs.existsSync(out) || !fs.statSync(out).isDirectory()) fail(`--out ${out}: the review folder must exist and hold the shots`);
  checkImages(m, out, since);
  fs.writeFileSync(path.join(out, 'screens.json'), JSON.stringify(m, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'index.html'), renderPage(m));
  return path.join(out, 'index.html');
}

/** Lines for the coordinator and whether every screen has a verdict. */
export function read({ dir, file }) {
  const m = validateManifest(readJson(path.join(dir, 'screens.json'), 'screens'));
  const ids = m.screens.map((s) => s.id);
  const vfile = file ?? path.join(dir, 'verdicts.json');
  const v = fs.existsSync(vfile) ? validateVerdicts(readJson(vfile, 'verdicts'), ids) : { screens: {} };
  const lines = m.screens.map((s) => {
    const r = v.screens[s.id];
    const note = r && r.note ? r.note.replace(/\s+/g, ' ') : '';
    return `${s.id} ${r ? r.verdict : 'waiting'} ${s.ticket}${note ? `: ${note}` : ''}`;
  });
  const waiting = ids.filter((id) => !v.screens[id]).length;
  lines.push(waiting ? `review: waiting on ${waiting} screen(s)` : 'review: complete');
  return { lines, complete: waiting === 0 };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** The local server: serves files of `dir` and saves posted verdicts. Never listens beyond 127.0.0.1. */
export function createServer(dir) {
  const root = fs.realpathSync(dir);
  return http.createServer((req, res) => {
    const send = (code, body, type = 'text/plain; charset=utf-8') => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/verdicts') {
        let body = '';
        req.on('data', (c) => {
          body += c;
          if (body.length > 1_000_000) req.destroy();
        });
        req.on('end', () => {
          try {
            const ids = validateManifest(readJson(path.join(root, 'screens.json'), 'screens')).screens.map((s) => s.id);
            let parsed;
            try {
              parsed = JSON.parse(body);
            } catch {
              fail('verdicts: not valid JSON');
            }
            const v = validateVerdicts(parsed, ids);
            const tmp = path.join(root, `.verdicts-${process.pid}.tmp`);
            fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n');
            fs.renameSync(tmp, path.join(root, 'verdicts.json'));
            send(200, 'saved');
          } catch (err) {
            send(400, err.message);
          }
        });
        return;
      }
      if (req.method !== 'GET') return send(405, 'only GET and POST /verdicts');
      const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).slice(1);
      if (rel.split('/').includes('..') || rel.startsWith('.') || rel.includes('/.')) return send(404, 'not found');
      const p = path.join(root, rel);
      if (!fs.existsSync(p) || !fs.statSync(p).isFile() || !fs.realpathSync(p).startsWith(root + path.sep)) return send(404, 'not found');
      send(200, fs.readFileSync(p), TYPES[path.extname(p).toLowerCase()] ?? 'application/octet-stream');
    } catch {
      send(400, 'bad request');
    }
  });
}

function opts(argv, allowed) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!k.startsWith('--') || !allowed.includes(k.slice(2))) fail(`unknown option "${k}" (allowed: ${allowed.map((a) => `--${a}`).join(', ')})`);
    if (argv[i + 1] === undefined || argv[i + 1] === '') fail(`${k} needs a value`);
    if (Object.hasOwn(o, k.slice(2))) fail(`${k} is given twice`);
    o[k.slice(2)] = argv[i + 1];
  }
  return o;
}
const need = (o, k) => o[k] ?? fail(`--${k} is required`);

export function main(argv, out = console.log) {
  const [cmd, ...rest] = argv;
  if (cmd === 'build') {
    const o = opts(rest, ['manifest', 'out', 'since']);
    out(build({ manifest: need(o, 'manifest'), out: need(o, 'out'), since: need(o, 'since') }));
    return 0;
  }
  if (cmd === 'read') {
    const o = opts(rest, ['dir', 'file']);
    const r = read({ dir: need(o, 'dir'), file: o.file });
    r.lines.forEach((l) => out(l));
    return r.complete ? 0 : 1;
  }
  if (cmd === 'serve') {
    const o = opts(rest, ['dir', 'port']);
    const dir = need(o, 'dir');
    if (!fs.existsSync(path.join(dir, 'index.html'))) fail(`${dir} has no index.html; build the page first`);
    const port = o.port === undefined ? 0 : Number(o.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port: a whole number from 0 to 65535');
    const server = createServer(dir);
    server.listen(port, '127.0.0.1', () => out(`review page: http://127.0.0.1:${server.address().port}/`));
    return null;
  }
  fail(`unknown command "${cmd ?? ''}" (build, serve, read)`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    const code = main(process.argv.slice(2));
    if (code !== null) process.exit(code);
  } catch (err) {
    process.stderr.write(`review-page: ${err instanceof ReviewError ? err.message : err.stack || err}\n`);
    process.exit(2);
  }
}
