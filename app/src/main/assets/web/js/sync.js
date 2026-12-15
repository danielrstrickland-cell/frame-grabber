// Field app sync. The field app writes "La Palma sync <time>.json" into an "App sync" folder in the
// Drive folder this app uploads to; or its "La Palma backup <date>.json" sits in a tablet folder.
// This app reads the newest one, and (when switched on) writes "Frame Grabber repairs.json" back.
import { S, save, on, queueDrive, stagesList, unitPad, dailyLines, today, logEvent } from './state.js';
import { N } from './native.js';

export const SYNC_FOLDER = 'App sync';
const dropNum = name => { const m = String(name || '').match(/(\d+\s*[A-Za-z]?)/); return m ? m[1].replace(/\s+/g, '').toUpperCase() : String(name || ''); };

/** Pulls the useful parts out of either file shape. */
export function normalize(raw) {
  const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const c = j.collections || j; // backup file keeps everything under collections
  const config = c.config || {};
  const allow = j.items || (config.allowances && config.allowances.items) || [];
  const rst = j.rstages || (config.rstages && config.rstages.list) || null;
  const drops = {};
  Object.entries(c.drops || {}).forEach(([id, d]) => { drops[id] = { name: d.name || id, num: dropNum(d.name || id), stacks: d.stacks || '' }; });
  // shutters, screens and door/window replacement: the sync file lists them; a backup file has them on its unit records
  let openings = Array.isArray(j.openings) ? j.openings : undefined;
  if (!openings && c.units) {
    const st = (p, k) => (p[k] && p[k].st) || 'none';
    openings = Object.values(c.units).filter(p => st(p, 'shut') !== 'none' || st(p, 'rep') !== 'none' || st(p, 'scr') !== 'none' || p.imp === 'impact' || p.imp === 'non').map(p => ({
      unit: String(p.unit || ''), area: String(p.area || ''), drop: p.drop || '', door: /balcon|slider|door|terrace|patio|lanai/i.test(p.area || ''),
      imp: p.imp === 'impact' || p.imp === 'non' ? p.imp : '',
      shut: st(p, 'shut') === 'none' ? null : { st: p.shut.st, date: p.shut.date || '', removed: p.shut.removed || '', notified: p.shut.notified || '', notes: p.shut.notes || '' },
      scr: st(p, 'scr') === 'none' ? null : { st: p.scr.st, date: p.scr.date || '', back: p.scr.back || '' },
      rep: st(p, 'rep') === 'none' ? null : { st: p.rep.st, up: p.rep.up || '', in: p.rep.in || '', down: p.rep.down || '', notes: p.rep.notes || '' } }));
  }
  return { items: allow.map(i => ({ id: i.id, name: i.name, unit: i.unit || '' })), rstages: rst, drops, repairs: c.repairs || {}, exported: j.exported || '', openings };
}

const STAGE_KEYS = { marked: 'mark', prepped: 'prep', 'eng. ok': 'insp', repaired: 'rep', 'final ok': 'fin' };
function stagesFrom(list) {
  if (!Array.isArray(list) || list.length < 2) return null;
  return list.map((n, i) => [STAGE_KEYS[String(n).toLowerCase()] || 's' + i, String(n)]);
}

function unitOf(r) {
  const st = String(r.stack || '').replace(/\D/g, ''), fl = String(r.floor || '').replace(/\D/g, '');
  if (st.length > 2) return st;
  if (st && fl) return unitPad(fl, st);
  return '';
}

/** Folds the field app's data in. Field-owned fields win; pins, sizes and photos made here stay. */
export function ingest(data, from) {
  const stages = stagesFrom(data.rstages);
  if (stages) S.settings.stages = stages;
  S.field = { items: data.items, drops: data.drops, at: Date.now(), exported: data.exported, from };
  // shutters, screens and door/window replacement per unit opening (field app v81 on); absent in older sync files
  if (Array.isArray(data.openings)) S.field.openings = data.openings.map(o => ({ ...o, dropNum: String((data.drops[o.drop] || {}).num || '') }));
  let added = 0, updated = 0;
  Object.entries(data.repairs).forEach(([fid, fr]) => {
    if (!fr) return;
    if (String(fid).startsWith('tab_')) { // one of ours, round-tripped: take only its stage dates
      const mine = S.repairs[String(fid).slice(4)];
      if (mine && fr.st) { mine.st = { ...fr.st, ...mine.st }; }
      return;
    }
    const id = 'f_' + fid, d = data.drops[fr.drop];
    const cur = S.repairs[id];
    const base = {
      id, src: 'field', fieldId: fid, drop: d ? d.num : String(fr.drop || ''), unit: unitOf(fr) || (cur && cur.unit) || '',
      stack: fr.stack || '', floor: fr.floor || '', num: fr.num || '', sub: fr.sub || '', item: fr.item || '', where: fr.where || '',
      notes: fr.notes || '', prev: !!fr.prev, st: fr.st || {}, fieldQty: fr.qty || '',
    };
    if (cur) { Object.assign(cur, base); updated++; }
    else { S.repairs[id] = { ...base, type: '', pos: null, shape: null, dims: fr.qty ? { L: '' } : {}, photos: { before: [], during: [], after: [] }, created: Date.now(), updated: Date.now() }; added++; }
  });
  S.settings.sync.lastAt = Date.now(); S.settings.sync.lastFrom = from;
  save();
  return { added, updated };
}

