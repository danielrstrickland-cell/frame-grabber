// Google Drive on the PC goes through Google Drive for desktop: the app reads and writes the Drive folder on this
// computer and Drive syncs it. The page's "account" is the Drive folder (e.g. G:\My Drive) and every Drive folder
// id is a full path on this PC, so nothing in the page had to change.
'use strict';
const fs = require('fs');
const path = require('path');

/** Drive for desktop folders on this PC (G:\My Drive and the like). */
function candidates() {
  const out = [];
  if (process.platform === 'win32') {
    for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      for (const sub of ['My Drive', 'Meine Ablage', 'Mi unidad']) {
        const p = `${L}:\\${sub}`;
        try { if (fs.statSync(p).isDirectory()) out.push(p); } catch (e) {}
      }
    }
  }
  const home = require('os').homedir();
  for (const p of [path.join(home, 'Google Drive', 'My Drive'), path.join(home, 'My Drive'), path.join(home, 'Google Drive')]) {
    try { if (fs.statSync(p).isDirectory() && !out.includes(p)) out.push(p); } catch (e) {}
  }
  return out;
}

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };

function checkRoot(account) {
  if (!account) throw new Error('Pick your Drive folder in Settings (Add account), or start Google Drive for desktop');
  if (!isDir(account)) throw new Error(`Google Drive for desktop isn't showing ${account}. Start Drive for desktop, then try again`);
}

/** Folders in a Drive folder: [{id (full path), name}]. parent '' = the top of Drive. */
function folders(account, parent) {
  const dir = parent || account;
  checkRoot(account);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('$'))
    .map(d => ({ id: path.join(dir, d.name), name: d.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A folder path under root; made where missing when `make`. Matches names without caring about case (like Saf.dir). */
function folderPath(root, names, make) {
  let dir = root;
  for (const n of names || []) {
    if (!n) continue;
    let hit = null;
    try { hit = fs.readdirSync(dir, { withFileTypes: true }).find(d => d.isDirectory() && d.name.toLowerCase() === String(n).toLowerCase()); } catch (e) {}
    if (hit) dir = path.join(dir, hit.name);
    else if (make) { dir = path.join(dir, n); fs.mkdirSync(dir, { recursive: true }); }
    else return null;
  }
  return dir;
}

/** Files in a folder whose names start with prefix, oldest first: [{file, name, modified}]. */
function list(dir, prefix) {
  if (!dir || !isDir(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isFile() && d.name.startsWith(prefix) && !d.name.startsWith('~$'))
    .map(d => { const f = path.join(dir, d.name); let m = 0; try { m = fs.statSync(f).mtimeMs; } catch (e) {} return { file: f, name: d.name, modified: m }; })
    .sort((a, b) => a.modified - b.modified);
}

/** Writes a file safely: a temporary name first, then moved into place (Drive never syncs half a file). */
function writeAtomic(dst, data, src) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = path.join(path.dirname(dst), '.fg-' + process.pid + '-' + Date.now() + '.part');
  if (src) fs.copyFileSync(src, tmp); else fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, dst); }
  catch (e) { // Windows will not replace a file another program has open for a moment: try again after a breath
    try { fs.rmSync(dst, { force: true }); fs.renameSync(tmp, dst); } catch (e2) { try { fs.unlinkSync(tmp); } catch (x) {} throw e2; }
  }
}

/** The same for a big file, without holding up the app while it copies. */
async function copyAtomic(dst, src) {
  await fs.promises.mkdir(path.dirname(dst), { recursive: true });
  const tmp = path.join(path.dirname(dst), '.fg-' + process.pid + '-' + Date.now() + '.part');
  await fs.promises.copyFile(src, tmp);
  try { await fs.promises.rename(tmp, dst); }
  catch (e) { try { await fs.promises.rm(dst, { force: true }); await fs.promises.rename(tmp, dst); } catch (e2) { await fs.promises.rm(tmp, { force: true }).catch(() => {}); throw e2; } }
}

// ---------- the upload queue (UploadQueue.java): items are copied into the Drive folder, one at a time ----------
class Uploads {
  constructor(filesDir, onChange) {
    this.file = path.join(filesDir, 'uploads.json');
    this.filesDir = filesDir;
    this.now = '';
    this.busy = false;
    this.onChange = onChange || (() => {});
    this.items = [];
    try { this.items = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {}
    this.items.forEach(i => { if (i.status !== 'done' && i.status !== 'failed') { i.status = 'waiting'; } });
    this.timer = setInterval(() => this.kick(), 30000);
  }
  store() {
    const done = this.items.filter(i => i.status === 'done');
    if (done.length > 300) { const keep = new Set(done.slice(-300)); this.items = this.items.filter(i => i.status !== 'done' || keep.has(i)); }
    try { writeAtomic(this.file, JSON.stringify(this.items)); } catch (e) {}
  }
  add(item) {
    item.status = 'waiting'; item.tries = 0; item.added = Date.now();
    this.items.push(item); this.store(); this.kick();
  }
  summary() {
    const s = { waiting: 0, failed: 0, wifi: 0, done: 0, needsSignIn: false, now: this.now };
    this.items.forEach(i => { if (s[i.status] != null) s[i.status]++; });
    return s;
  }
  retryFailed() { this.items.forEach(i => { if (i.status === 'failed') { i.status = 'waiting'; i.tries = 0; } }); this.store(); this.kick(); }
  async kick() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const it of this.items) {
        if (it.status !== 'waiting') continue;
        try {
          checkRoot(it.root);
          const dir = folderPath(it.root, it.folders || [], true);
          const src = it.rel ? path.join(this.filesDir, it.rel) : it.uri;
          if (!src || !fs.existsSync(src)) throw Object.assign(new Error('the file to upload is gone'), { perm: true });
          this.now = 'Uploading ' + it.name; this.onChange();
          const dst = path.join(dir, it.name);
          if (path.resolve(src) !== path.resolve(dst)) await copyAtomic(dst, src);
          it.status = 'done'; it.doneAt = Date.now(); delete it.error;
        } catch (e) {
          it.tries = (it.tries || 0) + 1; it.error = String(e.message);
          // Drive for desktop not running: keep waiting, without using up the tries
          if (/Drive for desktop|Pick your Drive/.test(it.error)) { it.tries--; this.store(); break; }
          it.status = it.tries >= 5 || e.perm ? 'failed' : 'waiting';
        }
        this.store();
      }
    } finally { this.now = ''; this.busy = false; this.onChange(); }
  }
}

module.exports = { candidates, folders, folderPath, list, writeAtomic, copyAtomic, checkRoot, Uploads, isDir };
