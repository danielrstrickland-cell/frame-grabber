// 3D La Palma, traced from the "Simplified Typical Floor Plan" (drop numbers) in Drive.
// Page pixels from that plan -> feet (about 0.25 ft per pixel), 6 floors at 10 ft.
import * as THREE from '../vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { S, FLOORS, unitNum, unitStatus } from './state.js';

const FT = 0.25, CX = 480, CY = 630, FLOOR_H = 10;
const P = (x, y) => [(x - CX) * FT, (y - CY) * FT];

const OUTLINE = [[310,140],[600,140],[600,215],[605,215],[605,425],[630,425],[630,565],[610,565],[610,625],[618,625],[618,668],[632,668],[632,725],[618,725],[618,768],[600,768],[600,828],[625,828],[625,860],[680,860],[680,820],[790,820],[790,840],[840,840],[840,975],[825,975],[825,1118],[635,1118],[635,1100],[530,1100],[530,1082],[420,1082],[420,1098],[310,1098],[310,1115],[128,1115],[128,980],[118,980],[118,845],[165,845],[165,830],[255,830],[255,860],[305,860],[305,835],[335,835],[335,770],[318,770],[318,725],[305,725],[305,675],[318,675],[318,630],[325,630],[325,565],[305,565],[305,430],[318,430],[318,230],[310,230]];

// Drop segments around the outside wall (start and end on the plan).
export const DROPS = {
  1: [[458,140],[598,140]], 2: [[318,140],[458,140]],
  3: [[310,145],[310,230]], 4: [[318,232],[318,345]], 5: [[318,345],[318,430]], 6: [[305,430],[305,565]],
  7: [[325,565],[325,630]], 8: [[318,630],[318,675]], 9: [[305,675],[305,725]], 10: [[318,725],[318,770]],
  11: [[335,770],[335,835]], 12: [[305,835],[305,860]], 13: [[255,860],[305,860]], 14: [[165,830],[255,830]],
  15: [[118,845],[165,845]], 16: [[118,845],[118,980]], 17: [[128,980],[128,1115]], 18: [[128,1115],[220,1115]],
  19: [[220,1115],[310,1115]], 20: [[310,1098],[420,1098]], 21: [[420,1082],[530,1082]], 22: [[530,1100],[635,1100]],
  23: [[635,1118],[735,1118]], 24: [[735,1118],[825,1118]], 25: [[825,975],[825,1118]], 26: [[840,840],[840,975]],
  27: [[680,820],[790,820]], 28: [[680,820],[680,860]], 29: [[625,828],[625,860]], 30: [[600,768],[600,828]],
  31: [[618,725],[618,768]], 32: [[632,668],[632,725]], 33: [[618,625],[618,668]], 34: [[610,565],[610,625]],
  35: [[630,425],[630,565]], 36: [[605,320],[605,425]], 37: [[605,215],[605,320]], 38: [[600,140],[600,215]],
};

const COLORS = { done: 0x5aa02c, progress: 0xf29a1f, none: 0xb9b6ae, unknown: 0x93a1ad, sel: 0xff5a1f };

