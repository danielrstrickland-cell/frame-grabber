// fg-48 realism: one sky for everything: the CPU light bake, the fast view's reflections and the path tracer.
// Runs on the page and inside the bake workers (no DOM).
// Directions: +y up, +z out of the facade (toward the viewer), +x along the wall.
import * as THREE from '../vendor/three.module.js';

export const SUN_HALF = 0.35 * Math.PI / 180; // sun disc half-angle (real sun 0.27°, a touch wider = softer, cleaner shadows)

// small value noise for clouds and the far shore (no dependencies, same on CPU bake and texture)
function hash(x, y) { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return (hash(xi, yi) * (1 - u) + hash(xi + 1, yi) * u) * (1 - v) + (hash(xi, yi + 1) * (1 - u) + hash(xi + 1, yi + 1) * u) * v;
}
function fbm(x, y, o = 5) { let s = 0, a = .5, f = 1; for (let i = 0; i < o; i++) { s += a * vnoise(x * f, y * f); a *= .5; f *= 2.03; } return s; }

export function makeSky({ elev = 38, azim = 35, turb = 1, clouds = 0.42 } = {}) {
  const e = elev * Math.PI / 180, a = azim * Math.PI / 180;
  const sun = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).normalize();
  // warmer, dimmer sun near the horizon (more air)
  const air = 1 / Math.max(0.08, Math.sin(e) + 0.05);
  const tr = c => Math.exp(-c * 0.11 * air * turb);
  const sunCol = new THREE.Color(tr(0.55), tr(1.0), tr(2.1));
  const sunE = 4.2 * Math.max(0, Math.min(1, Math.sin(e) * 1.6 + 0.25));      // irradiance from the sun, facing it
  const omega = 2 * Math.PI * (1 - Math.cos(SUN_HALF));
  const sunL = sunE / omega;                                      // radiance of the disc
  const low = Math.max(0, 1 - elev / 35);                         // golden-hour amount
  const zen = new THREE.Color(0.16, 0.29, 0.56).multiplyScalar(0.55 + 0.45 * Math.sin(e));
  const hor = new THREE.Color(0.72 + 0.25 * low, 0.77 + 0.05 * low, 0.82 - 0.2 * low).multiplyScalar(0.6 + 0.3 * Math.sin(e));
  const water = new THREE.Color(0.035, 0.075, 0.085);            // the Intracoastal: deep teal
  const land = new THREE.Color(0.05, 0.075, 0.04), bldg = new THREE.Color(0.55, 0.53, 0.5);
  const cloudLit = new THREE.Color(1.0, 0.97, 0.93).multiplyScalar(0.9 + 0.6 * Math.sin(e)), cloudDark = new THREE.Color(0.42, 0.45, 0.52).multiplyScalar(0.7 + 0.5 * Math.sin(e));
  const tmp = new THREE.Color(), t2 = new THREE.Color(), rd = new THREE.Vector3();
  const az = d => Math.atan2(d.x, d.z);

  /** Sky radiance in a direction (no sun disc). */
  function sky(d, out = new THREE.Color()) {
    // far shore: a low strip of trees and buildings just under the horizon
    if (d.y < 0.012 && d.y > -0.022) {
      const a = az(d), top = -0.004 + 0.010 * fbm(a * 9, 1.3, 3) + (vnoise(a * 40, 7) > 0.72 ? 0.009 * vnoise(a * 90, 2) : 0);
      if (d.y < top) {
        const isB = vnoise(a * 40, 7) > 0.72 && d.y > -0.004;
        out.copy(isB ? bldg : land).multiplyScalar(0.7 + 0.6 * Math.max(0, Math.sin(e)));
        return out.lerp(hor, 0.35); // haze
      }
    }
    if (d.y < 0) {
      // water: dark teal, reflecting the sky more toward the horizon (Fresnel), with ripples
      const f = 0.02 + 0.98 * Math.pow(1 + d.y, 5) * 0.55;
      rd.set(d.x, -d.y, d.z);
      const rip = 0.85 + 0.3 * vnoise(d.x / -d.y * 60, d.z / -d.y * 12);
      out.copy(water).lerp(skyNoClouds(rd, t2), Math.min(1, f * rip));
      return out;
    }
    skyNoClouds(d, out);
    // clouds on a high plane
    if (clouds > 0 && d.y > 0.02) {
      const k = 1 / d.y, cx = d.x * k * 0.35, cz = d.z * k * 0.35;
      const n = fbm(cx + 3.1, cz - 1.7, 5);
      const cov = Math.max(0, Math.min(1, (n - (1 - clouds)) * 3.2)) * Math.min(1, d.y * 6);
      if (cov > 0) {
        const lit = 0.55 + 0.45 * fbm(cx * 1.7 + 9, cz * 1.7, 3) + 0.4 * Math.max(0, d.dot(sun));
        t2.copy(cloudDark).lerp(cloudLit, Math.min(1, lit));
        out.lerp(t2, cov * 0.92);
      }
    }
    return out;
  }
  function skyNoClouds(d, out) {
    const t = Math.pow(1 - Math.max(0, d.y), 3.2);
    out.copy(zen).lerp(hor, t);
    // glow around the sun (Mie), stronger when low
    const c = Math.max(-1, Math.min(1, d.dot(sun)));
    const ang = Math.acos(c);
    const g = 0.9 * Math.exp(-ang * 3.2) + 0.25 * Math.exp(-ang * 0.9);
    tmp.copy(sunCol).multiplyScalar(g * (0.6 + 0.8 * low));
    out.add(tmp);
    return out;
  }
  /** Sky + sun disc. */
  function radiance(d, out = new THREE.Color()) {
    sky(d, out);
    if (d.dot(sun) > Math.cos(SUN_HALF)) out.add(tmp.copy(sunCol).multiplyScalar(sunL));
    return out;
  }
  return { sun, sunCol, sunE, sunL, sky, radiance, elev, azim };
}