/** Reads the newest field app data from Drive, then from the tablet folder. */
export async function pull() {
  if (!on('sync') || !S.settings.sync.read) return null;
  const errs = [];
  const d = S.settings.drive;
  if (d.root && (d.root.account || d.active)) {
    try {
      const f = await N.driveReadNewest(d.root.account || d.active, d.root.id, SYNC_FOLDER, 'La Palma sync');
      if (f && f.text) return { ...ingest(normalize(f.text), 'Drive: ' + f.name), name: f.name };
    } catch (e) { errs.push('Drive: ' + e.message); }
  }
  if (S.settings.sync.backupTree) {
    try {
      const f = await N.folderReadNewest(S.settings.sync.backupTree, 'La Palma backup');
      if (f && f.text) return { ...ingest(normalize(f.text), 'Tablet: ' + f.name), name: f.name };
    } catch (e) { errs.push('Tablet folder: ' + e.message); }
  }
  if (errs.length) throw new Error(errs.join(' · '));
  return null;
}

// ---------- real balcony measurements ("La Palma measurements.json", Drive App sync, read only) ----------
const MEAS_PREFIX = 'La Palma measurements';
const num = x => (typeof x === 'number' && isFinite(x) ? x : (typeof x === 'string' && x.trim() !== '' && isFinite(+x) ? +x : null));
/**
 * Applies a parsed measurements file {kind:'lapalma-measurements', v, at, building, drops}. Keeps it in S.measure and, for each drop with
 * a `balcony` object, makes or updates the balcony type 'M<drop>' (measured: true) in inches/12. A drop gets that type ONLY if it has no
 * assignment or its type is a guess (guess: true), or it still has the auto-added "WC" West corner type at its seeded values (an edited WC
 * is left alone and the drop counts as skipped): what the owner set is never touched. Re-running the same file changes nothing.
 * stageIn (swing stage width) is not a wall length and is never used. Returns {applied, skipped, assigned, changed}.
 */
const WC_SEED = { id: 'WC', name: 'West corner', width: 20.25, depth: 6, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 4 }; // what loadState seeds
/** True while the auto-added "West corner" type is exactly as seeded (nothing the owner edited). */
const wcUntouched = t => !!t && Object.keys(t).length === Object.keys(WC_SEED).length && Object.keys(WC_SEED).every(k => t[k] === WC_SEED[k]);
export function applyMeasure(raw) {
  const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!j || j.kind !== 'lapalma-measurements' || !j.drops || typeof j.drops !== 'object') throw new Error('not a measurements file');
  const types = S.settings.balconyTypes, assign = S.settings.dropBalcony;
  const bld = j.building && typeof j.building === 'object' ? j.building : {};
  const dflt = types.find(t => t.id === 'A') || types[0] || { width: 14, depth: 6, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 2 };
  const before = JSON.stringify([S.measure, types, assign]);
  let applied = 0, skipped = 0, assigned = 0;
  Object.entries(j.drops).forEach(([k, d]) => {
    const b = d && d.balcony; if (!b || typeof b !== 'object') return;
    const drop = String(k).trim(), id = 'M' + drop, depth = num(b.depthIn);
    if (!drop || !(depth > 0)) { skipped++; return; }
    const wc = types.find(x => x.id === 'WC'), onWC = assign[drop] === 'WC' && !!wc;
    if (onWC && !wcUntouched(wc)) { skipped++; return; } // West corner edited by the owner: leave the drop as it is
    let t = types.find(x => x.id === id);
    if (t && !t.measured) { skipped++; return; } // the owner has a type of this name (or edited it): hands off
    const len = num(b.lengthIn), rail = num(b.railIn) != null ? num(b.railIn) : num(bld.railIn), sl = num(b.sliders);
    const base = t || dflt;
    const nt = {
      id, name: 'Drop ' + drop + ' (measured)',
      width: len > 0 ? len / 12 : base.width, depth: depth / 12,
      rail: rail > 0 ? rail : base.rail, slab: base.slab, sideThick: base.sideThick, sides: base.sides,
      sliders: sl != null && sl >= 0 ? sl : base.sliders, measured: true,
    };
    if (base.floor) nt.floor = base.floor;
    if (t) Object.assign(t, nt); else types.push(nt);
    applied++;
    const cur = assign[drop], ct = cur && types.find(x => x.id === cur);
    if (!cur || !ct || ct.guess || onWC) { if (cur !== id) { assign[drop] = id; assigned++; } }
  });
  S.measure = { at: String(j.at || ''), building: bld, drops: j.drops };
  const changed = JSON.stringify([S.measure, types, assign]) !== before;
  if (changed) save();
  return { applied, skipped, assigned, changed, at: S.measure.at };
}

