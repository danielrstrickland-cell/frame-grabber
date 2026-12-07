// Pre-existing conditions: what gets checked on every unit, the words for it, and how a narrated video becomes findings.
// One vocabulary for the checklist, the photo presets, the timeline chips and the PDF, so all four say the same thing.
// Spoken form (any order after the element): "<element> [part], <condition> [material], <where>, <size>",
// e.g. "Slider glass, scratch, right panel, four inches" or "Railing good" or "No screen".
import { S, unitMeta, shotsFor, videosFor, openingLines } from './state.js';

/** Finding status: the colour of its badge and circle, the same on every photo and in the PDF. */
export const STATUS = {
  pre: { label: 'Pre-existing', color: '#f29a1f' },
  dur: { label: 'Happened during work', color: '#e3262b' },
  fix: { label: 'Repaired', color: '#2f9e44' },
  ref: { label: 'Job marking / reference', color: '#1f8bff' },
};

/**
 * What is checked at every unit, in walking order. words = what you can say for it (longest first wins);
 * types = what kind it is (asked for doors, windows, shutters, railing, floor); parts = the pieces you can name after it.
 */
export const ELEMENTS = [
  { id: 'overview', short: 'Overview', label: 'Overview', words: ['overview'], noCheck: true },
  { id: 'floor', short: 'Floor', label: 'Floor', words: ['floor', 'deck', 'tiles', 'tile'], types: ['Tile', 'Coating', 'Bare concrete', 'Pavers', 'Carpet / turf'] },
  { id: 'edge', short: 'Slab edge', label: 'Slab edge', words: ['slab edge', 'drip edge', 'edge', 'nosing'] },
  { id: 'railing', short: 'Railing', label: 'Railing, posts and caps', words: ['handrail', 'railing', 'rail', 'posts', 'post', 'pickets', 'picket', 'cap', 'base plate'], types: ['Aluminum picket', 'Glass panel', 'Concrete', 'Other'] },
  { id: 'walls', short: 'Wall', label: 'Walls (knee and side)', words: ['knee wall', 'side wall', 'walls', 'wall'] },
  { id: 'ceiling', short: 'Ceiling', label: 'Ceiling / soffit', words: ['ceiling', 'soffit', 'overhead'] },
  { id: 'light', short: 'Light', label: 'Light fixture and outlets', words: ['light', 'fixture', 'lamp', 'outlet'] },
  { id: 'slider', short: 'Slider', label: 'Sliding glass door', words: ['sliding door', 'glass door', 'french door', 'slider', 'door'], parts: ['glass', 'frame', 'track', 'lock', 'handle', 'weather strip', 'panel'], types: ['2 panel', '3 panel', '4 panel', 'French door', 'Impact', 'Not impact'] },
  { id: 'screen', short: 'Screen', label: 'Screens and screen door', words: ['screen door', 'screens', 'screen'], types: ['Sliding screen', 'Window screens', 'None'] },
  { id: 'window', short: 'Window', label: 'Windows', words: ['windows', 'window'], parts: ['glass', 'frame', 'sill', 'lock', 'screen'], types: ['Single hung', 'Double hung', 'Casement', 'Fixed', 'Horizontal roller', 'Awning', 'Impact'] },
  { id: 'shutter', short: 'Shutters', label: 'Storm shutters', words: ['shutters', 'shutter'], types: ['Accordion', 'Roll-down', 'Storm panels', 'None'] },
  { id: 'owner', short: "Owner's items", label: "Owner's items left out", words: ['owner items', 'furniture', 'chairs', 'chair', 'table', 'plants', 'grill'] },
  { id: 'inside', short: 'Inside', label: 'Inside at the openings', words: ['inside', 'interior', 'blinds', 'curtains', 'drywall'] },
];

