import { N } from './native.js';

// Stack(s) behind each drop: drops 1-8 from the La Palma field app, the rest from the dividing walls
// on the typical floor plan; drop 4/5 confirmed on site (207 at D4, 208 at D5). Fix any in Set stacks.
const MAP_VERSION = 2;
const SEED_STACKS = { 1: ['6'], 2: ['7'], 3: ['7'], 4: ['7'], 5: ['8'], 6: ['8', '9'], 7: ['9'], 8: ['10'], 9: ['10'], 10: ['10'],
  11: ['11'], 12: ['11'], 13: ['12'], 14: ['12'], 15: ['12'], 16: ['12'], 17: ['14'], 18: ['14'], 19: ['14'], 20: ['15'],
  21: ['15', '16'], 22: ['16'], 23: ['17'], 24: ['17'], 25: ['17'], 26: ['1'], 27: ['1'], 28: ['1'], 29: ['2'], 30: ['2'],
  31: ['3'], 32: ['3'], 33: ['3'], 34: ['4'], 35: ['5', '4'], 36: ['5'], 37: ['6'], 38: ['6'] };
// Units already pre-inspected on Drop 6 before this app (from the Building View).
const SEED_DONE = ['108', '109', '208', '209', '308', '309', '408', '409', '508', '509', '608', '609'];

export const FLOORS = 6;

// Field app's repair stages; the synced list replaces these.
export const DEFAULT_STAGES = [['mark', 'Marked'], ['prep', 'Prepped'], ['insp', 'Eng. OK'], ['rep', 'Repaired'], ['fin', 'Final OK']];
// Three standard balconies. Sizes are guesses from the floor plan until typed over (guess: true).
export const DEFAULT_BALCONIES = [
  { id: 'A', name: 'Type A', width: 14, depth: 6, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 2, guess: true },
  { id: 'B', name: 'Type B', width: 18, depth: 7, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 3, guess: true },
  { id: 'C', name: 'Type C', width: 11, depth: 5, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 2, guess: true },
];

function fresh() {
  const units = {};
  SEED_DONE.forEach(u => { units[u] = { done: true, doneNote: 'Pre-inspected before this app' }; });
  return {
    v: 1,
    mapV: MAP_VERSION,
    settings: {
      inspector: '',
      company: 'DR Building and Restoration',
      address: 'La Palma Condominium, 2860 S Ocean Blvd, Palm Beach FL',
      sources: [],
      output: null,
      stamp: { date: true, unit: true, stack: true, gps: false, logo: true },
      wmCorner: 'tr',
      zipMode: 'drive-unit',
      wifiOnly: true,
      groupGapMin: 10,
      color: '#e3262b',
      drive: { accounts: [], active: '', root: null },
      features: {},
      model: { style: 'realistic', quality: 'auto', sunLive: true, sunHour: 14, sunMode: 'real', photoClose: true, photoBld: false },
      windLimit: 25,
      sync: { read: true, write: false, backupTree: '', backupName: '', lastAt: 0, lastFrom: '' },
      elevMode: 'both',
      balconyTypes: DEFAULT_BALCONIES.map(b => ({ ...b })),
      dropBalcony: {},
      stages: DEFAULT_STAGES.map(s => s.slice()),
      codes: [],
      filled: {},
    },
    repairs: {},
    plan: { date: '', drops: [] },
    stageAt: {},
    field: null,
    stackMap: Object.fromEntries(Object.entries(SEED_STACKS).map(([d, s]) => [d, { stacks: s, seeded: true }])),
    units,
    videos: {},
    shots: {},
  };
}

export let S = fresh();

