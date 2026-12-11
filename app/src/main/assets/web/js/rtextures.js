// fg-48 realism: surface textures made in code (no downloads): white textured stucco, travertine-look tile, with normal maps.
import * as THREE from '../vendor/three.module.js';

function noise2(seed) {
  const P = new Uint8Array(512), r = mulberry(seed);
  const p = [...Array(256).keys()].sort(() => r() - 0.5); for (let i = 0; i < 512; i++) P[i] = p[i & 255];
  const G = [...Array(256)].map(() => r() * 2 - 1);
  const fade = t => t * t * (3 - 2 * t);
  return (x, y, period) => { // value noise, tileable with integer period
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const h = (a, b) => G[P[(P[((a % period) + period) % period] + ((b % period) + period) % period) & 511]];
    const u = fade(xf), v = fade(yf);
    return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v;
  };
}
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function toTex(data, N, srgb) {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  return t;
}
function normalFrom(hgt, N, strength) {
  const out = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const hl = hgt[y * N + ((x - 1 + N) % N)], hr = hgt[y * N + ((x + 1) % N)], hd = hgt[((y - 1 + N) % N) * N + x], hu = hgt[((y + 1) % N) * N + x];
    let nx = (hl - hr) * strength, ny = (hd - hu) * strength, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * N + x) * 4; out[i] = (nx * .5 + .5) * 255; out[i + 1] = (ny * .5 + .5) * 255; out[i + 2] = (nz * .5 + .5) * 255; out[i + 3] = 255;
  }
  return out;
}

/** White sand-finish stucco; one texture tile = 3 ft. */
export function stucco(N = 512) {
  const n = noise2(7), hgt = new Float32Array(N * N), col = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N;
    // sand finish: fine grains, a little orange-peel, faint roller waves
    let h = 0, a = 1, f = 96;
    for (let o = 0; o < 3; o++) { h += a * n(u * f, v * f, f); a *= .55; f *= 2; }
    const peel = n(u * 24, v * 24, 24) * .5 + n(u * 48, v * 48, 48) * .25;
    const blot = n(u * 4, v * 4, 4) * .5;
    const grain = Math.pow(Math.max(0, h), 1.6);
    hgt[y * N + x] = grain * 0.9 + peel * 0.35 + blot * 0.15;
    const c = 0.80 + blot * 0.02 + h * 0.01;
    const i = (y * N + x) * 4; col[i] = c * 255; col[i + 1] = (c - 0.006) * 255; col[i + 2] = (c - 0.03) * 255; col[i + 3] = 255;
  }
  return { map: toTex(col, N, true), normal: toTex(normalFrom(hgt, N, 1.4), N, false), size: 3 };
}

/** Travertine-look porcelain tile, 12 x 24 in, running bond, thin grout; one texture tile = 4 ft. */
export function tile(N = 1024) {
  const n = noise2(3), hgt = new Float32Array(N * N), col = new Uint8Array(N * N * 4);
  const px = N / 4; // pixels per foot
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const fy = y / px, row = Math.floor(fy), fx = x / px + (row % 2) * 1.0; // 1 ft rows, 2 ft long, offset half
    const gx = fx % 2, gy = fy % 1, tileId = Math.floor(fx / 2) * 7 + row * 13;
    const grout = Math.min(gx, 2 - gx, gy, 1 - gy) < 0.012;
    const u = x / N, v = y / N;
    // veins run along the tile: noise stretched in x
    let vein = 0, a = 1, f = 4;
    for (let o = 0; o < 4; o++) { vein += a * n(u * f, v * f * 18, f * 18); a *= .55; f *= 2; }
    const tone = ((tileId * 9301 + 49297) % 233280) / 233280 - .5; // each tile a little different
    let c = 0.62 + vein * 0.07 + tone * 0.05;
    const fine = n(u * 300, v * 300, 300) * 0.015;
    c += fine;
    const i = (y * N + x) * 4;
    if (grout) { col[i] = 150; col[i + 1] = 146; col[i + 2] = 140; hgt[y * N + x] = -1; }
    else { col[i] = c * 255; col[i + 1] = (c - 0.015) * 255; col[i + 2] = (c - 0.045) * 255; hgt[y * N + x] = fine * 2; }
    col[i + 3] = 255;
  }
  return { map: toTex(col, N, true), normal: toTex(normalFrom(hgt, N, 3), N, false), size: 4 };
}

/** A plain deck: tan waterproof coating (kind 'coated') or bare grey concrete where the tile is off (kind 'concrete'); one tile = 6 ft. */
export function deck(kind, N = 512) {
  const n = noise2(kind === 'coated' ? 21 : 33), hgt = new Float32Array(N * N), col = new Uint8Array(N * N * 4);
  const base = kind === 'coated' ? [0.66, 0.60, 0.50] : [0.52, 0.52, 0.50];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N;
    const blot = n(u * 3, v * 3, 3) * .6 + n(u * 9, v * 9, 9) * .3, fine = n(u * 120, v * 120, 120) + n(u * 240, v * 240, 240) * .5;
    hgt[y * N + x] = fine * (kind === 'coated' ? .5 : .9) + blot * .2;
    const k = 1 + blot * (kind === 'coated' ? .04 : .12) + fine * .02;
    const i = (y * N + x) * 4; col[i] = Math.min(255, base[0] * k * 255); col[i + 1] = Math.min(255, base[1] * k * 255); col[i + 2] = Math.min(255, base[2] * k * 255); col[i + 3] = 255;
  }
  return { map: toTex(col, N, true), normal: toTex(normalFrom(hgt, N, 1.6), N, false), size: 6 };
}