/** Golden hour, in the close-up's own directions (sun low, in front of the facade and a little to the right). */
export const GOLDEN = { elev: 12, azim: 28 };
/** Sun angles (degrees, rounded to `step`) from a direction in the close-up's frame: +x along the wall, +y up, +z out. */
export function sunAngles(x, y, z, step = 3) {
  const l = Math.hypot(x, y, z) || 1, r = v => Math.round(v / step) * step;
  return { elev: r(Math.asin(y / l) * 180 / Math.PI), azim: r(Math.atan2(x, z) * 180 / Math.PI) };
}

/**
 * Rows y0..y1 of the sky as an equirect picture, half floats (RGBA), without the sun's disc.
 * three.js equirectUv: u = atan(z, x) / 2π + 0.5, v = asin(y) / π + 0.5; row 0 = v 0 (straight down), flipY off.
 */
export function skyRows(S, w, h, y0, y1) {
  const data = new Uint16Array(w * (y1 - y0) * 4), one = THREE.DataUtils.toHalfFloat(1);
  const d = new THREE.Vector3(), c = new THREE.Color();
  for (let y = y0; y < y1; y++) {
    const lat = ((y + 0.5) / h - 0.5) * Math.PI, cl = Math.cos(lat);
    for (let x = 0; x < w; x++) {
      const ang = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
      d.set(Math.cos(ang) * cl, Math.sin(lat), Math.sin(ang) * cl);
      S.sky(d, c);
      const i = ((y - y0) * w + x) * 4;
      data[i] = THREE.DataUtils.toHalfFloat(Math.min(60000, c.r)); data[i + 1] = THREE.DataUtils.toHalfFloat(Math.min(60000, c.g)); data[i + 2] = THREE.DataUtils.toHalfFloat(Math.min(60000, c.b)); data[i + 3] = one;
    }
  }
  return data;
}
export function skyTexture(data, w, h) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter;
  t.flipY = false; t.needsUpdate = true;
  return t;
}
/** The same sky with the sun's disc drawn in (for the path tracer): the disc is at least 1.5 pixels across and carries the sun's full light. */
export function withSun(S, data, w, h) {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = THREE.DataUtils.fromHalfFloat(data[i]);
  if (S.sunE > 0 && S.sun.y > -0.05) {
    const px = Math.PI / h, half = Math.max(SUN_HALF, 1.5 * px), cosH = Math.cos(half), L = S.sunE / (2 * Math.PI * (1 - cosH));
    const d = new THREE.Vector3();
    const sy = (Math.asin(S.sun.y) / Math.PI + .5) * h, R = Math.ceil(half / px) + 2;
    for (let y = Math.max(0, Math.floor(sy - R)); y < Math.min(h, sy + R); y++) {
      const lat = ((y + 0.5) / h - 0.5) * Math.PI, cl = Math.cos(lat);
      for (let x = 0; x < w; x++) {
        const ang = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
        d.set(Math.cos(ang) * cl, Math.sin(lat), Math.sin(ang) * cl);
        if (d.dot(S.sun) > cosH) { const i = (y * w + x) * 4; out[i] += S.sunCol.r * L; out[i + 1] += S.sunCol.g * L; out[i + 2] += S.sunCol.b * L; }
      }
    }
  }
  const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter;
  t.flipY = false; t.needsUpdate = true;
  return t;
}
