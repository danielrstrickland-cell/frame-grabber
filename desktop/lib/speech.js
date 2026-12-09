// Offline speech on the PC (Speech.java): the same small Vosk model, run by vosk-browser in a hidden window.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MODEL_URL = 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip';

function paths(filesDir) {
  return { dir: path.join(filesDir, 'vosk-model'), tgz: path.join(filesDir, 'vosk-model.tar.gz') };
}
function ready(filesDir) {
  const p = paths(filesDir);
  return fs.existsSync(p.tgz) && (fs.existsSync(path.join(p.dir, 'am', 'final.mdl')) || fs.existsSync(path.join(p.dir, 'conf', 'model.conf')));
}

/** A tar.gz of a folder inside one top folder (vosk-browser drops the first part of every path, like the published model files). */
function tarGz(dir, out) {
  const blocks = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(d, e.name), name = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { blocks.push(header(name + '/', 0, '5')); walk(full, name); }
      else if (e.isFile()) {
        const data = fs.readFileSync(full);
        blocks.push(header(name, data.length, '0'), data);
        const pad = (512 - (data.length % 512)) % 512;
        if (pad) blocks.push(Buffer.alloc(pad));
      }
    }
  };
  function header(name, size, type) {
    const h = Buffer.alloc(512);
    let prefix = '';
    if (Buffer.byteLength(name) > 100) { const cut = name.lastIndexOf('/', 154); prefix = name.slice(0, cut); name = name.slice(cut + 1); }
    h.write(name, 0, 100, 'utf8');
    h.write(type === '5' ? '0000755\0' : '0000644\0', 100);
    h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(size.toString(8).padStart(11, '0') + '\0', 124);
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write('ustar\0', 257); h.write('00', 263);
    if (prefix) h.write(prefix, 345, 155, 'utf8');
    let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  }
  blocks.push(header('model/', 0, '5'));
  walk(dir, 'model');
  blocks.push(Buffer.alloc(1024));
  fs.writeFileSync(out, zlib.gzipSync(Buffer.concat(blocks), { level: 6 }));
}

function unzip(zipFile, to) {
  const yauzl = require('yauzl');
  return new Promise((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true }, (err, z) => {
      if (err) return reject(err);
      z.readEntry();
      z.on('entry', e => {
        let name = e.fileName; const slash = name.indexOf('/');
        if (slash >= 0) name = name.slice(slash + 1); // drop the top folder
        if (!name || name.includes('..')) { z.readEntry(); return; }
        const f = path.join(to, name);
        if (/\/$/.test(e.fileName)) { fs.mkdirSync(f, { recursive: true }); z.readEntry(); return; }
        fs.mkdirSync(path.dirname(f), { recursive: true });
        z.openReadStream(e, (e2, rs) => {
          if (e2) return reject(e2);
          const ws = fs.createWriteStream(f);
          rs.pipe(ws); ws.on('finish', () => z.readEntry()); ws.on('error', reject);
        });
      });
      z.on('end', resolve);
      z.on('error', reject);
    });
  });
}

/** Downloads and installs the model (about 40 MB). fetchFn = Electron's net.fetch (uses the PC's proxy settings). */
async function download(filesDir, onPct, fetchFn) {
  const p = paths(filesDir), tmp = path.join(filesDir, 'vosk.zip'), staging = path.join(filesDir, 'vosk-staging');
  const r = await (fetchFn || fetch)(MODEL_URL);
  if (!r.ok) throw new Error('Download failed (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0;
  const out = fs.createWriteStream(tmp);
  let got = 0, last = -1;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(Buffer.from(value))) await new Promise(res => out.once('drain', res));
    const pct = total ? Math.floor(got * 90 / total) : 0;
    if (pct !== last) { last = pct; onPct(pct); }
  }
  await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  await unzip(tmp, staging);
  fs.rmSync(tmp, { force: true });
  await install(filesDir, staging);
  onPct(100);
}

/** Puts an unpacked model folder in place (also used by the tests with a model from elsewhere). */
async function install(filesDir, folder) {
  const p = paths(filesDir);
  tarGz(folder, p.tgz + '.part');
  fs.rmSync(p.dir, { recursive: true, force: true });
  fs.renameSync(folder, p.dir);
  fs.renameSync(p.tgz + '.part', p.tgz);
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** "unit four oh six" / "unit 406" / "four hundred six" -> "406" (Speech.unitFrom). */
function unitFrom(text) {
  if (!text) return null;
  const t = ' ' + text.toLowerCase() + ' ';
  const at = t.indexOf(' unit ');
  const tail = at >= 0 ? t.slice(at + 6) : t;
  const w = tail.trim().split(/\s+/);
  let digits = '';
  for (let i = 0; i < w.length && digits.length < 4; i++) {
    const s = w[i];
    let d = ONES.indexOf(s);
    if (s === 'oh' || s === 'o') d = 0;
    if (s === 'ten') { digits += '10'; continue; }
    if (s === 'hundred') {
      if (digits.length === 1) {
        if (i + 1 < w.length) {
          const nx = w[i + 1], nd = ONES.indexOf(nx);
          if (nx === 'ten') { digits += '10'; i++; continue; }
          if (nd >= 0) { digits += '0' + nd; i++; continue; }
        }
        digits += '00';
      }
      continue;
    }
    if (/^\d{1,4}$/.test(s)) { digits += s; continue; }
    if (d >= 0) digits += d;
    else if (digits.length > 0) break;
  }
  return digits.length >= 3 ? digits : null;
}

module.exports = { ready, download, install, unitFrom, paths, tarGz, MODEL_URL };
