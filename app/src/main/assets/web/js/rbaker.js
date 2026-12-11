// fg-48 realism: runs the light bake on the spare processor cores (Web Workers) and keeps finished bakes in the app's files,
// so a balcony type that has been worked out once for a sun position opens at once the next time.
import * as THREE from '../vendor/three.module.js';
import { buildModel, layout, partSets, optsKey, SEE_THROUGH } from './rmodel.js';
import { smooth } from './rbake.js';
import { N, fileUrl } from './native.js';

export const cores = () => Math.max(1, Math.min(7, (navigator.hardwareConcurrency || 4) - 1));
let pool = [], seq = 1, chain = Promise.resolve(), gen = 0;
const waiting = new Map();
function workers() {
  if (pool.length) return pool;
  for (let i = 0; i < cores(); i++) {
    const w = new Worker(new URL('./rworker.js', import.meta.url), { type: 'module' });
    w.onmessage = e => {
      const m = e.data, p = waiting.get(m.id); if (!p) return;
      if (m.type === 'tick') { p.tick && p.tick(m.f); return; }
      waiting.delete(m.id);
      m.type === 'done' ? p.ok(m.r) : p.no(new Error(m.err || 'bake failed'));
    };
    w.onerror = e => { waiting.forEach((p, id) => { if (p.w === w) { waiting.delete(id); p.no(new Error('bake worker: ' + (e.message || 'could not start'))); } }); };
    pool.push(w);
  }
  return pool;
}
const post = (w, msg, tick, transfer) => new Promise((ok, no) => { const id = seq++; waiting.set(id, { ok, no, tick, w }); w.postMessage({ ...msg, id }, transfer || []); });
/** One job at a time uses all the workers; the next waits its turn. */
const turn = fn => { const g = gen; const p = chain.then(() => { if (g !== gen) throw new Error('stopped'); clearTimeout(idleT); return fn(); }); chain = p.catch(() => {}).then(rest); return p; };
// the workers are let go after a quiet minute (each holds its own copy of three.js) and started again when next needed
let idleT = 0;
const rest = () => { clearTimeout(idleT); idleT = setTimeout(() => { if (!waiting.size) { pool.forEach(w => w.terminate()); pool = []; } }, 60000); };
/** Stop whatever is being worked out (the close-up was closed, or the sun moved on). */
export function stopBakes() {
  gen++;
  pool.forEach(w => w.terminate()); pool = [];
  waiting.forEach(p => p.no(new Error('stopped'))); waiting.clear();
}

/**
 * The light for one close-up. quality 'quick' | 'full'. Returns
 * { aw, ah, atlas: Uint16Array (half floats, RGBA: light r g b, sun visible), verts: [Float32Array per part set], stats }.
 */
export function bakeUnit(opts, sky, quality, onTick) {
  return turn(async () => {
    const ws = workers(), n = ws.length, t0 = performance.now(), prog = new Array(n).fill(0);
    const parts = await Promise.all(ws.map((w, i) => post(w, { type: 'unit', opts, sky, quality, part: i, of: n }, f => { prog[i] = f; onTick && onTick(Math.min(1, prog.reduce((a, b) => a + b, 0) / n)); })));
    const model = buildModel(opts), L = layout(model.quads), sets = partSets(model).filter(s => !SEE_THROUGH(s.mat));
    const atlas = new Uint16Array(L.w * L.h * 4), H = THREE.DataUtils.toHalfFloat;
    L.rects.forEach((e, k) => {
      const { nu, nv } = e, ind = new Float32Array(nu * nv * 3), vis = new Float32Array(nu * nv);
      parts.forEach(p => { const m = p.maps[k]; for (let i = 0; i < ind.length; i++) ind[i] += m.ind[i]; for (let i = 0; i < vis.length; i++) vis[i] += m.vis[i]; });
      smooth(ind, nu, nv, 2.2, 3); smooth(vis, nu, nv, 0.5, 1);
      // into the shared picture, with the edge texels repeated into the 1-texel margin
      for (let y = -1; y <= nv; y++) for (let x = -1; x <= nu; x++) {
        const sx = Math.max(0, Math.min(nu - 1, x)), sy = Math.max(0, Math.min(nv - 1, y)), s = sy * nu + sx, d = ((e.y + y) * L.w + e.x + x) * 4;
        atlas[d] = H(Math.min(6e4, ind[s * 3])); atlas[d + 1] = H(Math.min(6e4, ind[s * 3 + 1])); atlas[d + 2] = H(Math.min(6e4, ind[s * 3 + 2])); atlas[d + 3] = H(vis[s]);
      }
    });
    const verts = sets.map((s, k) => { const out = new Float32Array(s.count * 4); parts.forEach(p => { const d = p.verts[k].data; for (let i = 0; i < out.length; i++) out[i] += d[i]; }); return out; });
    const rays = parts.reduce((a, p) => a + p.rays, 0), ms = Math.round(performance.now() - t0);
    return { aw: L.w, ah: L.h, atlas, verts, stats: { quality, ms, rays, raysPerS: Math.round(rays / Math.max(1, ms) * 1000), workers: n, tris: parts[0].tris, texels: L.rects.reduce((a, e) => a + e.nu * e.nv, 0), corners: sets.reduce((a, s) => a + s.count, 0) } };
  });
}

