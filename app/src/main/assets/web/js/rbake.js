// fg-48 realism: ray-traced light, worked out on the processor (the graphics chip never does this work).
// Big surfaces get a texture each (packed into one picture); small parts (pickets, frames, shutter fins) get it per corner.
// Each sample holds: RGB = light from the sky plus one bounce off whatever the ray hits; A = how much of the sun's disc
// is visible (soft shadow). The live sun is then applied per pixel with the stucco/tile bumps, times A.
// Runs inside the bake workers (and on the page for small jobs). No DOM.
import * as THREE from '../vendor/three.module.js';
import { MeshBVH } from '../vendor/three-mesh-bvh.module.js';
import { ALBEDO, SEE_THROUGH, layout, partSets } from './rmodel.js';
import { SUN_HALF } from './rsky.js';

export const QUALITY = { quick: { skyRays: 16, sunRays: 4, vSky: 12, vSun: 3 }, full: { skyRays: 96, sunRays: 8, vSky: 48, vSun: 6 } };

/** Everything that blocks light, as one triangle soup with a colour per corner, and its search tree. */
export function occluders(model) {
  const pos = [], col = [];
  model.quads.forEach(q => {
    if (SEE_THROUGH(q.mat)) return;
    const a = ALBEDO[q.mat] || [.5, .5, .5], p0 = q.o, p1 = q.o.clone().add(q.u), p2 = p1.clone().add(q.v), p3 = q.o.clone().add(q.v);
    [0, ...q.dys].forEach(dy => { [p0, p1, p2, p0, p2, p3].forEach(p => { pos.push(p.x, p.y + dy, p.z); col.push(a[0], a[1], a[2]); }); });
  });
  partSets(model).forEach(s => {
    if (SEE_THROUGH(s.mat)) return;
    const a = ALBEDO[s.mat] || [.5, .5, .5];
    [0, ...model.dys].forEach(dy => { for (let i = 0; i < s.count; i++) { pos.push(s.pos[i * 3], s.pos[i * 3 + 1] + dy, s.pos[i * 3 + 2]); col.push(a[0], a[1], a[2]); } });
  });
  return soup(new Float32Array(pos), new Float32Array(col));
}
export function soup(pos, col) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const t0 = Date.now(), bvh = new MeshBVH(geo, { maxLeafTris: 4 });
  return { bvh, P: geo.attributes.position.array, C: geo.attributes.color.array, I: geo.index.array, tris: pos.length / 9, bvhMs: Date.now() - t0 };
}

const _ax = new THREE.Vector3(1, 0, 0), _ay = new THREE.Vector3(0, 1, 0), _t = new THREE.Vector3(), _b = new THREE.Vector3();
function hemi(n, u1, u2, out) {
  const r = Math.sqrt(u1), th = 2 * Math.PI * u2;
  const x = r * Math.cos(th), y = r * Math.sin(th), z = Math.sqrt(Math.max(0, 1 - u1));
  const a = Math.abs(n.x) > .9 ? _ay : _ax;
  _t.crossVectors(a, n).normalize(); _b.crossVectors(n, _t);
  return out.set(0, 0, 0).addScaledVector(_t, x).addScaledVector(_b, y).addScaledVector(n, z).normalize();
}

