// Close-up of one unit's balcony (or window wall), to scale in feet, for pinning repairs on its surfaces.
// Local space: x along the wall (0 at the left end, looking at the building), y up (0 = balcony floor),
// z out from the wall face (0) to the slab edge (depth).
// fg-48 realism: the model comes from rmodel.js (from the job photos), its light is ray traced on the processor by the bake
// workers (rbaker.js) and kept per balcony type and sun position; the glass and frames reflect a capture of the balcony;
// when the camera rests, photo mode (rphoto.js) refines the picture. Repairs show as they stand on the wall (rdecals.js).
import * as THREE from '../vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { S, repairsFor, repairColor, FLOORS, openingsFor, logEvent, floorOf, stageIdx } from './state.js';
import { FLOOR_H, dropSides } from './plan.js';
import { buildModel, modelOpts, layout, partSets, quadOver, SEE_THROUGH } from './rmodel.js';
import { makeSky, skyTexture, withSun, sunAngles, GOLDEN } from './rsky.js';
import { bakeUnit, skyPicture, bakeKey, loadBake, saveBake, stopBakes, cores } from './rbaker.js';
import { modelSun, goldMode } from './rsun.js';
import { stageKey, isLinear, tileOff, filmOn, decalCanvas } from './rdecals.js';

export const SURFACES = {
  floor: 'Balcony floor', soffit: 'Soffit (overhead)', edge: 'Slab edge', railing: 'Railing',
  sideL: 'Left side wall', sideR: 'Right side wall', wall: 'Wall at the sliders', slider: 'Slider frame', window: 'Window',
};
const NORMALS = { floor: [0, 1, 0], soffit: [0, -1, 0], edge: [0, 0, 1], railing: [0, 0, 1], sideL: [1, 0, 0], sideR: [-1, 0, 0], wall: [0, 0, 1], slider: [0, 0, 1], window: [0, 0, 1] };

/** A balcony type in feet. Window units get a plain wall. */
export function dims(b, unitWidth) {
  if (!b) return { balcony: false, W: Math.max(8, unitWidth || 14), D: 0, rail: 0, slab: 8 / 12, t: 0, sides: 'none', sliders: 2 };
  return { balcony: true, W: +b.width || 14, D: +b.depth || 6, rail: (+b.rail || 42) / 12, slab: (+b.slab || 8) / 12, t: (+b.sideThick || 6) / 12, sides: b.sides || 'both', sliders: Math.max(1, +b.sliders || 2), deck: b.floor || 'tile' };
}

/** What the unit's openings say (field app sync): frames, shutters, weather wall. Nothing known = medium frames, no shutters. */
export function unitLook(unit, drop, balcony) {
  const all = openingsFor(unit, drop, !!balcony) || [], mine = all.filter(o => !!o.door === !!balcony), ops = mine.length ? mine : all;
  const imp = (ops.find(o => o.imp === 'impact' || o.imp === 'non') || {}).imp || '';
  return { imp, shut: ops.some(o => o.shut && o.shut.st === 'in'), ply: ops.some(o => o.rep && (o.rep.st === 'wall' || o.rep.st === 'new')) };
}

/**
 * Baked light in the standard material: sky + bounce from the bake, the live sun (with the surface bumps) times the baked
 * sun visibility, and the environment only for reflections (its diffuse part is already in the bake).
 * The #include lines are still unexpanded in onBeforeCompile, so edited copies of the chunks go in.
 */
function useBake(mat, perVertex) {
  mat.onBeforeCompile = sh => {
    if (perVertex) {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 baked;\nvarying vec4 vBaked;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBaked = baked;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vBaked;');
    }
    const vis = perVertex ? 'vBaked.a' : 'texture2D( lightMap, vLightMapUv ).a';
    const begin = THREE.ShaderChunk.lights_fragment_begin
      .replace('getDirectionalLightInfo( directionalLight, directLight );', `getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= ${vis};`);
    const maps = THREE.ShaderChunk.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );', '')
      + (perVertex ? '\nirradiance += vBaked.rgb;' : '');
    if (begin === THREE.ShaderChunk.lights_fragment_begin) throw new Error('shader patch missed');
    sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_begin>', begin).replace('#include <lights_fragment_maps>', maps);
  };
  mat.customProgramCacheKey = () => perVertex ? 'bakedV' : 'bakedT';
  return mat;
}

const texCache = {}; // stucco / tile / deck textures are made once (the first time each is needed) and shared by every close-up
async function textures(deck) {
  const T = await import('./rtextures.js');
  const get = (k, make) => { if (!texCache[k]) { const t = texCache[k] = make(); [t.map, t.normal].forEach(x => x.repeat.set(1 / t.size, 1 / t.size)); } return texCache[k]; };
  return { st: get('st', () => T.stucco()), tl: get('tl', () => T.tile()), co: deck === 'coated' ? get('co', () => T.deck('coated')) : null, cc: deck === 'concrete' ? get('cc', () => T.deck('concrete')) : null };
}