/** Reads the newest "La Palma measurements*.json" from Drive App sync (read only) and applies it. Never throws. */
export async function pullMeasure(loud) {
  if (!on('sync') || !S.settings.sync.read) return null;
  const d = S.settings.drive;
  if (!(d.root && (d.root.account || d.active))) return null;
  try {
    const f = await N.driveReadNewest(d.root.account || d.active, d.root.id, SYNC_FOLDER, MEAS_PREFIX);
    if (!f || !f.text) return null;
    const r = applyMeasure(f.text);
    if (r.changed || loud) logEvent('sync', `measurements: ${r.applied} drops applied, ${r.skipped} skipped` + (r.assigned ? `, ${r.assigned} assigned` : ''));
    return r;
  } catch (e) { logEvent('sync', 'measurements: ' + (e && e.message || e)); return null; }
}

/** Repairs made or measured here, in the field app's shape, for it to pick up. */
export function exportPayload() {
  const fieldDropId = num => { const f = S.field && S.field.drops || {}; const e = Object.entries(f).find(([, d]) => d.num === String(num).toUpperCase()); return e ? e[0] : String(num); };
  const out = {};
  Object.values(S.repairs).forEach(r => {
    if (r.deleted) return;
    const key = r.src === 'field' ? r.fieldId : 'tab_' + r.id;
    out[key] = {
      drop: fieldDropId(r.drop), num: r.num, sub: r.sub || '', stack: r.stack || '', floor: r.floor || '', item: r.item || '',
      qty: r.qty || r.fieldQty || '', where: [r.where, r.pos ? r.pos.s : ''].filter(Boolean).join(' · '), notes: r.notes || '', prev: !!r.prev,
      st: r.st || {}, size: r.dims || {}, type: r.type || '', fromTablet: r.src !== 'field',
    };
  });
  return { app: 'Frame Grabber', exported: new Date().toISOString(), stages: stagesList().map(s => s[1]), repairs: out };
}

let dailyTimer = null, dailySent = '';
/** Today's activity for the field app's Daily Log: written to Drive when it changes (field app sync on, Drive folder picked). */
export function dailySoon() {
  if (!on('sync') || !S.settings.drive.root) return;
  clearTimeout(dailyTimer);
  dailyTimer = setTimeout(async () => {
    try {
      const lines = dailyLines(), body = JSON.stringify({ app: 'Frame Grabber', date: today(), lines, at: new Date().toISOString() });
      const key = today() + '|' + lines.join('|');
      if (!lines.length || key === dailySent || key === S.settings.sync.dailySent) return;
      const rel = await N.writeText('sync/Frame Grabber daily.json', body);
      await queueDrive(rel, 'Frame Grabber daily.json', 'text/plain', [SYNC_FOLDER]);
      dailySent = S.settings.sync.dailySent = key; save();
    } catch (e) { console.warn('daily push', e); }
  }, 15000);
}
let photosTimer = null, photosSent = '';
/** Saved photos with their unit and drop (read from the QR card): "Frame Grabber photos.json" for the field app. Metadata only, no pictures. */
export function photosList() {
  const dr = s => { const v = S.videos[s.videoId]; return (s.drop || (v && v.drop) || '') + ''; };
  return Object.values(S.shots).filter(s => s.unit && s.saved && s.name).map(s => ({
    id: s.id, unit: String(s.unit), stack: String(+String(s.unit).slice(-2)), floor: String(s.unit).length > 2 ? String(s.unit).slice(0, -2) : '',
    drop: dr(s), name: s.name, folder: 'Stack ' + (+String(s.unit).slice(-2)) + '/Unit ' + s.unit, seq: s.seq || 0,
    note: s.note || '', at: new Date(s.takenAt || s.created || Date.now()).toISOString(), uploaded: !!s.queued,
  })).sort((a, b) => a.unit.localeCompare(b.unit) || a.seq - b.seq);
}
export function photosSoon() {
  if (!on('sync') || !S.settings.drive.root) return;
  clearTimeout(photosTimer);
  photosTimer = setTimeout(async () => {
    try {
      const list = photosList(), key = list.length + '|' + list.map(p => p.id + p.uploaded + p.drop + p.note.length).join(',');
      if (!list.length || key === photosSent || key === S.settings.sync.photosSent) return;
      const body = JSON.stringify({ app: 'Frame Grabber', exported: new Date().toISOString(), photos: list });
      const rel = await N.writeText('sync/Frame Grabber photos.json', body);
      await queueDrive(rel, 'Frame Grabber photos.json', 'text/plain', [SYNC_FOLDER]);
      photosSent = S.settings.sync.photosSent = key; save();
    } catch (e) { console.warn('photos push', e); }
  }, 20000);
}
let pushTimer = null;
/** Queues the repairs file for Drive (a few seconds after the last change). */
export function pushSoon() {
  if (!on('sync') || !S.settings.sync.write || !S.settings.drive.root) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try {
      const rel = await N.writeText('sync/Frame Grabber repairs.json', JSON.stringify(exportPayload()));
      await queueDrive(rel, 'Frame Grabber repairs.json', 'text/plain', [SYNC_FOLDER]); // text so the field app's Drive reader can open it
    } catch (e) { console.warn('sync push', e); }
  }, 8000);
}