/** A sampler for one scene and one sky: sample(o, n, nSky, dirs, seed, out) -> out = [sunVisible, r, g, b, openR, openG, openB]. */
export function sampler(ctx, S) {
  const { bvh, P, C, I } = ctx;
  const ray = new THREE.Ray(), tmp = new THREE.Vector3(), c = new THREE.Color(), d = new THREE.Vector3(), hn = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const st = { rays: 0 };
  const cast = (o, dir) => { st.rays++; ray.origin.copy(o); ray.direction.copy(dir); return bvh.raycastFirst(ray, THREE.DoubleSide); };
  const s = S.sun, sU = new THREE.Vector3(), sV = new THREE.Vector3();
  sU.set(0, 1, 0).cross(s); if (sU.lengthSq() < 1e-6) sU.set(1, 0, 0); sU.normalize(); sV.crossVectors(s, sU);
  const sunDirs = n => Array.from({ length: n }, (_, k) => {
    const r = Math.tan(SUN_HALF) * Math.sqrt((k + 0.5) / n), th = k * 2.39996;
    return s.clone().addScaledVector(sU, r * Math.cos(th)).addScaledVector(sV, r * Math.sin(th)).normalize();
  });
  const skyE = n => {
    let r = 0, g = 0, b = 0; const N = 128, dd = new THREE.Vector3(), cc = new THREE.Color();
    for (let i = 0; i < N; i++) { hemi(n, (i + .5) / N, (i * 0.618034) % 1, dd); S.sky(dd, cc); r += cc.r; g += cc.g; b += cc.b; }
    return [r * Math.PI / N, g * Math.PI / N, b * Math.PI / N];
  };
  const skyUp = skyE(new THREE.Vector3(0, 1, 0)), skySide = skyE(new THREE.Vector3(0, 0, 1)), skyDown = skyE(new THREE.Vector3(0, -1, 0));
  const lit = S.sunE > 0;
  function sample(o, n, nSky, dirs, seed, out) {
    let vis = 0;
    if (lit && n.dot(s) > 0) { for (const sd of dirs) if (!cast(o, sd)) vis++; vis /= dirs.length; }
    let r = 0, g = 0, b = 0, or = 0, og = 0, ob = 0;
    const j1 = (seed % 997) / 997, j2 = ((seed >>> 10) % 1009) / 1009;
    for (let q = 0; q < nSky; q++) {
      hemi(n, ((q + j1) % nSky) / nSky, (q * 0.618034 + j2) % 1, d);
      S.sky(d, c); or += c.r; og += c.g; ob += c.b;
      const h = cast(o, d);
      if (!h) { r += c.r; g += c.g; b += c.b; continue; }
      const ia = I[h.faceIndex * 3] * 3, ib = I[h.faceIndex * 3 + 1] * 3, ic = I[h.faceIndex * 3 + 2] * 3;
      e1.set(P[ib] - P[ia], P[ib + 1] - P[ia + 1], P[ib + 2] - P[ia + 2]); e2.set(P[ic] - P[ia], P[ic + 1] - P[ia + 1], P[ic + 2] - P[ia + 2]);
      hn.crossVectors(e1, e2).normalize(); if (hn.dot(d) > 0) hn.negate();
      let er = 0, eg = 0, eb = 0;
      const hs = hn.dot(s);
      if (lit && hs > 0) {
        tmp.copy(h.point).addScaledVector(hn, 0.004);
        if (!cast(tmp, s)) { const e = S.sunE * hs; er += e * S.sunCol.r; eg += e * S.sunCol.g; eb += e * S.sunCol.b; }
      }
      const sk = hn.y > 0.5 ? skyUp : hn.y < -0.5 ? skyDown : skySide;
      er += sk[0] * 0.55; eg += sk[1] * 0.55; eb += sk[2] * 0.55; // a bounce point is part-shaded from the sky too
      r += C[ia] * er / Math.PI; g += C[ia + 1] * eg / Math.PI; b += C[ia + 2] * eb / Math.PI;
    }
    const k = Math.PI / nSky;
    out[0] = vis; out[1] = r * k; out[2] = g * k; out[3] = b * k; out[4] = or * k; out[5] = og * k; out[6] = ob * k;
  }
  return { sample, sunDirs, st };
}

/**
 * This worker's share (every `of`-th row / block, starting at `part`) of the close-up's light.
 * Returns { maps: [{ k, nu, nv, ind, vis }] (rows not ours stay 0), verts: [{ k, data }] (blocks not ours stay 0), rays }.
 */