export function loadState() {
  try {
    const raw = N.loadState();
    if (raw) {
      const s = JSON.parse(raw);
      const f = fresh();
      if ((s.mapV || 1) < MAP_VERSION) {
        // bring in the new drop map, but never overwrite a drop set by hand
        s.stackMap = s.stackMap || {};
        Object.entries(SEED_STACKS).forEach(([d, st]) => { const cur = s.stackMap[d]; if (!cur || cur.seeded) s.stackMap[d] = { stacks: st, seeded: true }; });
        s.mapV = MAP_VERSION;
      }
      const ss = s.settings || {};
      S = { ...f, ...s, settings: { ...f.settings, ...ss, stamp: { ...f.settings.stamp, ...(ss.stamp || {}) }, drive: { ...f.settings.drive, ...(ss.drive || {}) },
        model: { ...f.settings.model, ...(ss.model || {}) }, sync: { ...f.settings.sync, ...(ss.sync || {}) } } };
      ['repairs', 'stageAt'].forEach(k => { S[k] = S[k] || {}; });
      // "._IMG_1234.MOV" entries are a Mac's info files, never videos: drop them unless a photo points at one (none can)
      const used = new Set(Object.values(S.shots || {}).map(x => x && x.videoId));
      Object.keys(S.videos || {}).forEach(id => { const v = S.videos[id]; if (v && String(v.name || '').startsWith('._') && !used.has(id)) delete S.videos[id]; });
      // fg-19: the web player used to count sound alone as playing; forget the players picked that way
      if ((S.settings.playV || 1) < 3) {
        // fg-21: copies made before were empty files: start those over
        S.settings.playback = {}; S.settings.playV = 3;
        Object.values(S.videos || {}).forEach(v => { delete v.proxies; delete v.proxy; });
      }
    }
    // fg-56: the west corner balconies (Drops 1 and 2) measured by Daniel, 243 in outside to outside of the knee walls, 4-panel slider.
    // Added once; a drop he already set keeps his choice, and if he deletes the type it stays deleted.
    if (!S.settings.westCorner) {
      S.settings.westCorner = 1;
      if (!S.settings.balconyTypes.some(t => t.id === 'WC')) S.settings.balconyTypes.push({ id: 'WC', name: 'West corner', width: 20.25, depth: 6, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 4 });
      ['1', '2'].forEach(d => { if (!S.settings.dropBalcony[d]) S.settings.dropBalcony[d] = 'WC'; });
    }
  } catch (e) { console.error('state', e); }
  return S;
}

let saveTimer = null;
let backupTimer = null, lastBackup = 0;
export function save(now) {
  clearTimeout(saveTimer);
  const go = () => {
    const json = JSON.stringify(S);
    N.saveState(json);
    // a copy in the tablet folder, so an uninstall or a new tablet loses nothing
    if (S.settings.output && !backupTimer) {
      backupTimer = setTimeout(() => {
        backupTimer = null; lastBackup = Date.now();
        N.backupState(S.settings.output.tree, JSON.stringify(S)).catch(() => {});
      }, Math.max(5000, 120000 - (Date.now() - lastBackup)));
    }
  };
  if (now) go(); else saveTimer = setTimeout(go, 400);
}

export function replaceState(obj) { S = obj; }

/** Queue a saved app file for Drive, into Stack N / Unit NNN under the chosen Drive folder. */
export function queueDrive(rel, name, mime, folders) {
  const d = S.settings.drive;
  if (!d.root) return Promise.resolve(false);
  return N.queueUpload({ rel, name, mime, folders, root: d.root.id, account: d.root.account || d.active }).then(() => true);
}