export function createUnitView(host, { unit, drop, balcony, unitWidth, wall, onPick, bench, noKeep }) {
  const d = dims(balcony, unitWidth);
  const look = unitLook(unit, drop, balcony);
  const opts = modelOpts(d, { imp: look.imp, shut: look.shut, ply: look.ply, film: filmOn(drop), deck: tileOff(unit) ? 'concrete' : d.deck, floor: unit ? +floorOf(unit) || 2 : 2, floors: FLOORS, sides: d.balcony && drop != null ? dropSides(String(drop)) : null });
  const model = buildModel(opts), L = layout(model.quads), sets = partSets(model);
  const W = opts.W, D = opts.D, H = model.H, ceil = H;
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);
  const note = document.createElement('div'); note.className = 'uv-note'; host.appendChild(note);
  const say = t => { if (note.textContent !== t) note.textContent = t; };
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const dpr = () => Math.min(2, window.devicePixelRatio || 1);
  // fg-49: the tablet test showed the close-up is held back by the number of pixels (49 ms a frame at full sharpness), so while the
  // view moves it is drawn with fewer (mv x the full ratio, adapting toward 16 ms a frame) and at full sharpness as soon as it rests
  const MV_MIN = .4; let mv = .5, mvHold = 0, mvFast = 0;
  let pr = dpr();
  renderer.setPixelRatio(pr);
  const setPR = v => { if (Math.abs(v - pr) < .04) return false; pr = v; renderer.setPixelRatio(pr); resize(); return true; };
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  const scene = new THREE.Scene(), overlay = new THREE.Scene();
  scene.background = new THREE.Color(0xbcd0e2);
  const camera = new THREE.PerspectiveCamera(50, 1, .05, 600);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.minDistance = 1.2; controls.maxDistance = 60;
  controls.minPolarAngle = 0; controls.maxPolarAngle = Math.PI;
  let glLost = false, alive = true, dirty = 4;
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = true; photoOff('the graphics chip was taken away'); logEvent('model', 'close-up: lost the graphics chip'); });
  canvas.addEventListener('webglcontextrestored', () => { glLost = false; dirty = 4; });

  // ---------- the sun and sky in the close-up's own directions ----------
  function skyNow() {
    if (goldMode() || !wall) return GOLDEN;
    const s = modelSun();
    if (s.alt < 4 * Math.PI / 180) return GOLDEN; // night or the last minutes of the day: nothing to see, so the golden hour stands in
    const sgn = wall.ux * wall.nz - wall.uz * wall.nx >= 0 ? 1 : -1;
    return sunAngles(sgn * (s.x * wall.ux + s.z * wall.uz), s.y, s.x * wall.nx + s.z * wall.nz, 3);
  }
  let sky = skyNow(), SK = makeSky(sky);
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  scene.add(sun);
  function setSun() {
    SK = makeSky(sky);
    sun.color.copy(SK.sunCol); sun.intensity = SK.sunE; sun.position.copy(SK.sun).multiplyScalar(50);
    renderer.toneMappingExposure = sky.elev < 20 ? 1.2 : 1.0;
  }
  setSun();

  // ---------- materials ----------
  const std = o => new THREE.MeshStandardMaterial(o);
  const M = {
    stucco: std({ color: 0xcfcdc6, roughness: .92 }), tile: std({ color: 0x9c9790, roughness: .5 }), coated: std({ color: 0xa8987e, roughness: .75 }), concrete: std({ color: 0x868682, roughness: .95 }),
    rail: std({ color: 0xf2f2f0, roughness: .38, metalness: .15 }), shutter: std({ color: 0xeeefee, roughness: .45, metalness: .2 }),
    frame: std({ color: 0x241f1b, roughness: .32, metalness: .55 }),          // dark bronze
    frameN: std({ color: 0x3a2f2a, roughness: .62, metalness: .3 }),          // the same bronze on the older windows: faded, a little chalky
    inwall: std({ color: 0xc8b9a2, roughness: .9 }), infloor: std({ color: 0xa69a8a, roughness: .7 }), ceil: std({ color: 0xdedbd5, roughness: .95 }),
    sofa: std({ color: 0xd8cdb6, roughness: .95 }), ply: std({ color: 0xb08a55, roughness: .85 }), tape: std({ color: 0x1c4fc0, roughness: .6 }),
  };
  // glass: impact = laminated, dark grey, a strong mirror for the sky and railing; non-impact = clear single glazing; unknown = in between
  const glassFast = (color, opacity, env) => new THREE.MeshPhysicalMaterial({ color, roughness: .02, metalness: 0, transparent: true, opacity, ior: 1.52, specularIntensity: 1, envMapIntensity: env, depthWrite: false });
  const glassPhoto = color => new THREE.MeshPhysicalMaterial({ color, roughness: 0, metalness: 0, transmission: 1, ior: 1.52, thickness: 0.02 });
  const G = {
    glassI: [glassFast(0x07090a, .84, 2.3), glassPhoto(0x4f565c)], glassN: [glassFast(0x1a2022, .26, 1.1), glassPhoto(0xffffff)], glassM: [glassFast(0x101414, .46, 1.6), glassPhoto(0xb4bbc0)],
    screen: [new THREE.MeshStandardMaterial({ color: 0x121416, roughness: 1, transparent: true, opacity: .62, depthWrite: false }), null],
    film: [new THREE.MeshStandardMaterial({ color: 0x2f7fe6, roughness: .35, transparent: true, opacity: .5, depthWrite: false }), null],
  };
  const ground = new THREE.MeshBasicMaterial({ color: 0x66735a });
  textures(opts.deck).then(t => {
    if (!alive) return;
    const put = (m, x, ns) => { m.map = x.map; m.normalMap = x.normal; m.normalScale = new THREE.Vector2(ns, ns); m.color.set(0xffffff); m.needsUpdate = true; };
    put(M.stucco, t.st, .6); put(M.tile, t.tl, 1); if (t.co) put(M.coated, t.co, .5); if (t.cc) put(M.concrete, t.cc, .8); dirty = 4; ptStale = staleHard = true;
  });

  // ---------- the model as a handful of meshes ----------
  const main = new THREE.Group(), over = new THREE.Group(); scene.add(main, over);
  const H16 = THREE.DataUtils.toHalfFloat, neutral = [.55, .6, .68, 1];
  const atlasData = new Uint16Array(L.w * L.h * 4);
  for (let i = 0; i < L.w * L.h; i++) for (let c = 0; c < 4; c++) atlasData[i * 4 + c] = H16(neutral[c]);
  const atlas = new THREE.DataTexture(atlasData, L.w, L.h, THREE.RGBAFormat, THREE.HalfFloatType);
  atlas.channel = 1; atlas.magFilter = atlas.minFilter = THREE.LinearFilter; atlas.flipY = false; atlas.needsUpdate = true;
  const matT = {}, matV = {};
  const texMat = k => matT[k] = matT[k] || (() => { const m = (M[k] || M.stucco); const c = m; c.lightMap = atlas; return useBake(c, false); })();
  const glassMeshes = [], bakedMeshes = [];
  { // big flat surfaces: one mesh per material (and per "overhead or not"), light from the shared picture
    const rectOf = new Map(L.rects.map(e => [e.q, e])), buckets = new Map();
    model.quads.forEach(q => {
      const e = rectOf.get(q);
      [0, ...q.dys].forEach(dy => {
        const ov = dy > 0 || (dy === 0 && quadOver(q, H)), k = q.mat + (ov ? '|o' : '|m') + (e ? '' : '|u');
        let b = buckets.get(k); if (!b) buckets.set(k, b = { mat: q.mat, ov, baked: !!e, pos: [], nor: [], uv: [], uv1: [], idx: [] });
        const v0 = b.pos.length / 3, P = [q.o, q.o.clone().add(q.u), q.o.clone().add(q.u).add(q.v), q.o.clone().add(q.v)];
        P.forEach(p => { b.pos.push(p.x, p.y + dy, p.z); b.nor.push(q.n.x, q.n.y, q.n.z); });
        b.uv.push(0, 0, q.lu, 0, q.lu, q.lv, 0, q.lv);
        if (e) { const u0 = e.x / L.w, u1 = (e.x + e.nu) / L.w, w0 = e.y / L.h, w1 = (e.y + e.nv) / L.h; b.uv1.push(u0, w0, u1, w0, u1, w1, u0, w1); } else b.uv1.push(0, 0, 0, 0, 0, 0, 0, 0);
        b.idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
      });
    });
    buckets.forEach(b => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2)); g.setAttribute('uv1', new THREE.Float32BufferAttribute(b.uv1, 2)); g.setIndex(b.idx);
      const m = new THREE.Mesh(g, b.baked ? texMat(b.mat) : ground); m.userData.mat = b.mat;
      (b.ov ? over : main).add(m);
    });
  }
  { // small parts: one mesh per material, light per corner; the floors above and below are copies of this floor
    let k = 0;
    sets.forEach(s => {
      const see = SEE_THROUGH(s.mat), bk = see ? -1 : k++;
      const make = (dysList, ov) => {
        if (!dysList.length) return;
        const n = s.count, g = new THREE.BufferGeometry(), pos = new Float32Array(n * 3 * dysList.length), nor = new Float32Array(pos.length), uv = new Float32Array(n * 2 * dysList.length);
        dysList.forEach((dy, c) => { pos.set(s.pos, c * n * 3); for (let i = 0; i < n; i++) pos[(c * n + i) * 3 + 1] += dy; nor.set(s.nor, c * n * 3); uv.set(s.uv, c * n * 2); });
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        let mat;
        if (see) mat = G[s.mat][0];
        else {
          const b = new Float32Array(n * 4 * dysList.length); for (let i = 0; i < b.length; i++) b[i] = neutral[i % 4];
          g.setAttribute('baked', new THREE.BufferAttribute(b, 4));
          mat = matV[s.mat] = matV[s.mat] || (() => { const c = (M[s.mat] || M.stucco).clone(); c.lightMap = null; return useBake(c, true); })();
        }
        const m = new THREE.Mesh(g, mat); m.userData = { mat: s.mat, bk, copies: dysList.length, n };
        if (see) { m.renderOrder = s.mat === 'film' ? 3 : 2; glassMeshes.push(m); } else bakedMeshes.push(m);
        (ov ? over : main).add(m);
      };
      // the protective film and its tape belong to this unit only; everything else repeats on the floors above and below
      const own = s.mat === 'film' || s.mat === 'tape', down = own ? [0] : [0, ...model.dys.filter(dy => dy < 0)], up = own ? [] : model.dys.filter(dy => dy > 0);
      if (s.over) make([0], true); else { make(down, false); make(up, true); }
    });
  }
  // the per-corner materials were cloned before the textures arrived: give them the maps too
  textures(opts.deck).then(() => { Object.entries(matV).forEach(([k, m]) => { const src = M[k]; if (src && src.map && !m.map) { m.map = src.map; m.normalMap = src.normalMap; m.normalScale.copy(src.normalScale); m.color.copy(src.color); m.needsUpdate = true; } }); dirty = 4; });

  // ---------- what a tap can land on (not drawn) ----------
  const pickMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const pickables = model.picks.map(p => {
    const g = new THREE.BufferGeometry(), a = p.o, u = p.u, v = p.v;
    g.setAttribute('position', new THREE.Float32BufferAttribute([a[0], a[1], a[2], a[0] + u[0], a[1] + u[1], a[2] + u[2], a[0] + u[0] + v[0], a[1] + u[1] + v[1], a[2] + u[2] + v[2], a[0] + v[0], a[1] + v[1], a[2] + v[2]], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const m = new THREE.Mesh(g, pickMat); m.userData = { surface: p.s, over: p.over }; return m;
  });

  // ---------- size labels ----------
  function tag(text, pos, size = 1) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64;
    const g = c.getContext('2d'); g.fillStyle = 'rgba(20,19,18,.8)'; g.fillRect(0, 0, 256, 64);
    g.fillStyle = '#fff'; g.font = '600 32px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, toneMapped: false }));
    sp.scale.set(2 * size, .5 * size, 1); sp.position.set(...pos); overlay.add(sp); return sp;
  }
  const ft = v => { const f = Math.floor(v), i = Math.round((v - f) * 12); return i === 12 ? (f + 1) + "'" : f + "'" + (i ? ' ' + i + '"' : ''); };
  tag(ft(W) + ' wide', [W / 2, -1.6, D + .5]);
  if (D) tag(ft(D) + ' deep', [W + 1.5, 0, D / 2]);
  if (D) tag(Math.round(opts.rail * 12) + '" rail', [W + 1.5, opts.rail, D]);

  // ---------- light at a point, read back from the bake (for the repair decals) ----------
  function lightAt(p, n) {
    for (const e of L.rects) {
      const q = e.q; if (q.n.dot(n) < .7) continue;
      const rx = p.x - q.o.x, ry = p.y - q.o.y, rz = p.z - q.o.z;
      if (Math.abs(rx * q.n.x + ry * q.n.y + rz * q.n.z) > .2) continue;
      const s = (rx * q.u.x + ry * q.u.y + rz * q.u.z) / (q.lu * q.lu), t = (rx * q.v.x + ry * q.v.y + rz * q.v.z) / (q.lv * q.lv);
      if (s < 0 || s > 1 || t < 0 || t > 1) continue;
      const i = ((e.y + Math.min(e.nv - 1, Math.floor(t * e.nv))) * L.w + e.x + Math.min(e.nu - 1, Math.floor(s * e.nu))) * 4;
      return [0, 1, 2, 3].map(c => THREE.DataUtils.fromHalfFloat(atlasData[i + c]));
    }
    return neutral;
  }

  // ---------- repair marks: how each repair stands on the wall, its number, and a (hidden) patch to tap ----------
  const marks = new THREE.Group(); overlay.add(marks);
  const decals = new THREE.Group(); scene.add(decals);
  const decalMats = new Map(), tapMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  function numTex(nm, color) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d'); g.fillStyle = color; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = '700 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(nm, 32, 34);
    return new THREE.CanvasTexture(c);
  }
  function drawMarks() {
    marks.clear(); decals.clear();
    repairsFor(unit).forEach(r => {
      if (!r.pos || !r.pos.p) return;
      const col = repairColor(r), nrm = new THREE.Vector3(...(NORMALS[r.pos.s] || [0, 0, 1]));
      const p0 = new THREE.Vector3(...r.pos.p), p = p0.clone().addScaledVector(nrm, .04);
      const Ld = +((r.dims || {}).L) || 0, Wd = +((r.dims || {}).W) || 0, lin = isLinear(r);
      const w = r.shape && r.shape.w ? r.shape.w : Ld || 1, h = r.shape && r.shape.h ? r.shape.h : Wd || (Ld ? .25 : 1);
      const kind = r.shape && r.shape.kind || (Ld && !Wd ? 'line' : 'area');
      const gw = Math.max(.3, w), gh = kind === 'line' ? .18 : Math.max(.3, h);
      const sk = stageKey(r), dw = lin ? Math.max(.6, w) + .3 : gw + .3, dh = lin ? .72 : gh + .3;
      const dc = sk ? decalCanvas({ linear: lin, stage: sk, mk: r.mk || 'spray', w: dw, h: dh, seed: r.id }) : null;
      // the tap target (and, for a repair with no stage yet, the old see-through patch in its colour)
      const geo = new THREE.PlaneGeometry(dc ? dw : gw, dc ? dh : gh);
      const m = new THREE.Mesh(geo, dc ? tapMat : new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: .62, side: THREE.DoubleSide, toneMapped: false }));
      m.position.copy(p); m.lookAt(p.clone().add(nrm)); m.userData.repair = r.id; m.visible = !dc; marks.add(m);
      if (dc) {
        let mat = decalMats.get(dc);
        if (!mat) { const t = new THREE.CanvasTexture(dc); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; decalMats.set(dc, mat = useBake(new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: .9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide }), true)); }
        const dg = new THREE.PlaneGeometry(dw, dh), lt = lightAt(p0, nrm);
        dg.setAttribute('baked', new THREE.Float32BufferAttribute([...lt, ...lt, ...lt, ...lt], 4));
        const dm = new THREE.Mesh(dg, mat); dm.position.copy(p0).addScaledVector(nrm, .012); dm.lookAt(p0.clone().add(nrm)); dm.userData = { at: p0, n: nrm }; dm.renderOrder = 1; decals.add(dm);
      } else {
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: col, toneMapped: false }));
        edges.position.copy(m.position); edges.quaternion.copy(m.quaternion); marks.add(edges);
      }
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: numTex(r.num || '?', col), depthTest: false, toneMapped: false }));
      sp.scale.set(dc ? .6 : .9, dc ? .6 : .9, 1); sp.position.copy(p).addScaledVector(nrm, dc ? .25 : .5);
      if (dc) sp.position.y += Math.min(1.2, dh / 2 + .25);
      sp.userData.repair = r.id; marks.add(sp);
    });
    decals.visible = marks.visible;
    dirty = 4; ptStale = true;
  }
  const relightDecals = () => decals.children.forEach(dm => { const lt = lightAt(dm.userData.at, dm.userData.n), a = dm.geometry.attributes.baked; for (let i = 0; i < 4; i++) a.setXYZW(i, lt[0], lt[1], lt[2], lt[3]); a.needsUpdate = true; });

  // ---------- reflections: the sky, and a capture of the balcony for the glass and frames ----------
  const pmrem = new THREE.PMREMGenerator(renderer);
  let skyTex = null, envSky = null, envSun = null, probeRT = null, probe = null, cubeRT = null;
  const allStd = () => [...Object.values(M), ...Object.values(matV), ...Object.values(G).map(x => x[0])];
  function setSkyPicture(pic) {
    if (skyTex) skyTex.dispose(); if (envSky) envSky.dispose(); if (envSun) { envSun.dispose(); envSun = null; }
    skyTex = skyTexture(pic.data, pic.w, pic.h); skyTex.userData.pic = pic;
    scene.background = skyTex;
    envSky = pmrem.fromEquirectangular(skyTex);
    allStd().forEach(m => { m.envMap = envSky.texture; m.needsUpdate = true; });
    capture();
  }
  /** Like a reflection capture in a game engine: the balcony drawn once into a cube from in front of the glass. Nothing per frame. */
  function capture() {
    if (glLost || !envSky) return;
    cubeRT = cubeRT || new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
    const cc = new THREE.CubeCamera(0.1, 400, cubeRT);
    cc.position.set(W / 2, D ? 3.6 : 5.7, D ? .6 : 1.4);
    glassMeshes.forEach(m => { m.visible = false; }); const ov = over.visible; over.visible = true;
    [G.glassI[0], G.glassN[0], G.glassM[0], matV.frame, matV.frameN].forEach(m => { if (m) m.envMap = envSky.texture; });
    cc.update(renderer, scene);
    glassMeshes.forEach(m => { m.visible = true; }); over.visible = ov;
    const old = probeRT;
    probeRT = pmrem.fromCubemap(cubeRT.texture); probe = probeRT.texture;
    if (old) old.dispose();
    [G.glassI[0], G.glassN[0], G.glassM[0], matV.frame, matV.frameN].forEach(m => { if (m) { m.envMap = probe; m.needsUpdate = true; } });
    dirty = 4;
  }

  // ---------- the light bake ----------
  let baked = '', bakeStats = {}, bakeRun = 0, resolveBaked;
  const whenBaked = new Promise(r => { resolveBaked = r; });
  function applyBake(b, how) {
    if (!alive || b.aw !== L.w || b.ah !== L.h) return false;
    atlasData.set(b.atlas); atlas.needsUpdate = true;
    bakedMeshes.forEach(m => {
      const src = b.verts[m.userData.bk], a = m.geometry.attributes.baked; if (!src || src.length !== m.userData.n * 4) return;
      for (let c = 0; c < m.userData.copies; c++) a.array.set(src, c * src.length);
      a.needsUpdate = true;
    });
    baked = how; relightDecals(); capture(); dirty = 4;
    return true;
  }
  async function light(first) {
    const run = ++bakeRun, sk = sky, key = bakeKey(opts, sk), t0 = performance.now();
    try {
      const kept = noKeep ? null : await loadBake(key);
      if (!alive || run !== bakeRun) return;
      if (kept && applyBake(kept, 'kept')) { skyPicture(sk).then(pic => { if (alive && run === bakeRun) { setSkyPicture(pic); ptStale = staleHard = true; } }).catch(() => {}); bakeStats.kept = Math.round(performance.now() - t0); say(''); resolveBaked(bakeStats); return; }
      if (first) {
        say('Working out the light…');
        const q = await bakeUnit(opts, sk, 'quick', f => say('Working out the light… ' + Math.round(f * 25) + '%'));
        if (!alive || run !== bakeRun) return;
        applyBake(q, 'quick'); bakeStats.quick = q.stats;
      }
      // the sky picture (backdrop and reflections) is drawn by the same workers, between the quick and the full pass
      skyPicture(sk).then(pic => { if (alive && run === bakeRun) { setSkyPicture(pic); ptStale = staleHard = true; } }).catch(() => {});
      const f = await bakeUnit(opts, sk, 'full', p => say((first ? 'Working out the light… ' : 'Light for the new sun position… ') + Math.round((first ? 25 : 0) + p * (first ? 75 : 100)) + '%'));
      if (!alive || run !== bakeRun) return;
      applyBake(f, 'full'); bakeStats.full = f.stats; say('');
      logEvent('model', `close-up light: ${f.stats.ms} ms on ${f.stats.workers} cores, ${Math.round(f.stats.rays / 1e5) / 10}M rays`);
      resolveBaked(bakeStats);
      if (!noKeep) saveBake(key, f);
    } catch (e) {
      if (String(e.message) !== 'stopped') { say(''); logEvent('model', 'close-up light failed: ' + e.message); bakeStats.err = e.message; resolveBaked(bakeStats); }
    }
  }
  light(true);
  // the sun moves: when it has gone about 3 degrees, the light is worked out again in the background
  const sunTimer = setInterval(() => { if (photoState === 'on') return; /* a traced picture in progress keeps its sun: checked again next minute */ const s = skyNow(); if (s.elev !== sky.elev || s.azim !== sky.azim) reSun(s); }, 60000);
  function reSun(s) { sky = s || skyNow(); setSun(); photoLeave(); ptStale = true; dirty = 4; light(false); }

  // ---------- photo mode ----------
  // staleHard: the change shows in the traced picture (textures, sky), so it starts again; other changes (repairs redrawn on a save)
  // wait until you move, so a save or sync in the background doesn't throw away a picture that is half done
  let staleHard = false;
  let photo = null, photoState = 'off', ptStale = true, photoErr = '', lastMove = performance.now() - 1000, shown = false, firstSaid = false;
  const photoCan = () => !bench && (S.settings.model || {}).photoClose !== false && !photoErr && !glLost && !!skyTex && !(photo && photo.gaveUp);
  const photoWanted = () => photoCan() && (baked === 'full' || baked === 'kept' || !!bakeStats.err);
  function photoOff(why) { photoErr = why; photoState = 'off'; say(''); }
  function photoLeave() { if (photoState === 'on') { photoState = 'ready'; shown = false; dirty = 2; say(''); } }
  /** The traced copy of the scene: clear glass that really refracts, the sun as a disc in the sky instead of a lamp. */
  function tracePrep() {
    if (!envSun && skyTex) envSun = withSun(SK, skyTex.userData.pic.data, skyTex.userData.pic.w, skyTex.userData.pic.h);
    const bg = scene.background, swapped = [];
    glassMeshes.forEach(m => { const g = G[m.userData.mat]; if (g && g[1]) { swapped.push([m, m.material]); m.material = g[1]; } });
    scene.remove(sun);
    if (envSun) { scene.environment = envSun; scene.background = envSun; }
    const t0 = performance.now();
    try { photo.prepare(scene, camera); } finally {
      swapped.forEach(([m, mat]) => { m.material = mat; }); scene.add(sun); scene.environment = null; scene.background = bg;
    }
    ptStale = staleHard = false;
    logEvent('model', 'close-up photo: traced scene built in ' + Math.round(performance.now() - t0) + ' ms');
  }
  async function photoStart() {
    photoState = 'loading';
    try {
      if (!photo) { const { createPhoto } = await import('./rphoto.js'); photo = await createPhoto(renderer, { kind: 'close', scale: Math.min(1, 1 / dpr()) }); }
      if (!alive) return;
      photoState = 'ready';
    } catch (e) { photoOff(e.message); logEvent('model', 'photo mode is not available here: ' + e.message); }
  }

  // ---------- views ----------
  const P = {
    free: () => D ? [[W * 1.15, 7, D + 13], [W / 2, 3, D / 2]] : [[W * 1.05, 7, 15], [W / 2, 5, 0]],
    floor: () => [[W / 2, 13, D / 2 + .01], [W / 2, 0, D / 2]],
    soffit: () => [[W / 2, .8, D / 2 + .3], [W / 2, ceil, D / 2]],
    walls: () => [[W / 2, 4.5, D + 15], [W / 2, 4, 0]],
    inside: () => [[W / 2, 5.5, Math.max(1.5, D * .9)], [W / 2, 4, 0]],
  };
  let preset = 'free';
  function setPreset(p) {
    preset = p;
    const [pos, tgt] = P[p]();
    camera.position.set(...pos); controls.target.set(...tgt);
    const ov = p !== 'floor';
    if (over.visible !== ov) { over.visible = ov; ptStale = true; }
    controls.update(); dirty = 4;
  }

  // ---------- picking ----------
  let placing = false, pointerDown = false;
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let downAt = null;
  canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY, performance.now()]; pointerDown = true; lastMove = performance.now(); });
  const up = () => { pointerDown = false; lastMove = performance.now(); };
  canvas.addEventListener('pointercancel', up); canvas.addEventListener('pointerleave', up);
  canvas.addEventListener('wheel', () => { lastMove = performance.now(); }, { passive: true });
  canvas.addEventListener('pointerup', e => {
    up();
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 8 || performance.now() - downAt[2] > 700) return;
    const r = canvas.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const mk = ray.intersectObjects(marks.children, false)[0];
    if (mk && !placing) { onPick && onPick({ repair: mk.object.userData.repair }); return; }
    const hit = ray.intersectObjects(pickables.filter(o => over.visible || !o.userData.over), false)[0];
    if (!hit) return;
    const s = hit.object.userData.surface;
    const p = hit.point.toArray().map(v => Math.round(v * 100) / 100);
    if (placing) { placing = false; onPick && onPick({ place: { s, p } }); }
    else onPick && onPick({ surface: s, p });
  });

  function resize() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix(); dirty = 4;
  }
  const ro = new ResizeObserver(resize); ro.observe(host);

  // ---------- drawing ----------
  const drawn = { calls: 0, tris: 0 };
  function drawFast() {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    drawn.calls = renderer.info.render.calls; drawn.tris = renderer.info.render.triangles;
    const ac = renderer.autoClear; renderer.autoClear = false; renderer.render(overlay, camera); renderer.autoClear = ac;
  }
  function drawPhoto() {
    photo.draw();
    const ac = renderer.autoClear; renderer.autoClear = false; renderer.clearDepth(); renderer.render(overlay, camera); renderer.autoClear = ac;
  }
  const camP = new THREE.Vector3(), camQ = new THREE.Quaternion();
  let slowAcc = 0, slowN = 0, lastT = performance.now();
  function loop() {
    if (!alive) return;
    requestAnimationFrame(loop);
    if (!host.offsetParent || glLost) return;
    const now = performance.now(), dt = now - lastT; lastT = now;
    controls.update();
    const moved = camera.position.distanceToSquared(camP) > 1e-6 || 1 - Math.abs(camera.quaternion.dot(camQ)) > 1e-9;
    if (moved) { camP.copy(camera.position); camQ.copy(camera.quaternion); }
    if (moved || pointerDown) { lastMove = now; photoLeave(); }
    if (ptStale && staleHard && photoState === 'on') { logEvent('model', 'close-up photo started again at ' + Math.floor(photo.samples) + ' passes: textures or sky changed'); photoLeave(); }
    const still = now - lastMove, busy = moved || pointerDown || still < 220;
    if (busy) {
      if (setPR(Math.max(.75, dpr() * mv))) slowAcc = slowN = 0;
      if (moved && dt < 250) {
        slowAcc += dt;
        if (++slowN >= 15) {
          const avg = slowAcc / slowN; slowAcc = slowN = 0;
          if (avg > 19 && mv > MV_MIN) { mv = Math.max(MV_MIN, mv - (avg > 30 ? .15 : .08)); mvHold = now + 4000; mvFast = 0; }
          else if (avg < 13.5 && mv < 1 && now > mvHold) { if (++mvFast >= 3) { mv = Math.min(1, mv + .1); mvFast = 0; } }
          else mvFast = 0;
        }
      }
    } else { slowAcc = slowN = 0; if (setPR(dpr())) dirty = Math.max(dirty, 2); } // at rest: full sharpness again (well before photo mode's 1 s)
    // photo mode is fetched, its scene built and its shaders compiled while you look around, so the first picture comes quickly
    if (photoCan() && !pointerDown && still > 300) {
      if (photoState === 'off') photoStart();
      else if (photoState === 'ready' && ptStale) { try { tracePrep(); } catch (e) { photoOff(e.message); logEvent('model', 'photo mode stopped: ' + e.message); } }
    }
    if (photoWanted() && still > 1000 && photoState === 'ready' && !ptStale) {
      try { if (pr !== dpr()) setPR(dpr()); photo.moved(); photoState = 'on'; shown = false; }
      catch (e) { photoOff(e.message); logEvent('model', 'photo mode stopped: ' + e.message); }
    }
    if (photoState === 'on') {
      try {
        if (!photo.done) {
          photo.step();
          if (photo.gaveUp) { logEvent('model', 'close-up photo mode stopped: ' + photo.gaveUp); photoOff(''); say('Photo mode is too slow on this tablet here · the light-baked view stays'); return; }
          say(photo.label);
          if (photo.shown) { if (!shown && !firstSaid) { firstSaid = true; logEvent('model', 'close-up photo: first picture, slowest step ' + photo.worst + ' ms, ' + photo.tiles + ' tiles a side'); } drawPhoto(); shown = true; return; }
        } else return;
      } catch (e) { photoOff(e.message); logEvent('model', 'photo mode stopped: ' + e.message); }
    }
    if (photoState === 'on' && shown) return; // the traced picture stays up
    if (moved || dirty > 0 || pointerDown) { drawFast(); if (dirty > 0) dirty--; }
  }
  resize(); setPreset('free'); drawMarks();
  if (!bench) loop();

  const finish = px => { const gl = renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
  return {
    refresh: drawMarks,
    setPreset, preset: () => preset,
    placing(onOff) { placing = onOff; },
    dims: d, opts,
    /** The settings changed (photo mode switch, sun). */
    settingsChanged() { const s = skyNow(); if (s.elev !== sky.elev || s.azim !== sky.azim) reSun(s); if (!photoWanted()) photoLeave(); else lastMove = performance.now() - 400; dirty = 4; },
    snapshot() { if (photoState === 'on' && shown) drawPhoto(); else { setPR(dpr()); drawFast(); } return canvas.toDataURL('image/jpeg', .9); },
    /** For tests and the tablet test. */
    whenBaked,
    info: () => ({ baked, bake: bakeStats, sky, photo: photoState, photoErr, samples: photo ? photo.samples : 0, tiles: photo ? photo.tiles : 0, pr, mv, full: dpr(), calls: drawn.calls, tris: drawn.tris, meshes: main.children.length + over.children.length, look, opts, workers: cores() }),
    /** Tablet test: ms a frame of the fast view at `ratio` x the full sharpness (each frame waits for the graphics chip to finish). */
    timeFast(n = 20, ratio = 1) {
      const px = new Uint8Array(4); setPR(Math.max(.5, dpr() * ratio)); resize();
      for (let i = 0; i < 3; i++) { drawFast(); finish(px); }
      const t0 = performance.now(); for (let i = 0; i < n; i++) { drawFast(); finish(px); }
      const sz = renderer.getDrawingBufferSize(new THREE.Vector2()), out = { ms: Math.round((performance.now() - t0) / n * 10) / 10, calls: drawn.calls, tris: drawn.tris, px: sz.x + 'x' + sz.y, ratio: Math.round(pr * 100) / 100 };
      setPR(dpr()); return out;
    },
    /** Tablet test: the ratio the moving view settles at when it aims for 16 ms, found the way the live view finds it. */
    timeMoving(n = 12) {
      let k = .5, best = null;
      for (let i = 0; i < 5; i++) { const r = this.timeFast(n, k); best = r; if (r.ms > 17 && k > MV_MIN) k = Math.max(MV_MIN, k - .1); else if (r.ms < 12 && k < 1) k = Math.min(1, k + .1); else break; }
      return best;
    },
    /** Tablet test: photo mode: time to the first picture (cold, then after a move) and full-size passes a second. */
    async timePhoto(ms = 8000) {
      const { createPhoto, timePhoto } = await import('./rphoto.js');
      const t0 = performance.now(); photo = photo || await createPhoto(renderer, { kind: 'close', scale: Math.min(1, 1 / dpr()) });
      const loadMs = Math.round(performance.now() - t0), px = new Uint8Array(4), sz = renderer.getDrawingBufferSize(new THREE.Vector2()), sc = Math.min(1, 1 / dpr());
      const r = await timePhoto(photo, tracePrep, () => finish(px), ms);
      photo.draw();
      return { loadMs, ...r, px: Math.floor(sz.x * sc) + 'x' + Math.floor(sz.y * sc) };
    },
    dispose() {
      alive = false; clearInterval(sunTimer); ro.disconnect();
      if (baked !== 'full' && baked !== 'kept') stopBakes();
      if (photo) photo.dispose();
      [skyTex, envSky, envSun, probeRT, cubeRT, atlas].forEach(x => { try { x && x.dispose(); } catch (e) { /* gone */ } });
      scene.traverse(o => { if (o.geometry) o.geometry.dispose(); });
      pmrem.dispose(); renderer.dispose(); canvas.remove(); note.remove();
    },
  };
}
