// Claude, through the La Palma field app: the tablet leaves a request in Drive ("App sync/Claude requests"),
// the field app (open on any device, with Tablet app sync on) answers it with Claude, and the tablet
// picks the answer up. No API key; uses the Claude plan the field app runs under.
import { S, save, uid, queueDrive, on, codes, logEvent } from './state.js';
import { N, fileUrl } from './native.js';

export const AI_DIR = ['App sync', 'Claude requests'];
export const pending = () => Object.entries(S.ai || {});
const acct = () => { const d = S.settings.drive; return d.root ? d.root.account || d.active : ''; };

function imageB64(rel, max = 1024) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      res(c.toDataURL('image/jpeg', .68).split(',')[1]);
    };
    im.onerror = () => rej(new Error('photo not readable'));
    im.src = fileUrl(rel);
  });
}

export const ready = () => on('claude') && !!S.settings.drive.root;

/** kind: note | summary | tag. ref: what the answer belongs to (shot id, unit, video id). */
export async function ask(kind, ref, data, imageRels) {
  if (!ready()) return null;
  // one open request per thing
  const dupe = pending().find(([, p]) => p.kind === kind && p.ref === ref);
  if (dupe) return dupe[0];
  const id = uid('q');
  // each photo goes up as its own small text file (base64 JPEG), so the request itself stays tiny
  const images = [];
  for (const rel of (imageRels || []).slice(0, 4)) {
    try {
      const b64 = await imageB64(rel, 800), name = `FG request ${id} img${images.length + 1}.txt`;
      await queueDrive(await N.writeText(`ai/${id}_${images.length + 1}.txt`, b64), name, 'text/plain', AI_DIR);
      images.push(name);
    } catch (e) {}
  }
  const req = { app: 'Frame Grabber', id, kind, ref, data, images, codes: codes().map(c => ({ id: c.id, name: c.name, unit: c.unit })), at: new Date().toISOString() };
  const rel = await N.writeText('ai/' + id + '.txt', JSON.stringify(req));
  await queueDrive(rel, 'FG request ' + id + '.json', 'text/plain', AI_DIR);
  S.ai = S.ai || {}; S.ai[id] = { kind, ref, at: Date.now() }; save();
  logEvent('claude', 'asked ' + kind + ' for ' + ref);
  return id;
}

let busy = false;
/** Fetches answers; apply(answer, request) puts each one in place. */
export async function collect(apply) {
  if (busy || !pending().length || !S.settings.drive.root) return 0;
  busy = true;
  try {
    const got = await N.driveTake(acct(), S.settings.drive.root.id, AI_DIR, 'FG answer');
    let n = 0;
    for (const f of got || []) {
      let a; try { a = JSON.parse(String(f.text).slice(String(f.text).indexOf('{'))); } catch (e) { continue; }
      const p = (S.ai || {})[a.id]; if (!p) continue;
      try { apply(a, p); } catch (e) { logEvent('claude', 'could not use answer ' + a.id + ': ' + e.message); }
      delete S.ai[a.id]; n++;
      N.driveTrash(acct(), S.settings.drive.root.id, AI_DIR, 'FG request ' + a.id).catch(() => {});
    }
    // give up on requests nobody answered in a week
    pending().forEach(([id, p]) => { if (Date.now() - p.at > 7 * 864e5) delete S.ai[id]; });
    save();
    return n;
  } catch (e) { logEvent('claude', 'collect: ' + e.message); return 0; }
  finally { busy = false; }
}
