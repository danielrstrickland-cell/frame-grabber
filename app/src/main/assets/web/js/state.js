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
    },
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
      S = { ...f, ...s, settings: { ...f.settings, ...(s.settings || {}), stamp: { ...f.settings.stamp, ...((s.settings || {}).stamp || {}) }, drive: { ...f.settings.drive, ...((s.settings || {}).drive || {}) } } };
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
  const hasWork = Object.values(S.videos).some(v => v.unit === u) || Object.values(S.shots).some(s => s.unit === u);
  return hasWork ? 'progress' : 'none';
}

export const shotsFor = u => Object.values(S.shots).filter(s => s.unit === u).sort((a, b) => (a.seq || 0) - (b.seq || 0) || a.created - b.created);
export const videosFor = u => Object.values(S.videos).filter(v => v.unit === u).sort((a, b) => a.start - b.start);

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
  const vids = Object.values(S.videos).sort((a, b) => a.start - b.start);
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