export const uid = p => (p || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export const floorOf = u => String(u).length > 2 ? String(u).slice(0, -2) : '';
export const stackOf = u => String(u).length > 2 ? String(+String(u).slice(-2)) : String(u);
export const unitNum = (floor, stack) => String(floor) + String(stack).padStart(2, '0');

/** Every unit the stack map knows about, floors 1-6. */
export function knownUnits() {
  const stacks = new Set();
  Object.values(S.stackMap).forEach(d => (d.stacks || []).forEach(s => stacks.add(s)));
  const out = [];
  [...stacks].sort((a, b) => (+a) - (+b)).forEach(s => {
    for (let f = 1; f <= FLOORS; f++) out.push({ unit: unitNum(f, s), stack: s, floor: String(f) });
  });
  Object.keys(S.units).forEach(u => { if (!out.some(o => o.unit === u)) out.push({ unit: u, stack: stackOf(u), floor: floorOf(u) }); });
  return out;
}

export const unitMeta = u => (S.units[u] = S.units[u] || {});

export function unitStatus(u) {
  const m = S.units[u];
  if (m && m.done) return 'done';
  const hasWork = Object.values(S.videos).some(v => v.unit === u && !v.trashed) || Object.values(S.shots).some(s => s.unit === u);
  return hasWork ? 'progress' : 'none';
}

export const shotsFor = u => Object.values(S.shots).filter(s => s.unit === u).sort((a, b) => (a.seq || 0) - (b.seq || 0) || a.created - b.created);
export const videosFor = u => Object.values(S.videos).filter(v => v.unit === u && !v.trashed).sort((a, b) => a.start - b.start);

/** Numbered callouts for a unit, across its photos and video markups, in order. */
export function calloutsFor(u) {
  const list = [];
  shotsFor(u).forEach(s => (s.anns || []).forEach(a => { if (a.type === 'callout') list.push({ n: a.n, desc: a.desc || '', ref: 'Photo ' + (s.seq || '?'), shot: s.id }); }));
  videosFor(u).forEach(v => (v.anns || []).forEach(a => {
    if (a.type === 'callout' && !list.some(x => x.n === a.n)) list.push({ n: a.n, desc: a.desc || '', ref: 'Video ' + fmtTime(a.t0), video: v.id });
  }));
  return list.sort((a, b) => a.n - b.n);
}

export function nextCallout(u) {
  let n = 0;
  calloutsFor(u).forEach(c => { n = Math.max(n, c.n || 0); });
  return n + 1;
}

export function fmtTime(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), r = s - m * 60;
  return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
}
export const fmtClock = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
export const fmtDate = ms => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const fmtDay = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const safeName = t => String(t || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Videos shot within groupGapMin of each other share a group; untagged ones borrow the group's unit. */
export function regroup() {
  const vids = Object.values(S.videos).filter(v => !v.trashed && !v.dupOf).sort((a, b) => a.start - b.start);
  const gap = (S.settings.groupGapMin || 10) * 60e3;
  let g = 0, prevEnd = null;
  vids.forEach(v => {
    if (prevEnd !== null && v.start - prevEnd > gap) g++;
    v.group = g;
    prevEnd = v.start + (v.duration || 0);
  });
  vids.forEach(v => { if (v.tagSrc === 'group') { v.unit = ''; v.tagSrc = ''; } });
  vids.forEach(v => {
    if (v.unit) return;
    const same = vids.filter(o => o.group === v.group && o.unit && o.tagSrc !== 'group');
    if (same.length) {
      same.sort((a, b) => Math.abs(a.start - v.start) - Math.abs(b.start - v.start));
      v.unit = same[0].unit;
      v.tagSrc = 'group';
    }
  });
}


// ---------- feature switches ----------
export const FEATURES = [
  ['styles', 'Model styles and quality', 'Building model'], ['sun', 'Live sun and shadows', 'Building model'],
  ['surroundings', 'Ocean, road, palms, pool and neighbors', 'Building model'], ['jobsite', 'Job site layout (office, cargo, crane, staging)', 'Building model'], ['stages', 'Swing stages on the model', 'Building model'],
  ['wind', 'Wind for the stages', 'Building model'], ['heat', 'Damage heat map', 'Building model'], ['pins', 'Photo pins', 'Building model'],
  ['replay', 'Progress replay', 'Building model'], ['cutaway', 'Floor cutaway', 'Building model'],
  ['closeup', 'Unit close-up', 'Repairs and as-builts'], ['repairs', 'Repair tracking', 'Repairs and as-builts'],
  ['measure', 'Measure on photo', 'Repairs and as-builts'], ['asbuilt', 'As-built PDF', 'Repairs and as-builts'],
  ['quantities', 'Quantities sheet', 'Repairs and as-builts'], ['elevations', 'Elevation drawings', 'Repairs and as-builts'],
  ['modelpdf', '3D view on unit reports', 'Reports and PDFs'], ['sign', 'Signatures on the tablet (owner or building manager signs on a unit)', 'Reports and PDFs'], ['plan', "Today's plan", 'Job and report'],
  ['access', 'Unit access notes', 'Job and report'], ['sync', 'Field app sync', 'Drive and field app sync'], ['claude', 'Claude helper (photo notes, unit summaries, unit tags)', 'Drive and field app sync'],
];
const OFF_UNTIL_ON = ['sign']; // features that start switched off
export const on = k => OFF_UNTIL_ON.includes(k) ? !!(S.settings.features && S.settings.features[k] === true) : !(S.settings.features && S.settings.features[k] === false);

// ---------- dates ----------
export const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

// ---------- drops and balconies ----------
export const unitPad = (floor, stack) => String(floor) + String(stack).padStart(2, '0');
/** Drops whose wall is balconies on the plan; the rest are window walls. */
export const BALCONY_DROPS = new Set(['1', '2', '6', '9', '14', '20', '22', '23', '27', '32', '35']);
/** Every drop that carries this unit's stack (a stack can sit on several drops). */
export function dropsForUnit(u) {
  const st = stackOf(u);
  const ds = Object.entries(S.stackMap).filter(([, d]) => (d.stacks || []).includes(st)).map(([k]) => k);
  // balcony drops first, so the close-up opens on the balcony rather than a window wall
  const bal = d => (S.settings.dropBalcony[d] ? S.settings.dropBalcony[d] !== 'window' : BALCONY_DROPS.has(String(d)));
  return ds.sort((a, b) => bal(b) - bal(a));
}
export function balconyFor(u, drop) {
  const m = S.units[u] || {};
  if (m.custom) return { ...m.custom, id: 'custom', name: 'Custom' };
  const types = S.settings.balconyTypes;
  const tid = m.balcony || (drop && S.settings.dropBalcony[drop]) || (drop && !BALCONY_DROPS.has(String(drop)) ? 'window' : types[0] && types[0].id);
  if (tid === 'window') return null;
  return types.find(t => t.id === tid) || types[0] || null;
}

// ---------- shutters, screens, door and window replacement (logged in the field app) ----------
/** null until a sync file that carries them has arrived; then the list for this unit (and this drop, when given). */
export function openingsFor(u, drop, balcony) {
  const all = S.field && S.field.openings; if (!Array.isArray(all)) return null;
  return all.filter(o => String(o.unit) === String(u) && (drop == null || (o.dropNum ? o.dropNum === String(drop) : !!o.door === !!balcony)));
}
const md = d => (d ? ' ' + String(d).slice(5).replace('-', '/') : '');
/** Plain lines for the unit card and the unit report. */
export function openingLines(u) {
  const out = [];
  (openingsFor(u) || []).forEach(o => {
    const at = (o.area || (o.door ? 'Balcony door' : 'Window')) + ': ', s = o.shut, c = o.scr, r = o.rep;
    if (s && s.st === 'no') out.push(at + 'no storm shutters as found' + md(s.date) + '.');
    if (s && s.st === 'in') out.push(at + 'storm shutters in place as found' + md(s.date) + ', left in place.');
    if (s && s.st === 'removed') out.push(at + 'storm shutters were in place as found; removed by D R' + md(s.removed || s.date) + (s.notified ? ', notice given' + md(s.notified) : '') + '. D R does not reinstall shutters: the owner arranges that.');
    if (c && c.st === 'done') out.push(at + 'screens removed and stored' + md(c.date) + '; to be reinstalled.');
    if (c && c.st === 'back') out.push(at + 'screens removed' + md(c.date) + ' and reinstalled' + md(c.back) + '.');
    if (c && c.st === 'blocked') out.push(at + 'screens could not be removed yet.');
    if (r && r.st === 'wall') out.push(at + 'old unit taken out, weather wall up' + md(r.up) + '.');
    if (r && r.st === 'new') out.push(at + 'new unit installed' + md(r.in) + ', weather wall still up.');
    if (r && r.st === 'done') out.push(at + 'replaced' + md(r.in) + ', weather wall taken down' + md(r.down) + '.');
  });
  return out;
}

// ---------- what was done on a day, in daily-log lines (short, past tense, no periods) ----------
const dayOf = t => { const d = new Date(t); return isNaN(d) ? '' : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const listUnits = a => [...new Set(a)].sort((x, y) => x - y).join(', ');
export function dailyLines(day = today()) {
  const out = [];
  const shots = Object.values(S.shots).filter(s => s.unit && dayOf(s.created) === day);
  if (shots.length) out.push(`Documented pre-existing conditions Unit${new Set(shots.map(s => s.unit)).size > 1 ? 's' : ''} ${listUnits(shots.map(s => s.unit))} (${shots.length} photo${shots.length > 1 ? 's' : ''})`);
  const pdfs = Object.entries(S.units).filter(([, m]) => m.pdfAt && dayOf(m.pdfAt) === day).map(([u]) => u);
  if (pdfs.length) out.push(`Unit report${pdfs.length > 1 ? 's' : ''} made ${listUnits(pdfs)}`);
  const done = Object.entries(S.units).filter(([, m]) => m.done && m.doneAt && dayOf(m.doneAt) === day).map(([u]) => u);
  if (done.length) out.push(`Pre-existing documentation finished Unit${done.length > 1 ? 's' : ''} ${listUnits(done)}`);
  Object.values(S.repairs).filter(r => !r.deleted).forEach(r => {
    let last = null; stagesList().forEach(([k, n]) => { if (r.st && r.st[k] && r.st[k].date === day) last = n; });
    if (last && out.length < 40) out.push(`Repair ${r.num || ''}${r.sub || ''} Unit ${r.unit || '?'}${r.where || r.type ? ' ' + (r.where || r.type) : ''} ${last.toLowerCase() === 'marked' ? 'marked out' : 'marked ' + last}`.replace(/\s+/g, ' '));
  });
  Object.entries(S.units).forEach(([u, m]) => (m.sigs || []).filter(g => dayOf(g.at) === day).forEach(g => out.push(`Signature taken Unit ${u} (${g.who.toLowerCase()}, ${g.what.toLowerCase()})`)));
  return out;
}

// ---------- repairs ----------
export const stagesList = () => (S.settings.stages && S.settings.stages.length > 1 ? S.settings.stages : DEFAULT_STAGES);
const STAGE_COLORS = ['#888780', '#e24b4a', '#f29a1f', '#378add', '#5aa02c'];
export function stageColor(i, n) {
  if (i < 0) return '#b9b6ae';
  if (n === STAGE_COLORS.length) return STAGE_COLORS[i];
  return STAGE_COLORS[Math.round(i * (STAGE_COLORS.length - 1) / Math.max(1, n - 1))];
}
/** Index of the latest stage reached, -1 when none. */
export function stageIdx(r) {
  let n = -1;
  stagesList().forEach(([k], i) => { if (r.st && r.st[k]) n = i; });
  return n;
}
export const stageName = r => { const i = stageIdx(r); return i < 0 ? 'Not started' : stagesList()[i][1]; };
export const repairColor = r => stageColor(stageIdx(r), stagesList().length);
export const repairsFor = u => Object.values(S.repairs).filter(r => r.unit === u && !r.deleted);
export const repairsOnDrop = d => Object.values(S.repairs).filter(r => String(r.drop) === String(d) && !r.deleted);
/** Repair codes: the field app's bid items when synced, then any added here. */
export function codes() {
  const f = (S.field && S.field.items) || [];
  const own = S.settings.codes || [];
  return f.concat(own.filter(c => !f.some(x => x.id === c.id)));
}
export const codeOf = id => codes().find(c => c.id === id) || null;
/** Quantity in the code's unit, worked out from the measurements. */
export function qtyFor(r) {
  const c = codeOf(r.item), d = r.dims || {};
  const L = +d.L || 0, W = +d.W || 0, D = +d.D || 0, n = +d.count || 0;
  const u = String(c ? c.unit : '').toLowerCase();
  if (/^(ea|each|count|no)/.test(u)) return n || null;
  if (/lf|lin/.test(u)) return L || null;
  if (/cf|cu|cy/.test(u)) { const cf = L * W * (D / 12); return cf ? (/cy/.test(u) ? cf / 27 : cf) : null; }
  if (/sf|sq/.test(u)) return L && W ? L * W : null;
  return L && W ? L * W : L || n || null;
}
export const round2 = n => Math.round(n * 100) / 100;
export function sizeText(r) {
  const d = r.dims || {}, parts = [];
  if (+d.L) parts.push(d.L + ' ft' + (+d.W ? ' × ' + d.W + ' ft' : ''));
  if (+d.D) parts.push(d.D + ' in deep');
  if (+d.count) parts.push(d.count + ' each');
  const L = +d.L || 0, W = +d.W || 0, D = +d.D || 0;
  if (L && W) parts.push(round2(L * W) + ' sq ft');
  if (L && W && D) parts.push(round2(L * W * D / 12) + ' cu ft');
  return parts.join(' · ');
}
export function nextRepairNum(drop) {
  let n = 0;
  repairsOnDrop(drop).forEach(r => { n = Math.max(n, parseInt(r.num, 10) || 0); });
  return String(n + 1);
}

// ---------- duplicates ----------
const workOn = v => (v.anns || []).length + (v.clips || []).length + Object.values(S.shots).filter(s => s.videoId === v.id).length;
/**
 * Marks copies of the same video: same fingerprint (same file under another name), or the same
 * recording time and length (the same clip saved again, e.g. from Photos). The copy with the most
 * work on it, then the oldest, is kept as the original. Videos marked "not a duplicate" are left alone.
 */
export function findDuplicates() {
  const vids = Object.values(S.videos).filter(v => !v.trashed);
  vids.forEach(v => { if (v.dupOf && !v.dupMine) delete v.dupOf; });
  const groups = [];
  const seen = new Map();
  vids.forEach(v => {
    if (v.notDup) return;
    const keys = [];
    if (v.fp) keys.push('fp:' + v.fp);
    if (v.recorded && v.duration > 1000) keys.push('rec:' + v.recorded + ':' + Math.round(v.duration / 500));
    if (v.name && v.size > 1e6) keys.push('ns:' + v.name + ':' + v.size); // same name and exact size: the same file in two places
    let g = null;
    keys.forEach(k => { if (!g && seen.has(k)) g = seen.get(k); });
    if (!g) { g = []; groups.push(g); }
    g.push(v); keys.forEach(k => seen.set(k, g));
  });
  let n = 0;
  groups.filter(g => g.length > 1).forEach(g => {
    // keep the one with work on it, then the one on the tablet or SD card over one that lives in Google Drive
    const local = v => /apps\.docs/.test(v.uri || '') ? 0 : 1;
    g.sort((a, b) => workOn(b) - workOn(a) || local(b) - local(a) || (a.modified || 0) - (b.modified || 0) || a.name.length - b.name.length);
    g.slice(1).forEach(v => { v.dupOf = g[0].id; n++; });
  });
  return n;
}

// ---------- troubleshooting log ----------
// Kept in the app and copied to "App sync/Frame Grabber log.txt" in Drive, so Claude can read it when asked.
let logTimer = null;
export function logEvent(kind, text) {
  S.log = S.log || [];
  S.log.push({ at: new Date().toISOString(), kind, text: String(text).slice(0, 600) });
  if (S.log.length > 400) S.log.splice(0, S.log.length - 400);
  save();
  clearTimeout(logTimer);
  logTimer = setTimeout(() => {
    if (!S.settings.drive.root) return;
    const head = `Frame Grabber log · ${new Date().toISOString()} · ${navigator.userAgent}\n`;
    N.writeText('sync/Frame Grabber log.txt', head + S.log.map(l => `${l.at} [${l.kind}] ${l.text}`).join('\n'))
      .then(rel => queueDrive(rel, 'Frame Grabber log.txt', 'text/plain', ['App sync'])).catch(() => {});
  }, 15000);
}
window.addEventListener('error', e => { try { logEvent('error', (e.message || 'error') + ' @' + (e.filename || '').split('/').pop() + ':' + (e.lineno || '')); } catch (x) {} });
window.addEventListener('unhandledrejection', e => { try { logEvent('error', 'unhandled: ' + (e.reason && e.reason.message || e.reason)); } catch (x) {} });
