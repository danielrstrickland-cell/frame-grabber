// fg-48 realism: the close-up of one unit, to scale in feet, modelled from the job photos (D6 / 6B, Unit 406, Unit 210):
// recessed balcony between knee walls, dark bronze sliders (heavy frames = impact, slim = non-impact), accordion storm
// shutter stacks only where the unit has them, white picket railing, tile or coated or bare deck, white sand-finish stucco,
// slab bands with a drip edge, neighbours either side (or, fg-56, the building's corner or a wall with windows), floors above and below. Window units: four-lite windows in a deep
// reveal with a raised white surround.
// Local space (same as the old close-up): x along the wall from the left end, y up from the floor, z out from the wall.
// No DOM in here: the page and the bake workers both build the same model from the same options.
import * as THREE from '../vendor/three.module.js';

export const FLOOR_H = 10;
/** Average colour of each surface (the light bake bounces these; the textures average to them). */
export const ALBEDO = {
  stucco: [0.80, 0.79, 0.76], tile: [0.60, 0.58, 0.55], coated: [0.64, 0.58, 0.48], concrete: [0.50, 0.50, 0.48], rail: [0.86, 0.86, 0.85],
  frame: [0.055, 0.047, 0.042], frameN: [0.10, 0.08, 0.07], shutter: [0.82, 0.83, 0.83], inwall: [0.72, 0.66, 0.58], infloor: [0.55, 0.50, 0.45],
  sofa: [0.78, 0.74, 0.66], ceil: [0.85, 0.84, 0.82], deck: [0.45, 0.5, 0.38], ply: [0.62, 0.48, 0.30], tape: [0.10, 0.28, 0.70],
};
/** Light passes these in the bake. */
export const SEE_THROUGH = m => m.startsWith('glass') || m === 'screen' || m === 'film';

/** Frame weights: impact from the Unit 406 photo (4 in frame, 3.5 in stiles, taller bottom rail, wide sill), non-impact from Unit 210 (1.5 to 2 in). */
const PROFILE = {
  i: { fw: .33, st: .29, br: .37, tr: .29, fz0: -.5, fz1: -.06, pz: .14, mw: .30, thr: .26, frame: 'frame', glass: 'glassI' },
  n: { fw: .13, st: .14, br: .18, tr: .14, fz0: -.4, fz1: -.15, pz: .08, mw: .11, thr: .05, frame: 'frameN', glass: 'glassN' },
  m: { fw: .20, st: .20, br: .26, tr: .20, fz0: -.45, fz1: -.11, pz: .11, mw: .20, thr: .12, frame: 'frame', glass: 'glassM' },
};

const r2 = v => Math.round(v * 100) / 100;
/**
 * The options the model is built from. `d` = dims() of the balcony type; the rest comes from the unit.
 * Everything is rounded so the same balcony always gives the same key (the baked light is kept per key).
 */
export function modelOpts(d, { imp, shut, ply, deck, film, floor, floors, sides } = {}) {
  const f = Math.max(1, +floor || 2), top = Math.max(f, +floors || 6);
  return {
    b: d.balcony ? 1 : 0, W: r2(Math.max(6, Math.min(40, d.W))), D: d.balcony ? r2(Math.max(3, Math.min(14, d.D))) : 0,
    rail: d.balcony ? r2(Math.max(2.5, Math.min(4.5, d.rail))) : 0, slab: r2(Math.max(.4, Math.min(1.2, d.slab || .67))),
    t: d.balcony ? r2(Math.max(.25, Math.min(1.2, d.t || .5))) : 0, sides: d.balcony ? d.sides || 'both' : 'none', n: Math.max(1, Math.min(6, Math.round(d.sliders || 2))),
    imp: imp === 'impact' ? 'i' : imp === 'non' ? 'n' : 'm', shut: shut ? 1 : 0, ply: ply ? 1 : 0, film: film ? 1 : 0,
    deck: deck === 'coated' || deck === 'concrete' ? deck : 'tile', below: Math.min(3, f - 1), above: f < top ? 1 : 0,
    // fg-56: what is beside the balcony, left and right as seen from outside: b = another balcony, c = the building's corner, w = wall with windows
    nb: sides ? sides.map(x => x === 'corner' ? 'c' : x === 'win' ? 'w' : 'b').join('') : 'bb',
  };
}
export const optsKey = o => ['b', 'W', 'D', 'rail', 'slab', 't', 'sides', 'n', 'imp', 'shut', 'ply', 'film', 'deck', 'below', 'above'].map(k => o[k]).join('_') + (o.nb && o.nb !== 'bb' ? '_' + o.nb : '');