/** Conditions: what is wrong. The words are what the tablet listens for. */
export const CONDS = [
  { id: 'crack', label: 'Crack', words: ['cracked', 'cracks', 'crack'] },
  { id: 'chip', label: 'Chip', words: ['chipped', 'chips', 'chip'] },
  { id: 'spall', label: 'Spall', words: ['spalling', 'spalled', 'spall'] },
  { id: 'scratch', label: 'Scratch', words: ['scratched', 'scratches', 'scratch', 'scuff', 'scuffed'] },
  { id: 'stain', label: 'Stain', words: ['stained', 'stains', 'stain', 'discolored'] },
  { id: 'rust', label: 'Rust', words: ['rusted', 'rusty', 'rust', 'corroded', 'corrosion'] },
  { id: 'dent', label: 'Dent', words: ['dented', 'dent'] },
  { id: 'loose', label: 'Loose', words: ['loose', 'wobbly', 'wobbles'] },
  { id: 'missing', label: 'Missing', words: ['missing', 'gone'] },
  { id: 'broken', label: 'Broken', words: ['broken', 'broke', 'shattered'] },
  { id: 'torn', label: 'Torn', words: ['torn', 'tear', 'ripped', 'hole'] },
  { id: 'bent', label: 'Bent', words: ['bent', 'warped'] },
  { id: 'debris', label: 'Debris', words: ['debris', 'trash', 'rubble'] },
  { id: 'dust', label: 'Dust / dirt', words: ['dusty', 'dust', 'dirty', 'dirt'] },
  { id: 'splatter', label: 'Splatter / drips', words: ['splatter', 'splatters', 'splattered', 'spatter', 'drips', 'drip', 'overspray'] },
  { id: 'droppings', label: 'Droppings', words: ['droppings', 'bird'] },
  { id: 'peeling', label: 'Peeling paint', words: ['peeling', 'flaking', 'peel'] },
  { id: 'efflor', label: 'Efflorescence', words: ['efflorescence', 'white residue'] },
  { id: 'mildew', label: 'Mildew', words: ['mildew', 'mold', 'moldy'] },
  { id: 'fogged', label: 'Fogged glass', words: ['fogged', 'foggy', 'cloudy'] },
  { id: 'etched', label: 'Etched glass', words: ['etched', 'etching'] },
  { id: 'stiff', label: 'Hard to operate', words: ['sticks', 'sticking', 'stuck', 'hard to open', "won't lock", "doesn't lock", "won't close"] },
  { id: 'prior', label: 'Previous repair', words: ['previous repair', 'old repair', 'patched', 'patch'] },
];
const OK_WORDS = ['no damage', 'good', 'fine', 'okay', 'ok', 'clean', 'nothing'];
const MATERIALS = ['paint', 'stucco', 'sealant', 'caulk', 'concrete', 'mortar', 'epoxy', 'primer'];
/** The condition buttons over a photo, most used first. */
export const PRESETS = ['crack', 'chip', 'scratch', 'stain', 'rust', 'splatter', 'debris', 'dust', 'loose', 'missing', 'broken', 'torn', 'droppings', 'peeling'];

export const elById = id => ELEMENTS.find(e => e.id === id);
export const condById = id => CONDS.find(c => c.id === id);

/** The walk-through: what to film and say, in order. */
export const SCRIPT = [
  { say: '“Start unit four zero eight, balcony.”', what: 'Hold the unit’s QR card up for a second. Say the date and your name once.' },
  { say: '“Overview.”', what: 'Slow pan from the door: floor, railing, ceiling, both walls. About 10 seconds, no talking needed.' },
  { say: '“Floor, tile.” then each defect', what: 'Floor first, corner to corner. “Floor, crack, by the drain, six inches.” Debris, dust and splatter count too.' },
  { say: '“Edge …”', what: 'Slab edge along the front: chips, spalls, rust stains, old patches.' },
  { say: '“Railing, aluminum picket.”', what: 'Left to right: posts, base plates, caps, pickets. “Railing, rust, second post from the left.” “Railing loose.”' },
  { say: '“Wall left …” / “Wall right …”', what: 'Knee walls and side walls: cracks, stains, peeling, splatter.' },
  { say: '“Ceiling …” and “Light …”', what: 'Soffit overhead and the fixture: cracks, stains, missing cover.' },
  { say: '“Slider, three panel, impact.”', what: 'Then the glass of each panel (scratches, chips, fogging), frame, track, lock and handle. Open and close it: “Slider opens and locks.”' },
  { say: '“Screen …” or “No screen.”', what: 'Tears, bent frame, rollers. Screens are removed and reinstalled by D R: record them well.' },
  { say: '“Window, single hung.”', what: 'Glass, frame, sill, lock, each window you can reach.' },
  { say: '“Shutters, accordion, in place.” or “No shutters.”', what: 'Missing slats, bent tracks, locks. Shutters D R removes are not put back by D R.' },
  { say: '“Owner items …”', what: 'Furniture, plants, grill: what is there and its condition, before anything is moved.' },
  { say: '“Inside …” (only if invited in)', what: 'Floor at the slider, blinds and curtains, drywall around the door.' },
  { say: '“End unit four zero eight.”', what: 'Stop recording.' },
];
export const SCRIPT_RULES = [
  'Element first, then what is wrong, where, and how big: “Slider glass, scratch, right panel, four inches.”',
  'Nothing wrong? Say the element and “good”: “Railing good.” It ticks the checklist.',
  'Hold still about 3 seconds on each defect; put the scale card flat on the same surface.',
  'Material splatter: name it. “Floor, splatter, paint, by the door.”',
  'Only your voice: if a resident is talking, ask before recording (Florida needs everyone’s consent to record a conversation).',
];

