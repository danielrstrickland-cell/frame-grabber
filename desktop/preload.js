// window.Native on the PC: the same calls the tablet's Bridge.java answers. Each async call takes a callback id
// first; the answer comes back through window.__nativeCb(id, ok, value), events through window.__nativeEvent.
'use strict';
const { ipcRenderer } = require('electron');

// what this PC's player can show (the page tries it first; anything else gets a copy)
function caps() {
  const v = document.createElement('video'), ms = window.MediaSource;
  const ok = t => { try { return !!(ms && ms.isTypeSupported(t)) || v.canPlayType(t) === 'probably'; } catch (e) { return false; } };
  return {
    avc: ok('video/mp4; codecs="avc1.640028"'),
    hevc: ok('video/mp4; codecs="hvc1.1.6.L150.B0"') || ok('video/mp4; codecs="hev1.1.6.L150.B0"'),
    hevc10: ok('video/mp4; codecs="hvc1.2.4.L153.B0"') || ok('video/mp4; codecs="hev1.2.4.L153.B0"'),
    vp9: ok('video/webm; codecs="vp09.00.10.08"'), av1: ok('video/mp4; codecs="av01.0.08M.08"'),
  };
}
try { ipcRenderer.sendSync('caps', caps()); } catch (e) {}

const SYNC = ['info', 'loadState', 'uploadStatus', 'speechReady', 'takeNativeLog'];
const FIRE = ['saveState', 'toast', 'deleteFile', 'printFile', 'openFile', 'retryUploads', 'setWifiOnly', 'nvOpen', 'nvPlay', 'nvPause',
  'nvSeek', 'nvRate', 'nvRect', 'nvClose', 'setBackdrop', 'notifSettings'];

const invoke = (m, args) => ipcRenderer.invoke('ncall', m, args).then(r => { if (!r || !r.ok) throw new Error(r ? r.err : 'Failed'); return r.v; });
const reply = (id, p) => p.then(v => window.__nativeCb(id, true, v === undefined ? null : v), e => window.__nativeCb(id, false, String(e && e.message || e)));