function inside(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function createBuilding(host, { onPick, onDrop }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  scene.background = new THREE.Color(dark ? 0x1b1d20 : 0xdfe6ea);
  scene.fog = new THREE.Fog(scene.background, 260, 620);

  const camera = new THREE.PerspectiveCamera(38, 1, 1, 2000);
  camera.position.set(-250, 210, 300);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 18, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * .48;
  controls.minDistance = 60; controls.maxDistance = 520;

  scene.add(new THREE.HemisphereLight(0xffffff, 0x6b7a6a, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-120, 220, 140);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffffff, .9);
  fill.position.set(160, 120, -180);
  scene.add(fill);

  // ground, Intracoastal water and the pool by the long-wing end (drops 1-3)
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), new THREE.MeshLambertMaterial({ color: dark ? 0x2c3a2f : 0x9fb59a }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -.1; scene.add(ground);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(900, 260), new THREE.MeshLambertMaterial({ color: dark ? 0x173a4a : 0x3f87a6 }));
  water.rotation.x = -Math.PI / 2; water.position.set(0, 0, -260); scene.add(water);
  const [px, pz] = P(430, 60);
  const pool = new THREE.Mesh(new THREE.BoxGeometry(34, .6, 16), new THREE.MeshLambertMaterial({ color: 0x48c6e8 }));
  pool.position.set(px, .3, pz); scene.add(pool);
  const deck = new THREE.Mesh(new THREE.BoxGeometry(48, .3, 28), new THREE.MeshLambertMaterial({ color: 0xe9e3d6 }));
  deck.position.set(px, .15, pz); scene.add(deck);

  // body
  const shape = new THREE.Shape(OUTLINE.map(([x, y]) => { const [a, b] = P(x, y); return new THREE.Vector2(a, -b); }));
  const bodyH = FLOORS * FLOOR_H;
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: bodyH, bevelEnabled: false }),
    [new THREE.MeshStandardMaterial({ color: 0xf4f2ec, roughness: .9 }), new THREE.MeshStandardMaterial({ color: 0xf7f5f0, roughness: .85 })]);
  body.rotation.x = -Math.PI / 2;
  scene.add(body);
  // floor lines
  const lineMat = new THREE.LineBasicMaterial({ color: 0xb8b4aa });
  for (let f = 1; f < FLOORS; f++) {
    const pts = OUTLINE.concat([OUTLINE[0]]).map(([x, y]) => { const [a, b] = P(x, y); return new THREE.Vector3(a, f * FLOOR_H, b); });
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat));
  }
  // roof: parapet edge, courtyards, mechanical boxes
  const roofY = bodyH + .05;
  const boxMat = new THREE.MeshStandardMaterial({ color: 0xe3e0d8, roughness: .9 });
  [[470, 300, 40, 26], [480, 960, 46, 30], [300, 1000, 24, 18]].forEach(([x, y, w, d]) => {
    const [a, b] = P(x, y);
    const m = new THREE.Mesh(new THREE.BoxGeometry(w * FT * 4, 7, d * FT * 4), boxMat);
    m.position.set(a, roofY + 3.5, b); scene.add(m);
  });
  const courtMat = new THREE.MeshBasicMaterial({ color: dark ? 0x0d1012 : 0x56605a });
  [[380, 905], [575, 905]].forEach(([x, y]) => {
    const [a, b] = P(x, y);
    const m = new THREE.Mesh(new THREE.CircleGeometry(10, 8), courtMat);
    m.rotation.x = -Math.PI / 2; m.position.set(a, roofY + .02, b); scene.add(m);
  });

  // unit tiles on every drop: one column per stack, one row per floor
  const tiles = new THREE.Group();
  scene.add(tiles);
  const labels = new THREE.Group();
  scene.add(labels);
  const tileMats = {};
  const mat = k => (tileMats[k] = tileMats[k] || new THREE.MeshStandardMaterial({ color: COLORS[k], roughness: .6, emissive: k === 'sel' ? 0x5a1a00 : 0x000000 }));
  let selected = null, setupMode = false;

  function label(text) {
    const c = document.createElement('canvas'); c.width = 128; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(20,19,18,.85)'; g.fillRect(0, 0, 128, 64);
    g.fillStyle = '#fff'; g.font = '700 34px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 64, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    sp.scale.set(10, 5, 1);
    return sp;
  }

  function rebuild() {
    tiles.clear(); labels.clear();
    Object.entries(DROPS).forEach(([drop, [a, b]]) => {
      const [ax, az] = P(...a), [bx, bz] = P(...b);
      const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
      if (len < 1) return;
      let nx = -dz / len, nz = dx / len;
      const mid = [(a[0] + b[0]) / 2 + nx * 6, (a[1] + b[1]) / 2 + nz * 6];
      if (inside(mid, OUTLINE)) { nx = -nx; nz = -nz; }
      const map = S.stackMap[drop];
      const stacks = map && map.stacks && map.stacks.length ? map.stacks : [null];
      const n = stacks.length;
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n;
        const w = len * (t1 - t0) - 1.2;
        for (let f = 1; f <= FLOORS; f++) {
          const unit = stacks[k] ? unitNum(f, stacks[k]) : null;
          const st = unit ? (selected === unit ? 'sel' : unitStatus(unit)) : 'unknown';
          const geo = new THREE.BoxGeometry(Math.max(.5, w), FLOOR_H - 2.2, .5);
          const m = new THREE.Mesh(geo, mat(st));
          const cx = ax + dx * (t0 + t1) / 2 + nx * .45, cz = az + dz * (t0 + t1) / 2 + nz * .45;
          m.position.set(cx, (f - 1) * FLOOR_H + FLOOR_H / 2, cz);
          m.rotation.y = -Math.atan2(dz, dx);
          m.userData = { drop, unit, floor: f, stack: stacks[k] };
          tiles.add(m);
        }
      }
      if (setupMode) {
        const sp = label(String(drop));
        sp.position.set(ax + dx / 2 + nx * 8, bodyH + 8, az + dz / 2 + nz * 8);
        labels.add(sp);
      }
    });
  }

  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY, performance.now()]; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 8 || performance.now() - downAt[2] > 600) return;
    const r = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects(tiles.children, false)[0];
    if (!hit) return;
    const d = hit.object.userData;
    if (setupMode || !d.unit) onDrop && onDrop(d.drop, d);
    else onPick && onPick(d.unit, d);
  });

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize); ro.observe(host);

  let running = true;
  (function loop() {
    if (!running) return;
    requestAnimationFrame(loop);
    if (!host.offsetParent) return;
    controls.update();
    renderer.render(scene, camera);
  })();

  rebuild();
  resize();
  return {
    refresh: rebuild,
    select(u) { selected = u; rebuild(); },
    setup(on) { setupMode = on; rebuild(); },
    focusDrop(drop) {
      const seg = DROPS[drop]; if (!seg) return;
      const [ax, az] = P(...seg[0]), [bx, bz] = P(...seg[1]);
      controls.target.set((ax + bx) / 2, 30, (az + bz) / 2);
    },
  };
}