// ---------- reading a transcript ----------
const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, half: .5 };
const UNITS = { inch: 'in', inches: 'in', foot: 'ft', feet: 'ft' };
const lc = w => String(w || '').toLowerCase().replace(/[^a-z' ]/g, '');

/** Does a phrase from the list start at word i? Returns its length in words, longest phrase first. */
function matchAt(ws, i, phrases) {
  let best = 0, hit = null;
  for (const p of phrases) {
    const parts = p.split(' ');
    if (parts.length <= best) continue;
    if (parts.every((x, k) => ws[i + k] === x)) { best = parts.length; hit = p; }
  }
  return hit ? { n: best, p: hit } : null;
}
function elementAt(ws, i) {
  for (const e of ELEMENTS) { const m = matchAt(ws, i, e.words); if (m) return { e, n: m.n }; }
  return null;
}

/**
 * Words from the speech engine [{w, s, e}] (seconds) to moments: one per element you named, with what you said about it.
 * {t, el, part, cond: [ids], mat, size, where, ok, na, type, text}
 */
export function momentsFrom(words) {
  const ws = (words || []).map(x => lc(x.w));
  const out = [];
  for (let i = 0; i < ws.length; i++) {
    const hit = elementAt(ws, i);
    if (!hit) continue;
    const { e } = hit;
    const na = i > 0 && ws[i - 1] === 'no';
    let j = i + hit.n, part = '', type = '', mat = '', size = '', ok = false;
    const cond = [], where = [];
    if (e.parts) { const m = matchAt(ws, j, e.parts); if (m) { part = m.p; j += m.n; } }
    let last = words[Math.max(i, j - 1)].e;
    const types = [];
    const said = t => t.toLowerCase().replace('-', ' ').replace(/\d/, d => Object.keys(NUM)[d]);
    for (let k = 0; j < ws.length && k < 16; k++, j++) {
      if (words[j].s - last > 2.5) break; // a pause ends the phrase
      if (e.types) {
        const tp = e.types.find(t => matchAt(ws, j, [said(t)]));
        if (tp) { if (!types.includes(tp)) types.push(tp); j += said(tp).split(' ').length - 1; last = words[j].e; continue; }
      }
      const nx = elementAt(ws, j);
      // the next element starts, unless it is the same one again ("floor tile", "railing … second post") or a place
      // ("by the door", "near the light")
      const place = ['by', 'near', 'at', 'the', 'to', 'under', 'above', 'behind', 'beside', 'over', 'from', 'on', 'of'].includes(ws[j - 1]);
      if (nx && nx.e.id !== e.id && !place && !(e.parts && matchAt(ws, j, e.parts))) break;
      if (ws[j] === 'no' && elementAt(ws, j + 1)) break;
      last = words[j].e;
      if (nx && (nx.e.id === e.id || place)) { where.push(ws.slice(j, j + nx.n).join(' ')); j += nx.n - 1; continue; }
      const c = CONDS.find(cc => matchAt(ws, j, cc.words));
      if (c) { if (!cond.includes(c.id)) cond.push(c.id); j += matchAt(ws, j, c.words).n - 1; continue; }
      const okm = matchAt(ws, j, OK_WORDS); if (okm) { ok = true; j += okm.n - 1; continue; }
      if (MATERIALS.includes(ws[j])) { mat = ws[j]; continue; }
      if (NUM[ws[j]] != null) {
        let n = NUM[ws[j]], j0 = j;
        if (NUM[ws[j + 1]] != null && NUM[ws[j + 1]] < 10 && n >= 20) { n += NUM[ws[j + 1]]; j++; }
        if (ws[j + 1] === 'and' && ws[j + 2] === 'a' && ws[j + 3] === 'half') { n += .5; j += 3; }
        if (UNITS[ws[j + 1]]) { size = n + ' ' + UNITS[ws[j + 1]]; j++; continue; }
        j = j0;
      }
      if (!['the', 'a', 'an', 'is', 'it', 'and', 'uh', 'um', 'there', 'theres', "there's", 'some', 'of', 'in', 'place'].includes(ws[j])) where.push(ws[j]);
    }
    type = types.join(', ');
    const text = words.slice(i, Math.max(i + 1, j)).map(x => x.w).join(' ');
    if (!cond.length && !ok && !na && !type && !where.length) { out.push({ t: words[i].s, el: e.id, seen: true, text }); i = Math.max(i, j - 1); continue; }
    out.push({ t: words[i].s, el: e.id, part, cond, mat, size, where: where.join(' '), ok: ok && !cond.length, na, type, text });
    i = Math.max(i, j - 1);
  }
  return out;
}

/** A finding in words, for a caption: "Slider glass · scratch — right panel, 4 in". */
export function captionOf(m) {
  const e = elById(m.el), c = (m.cond || []).map(id => (condById(id) || {}).label || id);
  const head = (e ? e.short || e.label : m.el) + (m.part ? ' ' + m.part : '');
  if (m.na) return head + ' · not present';
  if (m.ok) return head + ' · no defects';
  const what = c.length ? c.join(', ').toLowerCase() + (m.mat ? ' (' + m.mat + ')' : '') : '';
  const rest = [m.where, m.size].filter(Boolean).join(', ');
  return head + (what ? ' · ' + what : '') + (rest ? ' — ' + rest : '');
}

// ---------- the checklist for one unit ----------
/** Every finding marked on this unit's photos (numbered callouts that carry an element). */
export function findingsFor(u) {
  const out = [];
  shotsFor(u).forEach(s => (s.anns || []).forEach(a => { if (a.type === 'callout') out.push({ ...a, shot: s.id, seq: s.seq }); }));
  return out.sort((a, b) => (a.n || 0) - (b.n || 0));
}

/**
 * Where each element stands for a unit: noted (a finding), ok, na, heard (named in the narration, nothing said wrong),
 * or open. Your own taps win, then photo findings, then what the narration said.
 */
export function checkFor(u) {
  const mine = (unitMeta(u).check) || {};
  const fs = findingsFor(u).filter(a => a.status !== 'ref'); // job markings are references, not damage
  const moments = videosFor(u).flatMap(v => v.moments || []);
  const ops = (S.field && S.field.openings || []).filter(o => String(o.unit) === String(u));
  return ELEMENTS.filter(e => !e.noCheck).map(e => {
    const f = fs.filter(a => a.el === e.id);
    const m = moments.filter(x => x.el === e.id);
    const me = mine[e.id] || {};
    let st = 'open';
    if (f.length) st = 'noted';
    else if (me.st) st = me.st;
    else if (m.some(x => x.cond && x.cond.length)) st = 'heard-noted';
    else if (m.some(x => x.na)) st = 'na';
    else if (m.some(x => x.ok)) st = 'ok';
    else if (m.length) st = 'heard';
    const type = me.type || (m.find(x => x.type) || {}).type || '';
    let field = '';
    if (e.id === 'shutter' && ops.length) { const s = ops.find(o => o.shut && o.shut.st && o.shut.st !== 'none'); if (s) field = { in: 'In place', no: 'None', removed: 'Removed' }[s.shut.st] || ''; }
    if (e.id === 'screen' && ops.length) { const s = ops.find(o => o.scr && o.scr.st && o.scr.st !== 'none'); if (s) field = { done: 'Removed and stored', back: 'Reinstalled', in: 'In place' }[s.scr.st] || ''; }
    if (e.id === 'slider' && ops.length) { const s = ops.find(o => o.rep && o.rep.st && o.rep.st !== 'none'); if (s) field = { wall: 'Weather wall up', new: 'New door in', done: 'Replaced' }[s.rep.st] || ''; }
    return { id: e.id, label: e.label, st, n: f.length, nums: f.map(a => a.n), type, field, heard: m };
  });
}

/** The PDF's "what was checked" table. */
export function checkedRows(u) {
  const fs = findingsFor(u).filter(a => a.status !== 'ref');
  return checkFor(u).map(r => {
    const f = fs.filter(a => a.el === r.id);
    // what you said but did not photograph still goes in, marked as such
    const said = r.heard.filter(x => x.cond && x.cond.length && !f.some(a => x.cond.includes(a.cond)));
    const parts = f.map(a => (a.desc || captionOf(a)) + ' (' + a.n + ')').concat(said.map(x => captionOf(x) + ' (said on video, no photo)'));
    const cond = parts.length ? parts.join('; ')
      : r.st === 'ok' ? 'No defects seen' : r.st === 'na' ? 'Not present' : r.st === 'heard' ? 'Filmed; nothing noted' : 'Not recorded this visit';
    return { el: r.label + (r.type ? ' (' + r.type + ')' : ''), cond: cond + (r.field ? ' · ' + r.field : ''), photos: [...new Set(f.map(a => a.seq))].join(', ') };
  });
}

export { openingLines };