/** A flat rectangle: corner o, edge vectors u and v (feet). Normal = u x v. `bake` = light texels per foot (0 = none). */
function quad(o, u, v, mat, bake) {
  const O = new THREE.Vector3(...o), U = new THREE.Vector3(...u), V = new THREE.Vector3(...v);
  return { o: O, u: U, v: V, n: U.clone().cross(V).normalize(), lu: U.length(), lv: V.length(), mat, bake: bake || 0 };
}
/** Axis box from x0..x1, y0..y1, z0..z1, as loose triangles with texture coordinates in feet. */
function boxGeo(x0, x1, y0, y1, z0, z1) {
  const g = new THREE.BoxGeometry(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0)).toNonIndexed();
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const uv = g.attributes.uv, pos = g.attributes.position, nor = g.attributes.normal;
  for (let i = 0; i < uv.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i));
    if (ax > .5) uv.setXY(i, z, y); else if (ay > .5) uv.setXY(i, x, z); else uv.setXY(i, x, y);
  }
  return g;
}

/**
 * Builds the model. Returns
 *   quads  — big flat surfaces (light baked into a texture each), with `dys` = the floors they repeat on
 *   parts  — small parts as triangle soups per material (light baked per corner)
 *   picks  — plain rectangles for tapping: { s: surface key, o, u, v, over }
 *   dims   — sizes the view needs
 */
