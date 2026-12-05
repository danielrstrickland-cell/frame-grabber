// Close-up of one unit's balcony (or wall), to scale in feet, for pinning repairs on its surfaces.
// Local space: x along the wall (0 at the left end, looking at the building), y up (0 = balcony floor),
// z out from the wall face (0) to the slab edge (depth).
import * as THREE from '../vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { S, repairsFor, repairColor, FLOORS } from './state.js';
import { FLOOR_H } from './plan.js';

export const SURFACES = {
  floor: 'Balcony floor', soffit: 'Soffit (overhead)', edge: 'Slab edge', railing: 'Railing',
  sideL: 'Left side wall', sideR: 'Right side wall', wall: 'Wall at the sliders', slider: 'Slider frame', window: 'Window',
};
const NORMALS = { floor: [0, 1, 0], soffit: [0, -1, 0], edge: [0, 0, 1], railing: [0, 0, 1], sideL: [1, 0, 0], sideR: [-1, 0, 0], wall: [0, 0, 1], slider: [0, 0, 1], window: [0, 0, 1] };

/** A balcony type in feet. Window units get a plain wall. */
export function dims(b, unitWidth) {
  if (!b) return { balcony: false, W: Math.max(8, unitWidth || 14), D: 0, rail: 0, slab: 8 / 12, t: 0, sides: 'none', sliders: 2 };
  return { balcony: true, W: +b.width || 14, D: +b.depth || 6, rail: (+b.rail || 42) / 12, slab: (+b.slab || 8) / 12, t: (+b.sideThick || 6) / 12, sides: b.sides || 'both', sliders: Math.max(1, +b.sliders || 2) };
}

