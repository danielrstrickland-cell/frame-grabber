// Claude, through the La Palma field app: the tablet leaves a request in Drive ("App sync/Claude requests"),
// the field app (open on any device, with Tablet app sync on) answers it with Claude, and the tablet
// picks the answer up. No API key; uses the Claude plan the field app runs under.
import { S, save, uid, queueDrive, on, codes, logEvent } from './state.js';
import { N, fileUrl } from './native.js';

export const AI_DIR = ['App sync', 'Claude requests'];
export const pending = () => Object.entries(S.ai || {});
const acct = () => { const d = S.settings.drive; return d.root ? d.root.account || d.active : ''; };

/**
 * A photo as base64 JPEG for Claude. The helper's model sees pictures at about 1.2 megapixels, so a whole frame is sent at
 * 1280 px and fine detail (a hairline crack, a spray mark) goes as a separate close-up cut from the full-size frame.
 * crop = [x0, y0, x1, y1] as fractions of the picture.
 */
function imageB64(rel, max = 1280, crop = null) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => {
      const W = im.naturalWidth, H = im.naturalHeight;
      const [x0, y0, x1, y1] = crop ? crop.map((v, i) => Math.max(0, Math.min(1, v)) * (i % 2 ? H : W)) : [0, 0, W, H];
      const sw = Math.max(8, x1 - x0), sh = Math.max(8, y1 - y0), k = Math.min(1, max / Math.max(sw, sh));
      const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
      c.getContext('2d').drawImage(im, x0, y0, sw, sh, 0, 0, c.width, c.height);
      res(c.toDataURL('image/jpeg', .8).split(',')[1]);
    };
    im.onerror = () => rej(new Error('photo not readable'));
    im.src = fileUrl(rel);
  });
}

/** A close-up box around a spot (fractions), at least `min` of the picture on each side, kept inside the picture. */
export function around(cx, cy, w, h, min = .3) {
  const bw = Math.min(1, Math.max(min, w * 2.4)), bh = Math.min(1, Math.max(min, h * 2.4));
  const x0 = Math.max(0, Math.min(1 - bw, cx - bw / 2)), y0 = Math.max(0, Math.min(1 - bh, cy - bh / 2));
  return [x0, y0, x0 + bw, y0 + bh];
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
  // a picture is a file, or {rel, crop, label} for a close-up; the labels tell Claude what each picture is
  const images = [], labels = [];
  for (const it of (imageRels || []).slice(0, 4)) {
    const pic = typeof it === 'string' ? { rel: it } : it;
    try {
      const b64 = await imageB64(pic.rel, kind === 'pass' ? 1024 : 1280, pic.crop || null), name = `FG request ${id} img${images.length + 1}.txt`;
      await queueDrive(await N.writeText(`ai/${id}_${images.length + 1}.txt`, b64), name, 'text/plain', AI_DIR);
      images.push(name);
      labels.push('picture ' + images.length + ': ' + (pic.label || (pic.crop ? 'close-up' : 'whole frame')));
    } catch (e) {}
  }
  if (labels.some(l => !l.endsWith('whole frame'))) data = Object.assign({}, data, { pictures: labels });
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
