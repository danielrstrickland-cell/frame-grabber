// Cloud copies (12/11): GitHub makes the tablet's playback copies from the videos that are in Google Drive.
//   node cloud/copies.mjs plan            -> reads the tablet's job list, writes the status file, prints the work list (GITHUB_OUTPUT)
//   node cloud/copies.mjs convert <json>  -> one video: download, convert (same picture as the tablet's sharp 1080p copy), upload
// The key is the FG_DRIVE secret (base64 JSON {c: client id, s: client secret, r: refresh token}) made by the tablet's
// "Connect cloud copies". The repo is public, so the logs never name a video: only counts and short codes.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const API = process.env.DRIVE_API || 'https://www.googleapis.com';
const TOKEN_URL = process.env.TOKEN_URL || 'https://oauth2.googleapis.com/token';
const JOBS = 'Frame Grabber cloud jobs.json', STATUS = 'Frame Grabber cloud status.json', COPIES = 'Frame Grabber copies';
const FOLDER = 'application/vnd.google-apps.folder';
const MAX = +(process.env.MAX_JOBS || 24);
const code = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h.toString(36); };
export const keyOf = (name, size) => `${name}__${size}`;

let tok = null;
async function token() {
  if (tok && tok.until > Date.now()) return tok.t;
  const raw = process.env.FG_DRIVE || '';
  if (!raw) throw new Error('FG_DRIVE is not set');
  const k = JSON.parse(Buffer.from(raw.trim(), 'base64').toString('utf8'));
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: k.c, client_secret: k.s, refresh_token: k.r }) });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error('Google refused the key: ' + (j.error_description || j.error || r.status) + ' (sign in again on the tablet)');
  tok = { t: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
  return tok.t;
}
async function api(path, opt = {}) {
  for (let i = 0; ; i++) {
    const r = await fetch(API + path, { ...opt, headers: { Authorization: 'Bearer ' + await token(), ...(opt.headers || {}) } });
    if ((r.status === 429 || r.status >= 500) && i < 4) { await new Promise(res => setTimeout(res, 2000 * 2 ** i)); continue; }
    if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r;
  }
}
const q = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function search(query, fields = 'files(id,name,size,parents,modifiedTime)', order = '') {
  const out = []; let page = '';
  do {
    const r = await (await api(`/drive/v3/files?pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=nextPageToken,${fields}&q=${encodeURIComponent(query)}${order ? '&orderBy=' + encodeURIComponent(order) : ''}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`)).json();
    out.push(...(r.files || [])); page = r.nextPageToken || '';
  } while (page);
  return out;
}
const text = async id => (await api(`/drive/v3/files/${id}?alt=media&supportsAllDrives=true`)).text();
async function folder(parent, name) {
  const f = await search(`'${q(parent)}' in parents and name = '${q(name)}' and mimeType = '${FOLDER}' and trashed = false`);
  if (f.length) return f[0].id;
  const r = await (await api('/drive/v3/files?supportsAllDrives=true&fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })).json();
  return r.id;
}
/** Uploads a file (resumable), replacing one of the same name in that folder. */
async function upload(parent, name, file, mime) {
  const old = await search(`'${q(parent)}' in parents and name = '${q(name)}' and trashed = false`);
  const size = fs.statSync(file).size;
  const meta = old.length ? {} : { name, parents: [parent] };
  const start = await api(old.length ? `/upload/drive/v3/files/${old[0].id}?uploadType=resumable&supportsAllDrives=true` : '/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true',
    { method: old.length ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) }, body: JSON.stringify(meta) });
  const loc = start.headers.get('location');
  const r = await fetch(loc, { method: 'PUT', headers: { 'Content-Length': String(size), 'Content-Type': mime }, body: fs.createReadStream(file), duplex: 'half' });
  if (!r.ok) throw new Error('upload failed: ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return (await r.json()).id;
}
function out(name, value) {
  const f = process.env.GITHUB_OUTPUT;
  if (f) fs.appendFileSync(f, `${name}=${value}\n`); else console.log(`${name}=${value}`);
}

export async function plan() {
  if (!process.env.FG_DRIVE) { console.log('Cloud copies are not set up yet (no FG_DRIVE secret).'); out('work', '[]'); return; }
  const jobsFiles = await search(`name = '${q(JOBS)}' and trashed = false`, 'files(id,parents,modifiedTime)', 'modifiedTime desc');
  if (!jobsFiles.length) { console.log('No job list from the tablet yet.'); out('work', '[]'); return; }
  const sync = jobsFiles[0].parents[0];
  const jobs = (JSON.parse(await text(jobsFiles[0].id)).jobs || []).filter(j => j && j.name && j.size);
  const dir = await folder(sync, COPIES);
  const have = new Map((await search(`'${q(dir)}' in parents and trashed = false`)).map(f => [f.name, f]));
  const status = { app: 'Frame Grabber cloud copies', at: new Date().toISOString(), done: [], queued: [], notInDrive: [], failed: {} };
  const work = [];
  for (const j of jobs) {
    const key = keyOf(j.name, j.size);
    if (have.has(key + '.mp4')) { status.done.push(key); continue; }
    const bad = have.get(key + '.failed.txt');
    if (bad) {
      // a failed one is tried again a day later
      if (Date.now() - Date.parse(bad.modifiedTime || 0) < 864e5) { status.failed[key] = (await text(bad.id)).slice(0, 300); continue; }
    }
    const found = (await search(`name = '${q(j.name)}' and trashed = false and mimeType != '${FOLDER}'`)).filter(f => +f.size === +j.size && f.parents && f.parents[0] !== dir);
    if (!found.length) { status.notInDrive.push(key); continue; }
    if (work.length < MAX) { work.push(Buffer.from(JSON.stringify({ id: found[0].id, key, dir })).toString('base64')); status.queued.push(key); }
    else status.queued.push(key); // next run
  }
  fs.writeFileSync('/tmp/status.json', JSON.stringify(status));
  await upload(sync, STATUS, '/tmp/status.json', 'text/plain');
  console.log(`jobs ${jobs.length}: ${status.done.length} done, ${work.length} to make now, ${status.queued.length - work.length} next time, ${status.notInDrive.length} not in Drive, ${Object.keys(status.failed).length} failed`);
  out('work', JSON.stringify(work));
}

function run(cmd, args) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    p.on('close', c => c === 0 ? res(err) : rej(new Error(cmd + ' failed: ' + err.split('\n').filter(Boolean).slice(-4).join(' | '))));
  });
}
async function probe(file) {
  const r = await new Promise((res, rej) => {
    const p = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_primaries,color_space', '-of', 'json', file]);
    let s = ''; p.stdout.on('data', d => { s += d; }); p.on('close', c => c === 0 ? res(s) : rej(new Error('ffprobe failed')));
  });
  const st = (JSON.parse(r).streams || [])[0] || {};
  return /2020/.test(st.color_primaries || '') || /2020/.test(st.color_space || '');
}
/** The same picture as the tablet's sharp copy (Soft.chain with "cs"): 30 fps, short side 1080, BT.2020 colours turned into BT.709
 *  after the resize, H.264 the tablet's own decoder plays, AAC sound. */