export function createUnitView(host, { unit, balcony, unitWidth, onPick }) {
  const d = dims(balcony, unitWidth);
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  scene.background = new THREE.Color(dark ? 0x202325 : 0xdfe6ea);
  const camera = new THREE.PerspectiveCamera(50, 1, .1, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.minDistance = 2; controls.maxDistance = 60;
  controls.minPolarAngle = 0; controls.maxPolarAngle = Math.PI;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f8a, 1.3));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(d.W * .3, 30, 25); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -30; sun.shadow.camera.right = 30; sun.shadow.camera.top = 30; sun.shadow.camera.bottom = -30;
  scene.add(sun);
  const under = new THREE.DirectionalLight(0xffffff, .6); under.position.set(d.W / 2, -20, 15); scene.add(under);

  const stucco = new THREE.MeshStandardMaterial({ color: 0xf7f7f4, roughness: .92, side: THREE.DoubleSide });
  const slabM = new THREE.MeshStandardMaterial({ color: 0xe2dccd, roughness: .9, side: THREE.DoubleSide });
  const floorM = new THREE.MeshStandardMaterial({ color: 0xd9d3c4, roughness: .95, side: THREE.DoubleSide });
  const glass = new THREE.MeshStandardMaterial({ color: 0x3d6a8a, roughness: .1, metalness: .5, transparent: true, opacity: .8, side: THREE.DoubleSide });
  const frameM = new THREE.MeshStandardMaterial({ color: 0x3b3229, roughness: .45, metalness: .3, side: THREE.DoubleSide }); // dark bronze, like the site photos
  const shutterM = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: .7 });
  const railM = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .35, metalness: .4 });
  const pickables = [];
  const add = (geo, mat, pos, surface, rotX = 0, rotY = 0) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(...pos); m.rotation.set(rotX, rotY, 0);
    m.userData.surface = surface; m.castShadow = m.receiveShadow = true; scene.add(m); if (surface) pickables.push(m); return m;
  };
  const H = FLOOR_H, W = d.W, D = d.D, ceil = H - d.slab;
  let overhead = null;
  // back wall with sliders (or windows)
  add(new THREE.PlaneGeometry(W + (D ? 2 : 0), ceil), stucco, [W / 2, ceil / 2, 0], 'wall');
  const n = d.sliders, sw = (W * .8) / n, sx = W * .1;
  for (let i = 0; i < n; i++) {
    const cx = sx + sw * i + sw / 2, gh = d.balcony ? ceil - 1 : 4.5, gy = d.balcony ? gh / 2 : 3.5 + gh / 2;
    add(new THREE.PlaneGeometry(sw - .5, gh - .4), glass, [cx, gy, .06], d.balcony ? 'slider' : 'window');
    add(new THREE.BoxGeometry(sw - .1, .25, .3), frameM, [cx, gy + gh / 2 - .1, .15], d.balcony ? 'slider' : 'window');
    add(new THREE.BoxGeometry(.25, gh, .3), frameM, [cx - sw / 2 + .1, gy, .15], d.balcony ? 'slider' : 'window');
  }
  // folded accordion hurricane shutters at each end of the sliders
  if (d.balcony) [sx - .45, W - sx + .45].forEach(x => {
    for (let k = 0; k < 4; k++) add(new THREE.BoxGeometry(.18, ceil - .6, .35), shutterM, [x + (k - 1.5) * .2, (ceil - .6) / 2, .3 + (k % 2) * .08], 'slider');
  });
  if (d.balcony) {
    // this balcony's slab: floor on top, edge in front, underside below
    add(new THREE.PlaneGeometry(W, D), floorM, [W / 2, 0, D / 2], 'floor', -Math.PI / 2);
    add(new THREE.PlaneGeometry(W, d.slab), slabM, [W / 2, -d.slab / 2, D], 'edge');
    add(new THREE.PlaneGeometry(W, D), slabM, [W / 2, -d.slab, D / 2], null, Math.PI / 2);
    // the slab above: its underside is this balcony's soffit
    overhead = new THREE.Group();
    const soff = new THREE.Mesh(new THREE.PlaneGeometry(W, D), slabM); soff.rotation.x = Math.PI / 2; soff.position.set(W / 2, ceil, D / 2); soff.userData.surface = 'soffit';
    const oEdge = new THREE.Mesh(new THREE.PlaneGeometry(W, d.slab), slabM); oEdge.position.set(W / 2, ceil + d.slab / 2, D);
    overhead.add(soff, oEdge); scene.add(overhead); pickables.push(soff);
    // knee walls on the sides, railing across the front
    const left = d.sides === 'both' || d.sides === 'left', right = d.sides === 'both' || d.sides === 'right';
    if (left) add(new THREE.BoxGeometry(d.t, d.rail, D), stucco, [d.t / 2, d.rail / 2, D / 2], 'sideL');
    if (right) add(new THREE.BoxGeometry(d.t, d.rail, D), stucco, [W - d.t / 2, d.rail / 2, D / 2], 'sideR');
    const r0 = left ? d.t : 0, r1 = right ? W - d.t : W;
    add(new THREE.BoxGeometry(r1 - r0, .18, .25), railM, [(r0 + r1) / 2, d.rail, D - .2], 'railing');
    add(new THREE.BoxGeometry(r1 - r0, .12, .2), railM, [(r0 + r1) / 2, .35, D - .2], 'railing');
    const pickets = Math.floor((r1 - r0) / .35);
    const pg = new THREE.BoxGeometry(.06, d.rail - .4, .06);
    for (let i = 1; i < pickets; i++) add(pg, railM, [r0 + i * (r1 - r0) / pickets, d.rail / 2 + .1, D - .2], 'railing');
    // sides of the walls beyond: the next units' wall, faint
    if (!left) add(new THREE.PlaneGeometry(D, d.rail), glass, [0, d.rail / 2, D / 2], 'railing', 0, Math.PI / 2);
    if (!right) add(new THREE.PlaneGeometry(D, d.rail), glass, [W, d.rail / 2, D / 2], 'railing', 0, Math.PI / 2);
  } else {
    add(new THREE.PlaneGeometry(W, .8), slabM, [W / 2, -.4, .05], 'edge');
  }
  // ground-ish reference and size labels
  function tag(text, pos, size = 1) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64;
    const g = c.getContext('2d'); g.fillStyle = 'rgba(20,19,18,.8)'; g.fillRect(0, 0, 256, 64);
    g.fillStyle = '#fff'; g.font = '600 32px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    sp.scale.set(2 * size, .5 * size, 1); sp.position.set(...pos); scene.add(sp); return sp;
  }
  const ft = v => { const f = Math.floor(v), i = Math.round((v - f) * 12); return i === 12 ? (f + 1) + "'" : f + "'" + (i ? ' ' + i + '"' : ''); };
  tag(ft(W) + ' wide', [W / 2, -1.6, D + .5]);
  if (D) tag(ft(D) + ' deep', [W + 1.5, 0, D / 2]);
  if (D) tag(Math.round(d.rail * 12) + '" rail', [W + 1.5, d.rail, D]);

  // ---------- repair marks ----------
  const marks = new THREE.Group(); scene.add(marks);
  function numTex(nm, color) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d'); g.fillStyle = color; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = '700 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(nm, 32, 34);
    return new THREE.CanvasTexture(c);
  }
  function drawMarks() {
    marks.clear();
    repairsFor(unit).forEach(r => {
      if (!r.pos || !r.pos.p) return;
      const col = repairColor(r), nrm = new THREE.Vector3(...(NORMALS[r.pos.s] || [0, 0, 1]));
      const p = new THREE.Vector3(...r.pos.p).addScaledVector(nrm, .04);
      const L = +((r.dims || {}).L) || 0, Wd = +((r.dims || {}).W) || 0;
      const w = r.shape && r.shape.w ? r.shape.w : L || 1, h = r.shape && r.shape.h ? r.shape.h : Wd || (L ? .25 : 1);
      const kind = r.shape && r.shape.kind || (L && !Wd ? 'line' : 'area');
      const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: .62, side: THREE.DoubleSide, depthTest: true });
      const geo = kind === 'line' ? new THREE.PlaneGeometry(Math.max(.3, w), .18) : new THREE.PlaneGeometry(Math.max(.3, w), Math.max(.3, h));
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(p);
      m.lookAt(p.clone().add(nrm));
      if (r.pos.s === 'sideL' || r.pos.s === 'sideR') m.rotateZ(0);
      m.userData.repair = r.id; marks.add(m);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: col }));
      edges.position.copy(m.position); edges.quaternion.copy(m.quaternion); marks.add(edges);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: numTex(r.num || '?', col), depthTest: false }));
      sp.scale.set(.9, .9, 1); sp.position.copy(p).addScaledVector(nrm, .5); sp.userData.repair = r.id; marks.add(sp);
    });
  }

  // ---------- views ----------
  const P = {
    free: () => [[W * 1.15, 7, D + 13], [W / 2, 3, D / 2]],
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
    if (overhead) overhead.visible = p !== 'floor';
    controls.update();
  }

  // ---------- picking ----------
  let placing = false;
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let downAt = null;
  canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY, performance.now()]; });
  canvas.addEventListener('pointerup', e => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 8 || performance.now() - downAt[2] > 700) return;
    const r = canvas.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const mk = ray.intersectObjects(marks.children, false)[0];
    if (mk && !placing) { onPick && onPick({ repair: mk.object.userData.repair }); return; }
    const hit = ray.intersectObjects(pickables.filter(o => o.visible && (!overhead || overhead.visible || !overhead.children.includes(o))), false)[0];
    if (!hit) return;
    const s = hit.object.userData.surface;
    const p = hit.point.toArray().map(v => Math.round(v * 100) / 100);
    if (placing) { placing = false; onPick && onPick({ place: { s, p } }); }
    else onPick && onPick({ surface: s, p });
  });

  function resize() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize); ro.observe(host);
  let alive = true;
  (function loop() { if (!alive) return; requestAnimationFrame(loop); if (!host.offsetParent) return; controls.update(); renderer.render(scene, camera); })();
  resize(); setPreset('free'); drawMarks();
  return {
    refresh: drawMarks,
    setPreset, preset: () => preset,
    placing(onOff) { placing = onOff; },
    dims: d,
    snapshot() { renderer.render(scene, camera); return canvas.toDataURL('image/jpeg', .9); },
    dispose() { alive = false; ro.disconnect(); renderer.dispose(); canvas.remove(); },
  };
}
