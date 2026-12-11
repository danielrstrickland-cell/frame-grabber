// Every call the page makes to window.Native, done on the PC (Bridge.java). Folders are plain paths here: a "tree"
// is a folder path, a video "uri" is the file's full path, and Drive folder ids are paths in Drive for desktop.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { dialog, shell, app, net } = require('electron');
const ff = require('./ff');
const drive = require('./drive');
const speech = require('./speech');
const { Prep, safe } = require('./prep');
const { inside } = require('./server');

const REPO = 'danielrstrickland-cell/frame-grabber';
const VIDEO = /^(?!\._).*\.(mp4|mov|m4v|3gp)$/i; // not "._name.MOV": the info file a Mac leaves on a card

function makeBridge(ctx) {
  // ctx: { filesDir, win(), event(name, data), server: {port, token}, version, build, webCaps(), stt(pcm, offset) }
  const F = ctx.filesDir;
  const nativeLog = [];
  const logNative = t => { if (nativeLog.length < 50) nativeLog.push(String(t)); };
  const rel2abs = rel => {
    const f = path.join(F, String(rel || ''));
    if (!inside(F, f)) throw new Error('bad path');
    return f;
  };
  const freeBytes = async () => { try { const s = await fs.promises.statfs(F); return s.bavail * s.bsize; } catch (e) { return 64e9; } };
  const prep = new Prep({ filesDir: F, event: ctx.event, webCaps: ctx.webCaps, freeBytes, log: logNative });
  const uploads = new drive.Uploads(F, () => {});

  // ---------- state, with the same safety net as the tablet (fg-39) ----------
  let nextSave = null, saving = false;
  function writeState() {
    if (saving || nextSave == null) return;
    saving = true;
    const j = nextSave; nextSave = null;
    (async () => {
      const tmp = path.join(F, 'state.json.tmp'), dst = path.join(F, 'state.json'), bak = path.join(F, 'state.prev.json');
      try {
        const fh = await fs.promises.open(tmp, 'w');
        try { await fh.writeFile(j, 'utf8'); await fh.sync(); } finally { await fh.close(); }
        try { if ((await fs.promises.stat(dst)).size > 1) { await fs.promises.rm(bak, { force: true }); await fs.promises.rename(dst, bak); } } catch (e) {}
        await fs.promises.rename(tmp, dst);
        dailyCopy(dst);
      } catch (e) { logNative('save failed: ' + e.message); }
      saving = false;
      writeState();
    })();
  }
  function dailyCopy(dst) {
    try {
      const dir = path.join(F, 'states'); fs.mkdirSync(dir, { recursive: true });
      const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const f = path.join(dir, 'state-' + day + '.json');
      if (fs.existsSync(f)) return;
      fs.copyFileSync(dst, f);
      const all = fs.readdirSync(dir).filter(n => /^state-.*\.json$/.test(n)).sort();
      all.slice(0, Math.max(0, all.length - 7)).forEach(n => { try { fs.unlinkSync(path.join(dir, n)); } catch (e) {} });
    } catch (e) { logNative('daily copy of the state failed: ' + e.message); }
  }

  // ---------- reading tags (QR, then numbers) ----------
  let ocr = null;
  async function ocrWorker() {
    if (ocr) return ocr;
    const { createWorker } = require('tesseract.js');
    // the English data ships with the app: put it where the reader looks first, so it never goes online for it
    const cache = path.join(F, 'ocr'), data = path.join(cache, 'eng.traineddata');
    if (!fs.existsSync(data)) {
      const gz = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int', 'eng.traineddata.gz');
      fs.mkdirSync(cache, { recursive: true });
      fs.writeFileSync(data + '.part', require('zlib').gunzipSync(fs.readFileSync(gz)));
      fs.renameSync(data + '.part', data);
    }
    ocr = createWorker('eng', 1, { cachePath: cache, logger: () => {}, errorHandler: e => logNative('number reader: ' + e) })
      .catch(e => { ocr = null; throw e; });
    return ocr;
  }
  function readQr(img) {
    const jsQR = require('jsqr');
    const hit = jsQR(img.data, img.w, img.h, { inversionAttempts: 'attemptBoth' });
    const t = hit && hit.data;
    return t && t.startsWith('LAPALMA:UNIT:') ? t.slice(13).trim() : null;
  }
  async function scanQr(uri, durMs) {
    let p; try { p = await ff.probe(uri); } catch (e) { return null; }
    for (const t of [300, 800, 1300, 1800, 2500, 3200, 4000, 5000, 6000, 7500, 9000, 11000, 13000]) {
      if (durMs > 0 && t > durMs) break;
      try { const hit = readQr(await ff.rgba(uri, t, p, 1600)); if (hit) return hit; } catch (e) {}
    }
    return null;
  }
  async function scanTag(uri, durMs, valid) {
    const o = {};
    const qr = await scanQr(uri, durMs);
    if (qr) {
      const pr = qr.split(':D');
      o.unit = pr[0].replace(/\D/g, '');
      if (pr.length > 1 && pr[1]) o.drop = pr[1].trim();
      o.src = 'qr';
      return o;
    }
    if (!valid || !valid.length) return o;
    const set = new Set(valid.map(String));
    const w = await ocrWorker();
    for (const t of [500, 1200, 2000, 3000, 4200, 5500, 7000]) {
      if (durMs > 0 && t > durMs) break;
      const jpg = path.join(os.tmpdir(), `fg-ocr-${process.pid}.jpg`);
      try {
        await ff.frame(uri, t, jpg, 1600, false);
        const r = await w.recognize(jpg);
        const all = String(r.data.text || '').replace(/O/g, '0').replace(/o/g, '0');
        const re = /(?<!\d)(\d{3,4})(?!\d)/g; let m;
        while ((m = re.exec(all))) if (set.has(m[1])) { o.unit = m[1]; o.src = 'ocr'; return o; }
      } catch (e) {} finally { try { fs.unlinkSync(jpg); } catch (e) {} }
    }
    return o;
  }

  // ---------- folders ----------
  function walkVideos(dir, rel, depth, out) {
    let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of es) {
      const f = path.join(dir, e.name);
      try {
        if (e.isDirectory()) { if (depth < 6 && !e.name.startsWith('.') && !e.name.startsWith('$')) walkVideos(f, rel + e.name + '/', depth + 1, out); }
        else if (VIDEO.test(e.name)) { const s = fs.statSync(f); out.push({ uri: f, name: e.name, folder: rel, size: s.size, modified: Math.round(s.mtimeMs) }); }
      } catch (x) {}
    }
  }
  const findFile = (tree, folders, name) => {
    const d = drive.folderPath(tree, folders, false);
    if (!d) return null;
    let hit = null; try { hit = fs.readdirSync(d).find(n => n === name); } catch (e) {}
    return hit ? path.join(d, hit) : null;
  };
  async function hashStream(file, algo, ranges) {
    const h = crypto.createHash(algo);
    if (ranges) {
      const fd = await fs.promises.open(file, 'r');
      try { for (const [pos, len] of ranges) { const b = Buffer.alloc(len); const { bytesRead } = await fd.read(b, 0, len, pos); h.update(b.subarray(0, bytesRead)); } }
      finally { await fd.close(); }
      return h.digest('hex');
    }
    await new Promise((res, rej) => fs.createReadStream(file, { highWaterMark: 1 << 20 }).on('data', d => h.update(d)).on('end', res).on('error', rej));
    return h.digest('hex');
  }

  // ---------- Claude/field app sync files in Drive ----------
  const dirIn = (root, folders) => drive.folderPath(root, folders, false);

  // ---------- updates ----------
  async function checkUpdate() {
    const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (r.status !== 200) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub says to try again later' : 'GitHub answered ' + r.status);
    const j = await r.json();
    const tag = j.tag_name || '';
    const o = { have: ctx.build, latest: +(tag.replace(/\D/g, '')) || 0, tag, notes: j.name || '', at: j.published_at || '' };
    (j.assets || []).forEach(a => { if (/\.exe$/i.test(a.name)) { o.url = a.browser_download_url; o.size = a.size; } });
    if (!o.url) o.latest = o.have; // that build has no Windows installer yet
    return o;
  }
  async function getUpdate(url) {
    if (!url || !url.startsWith(`https://github.com/${REPO}/releases/download/`)) throw new Error("not this app's download");
    const dir = path.join(F, 'update'); fs.mkdirSync(dir, { recursive: true });
    const part = path.join(dir, 'Frame-Grabber-Setup.part'), exe = path.join(dir, 'Frame-Grabber-Setup.exe');
    const r = await net.fetch(url);
    if (r.status !== 200) throw new Error('download answered ' + r.status);
    const total = +r.headers.get('content-length') || 0;
    const out = fs.createWriteStream(part);
    let got = 0, last = -1;
    const rd = r.body.getReader();
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise(res => out.once('drain', res));
      const pct = total ? Math.floor(got * 100 / total) : 0;
      if (pct !== last) { last = pct; ctx.event('update', { pct }); }
    }
    await new Promise((res, rej) => out.end(e => e ? rej(e) : res()));
    if (total && got !== total) throw new Error('the download stopped early');
    fs.rmSync(exe, { force: true }); fs.renameSync(part, exe);
    // the installer replaces the app and opens it again; your records stay where they are
    setTimeout(() => {
      require('child_process').spawn(exe, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
      ctx.flush && ctx.flush();
      app.quit();
    }, 600);
    return { mb: got >> 20 };
  }

  // ---------- the PC test (Settings > tablet test) ----------
  async function pcTest(part, a) {
    if (part === 'device') {
      const g = await app.getGPUInfo('basic').catch(() => ({}));
      const gpu = ((g.gpuDevice || []).find(d => d.active) || (g.gpuDevice || [])[0] || {});
      return { maker: 'PC', model: os.hostname(), socMaker: '', soc: (os.cpus()[0] || {}).model || '', ramGb: Math.round(os.totalmem() / 1e9), android: `Windows ${os.release()}`, cores: os.cpus().length, gpu: gpu.vendorId ? `${gpu.vendorId}:${gpu.deviceId}` : '' };
    }
    if (part === 'codecs') {
      const c = ctx.webCaps() || {}, e = await ff.ffCaps();
      return Object.entries(c).map(([k, v]) => ({ name: 'player: ' + k, type: k, enc: false, hw: true, ok: !!v }))
        .concat(e.enc.map(n => ({ name: n, type: 'video/avc', enc: true, hw: !/^lib|mpeg4/.test(n) })));
    }
    if (part === 'storage') {
      const f = path.join(F, 'speedtest.bin'), b = crypto.randomBytes(64 << 20);
      const t0 = Date.now(); const fh = await fs.promises.open(f, 'w'); await fh.writeFile(b); await fh.sync(); await fh.close();
      const w = (64 / ((Date.now() - t0) / 1000));
      const t1 = Date.now(); await fs.promises.readFile(f); const r = 64 / ((Date.now() - t1) / 1000);
      fs.rmSync(f, { force: true });
      const s = await fs.promises.statfs(F);
      return [{ kind: 'app storage', freeGb: Math.round(s.bavail * s.bsize / 1e9), totalGb: Math.round(s.blocks * s.bsize / 1e9), writeMbs: Math.round(w), readMbs: Math.round(r) }];
    }
    if (part === 'drive') {
      drive.checkRoot(a.email || a.root);
      const t0 = Date.now(); const n = drive.folders(a.email || a.root, a.root).length;
      const f = path.join(a.root, '.fg-speed.tmp'), b = crypto.randomBytes(8 << 20);
      const t1 = Date.now(); fs.writeFileSync(f, b); const up = 64 / ((Date.now() - t1) / 1000);
      const t2 = Date.now(); fs.readFileSync(f); const down = 64 / ((Date.now() - t2) / 1000); fs.rmSync(f, { force: true });
      return { tokenMs: 0, listMs: Date.now() - t0, folders: n, upMbps: Math.round(up), downMbps: Math.round(down), note: 'Drive for desktop folder (speeds are to the local folder; Drive syncs after)' };
    }
    if (part === 'video') {
      const p = await ff.probe(a.uri, ctx.webCaps());
      const r = await ff.speedTest(a.uri, p, t => ctx.event('ttest', t));
      r.runs = r.runs.map(x => ({ ...x, name: x.name === 'convert to a sharp 1080p copy picture' ? 'convert: as the app does now' : x.name }));
      r.ownDecoders = [{ asked: "this PC's player", ok: !!p.webPlays }];
      return r;
    }
    throw new Error('unknown part ' + part);
  }

  // ---------- the calls ----------
  const sync = {
    info: () => JSON.stringify({ port: ctx.server.port, token: ctx.server.token, version: ctx.version, device: os.hostname(), platform: 'windows' }),
    loadState: () => {
      for (const name of ['state.json', 'state.prev.json']) {
        const f = path.join(F, name);
        try {
          if (!fs.existsSync(f) || fs.statSync(f).size < 2) continue;
          const j = fs.readFileSync(f, 'utf8'); JSON.parse(j);
          if (name !== 'state.json') logNative('state.json was unreadable; opened the copy before it');
          return j;
        } catch (e) {}
      }
      return '';
    },
    saveState: json => { if (json && json.length > 1) { nextSave = json; writeState(); } },
    toast: msg => ctx.event('__toast', msg),
    deleteFile: rel => { try { fs.unlinkSync(rel2abs(rel)); } catch (e) {} },
    printFile: rel => { shell.openPath(rel2abs(rel)); },
    openFile: rel => { shell.openPath(rel2abs(rel)); },
    uploadStatus: () => JSON.stringify(uploads.summary()),
    retryUploads: () => uploads.retryFailed(),
    setWifiOnly: () => {},
    speechReady: () => speech.ready(F),
    nvOpen: id => setTimeout(() => ctx.event('nv', { type: 'error', id, msg: 'no phone player on the PC' }), 50),
    nvPlay: () => {}, nvPause: () => {}, nvSeek: () => {}, nvRate: () => {}, nvRect: () => {}, nvClose: () => {},
    setBackdrop: c => { try { ctx.win().setBackgroundColor(c); } catch (e) {} },
    takeNativeLog: () => {
      const a = nativeLog.splice(0);
      const crash = path.join(F, 'crash.txt');
      try { if (fs.existsSync(crash)) { a.push('the app closed with an error last time: ' + fs.readFileSync(crash, 'utf8')); fs.unlinkSync(crash); } } catch (e) {}
      return JSON.stringify(a);
    },
    notifSettings: () => {},
  };

  const calls = {
    async pickFolder(purpose) {
      const titles = { source: 'Pick the folder with your videos', output: 'Pick where photos and PDFs go', backup: 'Pick the field app backup folder' };
      const r = await dialog.showOpenDialog(ctx.win(), { title: titles[purpose] || 'Pick a folder', properties: ['openDirectory', 'createDirectory'] });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    async folderName(tree) { return path.basename(tree) || tree; },
    async listVideos(tree) { const out = []; walkVideos(tree, '', 0, out); return out; },
    async listDir(tree, docId) {
      const dir = docId || tree;
      if (!inside(tree, dir) && path.resolve(dir) !== path.resolve(tree)) throw new Error('outside the folder');
      return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.')).map(e => {
        const f = path.join(dir, e.name); let s = { size: 0, mtimeMs: 0 }; try { s = fs.statSync(f); } catch (x) {}
        return { docId: f, uri: f, name: e.name, dir: e.isDirectory(), video: !e.isDirectory() && VIDEO.test(e.name), size: s.size, modified: Math.round(s.mtimeMs) };
      });
    },
    async probe(uri) { return ff.probe(uri, ctx.webCaps()); },
    async grab(uri, ms, shotId, proxyRel) {
      const rel = 'frames/' + safe(shotId) + '.jpg', out = rel2abs(rel);
      let o;
      try { o = await ff.frame(uri, ms, out, 0, true); }
      catch (e) {
        const px = proxyRel && !proxyRel.includes('..') ? rel2abs(proxyRel) : null;
        if (!px || !fs.existsSync(px)) throw e;
        o = await ff.frame(px, ms, out, 0, true);
      }
      return { file: rel, w: o.w, h: o.h };
    },
    async scanQr(uri, durMs) { return scanQr(uri, durMs); },
    async saveImage(rel, b64) { const f = rel2abs(rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(b64, 'base64')); return rel; },
    async export(outTree, foldersJson, name, rel, mime) {
      const dir = drive.folderPath(outTree, JSON.parse(foldersJson || '[]'), true);
      const dst = path.join(dir, name);
      await drive.copyAtomic(dst, rel2abs(rel));
      return dst;
    },
    async unitPdf(json) { return 'pdf/' + path.basename(await require('./pdfs').unitReport(F, JSON.parse(json))); },
    async qrSheet(unitsJson, print) {
      const f = await require('./pdfs').qrSheet(F, JSON.parse(unitsJson), 'La Palma');
      if (print) shell.openPath(f);
      return 'pdf/' + path.basename(f);
    },
    async dictate() { throw new Error('dictate is handled on the page'); },
    async sttPcm(pcm) {
      if (!speech.ready(F)) throw new Error('Download the speech model in Settings first');
      return ctx.stt(pcm instanceof Int16Array ? pcm : new Int16Array(pcm), 0);
    },
    async driveSignIn(email) {
      if (email && drive.isDir(email)) return { email };
      const c = drive.candidates();
      if (!email && c.length === 1) return { email: c[0] };
      const r = await dialog.showOpenDialog(ctx.win(), {
        title: 'Pick your Google Drive folder (Drive for desktop, usually G:\\My Drive)', defaultPath: c[0] || undefined, properties: ['openDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) throw new Error('Sign-in cancelled');
      return { email: r.filePaths[0] };
    },
    async driveFolders(email, parent) { return drive.folders(email || parent, parent); },
    async queueUpload(json) {
      const it = JSON.parse(json);
      if (!it.id) it.id = crypto.randomUUID();
      if (it.rel && it.size == null) { try { it.size = fs.statSync(rel2abs(it.rel)).size; } catch (e) { it.size = 0; } }
      uploads.add(it);
      return it.id;
    },
    async zipOriginals(json) {
      const j = JSON.parse(json), yazl = require('yazl');
      const vids = j.videos || [], folders = j.folders || [];
      let out, res = {};
      if (j.outTree) { const d = drive.folderPath(j.outTree, folders, true); out = path.join(d, j.zipName); res.uri = out; }
      else { res.rel = 'zips/' + safe(j.zipName); out = rel2abs(res.rel); fs.mkdirSync(path.dirname(out), { recursive: true }); }
      const z = new yazl.ZipFile();
      const done = new Promise((resolve, reject) => { const ws = fs.createWriteStream(out + '.part'); z.outputStream.pipe(ws).on('close', resolve).on('error', reject); });
      // progress: bytes written against the total size of the videos
      const sizes = vids.map(v => { try { return fs.statSync(v.uri).size; } catch (e) { return 0; } });
      const total = sizes.reduce((a, b) => a + b, 0) || 1;
      vids.forEach(v => z.addFile(v.uri, v.name, { compress: false }));
      let sent = 0, shown = 0;
      z.outputStream.on('data', d => {
        sent += d.length;
        let k = 0, acc = 0; while (k < sizes.length && acc + sizes[k] <= sent) acc += sizes[k++];
        if (k !== shown) { shown = k; ctx.event('zip', { done: k, of: vids.length }); }
      });
      z.end();
      await done;
      fs.rmSync(out, { force: true }); fs.renameSync(out + '.part', out);
      ctx.event('zip', { done: vids.length, of: vids.length }); void total;
      res.size = fs.statSync(out).size;
      if (j.upload) {
        uploads.add({ id: crypto.randomUUID(), name: j.zipName, mime: 'application/zip', size: res.size, root: j.upload.root, account: j.upload.account || '', folders: j.upload.folders || [], ...(res.rel ? { rel: res.rel } : { uri: res.uri }) });
        res.queued = true;
      }
      return res;
    },
    async backupState(outTree, json) {
      const d = drive.folderPath(outTree, ['Frame Grabber backup'], true);
      drive.writeAtomic(path.join(d, 'frame-grabber-state.json'), json);
      return true;
    },
    async readBackup(outTree) { const f = findFile(outTree, ['Frame Grabber backup'], 'frame-grabber-state.json'); return f ? fs.readFileSync(f, 'utf8') : null; },
    async scanTag(uri, durMs, validJson) { return scanTag(uri, durMs, JSON.parse(validJson || '[]')); },
    async downloadSpeech() { await speech.download(F, pct => ctx.event('speech', { pct }), net.fetch.bind(net)); return true; },
    async transcribe(uri, startMs, endMs) {
      if (!speech.ready(F)) throw new Error('Download the speech model in Settings first');
      const pcm = await ff.audio16k(uri, Math.max(0, startMs), endMs);
      const r = await ctx.stt(pcm, Math.max(0, startMs) / 1000);
      const u = speech.unitFrom(r.text);
      if (u) r.unit = u;
      return r;
    },
    async exportClip(json) {
      const job = JSON.parse(json);
      const id = safe(job.id || 'clip'), rel = 'clips/' + id + '.mp4', out = rel2abs(rel);
      const tmp = path.join(F, 'clips', 'ov-' + id); fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
      const ovs = (job.overlays || []).map((o, i) => { const f = path.join(tmp, i + '.png'); fs.writeFileSync(f, Buffer.from(o.png, 'base64')); return { file: f, s: o.s, e: o.e }; });
      delete job.overlays;
      const onPct = pct => ctx.event('clip', { id, pct });
      try {
        try { await ff.clip(job, out, ovs, onPct); }
        catch (e) {
          const px = job.proxy && !String(job.proxy).includes('..') ? rel2abs(job.proxy) : null;
          if (!px || !fs.existsSync(px)) throw e;
          await ff.clip({ ...job, uri: px }, out, ovs, onPct);
        }
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      return { rel, size: fs.statSync(out).size };
    },
    async makeProxy(uri, id, mode) { return prep.makeProxy(uri, id, mode); },
    async fingerprint(uri) {
      const size = (await fs.promises.stat(uri)).size, MB = 1 << 20;
      const hex = await hashStream(uri, 'sha1', [[0, Math.min(MB, size)], [Math.max(0, size - MB), Math.min(MB, size)]]);
      return hex.slice(0, 20) + ':' + size;
    },
    async scaleCards(print) { const f = await require('./scalecard').sheet(F); if (print) shell.openPath(f); return 'pdf/' + path.basename(f); },
    async findScale(rel) { const f = rel2abs(rel); if (!fs.existsSync(f)) throw new Error('no photo'); return require('./scalecard').find(f); },
    async inspect(rel) {
      const f = rel2abs(rel), o = { size: fs.statSync(f).size, boxes: [], tracks: [] };
      const fd = fs.openSync(f, 'r'); let pos = 0; const len = o.size;
      try {
        while (pos + 8 <= len && o.boxes.length < 12) {
          const h = Buffer.alloc(16); fs.readSync(fd, h, 0, 16, pos);
          let n = h.readUInt32BE(0); const t = h.toString('latin1', 4, 8);
          if (n === 1) n = Number(h.readBigUInt64BE(8)); else if (n === 0) n = len - pos;
          o.boxes.push(t + ':' + n); if (n < 8) break; pos += n;
        }
      } finally { fs.closeSync(fd); }
      try { const p = await ff.probe(f); o.tracks.push(JSON.stringify({ vcodec: p.vcodec, w: p.width, h: p.height, fps: p.fps, hdr: p.hdr })); } catch (e) { o.tracks.push('probe: ' + e.message); }
      return o;
    },
    async prepStart(jobsJson) { return prep.start(JSON.parse(jobsJson)); },
    async prepStop() { return prep.stop(); },
    async prepStatus() { return prep.status(); },
    async clearProxies() { return prep.clear(); },
    async delProxies(idsJson) { return prep.del(JSON.parse(idsJson)); },
    async tuneReset() { prep.forget(); return prep.status(); },
    async tabletTest(part, argJson) { return pcTest(part, JSON.parse(argJson || '{}')); },
    async checkUpdate() { return checkUpdate(); },
    async getUpdate(url) { return getUpdate(url); },
    async hashFile(kind, target) {
      const t0 = Date.now(), f = kind === 'rel' ? rel2abs(target) : target;
      const sha256 = await hashStream(f, 'sha256');
      return { sha256, size: fs.statSync(f).size, ms: Date.now() - t0 };
    },
    async driveTake(email, root, foldersJson, prefix) {
      const d = dirIn(root, JSON.parse(foldersJson || '[]'));
      const out = [];
      for (const f of drive.list(d, prefix)) {
        try { out.push({ name: f.name, text: fs.readFileSync(f.file, 'utf8') }); fs.rmSync(f.file, { force: true }); } catch (e) {}
      }
      return out;
    },
    async driveTrash(email, root, foldersJson, prefix) {
      const d = dirIn(root, JSON.parse(foldersJson || '[]'));
      const l = drive.list(d, prefix);
      l.forEach(f => { try { fs.rmSync(f.file, { force: true }); } catch (e) {} });
      return l.length;
    },
    async deleteDoc(uri) { if (!VIDEO.test(uri)) throw new Error('not a video'); await shell.trashItem(uri); return true; },
    async pickImage(rel, camera) {
      const r = await dialog.showOpenDialog(ctx.win(), { title: 'Pick a photo', properties: ['openFile'], filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png', 'heic', 'webp'] }] });
      if (r.canceled || !r.filePaths[0]) return null;
      return { pick: r.filePaths[0] }; // the page shrinks and turns it upright, then saves it (preload)
    },
    async writeText(rel, text) { const f = rel2abs(rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); return rel; },
    async asBuiltPdf(json) { return 'pdf/' + path.basename(await require('./asbuilt').report(F, JSON.parse(json))); },
    async elevationPdf(json) { return 'pdf/' + path.basename(await require('./asbuilt').elevations(F, JSON.parse(json))); },
    async driveReadNewest(email, root, folder, prefix) {
      const d = dirIn(root, [folder]);
      const l = drive.list(d, prefix); const f = l[l.length - 1];
      if (!f) return null;
      return { name: f.name, modified: new Date(f.modified).toISOString(), text: fs.readFileSync(f.file, 'utf8') };
    },
    async folderReadNewest(tree, prefix) {
      let best = null;
      const look = d => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isFile() && e.name.startsWith(prefix) && /\.json$/i.test(e.name)) { const m = fs.statSync(f).mtimeMs; if (!best || m > best.m) best = { f, name: e.name, m }; } } } catch (e) {} };
      look(tree);
      try { fs.readdirSync(tree, { withFileTypes: true }).filter(e => e.isDirectory()).forEach(e => look(path.join(tree, e.name))); } catch (e) {}
      if (!best) return null;
      return { name: best.name, modified: Math.round(best.m), text: fs.readFileSync(best.f, 'utf8') };
    },
  };

  return { sync, calls, logNative, flush: () => writeState(), saved: () => !saving && nextSave == null, prep, uploads };
}

module.exports = { makeBridge };