export function bakeShare(model, ctx, S, q, part, of, tick) {
  const { sample, sunDirs, st } = sampler(ctx, S);
  const sunA = sunDirs(q.sunRays), sunB = sunDirs(q.vSun);
  const res = new Float32Array(7), o = new THREE.Vector3(), n = new THREE.Vector3();
  const L = layout(model.quads), sets = partSets(model).filter(s => !SEE_THROUGH(s.mat));
  const total = L.rects.reduce((a, e) => a + e.nu * e.nv, 0) / of + sets.reduce((a, s) => a + s.count, 0) / of;
  let done = 0, row = 0, last = Date.now();
  const beat = k => { done += k; if (tick && Date.now() - last > 150) { last = Date.now(); tick(done / total); } };
  const maps = [], verts = [];
  L.rects.forEach((e, k) => {
    const { q: qd, nu, nv } = e, ind = new Float32Array(nu * nv * 3), vis = new Float32Array(nu * nv);
    n.copy(qd.n);
    for (let j = 0; j < nv; j++) {
      if (row++ % of !== part) continue;
      for (let i = 0; i < nu; i++) {
        o.copy(qd.o).addScaledVector(qd.u, (i + 0.5) / nu).addScaledVector(qd.v, (j + 0.5) / nv).addScaledVector(n, 0.004);
        sample(o, n, q.skyRays, sunA, ((i * 73856093) ^ (j * 19349663) ^ (e.i * 83492791)) >>> 0, res);
        const t = j * nu + i; vis[t] = res[0]; ind[t * 3] = res[1]; ind[t * 3 + 1] = res[2]; ind[t * 3 + 2] = res[3];
      }
      beat(nu);
    }
    maps.push({ k, nu, nv, ind, vis });
  });
  const cen = new THREE.Vector3(), BL = 96; let blk = 0;
  sets.forEach((s, k) => {
    const data = new Float32Array(s.count * 4), p = s.pos, nn = s.nor;
    for (let b0 = 0; b0 < s.count; b0 += BL) {
      if (blk++ % of !== part) continue;
      const b1 = Math.min(s.count, b0 + BL);
      for (let i = b0; i < b1; i++) {
        // corners of small parts often sit inside the part they touch (a picket inside the rail): sample a bit in from
        // the corner, toward the middle of its triangle, so the corner doesn't read as fully shaded
        const t3 = (i - (i % 3)) * 3;
        cen.set((p[t3] + p[t3 + 3] + p[t3 + 6]) / 3, (p[t3 + 1] + p[t3 + 4] + p[t3 + 7]) / 3, (p[t3 + 2] + p[t3 + 5] + p[t3 + 8]) / 3);
        n.set(nn[i * 3], nn[i * 3 + 1], nn[i * 3 + 2]); o.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]).lerp(cen, 0.35).addScaledVector(n, 0.006);
        sample(o, n, q.vSky, sunB, (i * 2654435761 + k) >>> 0, res);
        data[i * 4] = res[1]; data[i * 4 + 1] = res[2]; data[i * 4 + 2] = res[3]; data[i * 4 + 3] = res[0];
      }
      beat(b1 - b0);
    }
    verts.push({ k, data });
  });
  return { maps, verts, rays: st.rays };
}

/** Soften a light texture (3 values a texel) so the few rays per texel don't show as grain. */
export function smooth(a, w, h, sigma, ch = 3) {
  if (sigma <= 0) return;
  const R = Math.ceil(sigma * 2), k = []; let sum = 0;
  for (let i = -R; i <= R; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(a.length);
  for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? a : tmp, dst = pass === 0 ? tmp : a;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        let r = 0, ws = 0;
        for (let t = -R; t <= R; t++) {
          const xx = pass === 0 ? x + t : x, yy = pass === 0 ? y : y + t;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const wt = k[t + R]; r += src[(yy * w + xx) * ch + c] * wt; ws += wt;
        }
        dst[(y * w + x) * ch + c] = r / ws;
      }
    }
  }
}

/**
 * The building's facade tiles: for each kind of tile (its own little scene of boxes and the points to light), how much of
 * the open sky's light and of the sun reaches each point. out = 4 per sample: [1 - ratio r, g, b, sunVisible].
 * (1 - ratio, so a mesh without the attribute reads 0, 0, 0, 1 = unshaded.)
 */
export function bakeTiles(jobs, skyOf, tick) {
  return jobs.map((j, ji) => {
    const ctx = soup(j.tris, j.cols), S = skyOf(j.sun);
    const { sample, sunDirs } = sampler(ctx, S), dirs = sunDirs(6), res = new Float32Array(7), o = new THREE.Vector3(), n = new THREE.Vector3();
    const N = j.samples.length / 6, out = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      n.set(j.samples[i * 6 + 3], j.samples[i * 6 + 4], j.samples[i * 6 + 5]);
      o.set(j.samples[i * 6], j.samples[i * 6 + 1], j.samples[i * 6 + 2]).addScaledVector(n, 0.02);
      sample(o, n, 40, dirs, (i * 2654435761 + ji) >>> 0, res);
      for (let c = 0; c < 3; c++) out[i * 4 + c] = 1 - Math.max(0, Math.min(1.5, res[1 + c] / Math.max(1e-4, res[4 + c])));
      out[i * 4 + 3] = res[0];
    }
    tick && tick((ji + 1) / jobs.length);
    return out;
  });
}