// ---------- clips: the markups are drawn here (Clips.MarkOverlay) and burned in by FFmpeg ----------
function color(s) { return /^#[0-9a-f]{3,8}$/i.test(s || '') ? s : '#e3262b'; }
function drawAnn(g, a, W, H) {
  const lw = Math.max(2, Math.round(Math.max(W, H) * 0.0042)) * (a.size > 0 ? a.size : 1);
  g.save();
  g.strokeStyle = g.fillStyle = color(a.color); g.lineWidth = lw; g.lineCap = 'round'; g.lineJoin = 'round';
  const x1v = a.x1 == null ? a.x0 : a.x1, y1v = a.y1 == null ? a.y0 : a.y1;
  const x0 = Math.min(a.x0, x1v) * W, x1 = Math.max(a.x0, x1v) * W, y0 = Math.min(a.y0, y1v) * H, y1 = Math.max(a.y0, y1v) * H;
  switch (a.type) {
    case 'circle': g.beginPath(); g.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.max(.5, (x1 - x0) / 2), Math.max(.5, (y1 - y0) / 2), 0, 0, Math.PI * 2); g.stroke(); break;
    case 'rect': g.strokeRect(x0, y0, x1 - x0, y1 - y0); break;
    case 'zoom': g.lineWidth = Math.max(2, lw * .6); g.strokeRect(x0, y0, x1 - x0, y1 - y0); break;
    case 'blur': g.fillStyle = 'rgba(60,60,60,.92)'; g.fillRect(x0, y0, x1 - x0, y1 - y0); break;
    case 'arrow': {
      const ax = a.x0 * W, ay = a.y0 * H, bx = x1v * W, by = y1v * H, ang = Math.atan2(by - ay, bx - ax), h = lw * 5;
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
      g.beginPath(); g.moveTo(bx, by); g.lineTo(bx - h * Math.cos(ang - .45), by - h * Math.sin(ang - .45)); g.lineTo(bx - h * Math.cos(ang + .45), by - h * Math.sin(ang + .45)); g.closePath(); g.fill();
      break;
    }
    case 'pen': {
      const p = a.pts || []; if (p.length < 2) break;
      g.beginPath(); g.moveTo(p[0][0] * W, p[0][1] * H); for (let i = 1; i < p.length; i++) g.lineTo(p[i][0] * W, p[i][1] * H); g.stroke();
      break;
    }
    case 'text': {
      const fs = lw * 6.5, t = a.text || '';
      g.font = `bold ${fs}px sans-serif`;
      const w = g.measureText(t).width, pad = fs * .3, tx = a.x0 * W, ty = a.y0 * H;
      g.fillStyle = 'rgba(0,0,0,.72)'; g.fillRect(tx - pad, ty - fs - pad * .3, w + pad * 2, fs + pad * 1.4);
      g.fillStyle = color(a.color); g.textBaseline = 'alphabetic'; g.fillText(t, tx, ty);
      break;
    }
    case 'callout': {
      const r = lw * 4.6, cx = a.x0 * W, cy = a.y0 * H;
      if (a.x1 != null && Math.hypot(a.x1 * W - cx, a.y1 * H - cy) > r * 1.5) { g.beginPath(); g.moveTo(cx, cy); g.lineTo(a.x1 * W, a.y1 * H); g.stroke(); }
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#fff'; g.lineWidth = Math.max(1.5, lw * .5); g.stroke();
      g.fillStyle = '#fff'; g.font = `bold ${r * 1.25}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(a.n || 0), cx, cy);
      break;
    }
  }
  g.restore();
}
function stampAndMark(g, W, H, stamp, corner, logo) {
  const fs = Math.max(12, Math.round(H / 38)), pad = fs * .6;
  if (logo) {
    const s = fs * 1.6;
    g.font = `bold ${s}px sans-serif`;
    const tw = g.measureText('DR').width, bw = tw + s * .55, bh = s * 1.15;
    const x = /l$/.test(corner) ? pad * 1.5 : W - bw - pad * 1.5, y = /^t/.test(corner) ? pad * 1.5 : H - bh - pad * 1.5;
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(x, y, bw, bh);
    g.strokeStyle = 'rgba(255,255,255,.82)'; g.lineWidth = Math.max(2, s * .07); g.strokeRect(x, y, bw, bh);
    g.fillStyle = 'rgba(255,255,255,.82)'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText('DR', x + (bw - tw) / 2, y + bh / 2);
  }
  if (!stamp) return;
  g.font = `bold ${fs}px sans-serif`;
  const w = g.measureText(stamp).width;
  const x = corner !== 'bl' ? pad : W - w - pad * 3, y = H - fs * 2.2;
  g.fillStyle = 'rgba(0,0,0,.62)'; g.fillRect(x, y, w + pad * 2, fs * 1.7);
  g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(stamp, x + pad, y + fs * .86);
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function when(ms) {
  const d = new Date(ms); let h = d.getHours(); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12;
  return `${MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`;
}
async function clipOverlays(job) {
  const W = job.width > 0 ? job.width : 1920, H = job.height > 0 ? job.height : 1080;
  const t0 = +job.t0, t1 = +job.t1, anns = job.anns || [];
  const fmt = job.stamp || '', dateOn = job.dateOn !== false && job.startMs > 0;
  const stampAt = t => dateOn ? fmt.replace('{time}', when(job.startMs + t * 1000)) : fmt.replace('  ·  {time}', '').replace('{time}', '');
  const cuts = new Set([t0, t1]);
  anns.forEach(a => { [(a.t0 == null ? 0 : a.t0) - 1e-3, (a.t1 == null ? 1e9 : a.t1) + 1e-3].forEach(t => { if (t > t0 && t < t1) cuts.add(t); }); });
  if (dateOn && fmt.includes('{time}')) {
    const first = Math.ceil((job.startMs + t0 * 1000) / 60000) * 60000;
    for (let m = first; m < job.startMs + t1 * 1000; m += 60000) cuts.add((m - job.startMs) / 1000);
  }
  const ts = [...cuts].sort((a, b) => a - b);
  const segs = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const mid = (ts[i] + ts[i + 1]) / 2;
    const vis = anns.filter(a => mid >= (a.t0 == null ? 0 : a.t0) - 1e-3 && mid <= (a.t1 == null ? 1e9 : a.t1) + 1e-3);
    const key = vis.map(a => anns.indexOf(a)).join(',') + '|' + stampAt(mid);
    const last = segs[segs.length - 1];
    if (last && last.key === key) last.e = ts[i + 1]; else segs.push({ key, s: ts[i], e: ts[i + 1], vis, stamp: stampAt(mid) });
  }
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const out = [];
  for (const s of segs) {
    if (!s.vis.length && !s.stamp && job.logo === false) continue;
    g.clearRect(0, 0, W, H);
    s.vis.forEach(a => drawAnn(g, a, W, H));
    stampAndMark(g, W, H, s.stamp, job.corner || 'tr', job.logo !== false);
    const png = c.toDataURL('image/png').split(',')[1];
    out.push({ png, s: Math.max(0, s.s - t0), e: Math.max(0, s.e - t0) + (s.e >= t1 ? 1 : 0) });
  }
  return out;
}

// ---------- a photo from this computer, upright and no bigger than the tablet keeps them ----------
async function pickImage(rel) {
  const r = await invoke('pickImage', [rel, false]);
  if (!r || !r.pick) return null;
  const info = JSON.parse(ipcRenderer.sendSync('nsync', 'info', []));
  const blob = await (await fetch(`/media?k=${info.token}&u=${encodeURIComponent(r.pick)}`)).blob();
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  let sample = 1; while (Math.max(bmp.width, bmp.height) / (sample * 2) >= 2400) sample *= 2;
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width / sample); c.height = Math.round(bmp.height / sample);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const b64 = c.toDataURL('image/jpeg', .92).split(',')[1];
  await invoke('saveImage', [rel, b64]);
  return { rel, w: c.width, h: c.height };
}

// ---------- dictation: the microphone and the offline speech model ----------
function dictate() {
  return new Promise((resolve, reject) => {
    if (!ipcRenderer.sendSync('nsync', 'speechReady', [])) return reject(new Error('Download the speech model in Settings first (Settings > Voice)'));
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;font:16px system-ui,sans-serif';
    box.innerHTML = '<div style="background:#fff;color:#111;border-radius:14px;padding:22px 26px;min-width:280px;text-align:center"><div style="font-weight:700;font-size:18px">Say the note</div><div id="fg-dict-s" style="margin:10px 0 16px;color:#555">Listening…</div><button id="fg-dict-c" style="padding:8px 16px;margin-right:8px">Cancel</button><button id="fg-dict-d" style="padding:8px 16px;font-weight:700">Done</button></div>';
    document.body.appendChild(box);
    const chunks = []; let stream = null, ac = null, node = null, rate = 16000;
    const stop = () => { try { node && node.disconnect(); } catch (e) {} try { ac && ac.close(); } catch (e) {} try { stream && stream.getTracks().forEach(t => t.stop()); } catch (e) {} box.remove(); };
    box.querySelector('#fg-dict-c').onclick = () => { stop(); resolve(null); };
    box.querySelector('#fg-dict-d').onclick = async () => {
      box.querySelector('#fg-dict-s').textContent = 'Writing it down…';
      const n = chunks.reduce((a, c) => a + c.length, 0), all = new Float32Array(n); let o = 0; chunks.forEach(c => { all.set(c, o); o += c.length; });
      const step = rate / 16000, len = Math.floor(n / step), pcm = new Int16Array(len);
      for (let i = 0; i < len; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(all[Math.floor(i * step)] * 32767)));
      try { const r = await invoke('sttPcm', [pcm]); stop(); resolve(r && r.text ? r.text : null); } catch (e) { stop(); reject(e); }
    };
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(s => {
      stream = s;
      try { ac = new AudioContext({ sampleRate: 16000 }); } catch (e) { ac = new AudioContext(); }
      rate = ac.sampleRate;
      const src = ac.createMediaStreamSource(s);
      node = ac.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = e => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      src.connect(node); node.connect(ac.destination);
    }).catch(e => { stop(); reject(new Error('No microphone: ' + e.message)); });
  });
}

// ---------- the little message the tablet shows at the bottom ----------
function toast(msg) {
  let el = document.getElementById('fg-toast');
  if (!el) {
    el = document.createElement('div'); el.id = 'fg-toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:99998;background:rgba(30,30,30,.92);color:#fff;padding:10px 18px;border-radius:20px;font:14px system-ui,sans-serif;max-width:80vw;text-align:center;pointer-events:none;transition:opacity .3s';
    (document.body || document.documentElement).appendChild(el);
  }
  el.textContent = msg; el.style.opacity = '1';
  clearTimeout(el._t); el._t = setTimeout(() => { el.style.opacity = '0'; }, 2600);
}

const Native = {};
SYNC.forEach(m => { Native[m] = (...a) => ipcRenderer.sendSync('nsync', m, a); });
FIRE.forEach(m => { Native[m] = (...a) => { ipcRenderer.send('nfire', m, a); }; });
Native.toast = msg => toast(String(msg));
const ASYNC = ['pickFolder', 'folderName', 'listVideos', 'listDir', 'probe', 'grab', 'scanQr', 'saveImage', 'export', 'unitPdf', 'qrSheet',
  'driveSignIn', 'driveFolders', 'queueUpload', 'zipOriginals', 'backupState', 'readBackup', 'scanTag', 'downloadSpeech', 'transcribe',
  'makeProxy', 'fingerprint', 'scaleCards', 'findScale', 'inspect', 'prepStart', 'prepStop', 'prepStatus', 'clearProxies', 'delProxies',
  'tuneReset', 'tabletTest', 'checkUpdate', 'hashFile', 'getUpdate', 'driveTake', 'driveTrash', 'deleteDoc', 'writeText', 'asBuiltPdf',
  'elevationPdf', 'driveReadNewest', 'folderReadNewest'];
ASYNC.forEach(m => { Native[m] = (id, ...a) => reply(id, invoke(m, a)); });
Native.exportClip = (id, json) => reply(id, (async () => {
  const job = JSON.parse(json);
  job.overlays = await clipOverlays(job);
  return invoke('exportClip', [JSON.stringify(job)]);
})());
Native.pickImage = (id, rel) => reply(id, pickImage(rel));
Native.dictate = id => reply(id, dictate());
window.Native = Native;

ipcRenderer.on('nev', (e, name, data) => {
  if (name === '__toast') { toast(String(data)); return; }
  if (typeof window.__nativeEvent === 'function') window.__nativeEvent(name, data);
});
window.addEventListener('error', e => { try { ipcRenderer.send('nfire', '__pageError', [String(e.message) + ' @ ' + (e.filename || '') + ':' + (e.lineno || '')]); } catch (x) {} });
