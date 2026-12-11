// Cloud copies (12/11): GitHub makes the playback copies of the videos that are in Google Drive (.github/workflows/copies.yml,
// cloud/copies.mjs) and the tablet downloads them instead of converting (Cloud.java). Here: the job list the tablet sends, the
// status it reads back, and the downloads. Names: a copy is "<video name>__<size in bytes>.mp4" in "App sync/Frame Grabber copies".
import { S, save, queueDrive, logEvent } from './state.js';
import { N, nativeHas, onNative } from './native.js';

export const cloudKey = v => v.name + '__' + v.size;
export const GITHUB_SECRET = 'https://github.com/danielrstrickland-cell/frame-grabber/settings/secrets/actions/new';
export const GOOGLE_KEYS = 'https://console.cloud.google.com/apis/credentials';
export const GOOGLE_AUDIENCE = 'https://console.cloud.google.com/auth/audience';

const C = () => (S.settings.cloud = S.settings.cloud || {});
export const cloudOn = () => !!C().on && !!(S.settings.drive && S.settings.drive.root) && nativeHas('cloudList');
const account = () => S.settings.drive.root.account || S.settings.drive.active;

/** A video that still needs a playback copy (not known to play as it is, no copy on the tablet yet). */
export const fullCopy = v => Object.keys(v.proxies || {}).some(k => k !== 'quick'); // a quick look doesn't count
export const needsCloud = v => !v.trashed && !v.dupOf && !v.noCopy && v.needsCopy !== false && v.size > 0 && !fullCopy(v);

export const cloud = { fetching: null, pct: 0, checking: false };

/** Where a video stands in the cloud: 'coming' | 'notInDrive' | 'failed' | '' */
export function cloudState(v) {
  const s = S.cloudStatus; if (!s || !cloudOn()) return '';
  const k = cloudKey(v);
  if ((s.queued || []).includes(k)) return 'coming';
  if ((s.failed || {})[k]) return 'failed';
  if ((s.notInDrive || []).includes(k)) return 'notInDrive';
  return '';
}

let jobsTimer = 0;
/** Sends the list of videos that need copies (a few seconds after it changes). */
export function cloudJobsSoon() {
  if (!cloudOn()) return;
  clearTimeout(jobsTimer);
  jobsTimer = setTimeout(async () => {
    const jobs = Object.values(S.videos).filter(needsCloud).sort((a, b) => (a.size || 0) - (b.size || 0)).map(v => ({ name: v.name, size: v.size, dur: v.duration || 0 }));
    const key = jobs.map(cloudKey).join('|');
    if (key === C().sent) return;
    try {
      const rel = await N.writeText('sync/Frame Grabber cloud jobs.json', JSON.stringify({ app: 'Frame Grabber', exported: new Date().toISOString(), jobs }));
      await queueDrive(rel, 'Frame Grabber cloud jobs.json', 'text/plain', ['App sync']);
      C().sent = key; save();
      logEvent('cloud', 'job list sent: ' + jobs.length + ' video' + (jobs.length === 1 ? '' : 's'));
    } catch (e) { console.warn('cloud jobs', e); }
  }, 8000);
}

/** Reads the cloud status and downloads every finished copy the tablet doesn't have yet. */
export async function cloudCheck(changed) {
  if (!cloudOn() || cloud.checking) return;
  cloud.checking = true;
  let got = 0;
  try {
    const r = await N.cloudList(account(), S.settings.drive.root.id);
    if (r && r.status) { try { S.cloudStatus = JSON.parse(r.status); } catch (e) {} }
    const byName = new Map(((r && r.files) || []).map(f => [f.name, f]));
    for (const v of Object.values(S.videos)) {
      if (!needsCloud(v)) continue;
      const f = byName.get(cloudKey(v) + '.mp4');
      if (!f) continue;
      const rel = 'proxy/' + v.id + '_s1080.mp4';
      cloud.fetching = v.id; cloud.pct = 0; if (changed) changed();
      try {
        await N.cloudFetch(account(), f.id, rel);
        v.proxies = v.proxies || {}; v.proxies.s1080 = rel; v.proxy = rel; v.cloudAt = Date.now(); delete v.copyErr;
        got++; logEvent('cloud', v.name + ': cloud copy downloaded'); save();
      } catch (e) { logEvent('cloud', v.name + ': download failed: ' + e.message); }
    }
    C().checked = Date.now(); C().err = ''; save();
  } catch (e) {
    C().err = e.message; save();
    logEvent('cloud', 'check failed: ' + e.message);
  } finally { cloud.checking = false; cloud.fetching = null; if (changed) changed(); }
  return got;
}

/** One line for Settings: how the cloud copies stand. */
export function cloudSummary() {
  const s = S.cloudStatus || {}, c = C();
  const parts = [];
  if (s.done) parts.push(s.done.length + ' made');
  if (s.queued && s.queued.length) parts.push(s.queued.length + ' coming');
  if (s.notInDrive && s.notInDrive.length) parts.push(s.notInDrive.length + ' not in Drive (only on the tablet or card)');
  const f = Object.keys(s.failed || {}).length; if (f) parts.push(f + ' failed (tried again tomorrow)');
  return (parts.length ? parts.join(' · ') : 'Nothing from the cloud yet: GitHub looks every 15 minutes') +
    (s.at ? ' · cloud looked ' + new Date(s.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '') +
    (c.err ? ' · last check: ' + c.err : '');
}

onNative('cloud', p => { if (p && cloud.fetching) cloud.pct = p.pct || 0; const el = cloud.fetching && document.querySelector('[data-mk="' + cloud.fetching + '"]'); if (el) { el.className = 'mk run'; el.textContent = '☁ Downloading copy ' + (p.pct || 0) + '%'; } });