export function ffArgs(inp, outp, wide) {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    '-vf', 'fps=30,format=yuv420p,' + "scale=w='if(gt(iw,ih),-2,min(iw,1080))':h='if(gt(iw,ih),min(ih,1080),-2)':flags=bicubic"
      + (wide ? ',colorspace=all=bt709:iall=bt2020:fast=1:format=yuv420p' : ''),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '10M', '-bufsize', '20M', '-profile:v', 'high', '-level', '4.1',
    '-g', '30', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', outp];
}
export async function convert(job) {
  const tag = code(job.key);
  const began = Date.now();
  try {
    const r = await api(`/drive/v3/files/${job.id}?alt=media&supportsAllDrives=true`);
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream('/tmp/in.mov'));
    const got = Date.now();
    await run('ffmpeg', ffArgs('/tmp/in.mov', '/tmp/out.mp4', await probe('/tmp/in.mov')));
    const made = Date.now();
    await upload(job.dir, job.key + '.mp4', '/tmp/out.mp4', 'video/mp4');
    console.log(`copy ${tag}: downloaded ${((got - began) / 1000).toFixed(0)} s, converted ${((made - got) / 1000).toFixed(0)} s, uploaded ${((Date.now() - made) / 1000).toFixed(0)} s, ${(fs.statSync('/tmp/out.mp4').size / 1e6).toFixed(0)} MB`);
  } catch (e) {
    console.log(`copy ${tag} failed: ${e.message.replace(/\/tmp\/\S+/g, 'file')}`);
    fs.writeFileSync('/tmp/failed.txt', new Date().toISOString() + ' ' + e.message);
    try { await upload(job.dir, job.key + '.failed.txt', '/tmp/failed.txt', 'text/plain'); } catch (x) {}
    process.exitCode = 1;
  }
}

if (process.argv[1] && process.argv[1].endsWith('copies.mjs')) {
  const [cmd, arg] = process.argv.slice(2);
  (cmd === 'plan' ? plan() : cmd === 'convert' ? convert(JSON.parse(Buffer.from(arg, 'base64').toString('utf8'))) : Promise.reject(new Error('plan or convert')))
    .catch(e => { console.log('Stopped: ' + e.message); process.exitCode = 1; });
}
