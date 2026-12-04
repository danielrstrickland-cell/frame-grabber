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
export const fileUrl = (rel, bust) => hasNative ? `/file?k=${nativeInfo().token}&p=${encodeURIComponent(rel)}${bust ? '&v=' + bust : ''}` : (mockFiles[rel] || '');

export const N = {
  loadState: () => hasNative ? window.Native.loadState() : (localStorage.getItem('fg-state') || ''),
  saveState: json => hasNative ? window.Native.saveState(json) : localStorage.setItem('fg-state', json),
  toast: msg => hasNative ? window.Native.toast(msg) : console.log('toast:', msg),
  pickFolder: purpose => call('pickFolder', purpose),
  folderName: tree => call('folderName', tree),
  listVideos: tree => call('listVideos', tree),
  listDir: (tree, docId) => call('listDir', tree, docId || ''),
  probe: uri => call('probe', uri),
  grab: (uri, ms, id) => call('grab', uri, ms, id),
  scanQr: (uri, durMs) => call('scanQr', uri, durMs),
  saveImage: (rel, b64) => call('saveImage', rel, b64),
  deleteFile: rel => hasNative ? window.Native.deleteFile(rel) : delete mockFiles[rel],
  exportFile: (tree, folders, name, rel, mime) => call('export', tree, JSON.stringify(folders), name, rel, mime),
  unitPdf: data => call('unitPdf', JSON.stringify(data)),
  qrSheet: (units, print) => call('qrSheet', JSON.stringify(units), !!print),
  printFile: (rel, title) => hasNative ? window.Native.printFile(rel, title) : console.log('print', rel),
  openFile: (rel, mime) => hasNative ? window.Native.openFile(rel, mime) : console.log('open', rel),
  dictate: () => call('dictate'),
};

// ---------- browser mock ----------
const mockFiles = {};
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
  probe(id, uri) { done(id, { duration: 42000, width: 1920, height: 1080, rotation: 0, recorded: 0 }); },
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
};
