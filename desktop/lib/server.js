// The same little web server the tablet runs (LocalServer.java): /app/* = the page, /media?k&u = a video file
// from your folders (with Range, so the player can seek), /file?k&p = a file the app made (frames, copies, PDFs).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', '3gp': 'video/3gpp', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8',
  csv: 'text/csv', zip: 'application/zip', gz: 'application/gzip', wasm: 'application/wasm',
};
const mimeFor = n => MIME[(path.extname(n).slice(1) || '').toLowerCase()] || 'application/octet-stream';

/** Is `p` inside `root` (after resolving)? */
function inside(root, p) {
  const r = path.resolve(root) + path.sep, f = path.resolve(p);
  return f.startsWith(r);
}

function sendFile(req, res, file, type) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
    const size = st.size, range = req.headers.range;
    const h = { 'Content-Type': type || mimeFor(file), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    let start = 0, end = size - 1, code = 200;
    const m = range && /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      if (m[1] === '' && m[2] !== '') { start = Math.max(0, size - +m[2]); }
      else { start = +m[1] || 0; if (m[2] !== '') end = Math.min(size - 1, +m[2]); }
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
      code = 206; h['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    h['Content-Length'] = end - start + 1;
    res.writeHead(code, h);
    if (req.method === 'HEAD') { res.end(); return; }
    const s = fs.createReadStream(file, { start, end });
    s.on('error', () => res.destroy());
    req.on('close', () => s.destroy());
    s.pipe(res);
  });
}

/**
 * start({ webDir, filesDir, extra }) -> Promise<{ port, token, close }>
 * extra: { '/path': absDir } more static folders (e.g. the speech engine files).
 */
function start({ webDir, filesDir, extra = {} }) {
  const token = crypto.randomBytes(16).toString('hex');
  const srv = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url, 'http://127.0.0.1'); } catch (e) { res.writeHead(400); res.end(); return; }
    const p = decodeURIComponent(u.pathname);
    if (p.startsWith('/app/')) {
      const f = path.join(webDir, p.slice(5));
      if (!inside(webDir, f)) { res.writeHead(403); res.end(); return; }
      return sendFile(req, res, f);
    }
    for (const [pre, dir] of Object.entries(extra)) {
      if (p.startsWith(pre + '/')) {
        const f = path.join(dir, p.slice(pre.length + 1));
        if (!inside(dir, f)) { res.writeHead(403); res.end(); return; }
        return sendFile(req, res, f);
      }
    }
    if (u.searchParams.get('k') !== token) { res.writeHead(403); res.end('bad key'); return; }
    if (p === '/media') {
      const f = u.searchParams.get('u') || '';
      // a video is any file path the page got from a folder you picked; only video/image files are served
      if (!/\.(mp4|mov|m4v|3gp|jpe?g|png)$/i.test(f)) { res.writeHead(403); res.end(); return; }
      return sendFile(req, res, f);
    }
    if (p === '/file') {
      const rel = u.searchParams.get('p') || '', f = path.join(filesDir, rel);
      if (!inside(filesDir, f)) { res.writeHead(403); res.end(); return; }
      return sendFile(req, res, f);
    }
    res.writeHead(404); res.end();
  });
  return new Promise((resolve, reject) => {
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, token, close: () => srv.close() }));
  });
}

module.exports = { start, mimeFor, inside };
