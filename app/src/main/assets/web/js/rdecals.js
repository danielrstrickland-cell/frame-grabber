// fg-48 realism: what a repair looks like on the wall at each stage, drawn from data the app already has (display only).
// Area repairs (delamination, spalls): marked = outline with diagonal hatch; prepped = chipped back to grey concrete with the
// mark-out still showing; Eng. OK = plastic diamond lath fastened over it; repaired = fresh grey stucco; final = painted.
// Crack repairs (linear): marked = the line; prepped = routed groove; Eng. OK = sealant bead; repaired = a 6-8 in band of
// waterproofing and stucco; final = painted, nearly gone.
import { S, stageIdx, stagesList, codeOf, repairsFor } from './state.js';

export const MARKS = { spray: 'Blue spray', crayon: 'Blue crayon', marker: 'Black marker', orange: 'Orange spray' };
const INK = { spray: '#1d5fd6', crayon: '#2b62c9', marker: '#15171a', orange: '#f07a1a' };
const KEYS = ['mark', 'prep', 'insp', 'rep', 'fin'];

/** The stage as one of mark / prep / insp / rep / fin ('' = not started), whatever the job's stages are called. */
export function stageKey(r, idx) {
  const L = stagesList(), i = idx == null ? stageIdx(r) : idx;
  if (i < 0) return '';
  if (KEYS.includes(L[i][0])) return L[i][0];
  return KEYS[Math.round(i * (KEYS.length - 1) / Math.max(1, L.length - 1))];
}
const textOf = r => { const c = codeOf(r.item); return ((c ? (c.code || '') + ' ' + c.name + ' ' : '') + (r.type || '')).toLowerCase(); };
/** A crack or other repair measured by length is drawn as a band; when unsure it is an area. */
export function isLinear(r) {
  const c = codeOf(r.item), t = textOf(r), d = r.dims || {};
  if (r.shape && r.shape.kind) return r.shape.kind === 'line';
  if (/crack|grieta|fisura/.test(t)) return true;
  if (c && /^lf$/i.test(c.unit || '')) return true;
  if (c && /^(sf|cf|ea)$/i.test(c.unit || '')) return false;
  return !!(+d.L && !+d.W);
}
/** Has this unit's tile come up (a tile removal repair that is prepped or further)? */
export const tileOff = u => repairsFor(u).some(r => /tile|loseta|baldosa/.test(textOf(r)) && /remov|demo|strip|take|quit|retir/.test(textOf(r)) && KEYS.indexOf(stageKey(r)) >= 1);
/** Blue protective film on the glass: from the first Prepped repair on the unit's drop until every repair there is Final OK. */
export function filmOn(drop) {
  if (!drop) return false;
  const rs = Object.values(S.repairs || {}).filter(r => !r.deleted && String(r.drop || '') === String(drop));
  return rs.some(r => KEYS.indexOf(stageKey(r)) >= 1) && !rs.every(r => stageKey(r) === 'fin');
}