export function buildModel(o) {
  const quads = [], parts = [], picks = [];
  const W = o.W, D = o.D, SLAB = o.slab, H = FLOOR_H - SLAB;
  const X0 = -14, X1 = W + 14;
  const dys = []; for (let k = 1; k <= o.below; k++) dys.push(-FLOOR_H * k); if (o.above) dys.push(FLOOR_H);
  const Q = (...a) => { const q = quad(...a); quads.push(q); return q; };
  const add = (mat, g) => parts.push({ mat, g });
  const pick = (s, po, u, v, over) => picks.push({ s, o: po, u, v, over: !!over });
  const P = PROFILE[o.imp] || PROFILE.m, PM = PROFILE.m;

  /** The room behind an opening, so the glass has something behind it. */
  function room(x0, x1, furnished, zf) {
    const iz = -13, ih = 8.3;
    Q([x0, 0.02, zf], [x1 - x0, 0, 0], [0, 0, iz - zf], 'infloor', 3);
    Q([x0, ih, iz], [x1 - x0, 0, 0], [0, 0, -iz + zf], 'ceil', 3);
    Q([x0, 0, iz], [x1 - x0, 0, 0], [0, ih, 0], 'inwall', 3);
    Q([x0, 0, zf], [0, 0, iz - zf], [0, ih, 0], 'inwall', 3);
    Q([x1, 0, iz], [0, 0, -iz + zf], [0, ih, 0], 'inwall', 3);
    if (furnished && x1 - x0 > 8) {
      const w = Math.min(6.5, x1 - x0 - 4);
      add('sofa', boxGeo(x0 + 2.0, x0 + 2 + w, 0, 1.4, iz + 1, iz + 4)); add('sofa', boxGeo(x0 + 2.0, x0 + 2 + w, 1.4, 2.8, iz + 1, iz + 1.8));
      if (x1 - x0 > w + 4.5) add(PM.frame, boxGeo(x0 + w + 2.7, x0 + w + 3.9, 0, 1.9, iz + 1.5, iz + 2.7));
    }
  }
  /** Sliding door, n panels on two tracks. */
  function slider(x0, x1, h, n, p, main) {
    const { fw, st, br, tr, fz0, fz1, pz } = p;
    add(p.frame, boxGeo(x0, x0 + fw, 0, h, fz0, fz1)); add(p.frame, boxGeo(x1 - fw, x1, 0, h, fz0, fz1));
    add(p.frame, boxGeo(x0, x1, h - fw, h, fz0, fz1));
    add('rail', boxGeo(x0, x1, 0, 0.09, fz0, fz1 + p.thr));                                   // aluminium threshold
    const pw = (x1 - x0 - 2 * fw) / n, top = h - fw, bot = 0.09;
    for (let i = 0; i < n && !(main && o.ply); i++) {
      const outer = i % 2 === 0, zc = outer ? fz1 - pz / 2 - .02 : fz1 - pz * 1.5 - .05, z0 = zc - pz / 2, z1 = zc + pz / 2;
      const a = x0 + fw + i * pw - (i > 0 ? st * .3 : 0), b = x0 + fw + (i + 1) * pw + (i < n - 1 ? st * .3 : 0);
      add(p.frame, boxGeo(a, a + st, bot, top, z0, z1)); add(p.frame, boxGeo(b - st, b, bot, top, z0, z1));
      add(p.frame, boxGeo(a + st, b - st, bot, bot + br, z0, z1)); add(p.frame, boxGeo(a + st, b - st, top - tr, top, z0, z1));
      add(p.glass, boxGeo(a + st, b - st, bot + br, top - tr, zc - 0.005, zc + 0.005));
      if (main) film(a + st, b - st, bot + br, top - tr, zc + .012);
      const mid = n / 2;
      if (main && n >= 2 && (i === Math.floor(mid) - 1 || i === Math.floor(mid))) { const hx = i < mid ? b - st * .5 - .025 : a + st * .5 - .025; add('rail', boxGeo(hx, hx + 0.05, 3.0, 3.9, z1, z1 + 0.06)); } // pulls
    }
    room(x0, x1, main, fz0);
  }
  /** Four-lite window (two over two) set back in a deep reveal, with a raised stucco surround. */
  function windowAt(cx, ww, y0, y1, p, main, bake) {
    const RV = .55, xa = cx - ww / 2, xb = cx + ww / 2, { fw, mw } = p, fz0 = -RV - .12, fz1 = -RV + (p === PROFILE.i ? .16 : .08);
    Q([xa, y0, -RV], [0, y1 - y0, 0], [0, 0, RV], 'stucco', bake); Q([xb, y0, 0], [0, y1 - y0, 0], [0, 0, -RV], 'stucco', bake);   // jambs
    Q([xa, y1, -RV], [xb - xa, 0, 0], [0, 0, RV], 'stucco', bake); Q([xa, y0, 0], [xb - xa, 0, 0], [0, 0, -RV], 'stucco', bake);   // head, sill
    const sw = .45, so = .13; // surround: width and how far it stands out
    add('stucco', boxGeo(xa - sw, xa, y0 - sw, y1 + sw, 0, so)); add('stucco', boxGeo(xb, xb + sw, y0 - sw, y1 + sw, 0, so));
    add('stucco', boxGeo(xa, xb, y1, y1 + sw, 0, so)); add('stucco', boxGeo(xa, xb, y0 - sw, y0, 0, so + .06));
    if (main && o.ply) { Q([xa - .3, y0 - .3, so + .08], [ww + .6, 0, 0], [0, y1 - y0 + .6, 0], 'ply', 6); }
    add(p.frame, boxGeo(xa, xa + fw, y0, y1, fz0, fz1)); add(p.frame, boxGeo(xb - fw, xb, y0, y1, fz0, fz1));
    add(p.frame, boxGeo(xa + fw, xb - fw, y1 - fw, y1, fz0, fz1)); add(p.frame, boxGeo(xa + fw, xb - fw, y0, y0 + fw, fz0, fz1));
    const ym = (y0 + y1) / 2;
    add(p.frame, boxGeo(cx - mw / 2, cx + mw / 2, y0 + fw, y1 - fw, fz0 + .02, fz1 - .02));                 // centre mullion
    add(p.frame, boxGeo(xa + fw, xb - fw, ym - mw / 2, ym + mw / 2, fz0 + .03, fz1 - .01));                 // meeting rail
    const zg = (fz0 + fz1) / 2;
    [[xa + fw, cx - mw / 2], [cx + mw / 2, xb - fw]].forEach(([a, b]) => {
      add(p.glass, boxGeo(a, b, y0 + fw, ym - mw / 2, zg - .005, zg + .005)); add(p.glass, boxGeo(a, b, ym + mw / 2, y1 - fw, zg - .005, zg + .005));
      if (main) { film(a, b, y0 + fw, ym - mw / 2, zg + .012); film(a, b, ym + mw / 2, y1 - fw, zg + .012); }
      if (p === PROFILE.n && !(main && o.film)) { // the older windows keep a dark insect screen over the lower (opening) sashes, in a slim frame
        const s = .045, z = fz1 + .015;
        add('screen', boxGeo(a + s, b - s, y0 + fw + s, ym - mw / 2 - s, z, z + .006));
        add(p.frame, boxGeo(a, a + s, y0 + fw, ym - mw / 2, z - .01, z + .02)); add(p.frame, boxGeo(b - s, b, y0 + fw, ym - mw / 2, z - .01, z + .02));
        add(p.frame, boxGeo(a + s, b - s, y0 + fw, y0 + fw + s, z - .01, z + .02)); add(p.frame, boxGeo(a + s, b - s, ym - mw / 2 - s, ym - mw / 2, z - .01, z + .02));
      }
    });
    if (main && o.shut) [[xa - sw - .62, xa - sw - .04], [xb + sw + .04, xb + sw + .62]].forEach(([a, b]) => stack(a, b, y0 - .3, y1 + .3, 0));
  }
  /** Accordion storm shutter, folded: a row of white fins with a head and a floor track. */
  function stack(x0, x1, y0, y1, track) {
    for (let x = x0; x < x1 - 0.02; x += 0.055) add('shutter', boxGeo(x, x + 0.025, y0 + 0.05, y1, 0.02, 0.36));
    add('shutter', boxGeo(x0 - 0.05, x1 + 0.05, y1, y1 + 0.15, 0.0, 0.4));
    if (track) add('rail', boxGeo(x0 - 0.05, x1 + 0.05, y0, y0 + 0.05, 0.0, 0.4)); else add('shutter', boxGeo(x0 - 0.05, x1 + 0.05, y0 - .1, y0 + .05, 0.0, 0.4));
  }
  /** Picket railing along x (z0..z1 thin) or along z (x0..x1 thin): top and bottom rail, square pickets 4 in apart, posts. */
  function railing(y0, a, b, c0, c1, alongZ, hgt) {
    const bx = (p0, p1, ya, yb, q0, q1) => alongZ ? boxGeo(q0, q1, ya, yb, p0, p1) : boxGeo(p0, p1, ya, yb, q0, q1);
    add('rail', bx(a, b, y0 + hgt - .17, y0 + hgt, c0 - 0.03, c1 + 0.03));
    add('rail', bx(a, b, y0 + 0.28, y0 + 0.4, c0, c1));
    for (let x = a + 0.17; x < b - 0.1; x += 0.333) add('rail', bx(x, x + 0.063, y0 + 0.4, y0 + hgt - .17, c0 + 0.04, c1 - 0.04));
    const posts = Math.max(1, Math.round((b - a) / 6));
    for (let i = 0; i <= posts; i++) { const x = a + (b - a) * i / posts - 0.085; add('rail', bx(Math.max(a, x), Math.min(b, x + 0.17), y0, y0 + hgt, c0 - 0.02, c1 + 0.02)); }
  }

  /** Blue protective film with a blue tape border, put on the glass while the drop is being worked on. */
  function film(a, b, y0, y1, z) {
    if (!o.film || o.ply) return;
    const tp = .085;
    add('film', boxGeo(a, b, y0, y1, z, z + .004));
    add('tape', boxGeo(a, b, y0, y0 + tp, z + .004, z + .008)); add('tape', boxGeo(a, b, y1 - tp, y1, z + .004, z + .008));
    add('tape', boxGeo(a, a + tp, y0 + tp, y1 - tp, z + .004, z + .008)); add('tape', boxGeo(b - tp, b, y0 + tp, y1 - tp, z + .004, z + .008));
  }
  let ground;
  if (o.b) {
    const Z1 = D + 0.1, KH = o.rail, t = o.t;
    const left = o.sides === 'both' || o.sides === 'left', right = o.sides === 'both' || o.sides === 'right';
    const tL = left ? t : 0, tR = right ? t : 0;
    const nbL = (o.nb || 'bb')[0], nbR = (o.nb || 'bb')[1], SX0 = nbL === 'b' ? X0 : 0, SX1 = nbR === 'b' ? X1 : W; // the slab runs on only where balconies do
    // ---------- this floor's slab band ----------
    Q([tL, 0, Z1], [W - tL - tR, 0, 0], [0, 0, -Z1], o.deck, 12);                     // balcony floor
    if (nbL === 'b') Q([X0, 0, Z1], [tL - X0, 0, 0], [0, 0, -Z1], 'tile', 3);         // neighbours' floors
    if (nbR === 'b') Q([W - tR, 0, Z1], [X1 - W + tR, 0, 0], [0, 0, -Z1], 'tile', 3);
    Q([SX0, -SLAB, Z1], [SX1 - SX0, 0, 0], [0, SLAB, 0], 'stucco', 6);                // slab edge
    Q([SX0, -SLAB, 0], [SX1 - SX0, 0, 0], [0, 0, Z1], 'stucco', 2);                   // underside (the soffit of the balcony below)
    // ---------- the slab above: soffit, drip edge, edge face, next floor ----------
    Q([SX0, H, 0], [SX1 - SX0, 0, 0], [0, 0, Z1], 'stucco', 8);
    Q([SX0, H, Z1], [SX1 - SX0, 0, 0], [0, SLAB, 0], 'stucco', 6);
    Q([SX0, H + SLAB, Z1], [SX1 - SX0, 0, 0], [0, 0, -Z1], o.above ? 'tile' : 'stucco', 2);
    add('stucco', boxGeo(SX0, SX1, H - 0.07, H, D - 0.45, D - 0.38));
    // where the slab stops (a corner, or a wall with windows): its end faces, then what stands beside the balcony
    [[nbL, 0, -1], [nbR, W, 1]].forEach(([nb, x, sd]) => {
      if (nb === 'b') return;
      [-SLAB, H].forEach(y => Q(sd > 0 ? [x, y, Z1] : [x, y, 0], [0, 0, sd > 0 ? -Z1 : Z1], [0, SLAB, 0], 'stucco', 4));
      if (nb === 'c') {   // the building turns the corner here: its side wall runs back from the balcony
        Q(sd > 0 ? [x, -SLAB, 0] : [x, -SLAB, -24], [0, 0, sd > 0 ? -24 : 24], [0, FLOOR_H, 0], 'stucco', 2);
        return;
      }
      // the unit's window column (one four-lite window a floor), its face out level with the balcony front (the Drop 2 photos), then the
      // stair tower standing a little prouder still
      const a = sd > 0 ? W : X0, b = sd > 0 ? X1 : 0, cw = 7, wa = sd > 0 ? a : b - cw, wb = wa + cw, ww = 3.8, cx = (wa + wb) / 2, y0 = 3.5, y1 = 8.0, ZF = Z1;
      const nq = quads.length, np = parts.length;
      const wq = (x0, x1, ya, yb) => { if (x1 - x0 > .01 && yb - ya > .01) Q([x0, ya, 0], [x1 - x0, 0, 0], [0, yb - ya, 0], 'stucco', 3); };
      wq(wa, cx - ww / 2, -SLAB, H); wq(cx + ww / 2, wb, -SLAB, H); wq(cx - ww / 2, cx + ww / 2, -SLAB, y0); wq(cx - ww / 2, cx + ww / 2, y1, H);
      windowAt(cx, ww, y0, y1, PM, false, 3);
      room(cx - ww / 2 - 1.5, cx + ww / 2 + 1.5, false, -.67);
      quads.slice(nq).forEach(q => { q.o.z += ZF; }); parts.slice(np).forEach(pt => pt.g.translate(0, 0, ZF));   // move it all out to the front
      const sa = sd > 0 ? wb : a, sb = sd > 0 ? b : wa, PR = .7;
      if (sb - sa > .5) {
        Q([sa, -SLAB, ZF + PR], [sb - sa, 0, 0], [0, FLOOR_H, 0], 'stucco', 3);
        const ex = sd > 0 ? sa : sb;
        Q(sd > 0 ? [ex, -SLAB, ZF] : [ex, -SLAB, ZF + PR], [0, 0, sd > 0 ? PR : -PR], [0, FLOOR_H, 0], 'stucco', 3);
      }
    });
    // ---------- back wall with the slider opening ----------
    const n = o.n, ow = Math.max(4, Math.min(W - 3.7, n * 4.0)), oc = W / 2 - (W - ow > 3.6 ? .25 : 0), OX0 = oc - ow / 2, OX1 = oc + ow / 2, OH = Math.min(7.4, H - 1.2);
    const wall = (x0, x1, y0, y1, bake) => { if (x1 - x0 > .01 && y1 - y0 > .01) Q([x0, y0, 0], [x1 - x0, 0, 0], [0, y1 - y0, 0], 'stucco', bake); };
    wall(0, OX0, 0, H, 10); wall(OX1, W, 0, H, 10); wall(OX0, OX1, OH, H, 10);
    [[X0, 0, nbL], [W, X1, nbR]].forEach(([a, b, nb]) => {
      if (nb !== 'b') return;
      const c = (a + b) / 2, nw = 6.4;
      wall(a, c - nw / 2, 0, H, 3); wall(c + nw / 2, b, 0, H, 3); wall(c - nw / 2, c + nw / 2, OH, H, 3);
      slider(c - nw / 2, c + nw / 2, OH, 2, PM, false);
    });
    Q([OX0, 0, -0.45], [0, OH, 0], [0, 0, 0.45], 'stucco', 8); Q([OX1, 0, 0], [0, OH, 0], [0, 0, -0.45], 'stucco', 8);   // jamb returns
    Q([OX0, OH, -0.45], [OX1 - OX0, 0, 0], [0, 0, 0.45], 'stucco', 8);
    slider(OX0, OX1, OH, n, P, true);
    if (o.ply) Q([OX0, 0, -0.08], [OX1 - OX0, 0, 0], [0, OH, 0], 'ply', 6);            // weather wall while the door is out
    if (o.shut) {
      if (W - tR - OX1 > .95) stack(OX1 + 0.12, Math.min(OX1 + 0.82, W - tR - .08), 0, OH + .25, 1);
      if (OX0 - tL > .95) stack(Math.max(tL + .08, OX0 - 1.0), OX0 - 0.25, 0, OH + .25, 1);
    }
    // ---------- knee walls between units, or a side railing where there is none ----------
    [[0, t, left], [W - t, W, right]].forEach(([a, b, has], k) => {
      if (!has) { const x = k === 0 ? .08 : W - .22; railing(0, .1, D - .2, x, x + .14, true, KH); pick('railing', [k === 0 ? .15 : W - .15, 0, 0], [0, 0, D], [0, KH, 0]); return; }
      const inner = k === 0 ? b : a, sgn = k === 0 ? 1 : -1, full = (k === 0 ? nbL : nbR) === 'w', WH = full ? H : KH;
      Q(sgn > 0 ? [inner, 0, Z1] : [inner, 0, 0], [0, 0, sgn > 0 ? -Z1 : Z1], [0, WH, 0], 'stucco', 10);   // inner face
      if (!full) {
        Q(sgn > 0 ? [a, 0, 0] : [b, 0, Z1], [0, 0, sgn > 0 ? Z1 : -Z1], [0, KH, 0], 'stucco', 3);          // outer face
        Q([a, KH, Z1], [b - a, 0, 0], [0, 0, -Z1], 'stucco', 10);                                          // cap
      } else if (Z1 > 3.6) {                                                                                // fg-56: the door in the end wall (Drop 2 photo)
        const zc = Z1 / 2, dw = Math.min(3, Z1 - 1.2), dh = Math.min(6.9, H - .8), x0 = sgn > 0 ? inner : inner - .07, x1 = x0 + .07;
        add(PM.frame, boxGeo(x0, x1, 0, dh, zc - dw / 2, zc + dw / 2));
        add(PM.glass, boxGeo(sgn > 0 ? x1 : x0 - .005, sgn > 0 ? x1 + .005 : x0, dh * .2, dh - .35, zc - dw / 2 + .3, zc + dw / 2 - .3));
        add('rail', boxGeo(sgn > 0 ? x1 : x0 - .06, sgn > 0 ? x1 + .06 : x0, 3.2, 3.35, zc + dw / 2 - .55, zc + dw / 2 - .35));   // handle
      }
      Q([a, 0, Z1], [b - a, 0, 0], [0, WH, 0], 'stucco', 10);                                              // end face
      const s = k === 0 ? 'sideL' : 'sideR';
      pick(s, [inner, 0, 0], [0, 0, Z1], [0, WH, 0]); if (!full) pick(s, [a, KH, 0], [b - a, 0, 0], [0, 0, Z1]); pick(s, [a, 0, Z1], [b - a, 0, 0], [0, WH, 0]);
    });
    // ---------- picket railings ----------
    railing(0, tL, W - tR, D - 0.22, D - 0.08, false, KH);
    if (nbL === 'b') railing(0, X0, 0, D - 0.22, D - 0.08, false, KH);
    if (nbR === 'b') railing(0, W, X1, D - 0.22, D - 0.08, false, KH);
    if (o.above) railing(H + SLAB, nbL === 'b' ? X0 : tL, nbR === 'b' ? X1 : W - tR, D - 0.22, D - 0.08, false, KH);
    // ---------- what a tap can land on ----------
    pick('floor', [tL, 0, 0], [W - tL - tR, 0, 0], [0, 0, Z1]);
    pick('soffit', [0, H, 0], [W, 0, 0], [0, 0, Z1], true);
    pick('edge', [0, -SLAB, Z1], [W, 0, 0], [0, SLAB, 0]);
    pick('railing', [tL, 0, D - .15], [W - tL - tR, 0, 0], [0, KH, 0]);
    pick('wall', [0, 0, 0], [OX0, 0, 0], [0, H, 0]); pick('wall', [OX1, 0, 0], [W - OX1, 0, 0], [0, H, 0]); pick('wall', [OX0, OH, 0], [OX1 - OX0, 0, 0], [0, H - OH, 0]);
    pick('wall', [OX0, 0, -.45], [0, 0, .45], [0, OH, 0]); pick('wall', [OX1, 0, -.45], [0, 0, .45], [0, OH, 0]);
    pick('slider', [OX0, 0, P.fz1 - .02], [OX1 - OX0, 0, 0], [0, OH, 0]);
    ground = [X0 - 40, 60, X1 - X0 + 80];
  } else {
    // ---------- window wall: this unit's windows, the neighbours', the floors above and below ----------
    const y0 = 3.5, y1 = 8.0;
    const row = (xa, xb, n, p, main, bake) => {
      const sw = (xb - xa) * .8 / n, ww = Math.max(2, Math.min(5.2, sw - 1.5));
      let x = xa;
      for (let i = 0; i < n; i++) {
        const cx = xa + (xb - xa) * .1 + sw * (i + .5);
        Q([x, 0, 0], [cx - ww / 2 - x, 0, 0], [0, FLOOR_H, 0], 'stucco', bake);
        Q([cx - ww / 2, 0, 0], [ww, 0, 0], [0, y0, 0], 'stucco', bake); Q([cx - ww / 2, y1, 0], [ww, 0, 0], [0, FLOOR_H - y1, 0], 'stucco', bake);
        windowAt(cx, ww, y0, y1, p, main, main ? 8 : 3);
        room(cx - ww / 2 - 1.5, cx + ww / 2 + 1.5, main, -.67);
        if (main) pick('window', [cx - ww / 2, y0, .01], [ww, 0, 0], [0, y1 - y0, 0]);
        x = cx + ww / 2;
      }
      Q([x, 0, 0], [xb - x, 0, 0], [0, FLOOR_H, 0], 'stucco', bake);
    };
    row(0, W, o.n, P, true, 8); row(X0, 0, 2, PM, false, 3); row(W, X1, 2, PM, false, 3);
    pick('wall', [0, 0, 0], [W, 0, 0], [0, FLOOR_H, 0]);
    pick('edge', [0, -.8, .01], [W, 0, 0], [0, .8, 0]);
    ground = [X0 - 40, 60, X1 - X0 + 80];
  }
  // floors above and below repeat this one (the same baked light); rooms only next to this floor
  quads.forEach(q => { q.dys = dys.filter(dy => !(q.o.z < -0.2 && Math.abs(dy) > FLOOR_H)); });
  // the ground far below: lawn
  const gy = -FLOOR_H * o.below - (o.b ? SLAB : 0) - (o.below >= 3 ? 1 : .05);
  const g = quad([ground[0], gy, ground[1]], [ground[2], 0, 0], [0, 0, -ground[1] - (o.b ? 0 : 0)], 'deck', 0); g.dys = []; quads.push(g);
  return { quads, parts, picks, dys, H, opts: o };
}

