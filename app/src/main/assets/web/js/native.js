// Bridge to the tablet. Every call returns a Promise. In a desktop browser (no window.Native)
// a small mock stands in so the UI can be tried without the tablet.
const pending = new Map();
let seq = 1;
const listeners = {};

window.__nativeCb = (id, ok, payload) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  ok ? p.resolve(payload) : p.reject(new Error(payload || 'Failed'));
};
window.__nativeEvent = (name, data) => (listeners[name] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });

export const onNative = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); };

const hasNative = typeof window.Native !== 'undefined';
export const isTablet = hasNative;
/** The bridge has this method (the PC version and older tablet builds may not). */
export const nativeHas = m => hasNative ? typeof window.Native[m] === 'function' : true;

function call(method, ...args) {
  return new Promise((resolve, reject) => {
    const id = 'c' + (seq++);
    pending.set(id, { resolve, reject });
    try {
      if (hasNative) window.Native[method](id, ...args);
      else mock[method](id, ...args);
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
}

let info = null;
export function nativeInfo() {
  if (!info) {
    try { info = JSON.parse(hasNative ? window.Native.info() : '{"port":0,"token":"mock","version":"browser"}'); }
    catch (e) { info = { token: '' }; }
  }
  return info;
}

export const mediaUrl = uri => hasNative ? `/media?k=${nativeInfo().token}&u=${encodeURIComponent(uri)}` : uri;
export const fileUrl = (rel, bust) => hasNative ? `/file?k=${nativeInfo().token}&p=${encodeURIComponent(rel)}${bust ? '&v=' + bust : ''}` : (mockFiles[rel] || rel);

export const N = {
  loadState: () => hasNative ? window.Native.loadState() : (localStorage.getItem('fg-state') || ''),
  saveState: json => hasNative ? window.Native.saveState(json) : localStorage.setItem('fg-state', json),
  toast: msg => hasNative ? window.Native.toast(msg) : console.log('toast:', msg),
  pickFolder: purpose => call('pickFolder', purpose),
  folderName: tree => call('folderName', tree),
  listVideos: tree => call('listVideos', tree),
  listDir: (tree, docId) => call('listDir', tree, docId || ''),
  probe: uri => call('probe', uri),
  grab: (uri, ms, id, proxy) => call('grab', uri, ms, id, proxy || ''),
  scanQr: (uri, durMs) => call('scanQr', uri, durMs),
  saveImage: (rel, b64) => call('saveImage', rel, b64),
  deleteFile: rel => hasNative ? window.Native.deleteFile(rel) : delete mockFiles[rel],
  exportFile: (tree, folders, name, rel, mime) => call('export', tree, JSON.stringify(folders), name, rel, mime),
  unitPdf: data => call('unitPdf', JSON.stringify(data)),
  qrSheet: (units, print) => call('qrSheet', JSON.stringify(units), !!print),
  printFile: (rel, title) => hasNative ? window.Native.printFile(rel, title) : console.log('print', rel),
  openFile: (rel, mime) => hasNative ? window.Native.openFile(rel, mime) : console.log('open', rel),
  dictate: () => call('dictate'),
  driveSignIn: email => call('driveSignIn', email || ''),
  driveFolders: (email, parent) => call('driveFolders', email || '', parent || ''),
  queueUpload: item => call('queueUpload', JSON.stringify(item)),
  uploadStatus: () => { try { return JSON.parse(hasNative ? window.Native.uploadStatus() : JSON.stringify(mockQueue)); } catch (e) { return {}; } },
  retryUploads: () => hasNative ? window.Native.retryUploads() : null,
  setWifiOnly: on => hasNative ? window.Native.setWifiOnly(!!on) : null,
  zipOriginals: job => call('zipOriginals', JSON.stringify(job)),
  backupState: (tree, json) => call('backupState', tree, json),
  readBackup: tree => call('readBackup', tree),
  scanTag: (uri, durMs, valid) => call('scanTag', uri, durMs, JSON.stringify(valid || [])),
  speechReady: () => hasNative ? window.Native.speechReady() : mockSpeech,
  downloadSpeech: () => call('downloadSpeech'),
  transcribe: (uri, startMs, endMs) => call('transcribe', uri, startMs, endMs),
  exportClip: job => call('exportClip', JSON.stringify(job)),
  makeProxy: (uri, id, mode) => call('makeProxy', uri, id, mode || '1080'),
  nvOpen: (id, uri, mode) => hasNative ? window.Native.nvOpen(id, uri, mode) : mockNv(id, mode),
  nvPlay: () => hasNative && window.Native.nvPlay(), nvPause: () => hasNative && window.Native.nvPause(),
  nvSeek: ms => hasNative && window.Native.nvSeek(ms), nvRate: r => hasNative && window.Native.nvRate(r),
  nvRect: (x, y, w, h, show) => hasNative && window.Native.nvRect(x, y, w, h, !!show), nvClose: () => hasNative && window.Native.nvClose(),
  setBackdrop: c => hasNative && window.Native.setBackdrop(c),
  fingerprint: uri => call('fingerprint', uri),
  scaleCards: print => call('scaleCards', !!print),
  findScale: rel => call('findScale', rel),
  inspect: rel => call('inspect', rel),
  prepStart: jobs => call('prepStart', JSON.stringify(jobs)),
  prepStop: () => call('prepStop'),
  prepStatus: () => call('prepStatus'),
  clearProxies: () => call('clearProxies'),
  delProxies: ids => call('delProxies', JSON.stringify(ids)),
  tuneReset: () => call('tuneReset'),
  tabletTest: (part, arg) => call('tabletTest', part, JSON.stringify(arg || {})),
  checkUpdate: () => call('checkUpdate'),
  hashFile: (kind, target) => call('hashFile', kind, target),
  getUpdate: url => call('getUpdate', url),
  takeNativeLog: () => { try { return JSON.parse(hasNative ? window.Native.takeNativeLog() : '[]'); } catch (e) { return []; } },
  notifSettings: () => { if (hasNative) window.Native.notifSettings(); },
  driveTake: (email, root, folders, prefix) => call('driveTake', email || '', root, JSON.stringify(folders), prefix),
  driveTrash: (email, root, folders, prefix) => call('driveTrash', email || '', root, JSON.stringify(folders), prefix),
  deleteDoc: uri => call('deleteDoc', uri),
  deleteDocs: uris => call('deleteDocs', JSON.stringify(uris)),
  mediaVolumes: () => call('mediaVolumes'),
  cloudConnect: (id, secret) => call('cloudConnect', id, secret),
  cloudCopyAgain: () => { try { return hasNative ? !!window.Native.cloudCopyAgain() : true; } catch (e) { return false; } },
  cloudList: (email, root) => call('cloudList', email || '', root),
  cloudFetch: (email, id, rel) => call('cloudFetch', email || '', id, rel),
  openUrl: url => { if (hasNative) window.Native.openUrl(url); else window.open(url, '_blank'); },
  pickImage: (rel, camera) => call('pickImage', rel, !!camera),
  writeText: (rel, text) => call('writeText', rel, text),
  asBuiltPdf: data => call('asBuiltPdf', JSON.stringify(data)),
  elevationPdf: data => call('elevationPdf', JSON.stringify(data)),
  driveReadNewest: (email, root, folder, prefix) => call('driveReadNewest', email || '', root, folder, prefix),
  folderReadNewest: (tree, prefix) => call('folderReadNewest', tree, prefix),
};
let mockSpeech = false;
// the browser has no phone player: report it so the next way gets tried
const mockNv = (id, mode) => setTimeout(() => window.__nativeEvent('nv', { type: 'error', id, msg: 'no phone player in the browser (' + mode + ')' }), 150);
const mockQueue = { waiting: 0, failed: 0, wifi: 0, done: 0 };

// ---------- browser mock ----------
const mockFiles = {};
const mockPrep = { running: false, total: 0, made: 0, skipped: 0, failed: 0, left: 0, name: '', pct: 0, note: '', results: {}, files: [], used: 0, free: 64e9, notif: true,
  learned: { 'ff8.1 1080p 60fps to 1080p 30fps': { way: 'every other frame, all cores', test: 'every other frame works (180 of 360 frames) · every frame, all cores: 20.4 s · every other frame, all cores: 10.9 s · every other frame, 6 threads: 11.6 s · fastest: every other frame, all cores (1.8x the length of the video)', speed: '1.7' } } };
const done = (id, v, ms = 60) => setTimeout(() => window.__nativeCb(id, true, v), ms);
const mock = {
  pickFolder(id) { done(id, 'mock://tree/DCIM-Camera'); },
  folderName(id) { done(id, 'Camera (SD card)'); },
  listVideos(id) {
    const base = Date.now() - 3 * 3600e3;
    const vids = [0, 1, 2, 3, 4, 5].map(i => ({
      uri: 'demo.mp4#' + i, name: `VID_20261204_${(140200 + i * 400)}.mp4`, folder: 'DCIM/Camera/',
      size: 50e6, modified: base + i * (i > 2 ? 30 : 3) * 60e3,
    }));
    done(id, vids);
  },
  listDir(id, tree, docId) {
    const d = docId ? [{ docId: 'v1', uri: 'demo.mp4#9', name: 'VID_20261203_1102.mp4', dir: false, video: true, size: 9e7, modified: Date.now() - 864e5 }]
      : [{ docId: 'f1', uri: 'x', name: 'DCIM', dir: true, video: false }, { docId: 'f2', uri: 'y', name: 'Movies', dir: true, video: false }];
    done(id, d);
  },
  probe(id, uri) { done(id, { duration: 42000, width: 1920, height: 1080, rotation: 0, recorded: 0, vcodec: 'video/avc', needsCopy: uri.endsWith('#5') }); },
  grab(id, uri, ms, shot) {
    const v = document.querySelector('video');
    const c = document.createElement('canvas');
    c.width = v && v.videoWidth || 1920; c.height = v && v.videoHeight || 1080;
    const g = c.getContext('2d');
    try { g.drawImage(v, 0, 0, c.width, c.height); } catch (e) { g.fillStyle = '#7a8a99'; g.fillRect(0, 0, c.width, c.height); }
    const rel = 'frames/' + shot + '.jpg';
    mockFiles[rel] = c.toDataURL('image/jpeg', .9);
    done(id, { file: rel, w: c.width, h: c.height });
  },
  scanQr(id, uri) { done(id, uri.endsWith('#0') ? '406' : uri.endsWith('#3') ? '409' : null, 400); },
  saveImage(id, rel, b64) { mockFiles[rel] = 'data:image/jpeg;base64,' + b64; done(id, rel); },
  export(id) { done(id, 'mock://out'); },
  unitPdf(id, j) { done(id, 'pdf/mock.pdf', 300); },
  qrSheet(id) { done(id, 'pdf/qr.pdf'); },
  dictate(id) { done(id, 'Hairline crack at slab edge by the left post', 500); },
  driveSignIn(id, email) { done(id, { email: email || 'you@gmail.com' }, 400); },
  driveFolders(id, email, parent) { done(id, parent ? [{ id: 'f3', name: 'Stack 6' }, { id: 'f4', name: 'Stack 7' }] : [{ id: 'f1', name: 'La Palma Field App Backups' }, { id: 'f2', name: 'Pre-existing conditions (videos and photos)' }]); },
  queueUpload(id) { mockQueue.waiting++; done(id, 'q1'); },
  zipOriginals(id) { done(id, { size: 123, queued: true }, 800); },
  backupState(id) { done(id, true); },
  readBackup(id) { done(id, null); },
  scanTag(id, uri) { done(id, uri.endsWith('#0') ? { unit: '406', src: 'qr' } : uri.endsWith('#3') ? { unit: '409', src: 'ocr' } : {}, 300); },
  downloadSpeech(id) { [20, 60, 100].forEach((p, i) => setTimeout(() => window.__nativeEvent('speech', { pct: p }), 200 * (i + 1))); setTimeout(() => { mockSpeech = true; window.__nativeCb(id, true, true); }, 900); },
  transcribe(id, uri, s, e) {
    if (e - s > 20000) { // a whole video: a sample walk-through with word times
      const said = ['start unit four zero eight balcony', 'overview', 'floor tile', 'floor crack by the drain six inches', 'floor splatter paint by the door', 'edge chip at the front two inches', 'railing aluminum picket', 'railing rust second post from the left', 'wall left good', 'slider three panel impact', 'slider glass scratch right panel four inches', 'slider track debris', 'no screen', 'shutters accordion in place good', 'end unit four zero eight'];
      let t = 1; const words = [];
      said.forEach(l => { l.split(' ').forEach(w => { words.push({ w, s: t, e: t + .35 }); t += .42; }); t += 2.8; });
      done(id, { text: said.join(' '), words }, 600); return;
    } done(id, s < 1000 && uri.endsWith('#1') ? { text: 'unit five oh eight starting at the top', unit: '508' } : { text: 'hairline crack by the left post rust stain under it' }, 500); },
  scaleCards(id) { done(id, 'pdf/DR_scale_cards.pdf'); },
  prepStart(id, json) {
    const jobs = JSON.parse(json), P = mockPrep; Object.assign(P, { running: true, total: jobs.length, made: 0, skipped: 0, failed: 0, left: jobs.length, note: '', results: {}, files: P.files || [] });
    jobs.forEach((j, i) => setTimeout(() => {
      if (!P.running) return;
      if (i % 3 === 2) { P.skipped++; P.results[j.id] = { mode: j.mode, skip: 'plays as it is', probe: { vcodec: 'video/avc', hdr: false, needsCopy: false } }; }
      else { P.made++; P.results[j.id] = { mode: j.mode, rel: 'demo.mp4', how: 'mock' }; P.used += 4e7; }
      P.left--; P.name = j.name; P.pct = 50;
      if (!P.left) { P.running = false; P.note = `Videos are ready · ${P.made} copied, ${P.skipped} didn't need one`; }
      window.__nativeEvent('prep', JSON.parse(JSON.stringify(P)));
    }, 250 * (i + 1)));
    done(id, JSON.parse(JSON.stringify(P)));
  },
  prepStop(id) { mockPrep.running = false; mockPrep.note = 'Stopped'; done(id, JSON.parse(JSON.stringify(mockPrep))); },
  prepStatus(id) { done(id, JSON.parse(JSON.stringify(mockPrep))); },
  tuneReset(id) { mockPrep.learned = {}; done(id, JSON.parse(JSON.stringify(mockPrep))); },
  hashFile(id, kind, t) { let h = 0; for (const c of String(t)) h = (h * 31 + c.charCodeAt(0)) >>> 0; done(id, { sha256: h.toString(16).padStart(8, '0').repeat(8), size: 5e7, ms: 400 }, 200); },
  checkUpdate(id) { done(id, { have: 38, latest: 39, tag: 'fg-39', url: 'https://github.com/danielrstrickland-cell/frame-grabber/releases/download/fg-39/frame-grabber.apk', size: 73e6, at: new Date().toISOString() }, 300); },
  getUpdate(id) { [20, 60, 100].forEach((p, i) => setTimeout(() => window.__nativeEvent('update', { pct: p }), 200 * (i + 1))); done(id, { mb: 70 }, 900); },
  tabletTest(id, part) {
    const run = (name, s) => ({ name, s, frames: 120 });
    const r = {
      device: { maker: 'Browser', model: 'mock tablet', socMaker: 'Mock', soc: 'M1', ramGb: 8, android: '15', cores: 8 },
      codecs: [{ name: 'c2.mock.hevc.decoder', type: 'video/hevc', enc: false, hw: true, main10: true }],
      storage: [{ kind: 'app storage', freeGb: 60, totalGb: 128, writeMbs: 180, readMbs: 400 }, { kind: 'SD card', freeGb: 40, totalGb: 256, writeMbs: 28, readMbs: 80 }],
      drive: { tokenMs: 200, listMs: 350, folders: 6, upMbps: 14.2, downMbps: 38.5 },
      video: { sampleS: 4, skipWorks: true, filters: { zscale: false }, ownDecoders: [{ asked: 'c2.mock.hevc.decoder', ok: false, err: 'mock' }],
        runs: [run('decode', 6.4), run('decode, every other frame', 3.5), run('convert: as the app does now', 31), run('convert: resize, colours left as they are', 9.2),
          run('decode, raw pictures handed to the app', 4.1), run('whole copy, H.264', 33)],
        copiesPlay: [{ file: 'H.264 copy', ok: true }, { file: 'HEVC 8-bit copy', ok: true }] },
    }[part];
    if (part === 'video') setTimeout(() => window.__nativeEvent('ttest', 'decode'), 200);
    r ? done(id, r, part === 'video' ? 900 : 150) : setTimeout(() => window.__nativeCb(id, false, 'unknown part'), 50);
  },
  clearProxies(id) { const n = mockPrep.used; mockPrep.used = 0; done(id, n); },
  delProxies(id, json) { const n = JSON.parse(json).length * 4e7; mockPrep.used = Math.max(0, (mockPrep.used || 0) - n); done(id, n); },
  inspect(id) { done(id, { size: 0, boxes: [], tracks: [] }); },
  findScale(id) { done(id, window.__mockScale || { codes: [] }, 100); },
  driveTake(id) { const a = window.__mockAnswers || []; window.__mockAnswers = []; done(id, a, 100); },
  driveTrash(id) { done(id, 0); },
  fingerprint(id, uri) { done(id, 'fp' + String(uri).replace(/#\d+$/, '').length + (uri.endsWith('#4') ? '0' : uri.slice(-1)) + ':5000', 30); },
  deleteDoc(id) { done(id, true); },
  cloudConnect(id) { done(id, true, 800); },
  cloudList(id) { done(id, window.__mockCloud || { files: [] }, 150); },
  cloudFetch(id, email, fid, rel) { done(id, rel, 400); },
  deleteDocs(id, j) { done(id, { done: JSON.parse(j), failed: [] }); },
  mediaVolumes(id) { done(id, [{ tree: 'media:4a21-0000', name: 'SD card', removable: true }, { tree: 'media:external_primary', name: 'Internal shared storage', removable: false }]); },
  pickImage(id, rel) {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
    const g = c.getContext('2d'); g.fillStyle = '#b9b2a2'; g.fillRect(0, 0, 1200, 900);
    g.fillStyle = '#7d7466'; g.beginPath(); g.ellipse(600, 450, 260, 150, 0.2, 0, 7); g.fill();
    g.strokeStyle = '#ffd23f'; g.lineWidth = 10; g.beginPath(); g.moveTo(200, 780); g.lineTo(1000, 780); g.stroke();
    mockFiles[rel] = c.toDataURL('image/jpeg', .85); done(id, { rel, w: 1200, h: 900 }, 200);
  },
  writeText(id, rel, text) { mockFiles[rel] = 'data:text/plain,' + encodeURIComponent(text); done(id, rel); },
  asBuiltPdf(id) { done(id, 'pdf/AsBuilt.pdf', 300); },
  elevationPdf(id) { done(id, 'pdf/Elevation.pdf', 300); },
  driveReadNewest(id, email, root, folder, prefix) { done(id, /^La Palma measurements/.test(prefix || '') ? window.__mockMeasure || null : window.__mockSync || null, 200); },
  folderReadNewest(id) { done(id, window.__mockSync || null, 200); },
  makeProxy(id, uri, vid, mode) { [40, 90].forEach((p, i) => setTimeout(() => window.__nativeEvent('proxy', { id: vid, pct: p }), 300 * (i + 1))); done(id, { rel: 'demo.mp4' }, 900); },
  exportClip(id, job) { [30, 70].forEach((p, i) => setTimeout(() => window.__nativeEvent('clip', { pct: p }), 200 * (i + 1))); done(id, { rel: 'clips/' + JSON.parse(job).id + '.mp4', size: 1 }, 800); },
};