function rng(seed) { let a = 0; for (let i = 0; i < seed.length; i++) a = (a * 31 + seed.charCodeAt(i)) | 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
/** A hand-drawn stroke between two points in the mark-out's style. */
function stroke(g, mk, pts, R, k = 1) {
  const spray = mk === 'spray' || mk === 'orange';
  g.save();
  g.strokeStyle = INK[mk] || INK.spray; g.lineCap = 'round'; g.lineJoin = 'round';
  const path = jit => { g.beginPath(); pts.forEach(([x, y], i) => { const px = x + (R() - .5) * jit, py = y + (R() - .5) * jit; i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.stroke(); };
  if (spray) { // soft-edged paint: a wide faint pass, then the body
    g.filter = 'blur(2.5px)'; g.globalAlpha = .45 * k; g.lineWidth = 11; path(2);
    g.filter = 'blur(1px)'; g.globalAlpha = .9 * k; g.lineWidth = 5.5; path(2);
  } else { // crayon or marker: thin, a little shaky, gone over twice
    g.globalAlpha = (mk === 'marker' ? .95 : .8) * k; g.lineWidth = mk === 'marker' ? 2.6 : 2.2; path(2.2);
    g.globalAlpha = .5 * k; g.lineWidth = 1.4; path(3);
  }
  g.restore();
}
const mid = (a, b, n, R, wob) => Array.from({ length: n + 1 }, (_, i) => [a[0] + (b[0] - a[0]) * i / n + (R() - .5) * wob, a[1] + (b[1] - a[1]) * i / n + (R() - .5) * wob]);
function speckle(g, x, y, w, h, R, base, spread, n, a = 1) {
  for (let i = 0; i < n; i++) { const v = base + (R() - .5) * spread; g.fillStyle = `rgba(${v | 0},${v | 0},${(v * .97) | 0},${a})`; const s = 1 + R() * 2.5; g.fillRect(x + R() * w, y + R() * h, s, s); }
}
/** An irregular (chipped) outline just inside the box. */
function blob(g, x, y, w, h, R, rough) {
  const pts = [], n = 26;
  for (let i = 0; i < n; i++) {
    const t = i / n * 4, side = Math.floor(t), f = t - side, j = () => R() * rough;
    pts.push(side === 0 ? [x + w * f, y + j()] : side === 1 ? [x + w - j(), y + h * f] : side === 2 ? [x + w * (1 - f), y + h - j()] : [x + j(), y + h * (1 - f)]);
  }
  g.beginPath(); pts.forEach(([px, py], i) => i ? g.lineTo(px, py) : g.moveTo(px, py)); g.closePath();
}

const cache = new Map();
/**
 * The picture of one repair: a canvas (transparent where the wall shows). w, h in feet (the decal's size on the wall).
 * Kept per look, so a hundred cracks of the same length share a handful of pictures.
 */
export function decalCanvas({ linear, stage, mk, w, h, seed }) {
  if (!stage) return null;
  const PX = 72, cw = Math.max(48, Math.min(512, Math.round(w * PX))), ch = Math.max(32, Math.min(512, Math.round(h * PX)));
  const key = [linear ? 'L' : 'A', stage, stage === 'mark' || stage === 'prep' ? mk : '', cw, ch, (seed || '').length % 5].join('|');
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const g = c.getContext('2d'), R = rng(key), m = Math.min(10, cw * .08, ch * .12);
  if (linear) {
    const y = ch / 2, a = [m, y], b = [cw - m, y], wig = mid(a, b, Math.max(3, Math.round(cw / 60)), R, ch * .05);
    if (stage === 'mark') stroke(g, mk, wig, R);
    if (stage === 'prep') { // routed V-groove, about 1/2 in wide, the mark-out still beside it
      stroke(g, mk, wig.map(([x, yy]) => [x, yy - 5]), R, .45);
      g.strokeStyle = '#2a2a28'; g.lineWidth = Math.max(2.5, PX / 24); g.lineCap = 'round'; g.beginPath(); wig.forEach(([x, yy], i) => i ? g.lineTo(x, yy) : g.moveTo(x, yy)); g.stroke();
      g.strokeStyle = 'rgba(150,148,142,.8)'; g.lineWidth = 1; g.beginPath(); wig.forEach(([x, yy], i) => i ? g.lineTo(x, yy - 2.5) : g.moveTo(x, yy - 2.5)); g.stroke();
    }
    if (stage === 'insp') { // sealed: a grey sealant bead
      g.strokeStyle = '#8d8f8c'; g.lineWidth = Math.max(4, PX / 16); g.lineCap = 'round'; g.beginPath(); wig.forEach(([x, yy], i) => i ? g.lineTo(x, yy) : g.moveTo(x, yy)); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.2; g.beginPath(); wig.forEach(([x, yy], i) => i ? g.lineTo(x, yy - 1.5) : g.moveTo(x, yy - 1.5)); g.stroke();
    }
    if (stage === 'rep' || stage === 'fin') { // a band about 7 in wide: waterproofing with mesh, then stucco
      const bh = Math.min(ch - 4, PX * .58), fin = stage === 'fin';
      g.save(); blob(g, m * .6, y - bh / 2, cw - m * 1.2, bh, R, 3); g.clip();
      g.fillStyle = fin ? 'rgba(228,226,220,.22)' : 'rgba(176,176,170,.96)'; g.fillRect(0, 0, cw, ch);
      if (!fin) {
        speckle(g, 0, 0, cw, ch, R, 176, 26, cw * ch / 40, .5);
        g.strokeStyle = 'rgba(120,120,116,.22)'; g.lineWidth = 1; // faint mesh showing through
        for (let x = -ch; x < cw; x += 7) { g.beginPath(); g.moveTo(x, y - bh / 2); g.lineTo(x + bh, y + bh / 2); g.stroke(); g.beginPath(); g.moveTo(x + bh, y - bh / 2); g.lineTo(x, y + bh / 2); g.stroke(); }
      }
      g.restore();
    }
  } else {
    const x0 = m, y0 = m, w0 = cw - 2 * m, h0 = ch - 2 * m;
    const outline = k => { [[[x0, y0], [x0 + w0, y0]], [[x0 + w0, y0], [x0 + w0, y0 + h0]], [[x0 + w0, y0 + h0], [x0, y0 + h0]], [[x0, y0 + h0], [x0, y0]]].forEach(([a, b]) => stroke(g, mk, mid(a, b, 3, R, 2.5), R, k)); };
    // diagonal hatch, by hand: uneven spacing and angle, each line stopping a little short of the outline
    const hatch = (k, edgeOnly) => {
      const step = Math.max(14, Math.min(30, w0 / 5));
      for (let d = step * .6; d < w0 + h0; d += step * (.75 + R() * .5)) {
        const tilt = (R() - .5) * 8, sx = Math.max(0, d - h0), ex = Math.min(d, w0), a = [x0 + sx, y0 + (d - sx) + tilt], b = [x0 + ex, y0 + (d - ex) - tilt];
        const sh = .06 + R() * .1, A = [a[0] + (b[0] - a[0]) * sh, a[1] + (b[1] - a[1]) * sh], B = [b[0] - (b[0] - a[0]) * sh, b[1] - (b[1] - a[1]) * sh];
        if (edgeOnly) { const f = .16; stroke(g, mk, [A, [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f]], R, k); stroke(g, mk, [[B[0] - (B[0] - A[0]) * f, B[1] - (B[1] - A[1]) * f], B], R, k); }
        else stroke(g, mk, [A, B], R, k);
      }
    };
    if (stage === 'mark') { hatch(1); outline(1); }
    if (stage === 'prep' || stage === 'insp') {
      const inset = Math.min(9, w0 * .08, h0 * .08);
      hatch(.8, true);
      g.save(); blob(g, x0 + inset * .5, y0 + inset * .5, w0 - inset, h0 - inset, R, inset * 1.3); g.clip();
      g.fillStyle = '#84847f'; g.fillRect(0, 0, cw, ch);                       // chipped back to the concrete
      speckle(g, 0, 0, cw, ch, R, 120, 70, cw * ch / 18, .8);
      g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(0, 0, cw, inset * 1.6);      // the cut edge throws a little shade at the top
      if (stage === 'insp') { // plastic diamond lath, lapped, with a stainless fastener about every foot
        g.strokeStyle = 'rgba(236,236,230,.9)'; g.lineWidth = 1.4;
        for (let x = -ch; x < cw; x += 6) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + ch * .55, ch); g.stroke(); g.beginPath(); g.moveTo(x + ch * .55, 0); g.lineTo(x, ch); g.stroke(); }
        for (let fy = y0 + PX * .45; fy < y0 + h0 - 6; fy += PX) for (let fx = x0 + PX * .45; fx < x0 + w0 - 6; fx += PX) { g.fillStyle = '#c9ccd0'; g.beginPath(); g.arc(fx, fy, 3.2, 0, 7); g.fill(); g.fillStyle = '#6f7378'; g.beginPath(); g.arc(fx, fy, 1.1, 0, 7); g.fill(); }
      }
      g.restore();
      outline(.85);
    }
    if (stage === 'rep' || stage === 'fin') {
      const fin = stage === 'fin';
      g.save(); blob(g, x0, y0, w0, h0, R, 5); g.clip();
      g.fillStyle = fin ? 'rgba(226,224,218,.22)' : 'rgba(168,168,163,.97)'; g.fillRect(0, 0, cw, ch);
      if (!fin) speckle(g, 0, 0, cw, ch, R, 168, 34, cw * ch / 22, .55);
      g.restore();
    }
  }
  cache.set(key, c);
  return c;
}
