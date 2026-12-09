// Frame Grabber for Windows: the tablet app's own screens (app/src/main/assets/web) in a desktop window,
// with the tablet's Java side replaced by lib/bridge.js.
'use strict';
const { app, BrowserWindow, ipcMain, session, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const server = require('./lib/server');
const { makeBridge } = require('./lib/bridge');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const pkg = require('./package.json');
const BUILD = +String(pkg.version).split('.').pop() || 0; // CI sets 1.0.<run number>, the same number as fg-<N>
const filesDir = process.env.FG_DATA_DIR || path.join(app.getPath('userData'), 'files');
fs.mkdirSync(filesDir, { recursive: true });

// the page: in the installed app it's copied next to the app; while developing, straight from the Android project
const webDir = [path.join(process.resourcesPath || '', 'web'), path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web')]
  .find(d => fs.existsSync(path.join(d, 'index.html')));
const voskDir = path.dirname(require.resolve('vosk-browser/dist/vosk.js'));

process.on('uncaughtException', e => {
  try { fs.writeFileSync(path.join(filesDir, 'crash.txt'), new Date().toISOString() + ' ' + (e && e.stack || e)); } catch (x) {}
});

let win = null, speechWin = null, speechReady = null, srv = null, bridge = null, webCaps = null;
const event = (name, data) => { if (win && !win.isDestroyed()) win.webContents.send('nev', name, data); };

// ---------- speech: a hidden window runs the offline model ----------
let sttSeq = 0;
const sttWait = new Map();
function speechWindow() {
  if (speechWin && !speechWin.isDestroyed()) return speechReady;
  speechWin = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  speechReady = new Promise(res => ipcMain.once('stt-ready', res));
  speechWin.webContents.on('console-message', (e, level, msg) => { if (level >= 2 && bridge) bridge.logNative('speech: ' + String(msg).slice(0, 300)); });
  speechWin.loadURL(`http://127.0.0.1:${srv.port}/speech/speech.html`);
  speechWin.on('closed', () => { speechWin = null; sttWait.forEach(w => w.reject(new Error('the speech engine closed'))); sttWait.clear(); });
  return speechReady;
}
ipcMain.on('stt-done', (e, r) => { const w = sttWait.get(r.id); if (!w) return; sttWait.delete(r.id); r.ok ? w.resolve(r.result) : w.reject(new Error(r.result)); });
async function stt(pcm, offset) {
  await speechWindow();
  const id = ++sttSeq;
  return new Promise((resolve, reject) => {
    sttWait.set(id, { resolve, reject });
    speechWin.webContents.send('stt', { id, pcm, offset, modelUrl: `http://127.0.0.1:${srv.port}/file?k=${srv.token}&p=vosk-model.tar.gz` });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 950, minWidth: 900, minHeight: 600, backgroundColor: '#141312', title: 'Frame Grabber', show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(`http://127.0.0.1:${srv.port}/app/index.html`);
  // links out of the app open in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`http://127.0.0.1:${srv.port}/`)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('render-process-gone', (e, d) => {
    bridge && bridge.logNative('the screen stopped (' + d.reason + '); it was opened again');
    if (d.reason !== 'clean-exit') setTimeout(() => { try { win.reload(); } catch (x) {} }, 500);
  });
  win.on('closed', () => { win = null; app.quit(); });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  srv = await server.start({ webDir, filesDir, extra: { '/speech': path.join(__dirname, 'speech'), '/vosk': voskDir } });
  bridge = makeBridge({
    filesDir, win: () => win, event, server: srv, version: pkg.version + ' (Windows)', build: BUILD,
    webCaps: () => webCaps, stt, flush: () => {},
  });
  // the microphone, for dictating notes; nothing else is allowed
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media' || perm === 'clipboard-sanitized-write'));

  ipcMain.on('caps', (e, c) => { webCaps = c; e.returnValue = true; });
  ipcMain.on('nsync', (e, m, args) => {
    try { e.returnValue = bridge.sync[m] ? bridge.sync[m](...args) : null; }
    catch (x) { e.returnValue = null; bridge.logNative(m + ': ' + x.message); }
  });
  ipcMain.on('nfire', (e, m, args) => {
    if (m === '__pageError') { bridge.logNative('page error: ' + args[0]); return; }
    try { bridge.sync[m] && bridge.sync[m](...args); } catch (x) { bridge.logNative(m + ': ' + x.message); }
  });
  ipcMain.handle('ncall', async (e, m, args) => {
    const f = bridge.calls[m];
    if (!f) return { ok: false, err: 'unknown call ' + m };
    try { return { ok: true, v: await f(...args) }; }
    catch (x) { return { ok: false, err: String(x && x.message || x) }; }
  });
  createWindow();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
// the last save finishes before the app closes
let quitting = false;
app.on('before-quit', e => {
  if (quitting || !bridge || bridge.saved()) return;
  e.preventDefault(); quitting = true;
  const t0 = Date.now();
  const wait = () => (bridge.saved() || Date.now() - t0 > 8000) ? app.quit() : setTimeout(wait, 100);
  wait();
});