/** Texel grid for a baked quad. */
export const bakeSize = q => [Math.max(4, Math.min(480, Math.round(q.lu * q.bake))), Math.max(4, Math.min(480, Math.round(q.lv * q.bake)))];

/** Where each baked quad's light texture sits in one shared picture (shelves, 1 texel of margin). */
export function layout(quads) {
  const AW = 512, list = quads.map((q, i) => ({ q, i })).filter(e => e.q.bake > 0);
  list.forEach(e => { [e.nu, e.nv] = bakeSize(e.q); });
  const order = list.slice().sort((a, b) => b.nv - a.nv || a.i - b.i);
  let x = 0, y = 0, sh = 0;
  order.forEach(e => {
    if (x + e.nu + 2 > AW) { x = 0; y += sh; sh = 0; }
    e.x = x + 1; e.y = y + 1; x += e.nu + 2; sh = Math.max(sh, e.nv + 2);
  });
  return { w: AW, h: y + sh, rects: list };
}

/** Small parts grouped per material and per "overhead or not": positions, normals, texture coordinates of ONE floor. */
export function partSets(model) {
  const sets = new Map();
  model.parts.forEach(({ mat, g }) => {
    g.computeBoundingBox();
    const over = g.boundingBox.min.y >= model.H - 0.08, k = mat + (over ? '|o' : '|m');
    let s = sets.get(k); if (!s) sets.set(k, s = { mat, over, geos: [] });
    s.geos.push(g);
  });
  return [...sets.values()].map(s => {
    const n = s.geos.reduce((a, g) => a + g.attributes.position.count, 0);
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    let o = 0;
    s.geos.forEach(g => { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); uv.set(g.attributes.uv.array, o * 2); o += g.attributes.position.count; });
    return { mat: s.mat, over: s.over, count: n, pos, nor, uv };
  });
}
/** Is this quad part of what hangs overhead (hidden when looking straight down at the floor)? */
export const quadOver = (q, H) => Math.min(q.o.y, q.o.y + q.u.y + q.v.y) >= H - 0.08;