/** The sky as an equirect picture (half floats, no sun disc), drawn by the workers in strips. */
const skies = new Map();
export function skyPicture(sky, w = 1536, h = 768) {
  const key = sky.elev + '_' + sky.azim + '_' + w;
  if (skies.has(key)) return Promise.resolve(skies.get(key));
  return turn(async () => {
    const ws = workers(), n = ws.length, step = Math.ceil(h / n), data = new Uint16Array(w * h * 4);
    const strips = await Promise.all(ws.map((wk, i) => post(wk, { type: 'sky', sky, w, h, y0: Math.min(h, i * step), y1: Math.min(h, (i + 1) * step) })));
    strips.forEach(s => data.set(s.data, s.y0 * w * 4));
    const pic = { data, w, h };
    skies.set(key, pic); if (skies.size > 3) skies.delete(skies.keys().next().value);
    return pic;
  });
}

/** The building's facade tiles (see rbake.js bakeTiles): jobs are dealt round the workers. */
export function bakeFacade(jobs, onTick) {
  return turn(async () => {
    const ws = workers(), n = Math.min(ws.length, Math.max(1, jobs.length)), share = Array.from({ length: n }, () => []);
    jobs.forEach((j, i) => share[i % n].push(j));
    const res = await Promise.all(share.map((list, i) => list.length ? post(ws[i], { type: 'tiles', jobs: list }, onTick) : { out: [] }));
    return jobs.map((j, i) => res[i % n].out[Math.floor(i / n)]);
  });
}

// ---------- kept bakes: files/bake/<key>.bin plus index.json (newest 14 kept) ----------
const KEEP = 14, MAGIC = 0x46474231; // "FGB1"
let index = null;
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
export const bakeKey = (opts, sky) => 'v1_' + hash(optsKey(opts)) + '_' + sky.elev + '_' + sky.azim;
async function readIndex() {
  if (index) return index;
  try { const r = await fetch(fileUrl('bake/index.json', Date.now())); index = r.ok ? await r.json() : {}; } catch (e) { index = {}; }
  if (!index || typeof index !== 'object') index = {};
  return index;
}
export async function loadBake(key) {
  try {
    const ix = await readIndex(); if (!ix[key]) return null;
    const r = await fetch(fileUrl('bake/' + key + '.bin', ix[key])); if (!r.ok) return null;
    const buf = await r.arrayBuffer(), head = new Uint32Array(buf, 0, 4);
    if (head[0] !== MAGIC) return null;
    const aw = head[1], ah = head[2], ns = head[3], counts = new Uint32Array(buf, 16, ns);
    let o = 16 + ns * 4;
    const atlas = new Uint16Array(buf.slice(o, o + aw * ah * 8)); o += aw * ah * 8;
    const verts = [...counts].map(c => { const h = new Uint16Array(buf.slice(o, o + c * 8)); o += c * 8; const f = new Float32Array(c * 4); for (let i = 0; i < f.length; i++) f[i] = THREE.DataUtils.fromHalfFloat(h[i]); return f; });
    return { aw, ah, atlas, verts, stats: { quality: 'kept' } };
  } catch (e) { return null; }
}
export async function saveBake(key, b) {
  try {
    const ns = b.verts.length, total = 16 + ns * 4 + b.atlas.length * 2 + b.verts.reduce((a, v) => a + v.length * 2, 0);
    const buf = new ArrayBuffer(total);
    new Uint32Array(buf, 0, 4).set([MAGIC, b.aw, b.ah, ns]); new Uint32Array(buf, 16, ns).set(b.verts.map(v => v.length / 4));
    let o = 16 + ns * 4;
    new Uint8Array(buf, o).set(new Uint8Array(b.atlas.buffer, b.atlas.byteOffset, b.atlas.byteLength)); o += b.atlas.byteLength;
    b.verts.forEach(v => { const h = new Uint16Array(v.length); for (let i = 0; i < v.length; i++) h[i] = THREE.DataUtils.toHalfFloat(Math.max(-6e4, Math.min(6e4, v[i]))); new Uint8Array(buf, o).set(new Uint8Array(h.buffer)); o += h.byteLength; });
    const u8 = new Uint8Array(buf); let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    await N.saveImage('bake/' + key + '.bin', btoa(s));
    const ix = await readIndex(); ix[key] = Date.now();
    Object.keys(ix).sort((a, c) => ix[c] - ix[a]).slice(KEEP).forEach(k => { delete ix[k]; try { N.deleteFile('bake/' + k + '.bin'); } catch (e) { /* gone already */ } });
    await N.writeText('bake/index.json', JSON.stringify(ix));
  } catch (e) { console.warn('bake not kept', e); }
}
