// 3D La Palma: the building traced from the floor plan, its drops and units, and the site around it.
// +x north, +z east (S Ocean Blvd and the ocean), -z west (Intracoastal). Feet.
import * as THREE from '../vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { Sky } from '../vendor/Sky.js';
import { S, FLOORS, unitNum, unitStatus, on, repairsFor, stageIdx, stagesList, stageColor, calloutsFor, shotsFor, today, repairColor, balconyFor, dropsForUnit, codeOf, openingsFor } from './state.js';
import { P, OUTLINE, DROPS, FLOOR_H, inside, dropWall, dropLayout } from './plan.js';
import { sunDir, modelSun, goldMode } from './rsun.js';
import { sunAngles, makeSky, skyTexture, withSun } from './rsky.js';
export { sunDir };
export { DROPS };

const BALCONY = new Set([1, 2, 6, 9, 14, 20, 22, 23, 27, 32, 35]);
const STATUS = { done: 0x5aa02c, progress: 0xf29a1f, none: 0xb9b6ae, unknown: 0x93a1ad, sel: 0xff5a1f };
const QUALITY = ['low', 'med', 'high', 'ultra'];

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** A tiling bump (normal) texture from a height function of u, v in 0..1 that wraps. */
function normalTex(size, height, strength) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size), H = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) H[y * size + x] = height(x / size, y / size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (H[y * size + (x + 1) % size] - H[y * size + (x + size - 1) % size]) * strength;
    const dy = (H[((y + 1) % size) * size + x] - H[((y + size - 1) % size) * size + x]) * strength;
    const l = Math.hypot(dx, dy, 1), i = (y * size + x) * 4;
    img.data[i] = (-dx / l * .5 + .5) * 255; img.data[i + 1] = (-dy / l * .5 + .5) * 255; img.data[i + 2] = (1 / l * .5 + .5) * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
/** Smooth noise that wraps, for stucco and asphalt. */
function wrapNoise(cells, seed) {
  const r = new Float32Array(cells * cells); let s = seed;
  for (let i = 0; i < r.length; i++) { s = (s * 16807) % 2147483647; r[i] = s / 2147483647; }
  const at = (x, y) => r[((y % cells + cells) % cells) * cells + ((x % cells + cells) % cells)];
  return (u, v) => { const x = u * cells, y = v * cells, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy; };
}

export function createBuilding(host, { onPick, onDrop, onStage, onRepair }) {
  const canvasEl = document.createElement('canvas');
  host.appendChild(canvasEl);
  const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: false, powerPreference: 'high-performance' });
  // Android can take the graphics chip back (memory, another app): wait for it and draw again instead of staying black
  let glLost = false;
  canvasEl.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = true; import('./state.js').then(m => m.logEvent('model', 'the 3D view lost the graphics chip; waiting for it back')); });
  canvasEl.addEventListener('webglcontextrestored', () => { glLost = false; import('./state.js').then(m => m.logEvent('model', 'the 3D view got the graphics chip back')); try { rebuild(); } catch (x) { /* rebuilt on the next change */ } poke(); });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = true;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 3000);
  camera.position.set(-250, 210, 300);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 18, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * .49;
  controls.minDistance = 25; controls.maxDistance = 700;

  const hemi = new THREE.HemisphereLight(0xffffff, 0x6b7a6a, 1.0);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.shadow.camera.left = -260; sun.shadow.camera.right = 260; sun.shadow.camera.top = 260; sun.shadow.camera.bottom = -260;
  sun.shadow.camera.near = 10; sun.shadow.camera.far = 1200; sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.6;
  scene.add(sun); scene.add(sun.target);
  const fill = new THREE.DirectionalLight(0xffffff, .5);
  fill.position.set(160, 120, -180);
  scene.add(fill);
  const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

  // ---------- sky ----------
  const skyGeo = new THREE.SphereGeometry(1400, 24, 12);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x4f8fcf) }, bottom: { value: new THREE.Color(0xdbe9f2) } },
    vertexShader: 'varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying float h; void main(){ gl_FragColor = vec4(mix(bottom, top, clamp(h*1.6,0.0,1.0)),1.0); }',
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  scene.add(sky);
  const stars = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(
    Array.from({ length: 900 }, (_, i) => { const t = Math.random() * Math.PI * 2, p = Math.random() * .45 + .08; const k = i % 3; return k === 0 ? Math.cos(t) * Math.cos(p) * 1300 : k === 1 ? Math.sin(p) * 1300 : Math.sin(t) * Math.cos(p) * 1300; }), 3)),
    new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, fog: false }));
  scene.add(stars);

  // ---------- showcase style: a real sky that lights the scene and shows in the glass and the water ----------
  const sky2 = new Sky(); sky2.scale.setScalar(2400); sky2.material.depthTest = false; sky2.renderOrder = -10; sky2.frustumCulled = false; sky2.visible = false;
  scene.add(sky2);
  const envScene = new THREE.Scene(), skyEnv = new Sky(); skyEnv.scale.setScalar(1000); envScene.add(skyEnv);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null, envKey = '';
  function setSky(dir, low) {
    const key = dir.map(v => v.toFixed(2)).join();
    [sky2, skyEnv].forEach(k => {
      const u = k.material.uniforms;
      u.turbidity.value = 2.6 + 3 * (1 - low); u.rayleigh.value = 1.1 + 1.6 * (1 - low); u.mieCoefficient.value = .004; u.mieDirectionalG.value = .82;
      u.sunPosition.value.set(dir[0], dir[1], dir[2]);
    });
    if (key === envKey && envRT) return;
    envKey = key;
    const old = envRT;
    envRT = pmrem.fromScene(envScene, 0, 1, 3000);
    scene.environment = envRT.texture;
    setAmb();
    if (old) old.dispose();
  }
  const w1 = wrapNoise(6, 11), w2 = wrapNoise(13, 5), w3 = wrapNoise(29, 3), w4 = wrapNoise(61, 17);
  // wind-blown chop: stretched one way, several sizes on top of each other so it doesn't read as a pattern
  const waveN = normalTex(512, (u, v) => w1(u, v * 2) * 1.0 + w2(u * 2, v * 3) * .6 + w3(u, v * 2) * .34 + w4(u, v) * .18, 10);
  const waveN2 = waveN.clone(); waveN.repeat.set(9, 4); waveN2.repeat.set(9, 3);
  const water2 = new THREE.MeshStandardMaterial({ color: 0x0c4a66, roughness: .06, metalness: 0, normalMap: waveN, normalScale: new THREE.Vector2(.5, .5), envMapIntensity: 1.3 });
  const water3 = new THREE.MeshStandardMaterial({ color: 0x1a5f73, roughness: .08, metalness: 0, normalMap: waveN2, normalScale: new THREE.Vector2(.3, .3), envMapIntensity: 1.3 });
  const n1 = wrapNoise(64, 7), n2 = wrapNoise(16, 99);
  const envDim = m => { if (m && m.isMeshStandardMaterial && !m.userData.keepEnv) m.envMapIntensity = style === 'showcase' ? .8 : 1; };
  const stuccoN = normalTex(256, (u, v) => n1(u, v) * .7 + n2(u, v) * .5, 3.2); stuccoN.repeat.set(.11, .11);
  const roughN = normalTex(128, (u, v) => n1(u, v), 1.2); roughN.repeat.set(90, 6);
  // window textures: bronze frames around dark glass. frames are rough, glass is a mirror for the sky
  function paneTex(panes, rough, rows, louvers) {
    const t = canvasTex(256, 256, (g, w, h) => {
      g.fillStyle = rough ? '#101010' : '#141d24'; g.fillRect(0, 0, w, h);
      if (louvers) { // white plantation shutters behind the glass, as most units have
        g.fillStyle = rough ? '#4a4a4a' : '#cfccc4'; g.fillRect(0, 0, w, h);
        g.fillStyle = rough ? '#5a5a5a' : '#a9a69d'; for (let y = 0; y < h; y += 9) g.fillRect(0, y, w, 3);
        if (!rough) { g.fillStyle = 'rgba(20,34,46,.28)'; g.fillRect(0, 0, w, h); }
      }
      g.fillStyle = rough ? '#9a9a9a' : '#2b221b';
      const b = 11; g.fillRect(0, 0, w, b); g.fillRect(0, h - b, w, b); g.fillRect(0, 0, b, h); g.fillRect(w - b, 0, b, h);
      for (let i = 1; i < panes; i++) g.fillRect(w * i / panes - 5, 0, 10, h);
      for (let i = 1; i < (rows || 1); i++) g.fillRect(0, h * i / rows - 5, w, 10);
      if (!rough) { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(255,255,255,.07)'); gr.addColorStop(1, 'rgba(0,0,0,.18)'); g.fillStyle = gr; g.fillRect(b, b, w - 2 * b, h - 2 * b); }
    });
    if (rough) t.colorSpace = THREE.NoColorSpace;
    return t;
  }
  const glassShow = n => { const m = new THREE.MeshStandardMaterial({ map: paneTex(n, false), roughnessMap: paneTex(n, true), roughness: 1, metalness: .9, envMapIntensity: 2.4 }); m.userData.keepEnv = true; return m; };
  water2.userData.keepEnv = water3.userData.keepEnv = true;
  const glass2 = glassShow(2), glass4 = glassShow(4), glass1 = glassShow(1);
  // the building's own windows: four lites in a dark bronze frame; many with white shutters inside
  const winDark = (() => { const m = new THREE.MeshStandardMaterial({ map: paneTex(2, false, 2), roughnessMap: paneTex(2, true, 2), roughness: 1, metalness: .9, envMapIntensity: 2.4 }); m.userData.keepEnv = true; return m; })();
  const winShut = (() => { const m = new THREE.MeshStandardMaterial({ map: paneTex(2, false, 2, true), roughness: .22, metalness: 0, envMapIntensity: 1.6 }); m.userData.keepEnv = true; return m; })();
  const winTop = (() => { const m = new THREE.MeshStandardMaterial({ map: paneTex(3, false, 2), roughnessMap: paneTex(3, true, 2), roughness: 1, metalness: .9, envMapIntensity: 2.4 }); m.userData.keepEnv = true; return m; })();
  // instanced detail for showcase: white window surrounds and top-floor bays; accordion storm shutter blades
  const unitBox = new THREE.BoxGeometry(1, 1, 1), dummy = new THREE.Object3D();
  const detail = new THREE.Group(); detail.name = 'detail'; scene.add(detail);
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf6f3ec, roughness: .9 }), bladeMat = new THREE.MeshStandardMaterial({ color: 0xeeeae2, roughness: .55, metalness: .25 });
  function setDetail(trims, blades) {
    detail.children.slice().forEach(m => { detail.remove(m); m.dispose && m.dispose(); });
    [[trims, trimMat, true], [blades, bladeMat, false]].forEach(([list, mat, cast]) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(unitBox, mat, list.length);
      list.forEach((mx, i) => im.setMatrixAt(i, mx));
      im.castShadow = cast; im.receiveShadow = true; im.frustumCulled = false;
      detail.add(im);
    });
  }
  // railing: white pickets you can see through
  const picketTex = canvasTex(64, 64, (g, w, h) => { g.clearRect(0, 0, w, h); g.fillStyle = '#fff'; for (let i = 0; i < 4; i++) g.fillRect(i * 16 + 5, 0, 5, h); g.fillRect(0, h - 5, w, 5); });
  const picketMats = {};
  const picket = wid => { const k = Math.round(wid); if (!picketMats[k]) { const t = picketTex.clone(); t.needsUpdate = true; t.repeat.set(Math.max(1, k / 1.6), 1); picketMats[k] = new THREE.MeshStandardMaterial({ map: t, alphaTest: .5, side: THREE.DoubleSide, roughness: .45, metalness: .2 }); } return picketMats[k]; };
  // soft shading where surfaces meet, painted in: under each balcony's slab and on the ground around the building
  const shadeTex = canvasTex(8, 64, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(0,0,0,.62)'); gr.addColorStop(.45, 'rgba(0,0,0,.22)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.clearRect(0, 0, w, h); g.fillStyle = gr; g.fillRect(0, 0, w, h); });
  const shadeMat = new THREE.MeshBasicMaterial({ map: shadeTex, transparent: true, depthWrite: false, fog: false });
  const sideShade = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: .16, depthWrite: false });

  // ---------- site ----------
  const site = new THREE.Group(); site.name = 'site'; scene.add(site);
  const mats = {};
  const M = (k, opts) => (mats[k] = mats[k] || new THREE.MeshStandardMaterial(opts));
  const grassTex = canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#86a874'; g.fillRect(0, 0, w, h); for (let i = 0; i < 2600; i++) { g.fillStyle = `hsl(${95 + Math.random() * 25},${30 + Math.random() * 20}%,${35 + Math.random() * 18}%)`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); } });
  grassTex.repeat.set(30, 30);
  // Site, from Google Earth: Intracoastal and seawall close off the long wing's west end; front entry
  // circle with a fountain and porte-cochere off S Ocean Blvd; north lot with carports (and the job
  // site: crane path, office, cargo, crane pad, stage staging); pool at the south-west near the water;
  // south lot, then a two-storey neighbor; Mediterranean buildings across the road, then beach and ocean.
  const roadZ = 205, beachZ = roadZ + 150, oceanZ = beachZ + 70, shoreW = -160;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1600, beachZ - shoreW), M('grass', { color: 0xffffff, map: grassTex, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(0, -.1, (beachZ + shoreW) / 2); ground.receiveShadow = true; site.add(ground);
  const seawall = new THREE.Mesh(new THREE.BoxGeometry(1600, 3, 2.5), M('seawall', { color: 0xd8d3c6, roughness: .9 }));
  seawall.position.set(0, -.6, shoreW); site.add(seawall);
  const waterUni = { t: { value: 0 }, deep: { value: new THREE.Color(0x1f6f99) }, shallow: { value: new THREE.Color(0x3fa3c4) }, waves: { value: 1 } };
  const waterMat = new THREE.ShaderMaterial({
    uniforms: waterUni, fog: false,
    vertexShader: `uniform float t; uniform float waves; varying vec2 vp; varying float vh;
      void main(){ vec3 p = position; float h = waves * (sin(p.x*.05 + t*1.3)*.5 + sin(p.y*.08 - t*1.7)*.35 + sin((p.x+p.y)*.11 + t*2.1)*.2);
        p.z += h; vh = h; vp = p.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.0); }`,
    fragmentShader: `uniform vec3 deep; uniform vec3 shallow; uniform float t; varying vec2 vp; varying float vh;
      void main(){ float f = clamp(.5 + vh*.6, 0., 1.); vec3 c = mix(deep, shallow, f);
        float g = smoothstep(.55, 1., sin(vp.x*.3 + t*2.)*sin(vp.y*.27 - t*1.6)); c += g*.08; gl_FragColor = vec4(c, 1.); }`,
  });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(1600, 700, 120, 60), waterMat);
  ocean.rotation.x = -Math.PI / 2; ocean.position.set(0, -.9, oceanZ + 350); site.add(ocean);
  const lagoon = new THREE.Mesh(new THREE.PlaneGeometry(1600, 420, 60, 30), waterMat);
  lagoon.rotation.x = -Math.PI / 2; lagoon.position.set(0, -2.2, shoreW - 210); site.add(lagoon);
  // docks off the seawall
  const dockMat = M('dock', { color: 0xb89b74, roughness: .9 });
  [[-150, 50], [-60, 60], [150, 55], [240, 45]].forEach(([x, l]) => {
    const d = new THREE.Mesh(new THREE.BoxGeometry(6, .8, l), dockMat); d.position.set(x, .2, shoreW - l / 2); d.castShadow = true; site.add(d);
  });
  const surf = new THREE.Mesh(new THREE.PlaneGeometry(1600, 5), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .75 }));
  surf.rotation.x = -Math.PI / 2; surf.position.set(0, .05, oceanZ + 1); site.add(surf);
  const sandTex = canvasTex(128, 128, (g, w, h) => { g.fillStyle = '#e8d7b0'; g.fillRect(0, 0, w, h); for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${150 + Math.random() * 60},${130 + Math.random() * 50},90,.18)`; g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5); } });
  sandTex.repeat.set(40, 4);
  const beach = new THREE.Mesh(new THREE.PlaneGeometry(1600, oceanZ - beachZ + 20), M('sand', { color: 0xffffff, map: sandTex, roughness: 1 }));
  beach.rotation.x = -Math.PI / 2; beach.position.set(0, .02, (beachZ + oceanZ) / 2); beach.receiveShadow = true; site.add(beach);
  // S Ocean Blvd: two lanes, dashed center, sidewalks both sides
  const road = new THREE.Mesh(new THREE.PlaneGeometry(1600, 30), M('road', { color: 0x5d5d5b, roughness: .95 }));
  road.rotation.x = -Math.PI / 2; road.position.set(0, .05, roadZ); road.receiveShadow = true; site.add(road);
  [-19, 19].forEach(o => { const w = new THREE.Mesh(new THREE.PlaneGeometry(1600, 6), M('walk', { color: 0xd6d2c8, roughness: .9 })); w.rotation.x = -Math.PI / 2; w.position.set(0, .07, roadZ + o); site.add(w); });
  const dash = new THREE.InstancedMesh(new THREE.PlaneGeometry(10, .6), new THREE.MeshBasicMaterial({ color: 0xf2d24a }), 80);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v3 = new THREE.Vector3(), s3 = new THREE.Vector3(1, 1, 1);
  q.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  for (let i = 0; i < 80; i++) { m4.compose(v3.set(-790 + i * 20, .09, roadZ), q, s3); dash.setMatrixAt(i, m4); }
  site.add(dash);
  const pave = M('lot', { color: 0x6f6e6a, roughness: .95 });
  const flat = (w, d, x, z, mat, y = .04) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat); m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); m.receiveShadow = true; site.add(m); return m; };
  // front entry: circle drive with a fountain, porte-cochere at the door
  const ring = new THREE.Mesh(new THREE.RingGeometry(16, 30, 40), M('drive', { color: 0xc9c2b4, roughness: .9 }));
  ring.rotation.x = -Math.PI / 2; ring.position.set(0, .05, 160); ring.receiveShadow = true; site.add(ring);
  flat(20, 26, -26, 182, M('drive', {})); flat(20, 26, 26, 182, M('drive', {}));
  const island = new THREE.Mesh(new THREE.CircleGeometry(16, 32), M('bed', { color: 0x4f7d3f, roughness: 1 })); island.rotation.x = -Math.PI / 2; island.position.set(0, .06, 160); site.add(island);
  const basin = new THREE.Mesh(new THREE.CylinderGeometry(6, 6.5, 1.6, 24), M('stone', { color: 0xe6e0d2, roughness: .8 })); basin.position.set(0, .8, 160); site.add(basin);
  const fWater = new THREE.Mesh(new THREE.CylinderGeometry(5.4, 5.4, .2, 24), new THREE.MeshStandardMaterial({ color: 0x5fb6d9, roughness: .1, emissive: 0x0b4a63, emissiveIntensity: .3 })); fWater.position.set(0, 1.55, 160); site.add(fWater);
  const tier = new THREE.Mesh(new THREE.CylinderGeometry(1.4, .6, 4, 12), M('stone', {})); tier.position.set(0, 3, 160); site.add(tier);
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(34, 1.4, 26), M('stucco2', { color: 0xf7f7f3, roughness: .9 })); canopy.position.set(0, 13, 134); canopy.castShadow = true; site.add(canopy);
  [[-15, 145], [15, 145]].forEach(([x, z]) => { const c = new THREE.Mesh(new THREE.BoxGeometry(2, 12.5, 2), M('stucco2', {})); c.position.set(x, 6.2, z); c.castShadow = true; site.add(c); });
  // north lot with two carport rows; south lot along the property line
  const carCols = [0xf4f4f4, 0x1d2430, 0x9a9fa6, 0x8b1c1c, 0x2d4f7c, 0xe8e2d0];
  flat(150, 300, 165, 30, pave); flat(70, 260, -160, 20, pave);
  const carportMat = M('carport', { color: 0xf3f2ee, roughness: .8 });
  [[150, -10], [205, -10]].forEach(([x, z]) => {
    const r = new THREE.Mesh(new THREE.BoxGeometry(24, 1.2, 220), carportMat); r.position.set(x, 9.5, z); r.castShadow = r.receiveShadow = true; site.add(r);
    for (let k = -5; k <= 5; k++) { const pst = new THREE.Mesh(new THREE.BoxGeometry(.8, 9, .8), carportMat); pst.position.set(x, 4.5, z + k * 21); site.add(pst); }
  });
  const carSpots = [];
  for (let k = 0; k < 12; k++) carSpots.push([150, -110 + k * 18, 0], [205, -110 + k * 18, 0]);
  for (let k = 0; k < 10; k++) carSpots.push([-170, -90 + k * 20, 0]);
  for (let k = 0; k < 6; k++) carSpots.push([178, 115 + (k % 3) * 14, Math.PI / 2 * (k < 3 ? 1 : 1)]);
  const cars = new THREE.InstancedMesh(new THREE.BoxGeometry(6.4, 4.6, 15), M('car', { color: 0xffffff, roughness: .35, metalness: .4 }), carSpots.length);
  carSpots.forEach(([x, z, r], i) => { m4.compose(v3.set(x, 2.3, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r, 0)), s3); cars.setMatrixAt(i, m4); cars.setColorAt(i, new THREE.Color(carCols[(i * 5) % carCols.length])); });
  cars.castShadow = true; site.add(cars);
  // job site layout in the north lot, along the building (from the parking lot plan)
  const job = new THREE.Group(); site.add(job);
  const zoneMat = c => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: .45, depthWrite: false });
  const zone = (w, d, x, z, c) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), zoneMat(c)); m.rotation.x = -Math.PI / 2; m.position.set(x, .2, z); job.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, d)), new THREE.LineBasicMaterial({ color: c })); e.rotation.x = -Math.PI / 2; e.position.set(x, .25, z); job.add(e); };
  zone(14, 40, 108, 165, 0xe24b4a); // crane path, blocked off
  const office = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 32), M('office', { color: 0xe9eef3, roughness: .7 })); office.position.set(108, 5, 128); office.castShadow = true; job.add(office);
  zone(13, 34, 108, 128, 0x378add);
  const cargo = new THREE.Mesh(new THREE.BoxGeometry(8, 8.5, 40), M('cargo', { color: 0x2f5d8a, roughness: .6, metalness: .3 })); cargo.position.set(108, 4.25, 88); cargo.castShadow = true; job.add(cargo);
  zone(14, 44, 108, 88, 0xf2d24a);
  zone(16, 50, 100, 20, 0xe24b4a); // crane set-up
  zone(16, 70, 96, -50, 0xf29a1f); // swing stage drop-off, rigging staging
  [['Crane path', 108, 188], ['Office', 108, 128], ['Cargo', 108, 88], ['Crane pad', 100, 20], ['Stage staging', 96, -50]].forEach(([t, x, z]) => {
    const sp = textSprite(t, 'rgba(20,19,18,.8)', '#fff', 0, 4.5); sp.position.set(x, 16, z); job.add(sp);
  });
  // pool deck by the water, south of the long wing; pool house on its building side
  const px = -82, pz = -112, hx = -82, hz = -72;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(46, .4, 66), M('deck', { color: 0xeeebe3, roughness: .9 }));
  deck.position.set(px, .2, pz); deck.receiveShadow = true; site.add(deck);
  const poolMat = new THREE.MeshStandardMaterial({ color: 0x4fc3e8, roughness: .1, metalness: .1, emissive: 0x0b4a63, emissiveIntensity: .35 });
  const pool = new THREE.Mesh(new THREE.BoxGeometry(16, .5, 34), poolMat); pool.position.set(px + 4, .35, pz - 4); site.add(pool);
  const coping = new THREE.Mesh(new THREE.BoxGeometry(18.4, .5, 36.4), M('coping', { color: 0xfbfaf6, roughness: .7 })); coping.position.set(px + 4, .3, pz - 4); coping.receiveShadow = true; site.add(coping);
  const lounge = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, .9, 6.5), M('lounge', { color: 0xffffff, roughness: .6 }), 10);
  for (let i = 0; i < 10; i++) { m4.compose(v3.set(px + (i < 5 ? -12 : 20), .85, pz - 22 + (i % 5) * 9), new THREE.Quaternion(), s3); lounge.setMatrixAt(i, m4); }
  lounge.castShadow = true; site.add(lounge);
  const umb = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(.15, .15, 8), M('pole', { color: 0xdddddd }));
    const top = new THREE.Mesh(new THREE.ConeGeometry(4.5, 2, 8), M('umb', { color: 0x1d2c52, roughness: .85 })); // navy, as on site
    pole.position.set(px - 14, 4, pz - 18 + i * 14); top.position.set(pole.position.x, 8.4, pole.position.z);
    const table = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, .2, 16), M('lounge', { color: 0xffffff, roughness: .6 })); table.position.set(pole.position.x, 2.6, pole.position.z);
    top.castShadow = table.castShadow = true; umb.add(pole, top, table);
  }
  site.add(umb);
  const ph = new THREE.Mesh(new THREE.BoxGeometry(24, 9, 16), M('stucco2', { color: 0xf7f7f3, roughness: .9 }));
  ph.position.set(hx, 4.5, hz); ph.castShadow = ph.receiveShadow = true; site.add(ph);
  // its hipped roof and the louvered doors that face the pool
  const phRoof = new THREE.Mesh(new THREE.ConeGeometry(1, 4.6, 4), M('phroof', { color: 0xb5b1a8, roughness: .8 }));
  phRoof.rotation.y = Math.PI / 4; phRoof.scale.set(27.5 / Math.SQRT2, 1, 19.5 / Math.SQRT2); phRoof.position.set(hx, 11.3, hz); phRoof.castShadow = true;
  const phWrap = new THREE.Group(); phWrap.add(phRoof); site.add(phWrap);
  const louverTex = canvasTex(64, 128, (g, w, h) => { g.fillStyle = '#f4f2ec'; g.fillRect(0, 0, w, h); g.fillStyle = '#c9c6bd'; for (let y = 8; y < h - 6; y += 6) g.fillRect(6, y, w - 12, 2); g.strokeStyle = '#d8d5cc'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, w - 3, h - 3); });
  [-7, 0, 7].forEach(dx => { const d = new THREE.Mesh(new THREE.BoxGeometry(3.4, 7.4, .2), new THREE.MeshStandardMaterial({ map: louverTex, roughness: .8 })); d.position.set(hx + dx, 3.9, hz - 8.05); site.add(d); });
  // neighbors: two-storey to the south, condos up and down the road, Mediterranean red tile across it
  const nbTex = canvasTex(64, 128, (g, w, h) => { g.fillStyle = '#f2f0ea'; g.fillRect(0, 0, w, h); g.fillStyle = '#5e7487'; for (let y = 6; y < h; y += 16) for (let x = 4; x < w; x += 12) g.fillRect(x, y, 7, 8); });
  [[-235, 10, 70, 24, 200, 0xeeebe4], [330, -40, 90, 60, 150, 0xf2f0ea], [-420, 0, 110, 55, 160, 0xefece5], [560, 20, 100, 70, 130, 0xe9e6de]].forEach(([x, z, w, h, d, c]) => {
    const t = nbTex.clone(); t.needsUpdate = true; t.repeat.set(w / 12, h / 12);
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: c, map: t, roughness: .9 }));
    b.position.set(x, h / 2, z); b.castShadow = b.receiveShadow = true; site.add(b);
  });
  const tileRoof = M('tile', { color: 0xb5643c, roughness: .8 });
  [[60, 270, 120, 26, 60], [-120, 265, 90, 20, 50], [260, 280, 80, 70, 60]].forEach(([x, z, w, h, d], i) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M('stucco3', { color: 0xf3eee2, roughness: .9 })); b.position.set(x, h / 2, z); b.castShadow = true; site.add(b);
    if (i < 2) { const r = new THREE.Mesh(new THREE.CylinderGeometry(0, 1, 1, 4, 1), tileRoof); r.scale.set(w * .72, 9, d * .72); r.rotation.y = Math.PI / 4; r.position.set(x, h + 4.5, z); r.castShadow = true; site.add(r); }
  });
  // palms: leaning trunks, a crown of fronds
  const palmSpots = [];
  for (let i = -9; i <= 9; i++) if (Math.abs(i * 42 + 8) > 45) palmSpots.push([i * 42 + 8, roadZ - 26]);
  for (let i = -5; i <= 5; i++) palmSpots.push([i * 70 + 20, beachZ - 8]);
  [[-14, 150], [14, 150], [-10, 172], [10, 172], [px - 22, pz - 30], [px + 22, pz - 30], [px - 22, pz + 28], [hx + 16, hz + 10]].forEach(p => palmSpots.push(p));
  for (let i = 0; i < 9; i++) palmSpots.push([-140 + i * 34, shoreW + 10]);
  for (let i = 0; i < 6; i++) palmSpots.push([128, -120 + i * 40]);
  const trunkGeo = new THREE.CylinderGeometry(.55, .9, 1, 6); trunkGeo.translate(0, .5, 0);
  const trunks = new THREE.InstancedMesh(trunkGeo, M('trunk', { color: 0x8a7458, roughness: 1 }), palmSpots.length);
  const frondGeo = new THREE.ConeGeometry(1.4, 11, 4, 1); frondGeo.translate(0, 5.5, 0); frondGeo.scale(1, 1, .22);
  const fronds = new THREE.InstancedMesh(frondGeo, M('frond', { color: 0x3f7a35, roughness: .8, side: THREE.DoubleSide }), palmSpots.length * 8);
  palmSpots.forEach(([x, z], i) => {
    const hgt = 26 + (i * 7 % 12), lean = ((i * 13) % 10 - 5) * .012;
    m4.compose(v3.set(x, 0, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(lean, 0, lean * .6)), new THREE.Vector3(1, hgt, 1));
    trunks.setMatrixAt(i, m4);
    for (let k = 0; k < 8; k++) {
      const yaw = k / 8 * Math.PI * 2 + i, droop = 1.05 + (k % 3) * .18;
      m4.compose(v3.set(x + lean * hgt, hgt, z + lean * .6 * hgt), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, droop, 'YXZ')), s3);
      fronds.setMatrixAt(i * 8 + k, m4);
    }
  });
  trunks.castShadow = fronds.castShadow = true;
  site.add(trunks, fronds);
  // showcase palms: feathered fronds that arch and droop, two rings per crown
  const leafTex = canvasTex(64, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 46; i++) {
      const t = i / 46, y = h - 8 - t * (h - 16), len = (w / 2 - 2) * Math.sin(Math.PI * Math.min(1, t * 1.15 + .12)) * (1 - t * .35);
      g.strokeStyle = `hsl(${104 + (i % 5) * 4},${46 + (i % 3) * 6}%,${24 + (i % 4) * 4}%)`; g.lineWidth = 3.4;
      [-1, 1].forEach(sd => { g.beginPath(); g.moveTo(w / 2, y); g.lineTo(w / 2 + sd * len, y - 13); g.stroke(); });
    }
    g.strokeStyle = '#5d7a35'; g.lineWidth = 3; g.beginPath(); g.moveTo(w / 2, h); g.lineTo(w / 2, 6); g.stroke();
  });
  leafTex.wrapS = leafTex.wrapT = THREE.ClampToEdgeWrapping;
  const leafGeo = new THREE.PlaneGeometry(4.6, 15, 1, 7); leafGeo.translate(0, 7.5, 0); leafGeo.rotateY(Math.PI / 2);
  { const pos = leafGeo.attributes.position; for (let i = 0; i < pos.count; i++) { const t = pos.getY(i) / 15; pos.setX(i, pos.getX(i) - t * t * 5.2); pos.setY(i, pos.getY(i) * (1 - .22 * t * t)); } leafGeo.computeVertexNormals(); }
  const leafMat = new THREE.MeshStandardMaterial({ map: leafTex, alphaTest: .4, side: THREE.DoubleSide, roughness: .7 });
  const FR = 15;
  const fronds2 = new THREE.InstancedMesh(leafGeo, leafMat, palmSpots.length * FR);
  fronds2.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafTex, alphaTest: .4 });
  palmSpots.forEach(([x, z], i) => {
    const hgt = 26 + (i * 7 % 12), lean = ((i * 13) % 10 - 5) * .012;
    for (let k = 0; k < FR; k++) {
      const ring = k % 3, yaw = k / FR * Math.PI * 2 + i * 1.7 + ring * .4, tilt = [.38, .82, 1.28][ring] + ((k * 7 + i) % 5) * .05;
      const sc = [.82, 1, 1.08][ring] * (1 + ((i + k) % 4) * .05);
      m4.compose(v3.set(x + lean * hgt, hgt - .6, z + lean * .6 * hgt), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, tilt, 'YXZ')), new THREE.Vector3(sc, sc, sc));
      fronds2.setMatrixAt(i * FR + k, m4);
    }
  });
  fronds2.castShadow = true; fronds2.visible = false;
  site.add(fronds2);
  // shrubs along the foundation
  const shrubPts = [];
  OUTLINE.forEach((p0, i) => {
    const p1 = OUTLINE[(i + 1) % OUTLINE.length]; const [ax, az] = P(...p0), [bx, bz] = P(...p1);
    const len = Math.hypot(bx - ax, bz - az); let nx = -(bz - az) / len, nz = (bx - ax) / len;
    const mid = [(p0[0] + p1[0]) / 2 + nx * 6, (p0[1] + p1[1]) / 2 + nz * 6]; if (inside(mid, OUTLINE)) { nx = -nx; nz = -nz; }
    for (let t = 4; t < len - 2; t += 9) shrubPts.push([ax + (bx - ax) * t / len + nx * 4, az + (bz - az) * t / len + nz * 4]);
  });
  const shrubs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(2.4, 0), M('shrub', { color: 0x4d7a3c, roughness: 1, flatShading: true }), shrubPts.length);
  shrubPts.forEach(([x, z], i) => { m4.compose(v3.set(x, 1.6, z), new THREE.Quaternion(), new THREE.Vector3(1, .8 + (i % 3) * .15, 1)); shrubs.setMatrixAt(i, m4); });
  shrubs.castShadow = true; site.add(shrubs);
  // showcase: clipped hedges along the foundation, as on site
  const hedgeSegs = [];
  OUTLINE.forEach((p0, i) => {
    const p1 = OUTLINE[(i + 1) % OUTLINE.length]; const [ax, az] = P(...p0), [bx, bz] = P(...p1);
    const len = Math.hypot(bx - ax, bz - az); if (len < 12) return;
    let nx = -(bz - az) / len, nz = (bx - ax) / len;
    const mid = [(p0[0] + p1[0]) / 2 + nx * 6, (p0[1] + p1[1]) / 2 + nz * 6]; if (inside(mid, OUTLINE)) { nx = -nx; nz = -nz; }
    hedgeSegs.push([(ax + bx) / 2 + nx * 7.5, (az + bz) / 2 + nz * 7.5, len - 9, -Math.atan2(bz - az, bx - ax)]);
  });
  const hedges = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x2f5327, roughness: 1 }), hedgeSegs.length);
  hedgeSegs.forEach(([x, z, len, yaw], i) => { m4.compose(v3.set(x, 1.6, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)), new THREE.Vector3(len, 3.2, 3.4)); hedges.setMatrixAt(i, m4); });
  hedges.castShadow = hedges.receiveShadow = true; hedges.visible = false; site.add(hedges);
  // compass marks
  function textSprite(text, bg, fg, w = 12, h = 6) {
    const c = document.createElement('canvas'), g0 = c.getContext('2d');
    g0.font = '700 30px sans-serif';
    const cw = Math.max(128, Math.ceil(g0.measureText(text).width + 28));
    c.width = cw; c.height = 64;
    const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, cw, 64);
    g.fillStyle = fg; g.font = '700 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, cw / 2, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, fog: false }));
    sp.scale.set(h * cw / 64, h, 1); return sp;
  }
  const marks = new THREE.Group(); site.add(marks);
  [['N', 300, 0], ['S', -300, 0], ['Ocean', 0, oceanZ + 60], ['Intracoastal', 0, shoreW - 120], ['S Ocean Blvd', 140, roadZ]].forEach(([t, x, z]) => {
    const sp = textSprite(t, 'rgba(20,19,18,.75)', '#fff', t.length > 2 ? 26 : 9, t.length > 2 ? 7 : 6); sp.position.set(x, 12, z); marks.add(sp);
  });

  // ---------- building ----------
  const shape = new THREE.Shape(OUTLINE.map(([x, y]) => { const [a, b] = P(x, y); return new THREE.Vector2(a, -b); }));
  const bodyH = FLOORS * FLOOR_H;
  const stuccoTex = canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#f7f7f4'; g.fillRect(0, 0, w, h); for (let i = 0; i < 4000; i++) { const v = 232 + Math.random() * 22; g.fillStyle = `rgba(${v},${v},${v - 4},.5)`; g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5); } });
  stuccoTex.repeat.set(.06, .06);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xf8f8f5, map: stuccoTex, roughness: .92, clippingPlanes: [clip] });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xf1f0ec, roughness: .9, clippingPlanes: [clip] });
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: bodyH, bevelEnabled: false }), [roofMat, wallMat]);
  body.rotation.x = -Math.PI / 2; body.castShadow = body.receiveShadow = true;
  scene.add(body);
  // a soft dark edge on the ground where the building meets it
  const footTex = canvasTex(512, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const pts = OUTLINE.map(([x, y]) => P(x, y)), k = w / 520; // 520 ft square around the middle of the site
    g.save(); g.translate(w / 2, h / 2); g.shadowColor = 'rgba(0,0,0,.85)'; g.shadowBlur = 22; g.fillStyle = 'rgba(0,0,0,.55)';
    g.beginPath(); pts.forEach(([a, b], i) => i ? g.lineTo(a * k, b * k) : g.moveTo(a * k, b * k)); g.closePath(); g.fill(); g.restore();
  });
  footTex.wrapS = footTex.wrapT = THREE.ClampToEdgeWrapping;
  const foot = new THREE.Mesh(new THREE.PlaneGeometry(520, 520), new THREE.MeshBasicMaterial({ map: footTex, transparent: true, depthWrite: false }));
  foot.rotation.x = -Math.PI / 2; foot.position.y = .12; foot.visible = false; foot.renderOrder = 1;
  scene.add(foot);
  const lineMat = new THREE.LineBasicMaterial({ color: 0xbdb7aa, clippingPlanes: [clip] });
  for (let f = 1; f < FLOORS; f++) {
    const pts = OUTLINE.concat([OUTLINE[0]]).map(([x, y]) => { const [a, b] = P(x, y); return new THREE.Vector3(a, f * FLOOR_H, b); });
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat));
  }
  const ledgeMat = new THREE.MeshStandardMaterial({ color: 0xfbfaf6, roughness: .8, clippingPlanes: [clip] });
  OUTLINE.forEach((p0, i) => {
    const p1 = OUTLINE[(i + 1) % OUTLINE.length];
    const [ax, az] = P(...p0), [bx, bz] = P(...p1);
    const len = Math.hypot(bx - ax, bz - az); if (len < 2) return;
    let nx = -(bz - az) / len, nz = (bx - ax) / len;
    const mid = [(p0[0] + p1[0]) / 2 + nx * 6, (p0[1] + p1[1]) / 2 + nz * 6];
    if (inside(mid, OUTLINE)) { nx = -nx; nz = -nz; }
    const m = new THREE.Mesh(new THREE.BoxGeometry(len + 2.4, 1.4, 2.4), ledgeMat);
    m.position.set((ax + bx) / 2 + nx * 1.2, (FLOORS - 1) * FLOOR_H - .3, (az + bz) / 2 + nz * 1.2);
    m.rotation.y = -Math.atan2(bz - az, bx - ax); m.castShadow = true;
    scene.add(m);
  });
  // parapet around the roof (about 3.5 ft, cream on the inside like the photos)
  const parMat = new THREE.MeshStandardMaterial({ color: 0xf2ede0, roughness: .9, clippingPlanes: [clip] });
  OUTLINE.forEach((p0, i) => {
    const p1 = OUTLINE[(i + 1) % OUTLINE.length];
    const [ax, az] = P(...p0), [bx, bz] = P(...p1);
    const len = Math.hypot(bx - ax, bz - az); if (len < .5) return;
    const m = new THREE.Mesh(new THREE.BoxGeometry(len + .8, 3.5, .8), parMat);
    m.position.set((ax + bx) / 2, bodyH + 1.75, (az + bz) / 2); m.rotation.y = -Math.atan2(bz - az, bx - ax); m.castShadow = true;
    scene.add(m);
  });
  const roofY = bodyH + .05;
  const roofStuff = new THREE.Group(); roofStuff.name = 'roofStuff'; scene.add(roofStuff);
  const boxMat = new THREE.MeshStandardMaterial({ color: 0xe3e0d8, roughness: .9 });
  [[470, 300, 40, 26], [480, 960, 46, 30], [300, 1000, 24, 18]].forEach(([x, y, w, d]) => {
    const [a, b] = P(x, y);
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 7, d), boxMat);
    m.position.set(a, roofY + 3.5, b); m.castShadow = true; roofStuff.add(m);
  });
  const courtMat = new THREE.MeshStandardMaterial({ color: 0x56605a, roughness: 1 });
  [[380, 905], [575, 905]].forEach(([x, y]) => {
    const [a, b] = P(x, y);
    const m = new THREE.Mesh(new THREE.CircleGeometry(10, 8), courtMat);
    m.rotation.x = -Math.PI / 2; m.position.set(a, roofY + .02, b); roofStuff.add(m);
  });

  // ---------- units, stages, labels ----------
  const tiles = new THREE.Group(); tiles.name = 'tiles'; scene.add(tiles);
  const labels = new THREE.Group(); labels.name = 'labels'; scene.add(labels);
  const rigs = new THREE.Group(); rigs.name = 'rigs'; scene.add(rigs);
  const pins = new THREE.Group(); pins.name = 'pins'; scene.add(pins);
  // a weather wall: sheathing that fills an opening while its door or window is out
  const plyMat = new THREE.MeshStandardMaterial({ roughness: .85, map: canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#c9a36a'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(${90 + i % 60},${60 + i % 40},20,.10)`; g.fillRect((i * 37) % w, (i * 53) % h, 18 + i % 30, 1.5); }
    g.strokeStyle = 'rgba(70,45,15,.55)'; g.lineWidth = 2; g.strokeRect(1, 1, w - 2, h - 2); g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke();
  }) });
  plyMat.userData.keepEnv = true;
  // ---------- repairs on the facade: each one where it is, at its size, in its stage colour ----------
  const repMarks = new THREE.Group(); repMarks.name = 'repMarks'; scene.add(repMarks);
  const repMats = {}, repTex = {}, repSp = {}, edgeGeo = {};
  let repBadges = [];
  // the numbers stay readable from across the site: they grow with distance, up to a point
  function sizeBadges() {
    for (const sp of repBadges) { const k = Math.max(1.7, Math.min(6.5, camera.position.distanceTo(sp.position) * .018)); sp.scale.set(k, k, 1); }
  }
  const repMat = (hex, exact) => repMats[hex + exact] = repMats[hex + exact] || new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: exact ? .86 : .5, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const lineSolid = new THREE.LineBasicMaterial({ color: 0x141312, toneMapped: false }), lineDash = new THREE.LineDashedMaterial({ color: 0x141312, dashSize: .28, gapSize: .2, toneMapped: false });
  function badgeTex(text, hex, exact) {
    const k = text + hex + exact; if (repTex[k]) return repTex[k];
    const t = canvasTex(96, 96, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      g.fillStyle = hex; g.beginPath(); g.arc(48, 48, 40, 0, 7); g.fill();
      g.lineWidth = 7; g.strokeStyle = '#fff'; if (!exact) g.setLineDash([11, 9]); g.beginPath(); g.arc(48, 48, 40, 0, 7); g.stroke();
      g.fillStyle = '#fff'; g.font = `700 ${text.length > 3 ? 30 : text.length > 2 ? 36 : 46}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 48, 51);
    });
    return repTex[k] = t;
  }
  // which surface a repair with no pin most likely sits on, from what was typed about it
  function guessSurface(r, balcony) {
    const c = codeOf(r.item), t = [r.where, r.type, r.notes, c && c.name].filter(Boolean).join(' ').toLowerCase();
    if (/soffit|ceiling|overhead|underside/.test(t)) return 'soffit';
    if (/edge|fascia|drip/.test(t)) return 'edge';
    if (/rail|picket|post/.test(t)) return 'railing';
    if (/floor|deck|tile|topping|membrane/.test(t)) return 'floor';
    if (/knee|side wall|sidewall|fin\b/.test(t)) return 'sideL';
    if (/window|sill/.test(t)) return 'window';
    if (/slider|door|track/.test(t)) return 'slider';
    return balcony ? 'edge' : 'wall';
  }
  /** One repair on its unit's piece of the facade. g: the tile's place and size; i of n spreads the ones with no pin. */
  function repairMark(r, i, n, g) {
    const exact = !!(r.pos && r.pos.p);
    let s = exact ? r.pos.s : guessSurface(r, g.balcony);
    if (!g.balcony && s !== 'edge' && s !== 'window') s = 'wall';
    const p = exact ? r.pos.p : [g.Wsrc * (i + 1) / (n + 1), s === 'soffit' ? 9 : 4.6, g.Dsrc / 2];
    const fx = Math.max(.05, Math.min(.95, (+p[0] || 0) / g.Wsrc)), fz = g.Dsrc ? Math.max(0, Math.min(1, (+p[2] || 0) / g.Dsrc)) : 0;
    const yy = Math.max(.4, Math.min(FLOOR_H - .5, (g.balcony ? .7 : 0) + (+p[1] || 0)));
    let along = g.sgn * (fx - .5) * g.w, out = fz * 5.5, y = yy, rx = 0, yaw = 0, bx = 0, by = 0, bo = .9; // b*: where its number floats, off the surface
    if (g.balcony) {
      if (s === 'floor') { y = .78; rx = -Math.PI / 2; by = .9; bo = 0; }
      else if (s === 'soffit') { y = FLOOR_H - .07; rx = Math.PI / 2; by = -.9; bo = 0; }
      else if (s === 'edge') { out = 5.58; y = .35; }
      else if (s === 'railing') { out = 5.7; y = Math.min(yy, 4); }
      else if (s === 'sideL' || s === 'sideR') { const side = s === 'sideL' ? -1 : 1; along = g.sgn * side * (g.w / 2 - .68); yaw = Math.PI / 2; y = Math.min(yy, 3.9); bx = -g.sgn * side * .9; bo = 0; }
      else out = .5;
    } else { out = s === 'edge' ? .14 : .7; if (s === 'edge') y = .25; }
    const L = +((r.dims || {}).L) || 0, Wd = +((r.dims || {}).W) || 0, line = (r.shape && r.shape.kind || (L && !Wd ? 'line' : 'area')) === 'line';
    let pw = Math.max(.7, Math.min(g.w - .6, r.shape && r.shape.w ? +r.shape.w : L || 1.3)), ph = line ? .32 : Math.max(.7, Math.min(FLOOR_H - 1.5, r.shape && r.shape.h ? +r.shape.h : Wd || 1.3));
    if (s === 'edge') ph = Math.min(ph, .62);
    if (yaw || rx) pw = Math.min(pw, 5), ph = Math.min(ph, yaw ? 3.4 : 5);
    const hex = stageColor(stageAt(r), stagesList().length), geo = plane(pw, ph), ud = { ...g.ud, repair: r.id };
    const place = (o, a, ot, yv) => { o.position.set(g.cx + g.ux * a + g.nx * ot, g.base + yv, g.cz + g.uz * a + g.nz * ot); return o; };
    const m = place(new THREE.Mesh(geo, repMat(hex, exact)), along, out, y);
    m.rotation.order = 'YXZ'; m.rotation.y = g.rot + yaw; m.rotation.x = rx; m.userData = ud; m.renderOrder = 3; repMarks.add(m);
    const ek = pw.toFixed(2) + 'x' + ph.toFixed(2), eg = edgeGeo[ek] = edgeGeo[ek] || new THREE.EdgesGeometry(geo);
    const ln = new THREE.LineSegments(eg, exact ? lineSolid : lineDash); if (!exact) ln.computeLineDistances();
    ln.position.copy(m.position); ln.rotation.copy(m.rotation); ln.renderOrder = 4; ln.userData = ud; repMarks.add(ln);
    const bk = String(r.num || '?') + (r.sub || '') + hex + exact;
    const bm = repSp[bk] = repSp[bk] || new THREE.SpriteMaterial({ map: badgeTex(String(r.num || '?') + (r.sub || ''), hex, exact), toneMapped: false, depthWrite: false });
    const sp = place(new THREE.Sprite(bm), along + bx, out + bo, y + by);
    sp.scale.set(1.7, 1.7, 1); sp.userData = ud; sp.renderOrder = 5; repMarks.add(sp); repBadges.push(sp);
  }
  const windGroup = new THREE.Group(); windGroup.name = 'windGroup'; scene.add(windGroup);
  const tileMats = {};
  let style = 'realistic', viewMode = 'status', selected = null, setupMode = false, stageMode = false, cutFloor = FLOORS, replayAt = null, repStage = null;
  // the stage a repair had reached on the replay date (today when not replaying); -2 = it didn't exist yet
  const stageAt = r => {
    if (replayAt == null) return stageIdx(r);
    let n = -2;
    stagesList().forEach(([k], i) => { const e = r.st && r.st[k]; if (e && (!e.date || Date.parse(e.date) <= replayAt)) n = i; });
    return n === -2 && (r.created || 0) <= replayAt && stageIdx(r) < 0 ? -1 : n;
  };
  const tmat = (hex, glow) => {
    const k = hex + (glow ? 'g' : '') + style;
    if (!tileMats[k]) { tileMats[k] = new THREE.MeshStandardMaterial({ color: hex, roughness: .6, emissive: glow || style === 'night' ? hex : 0x000000, emissiveIntensity: style === 'night' ? .55 : glow ? .35 : 0 }); envDim(tileMats[k]); }
    return tileMats[k];
  };
  const slabMat = new THREE.MeshStandardMaterial({ color: 0xf6f4ef, roughness: .85 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x2b3a46, roughness: .12, metalness: .55 }); // dark bronze frames, tinted glass
  const litMat = new THREE.MeshStandardMaterial({ color: 0xffd9a0, emissive: 0xffc070, emissiveIntensity: .9 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .4, metalness: .3 });

  function label(text, accent) {
    const sp = textSprite(text, accent ? 'rgba(255,90,31,.92)' : 'rgba(20,19,18,.85)', '#fff', accent ? 14 : 10, accent ? 7 : 5);
    return sp;
  }

  function statusAt(u) {
    if (replayAt == null) return unitStatus(u);
    const m = S.units[u];
    if (m && m.done && (!m.doneAt || m.doneAt <= replayAt)) return 'done';
    const any = Object.values(S.shots).some(s => s.unit === u && (s.takenAt || s.created) <= replayAt)
      || Object.values(S.videos).some(v => v.unit === u && v.start <= replayAt);
    return any ? 'progress' : 'none';
  }
  function unitColor(u) {
    if (!u) return STATUS.unknown;
    if (selected === u) return STATUS.sel;
    if (viewMode === 'repairs') {
      const rs = repairsFor(u); if (!rs.length) return 0xd8d5ce;
      const n = stagesList().length; const lo = Math.min(...rs.map(stageIdx));
      return new THREE.Color(stageColor(lo, n)).getHex();
    }
    if (viewMode === 'heat') {
      const n = calloutsFor(u).length + repairsFor(u).length;
      if (!n) return 0xd8d5ce;
      const t = Math.min(1, n / 8);
      return new THREE.Color().setHSL(.15 - .15 * t, .9, .55 - .12 * t).getHex();
    }
    return STATUS[statusAt(u)];
  }

  const geoCache = {};
  const box = (w, h, d) => { const k = w.toFixed(2) + 'x' + h + 'x' + d; return geoCache[k] = geoCache[k] || new THREE.BoxGeometry(w, h, d); };
  const pinGeo = new THREE.SphereGeometry(.9, 10, 8);
  const plane = (w, h) => { const k = 'p' + w.toFixed(2) + 'x' + h.toFixed(2); return geoCache[k] = geoCache[k] || new THREE.PlaneGeometry(w, h); };
  const unitSpots = {};
  /**
   * fg-40: the tablet test counted ~900 separate tile meshes (about 1,100 draw calls a frame; the chip's maker advises under 500), so the
   * tiles are merged into one mesh per material and shadow setting once rebuild() has placed them. Each merged mesh keeps, per triangle,
   * which unit it came from, so a tap still finds the unit.
   */
  const _v = new THREE.Vector3(), _nm = new THREE.Matrix3();
  function batchTiles() {
    const groups = new Map();
    tiles.children.slice().forEach(m => {
      if (!m.isMesh || !m.geometry || !m.geometry.index || !m.geometry.attributes.uv) return;
      const k = m.material.uuid + (m.castShadow ? '|s' : '|n');
      let g = groups.get(k);
      if (!g) groups.set(k, g = { mat: m.material, shadow: m.castShadow, list: [] });
      g.list.push(m);
    });
    groups.forEach(g => {
      if (g.list.length < 2) return;
      let nv = 0, ni = 0;
      g.list.forEach(m => { nv += m.geometry.attributes.position.count; ni += m.geometry.index.count; });
      const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
      const lit = style === 'showcase' && g.mat.isMeshStandardMaterial, fb = lit ? new Float32Array(nv * 4) : null, fbRec = lit ? new Array(nv) : null, fbIdx = lit ? new Int32Array(nv) : null;
      if (lit) facadeLit(g.mat);
      const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni), owners = new Uint16Array(ni / 3), uds = [];
      let vo = 0, io = 0;
      g.list.forEach((m, mi) => {
        m.updateMatrix();
        _nm.getNormalMatrix(m.matrix);
        const G = m.geometry, P = G.attributes.position, N = G.attributes.normal, U = G.attributes.uv, I = G.index;
        for (let i = 0; i < P.count; i++) {
          _v.fromBufferAttribute(P, i).applyMatrix4(m.matrix); pos.set([_v.x, _v.y, _v.z], (vo + i) * 3);
          _v.fromBufferAttribute(N, i).applyMatrix3(_nm).normalize(); nor.set([_v.x, _v.y, _v.z], (vo + i) * 3);
          uv[(vo + i) * 2] = U.getX(i); uv[(vo + i) * 2 + 1] = U.getY(i);
        }
        if (lit) facadeVerts(m, pos, nor, vo, P.count, fb, fbRec, fbIdx);
        for (let i = 0; i < I.count; i++) idx[io + i] = I.getX(i) + vo;
        owners.fill(mi, io / 3, (io + I.count) / 3);
        uds.push(m.userData);
        vo += P.count; io += I.count;
        tiles.remove(m);
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      if (lit) geo.setAttribute('fbake', new THREE.BufferAttribute(fb, 4));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeBoundingSphere(); geo.computeBoundingBox();
      const mm = new THREE.Mesh(geo, g.mat);
      mm.castShadow = g.shadow; mm.matrixAutoUpdate = false;
      mm.userData = { merged: true, owners, uds, fbRec, fbIdx };
      tiles.add(mm);
    });
    buildGlints();
    facadeAsk();
  }

  // ---------- fg-48: baked light on the facade tiles ----------
  // Each kind of tile (balcony or window, its width, which way it faces, top floor or not) has its light worked out once in the
  // bake workers from a little scene of slabs and knee walls, then every tile of that kind reuses it. Per corner: how much of the
  // open sky's light arrives (rgb, stored as 1 - ratio) and how much of the sun (a). A mesh without the attribute reads 0,0,0,1 =
  // unshaded, so nothing else that shares these materials changes. Costs one extra value per corner on the graphics chip.
  const facade = { recs: new Map(), sunKey: '', busy: false, ms: 0, gen: 0, on: false };
  // fg-49: the tablet test showed Showcase is held back by the work per pixel, not by triangles or shadows. In Showcase every
  // plain surface (stucco, slabs, rails, ground, roofs) now skips the costly parts of the standard shader: the sky's fill light
  // comes from six colours worked out once from the sky (`amb`, one per axis) instead of blurred-sky texture lookups per pixel, and
  // there is no mirror term. Glass, water and window frames (`reflective`) keep the full shader and their reflections.
  let cheapOn = true;
  const amb = { value: Array.from({ length: 6 }, () => new THREE.Color(.5, .55, .6)) };
  const reflective = m => (m.userData.keepEnv && m !== plyMat) || m === glassMat || m === litMat;
  function facadeLit(mat) {
    if (mat.userData.fb || !mat.isMeshStandardMaterial) return; mat.userData.fb = 1;
    mat.onBeforeCompile = sh => {
      if (style !== 'showcase') return;
      const cheap = cheapOn && !reflective(mat);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 fbake;\nvarying vec4 vFb;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFb = fbake;');
      const begin = THREE.ShaderChunk.lights_fragment_begin.replace('getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= vFb.a;') + '\nirradiance *= ( 1.0 - vFb.rgb );';
      const maps = cheap
        ? '\n{ vec3 wn = inverseTransformDirection( geometryNormal, viewMatrix ); vec3 n2 = wn * wn;\n irradiance += ( n2.x * ( wn.x > 0.0 ? fgAmb[ 0 ] : fgAmb[ 1 ] ) + n2.y * ( wn.y > 0.0 ? fgAmb[ 2 ] : fgAmb[ 3 ] ) + n2.z * ( wn.z > 0.0 ? fgAmb[ 4 ] : fgAmb[ 5 ] ) ) * ( 1.0 - vFb.rgb ); }\n'
        : THREE.ShaderChunk.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );', 'iblIrradiance += getIBLIrradiance( geometryNormal ) * ( 1.0 - vFb.rgb );');
      let fs = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vFb;' + (cheap ? '\nuniform vec3 fgAmb[ 6 ];' : '')).replace('#include <lights_fragment_begin>', begin).replace('#include <lights_fragment_maps>', maps);
      if (cheap) {
        sh.uniforms.fgAmb = amb;
        // sun and lamps: plain matte light, no highlight maths; and nothing mirrored from the sky
        fs = fs.replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
void RE_Direct_Matte( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	reflectedLight.directDiffuse += saturate( dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( material.diffuseColor );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Matte
#undef RE_IndirectSpecular
`);
      }
      sh.fragmentShader = fs;
    };
    mat.customProgramCacheKey = () => style !== 'showcase' ? '' : 'fb2' + (cheapOn && !reflective(mat) ? 'c' : 'f');
    mat.needsUpdate = true;
  }
  /** Every standard material in the scene gets the Showcase patch (it does nothing in the other looks). */
  const litAll = () => { if (style === 'showcase') scene.traverse(o => { if (o.material) [].concat(o.material).forEach(facadeLit); }); };
  /** The sky's fill light along the six axes, read once from the sky itself whenever the sun has moved. */
  const ambCam = new THREE.PerspectiveCamera(90, 1, 1, 3000); let ambRT = null;
  function setAmb() {
    const N = 32, px = new Float32Array(N * N * 4);
    try {
      ambRT = ambRT || new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType, depthBuffer: false });
      const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], E = axes.map(() => [0, 0, 0]);
      const fwd = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), w = new THREE.Vector3(), keep = renderer.getRenderTarget();
      axes.forEach(a => {
        ambCam.position.set(0, 0, 0); ambCam.up.set(0, Math.abs(a[1]) ? 0 : 1, Math.abs(a[1]) ? 1 : 0); ambCam.lookAt(a[0], a[1], a[2]); ambCam.updateMatrixWorld();
        renderer.setRenderTarget(ambRT); renderer.render(envScene, ambCam); renderer.readRenderTargetPixels(ambRT, 0, 0, N, N, px);
        ambCam.matrixWorld.extractBasis(right, up, fwd); fwd.negate();
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          const u = (x + .5) / N * 2 - 1, v = (y + .5) / N * 2 - 1, d = 4 / (N * N) / Math.pow(1 + u * u + v * v, 1.5), i = (y * N + x) * 4;
          w.copy(fwd).addScaledVector(right, u).addScaledVector(up, v).normalize();
          const r = Math.min(px[i], 60), g = Math.min(px[i + 1], 60), b = Math.min(px[i + 2], 60);
          if (!(r >= 0 && g >= 0 && b >= 0)) continue;
          axes.forEach((ax, k) => { const c = w.x * ax[0] + w.y * ax[1] + w.z * ax[2]; if (c > 0) { E[k][0] += r * c * d; E[k][1] += g * c * d; E[k][2] += b * c * d; } });
        }
      });
      renderer.setRenderTarget(keep);
      if (E[2][0] + E[2][1] + E[2][2] < .01) throw new Error('empty read-back');
      E.forEach((e, k) => amb.value[k].setRGB(e[0] * .8, e[1] * .8, e[2] * .8)); // .8 = what the full shader takes of the sky (envDim)
      amb.ok = true;
    } catch (e) {
      // the chip won't hand the picture back: fall back on a plain sky-above, ground-below fill
      renderer.setRenderTarget(null);
      const top = new THREE.Color(1.5, 1.75, 2.1), side = new THREE.Color(1.0, 1.1, 1.25), bot = new THREE.Color(.35, .38, .34);
      [side, side, top, bot, side, side].forEach((c, k) => amb.value[k].copy(c)); amb.ok = false;
    }
  }
  const _c = new THREE.Vector3();
  function facadeRec(t) {
    let r = facade.recs.get(t.key);
    if (!r) facade.recs.set(t.key, r = { t, samples: [], idx: new Map(), out: null, baked: 0 });
    return r;
  }
  function facadeSample(r, lx, ly, lz, nx, ny, nz) {
    const k = Math.round(lx * 10) + ',' + Math.round(ly * 10) + ',' + Math.round(lz * 10) + ',' + Math.round(nx * 2) + Math.round(ny * 2) + Math.round(nz * 2);
    let i = r.idx.get(k);
    if (i == null) { i = r.samples.length / 6; r.idx.set(k, i); r.samples.push(lx, ly, lz, nx, ny, nz); }
    return i;
  }
  /** The corners of one tile part, in the tile's own directions (x along the wall, y up, z out), each pulled a little toward its face's middle. */
  function facadeVerts(m, pos, nor, vo, count, fb, fbRec, fbIdx) {
    const t = m.tref;
    for (let i = 0; i < count; i++) { fb[(vo + i) * 4 + 3] = 1; fbIdx[vo + i] = -1; }
    if (!t) return;
    const r = facadeRec(t);
    for (let f0 = 0; f0 + 3 < count; f0 += 4) {
      _c.set(0, 0, 0); for (let i = 0; i < 4; i++) { _c.x += pos[(vo + f0 + i) * 3] / 4; _c.y += pos[(vo + f0 + i) * 3 + 1] / 4; _c.z += pos[(vo + f0 + i) * 3 + 2] / 4; }
      for (let i = 0; i < 4; i++) {
        const v = vo + f0 + i, x = pos[v * 3] + (_c.x - pos[v * 3]) * .3 - t.cx, y = pos[v * 3 + 1] + (_c.y - pos[v * 3 + 1]) * .3 - t.base, z = pos[v * 3 + 2] + (_c.z - pos[v * 3 + 2]) * .3 - t.cz;
        const nX = nor[v * 3], nY = nor[v * 3 + 1], nZ = nor[v * 3 + 2];
        const si = facadeSample(r, x * t.ux + z * t.uz, y, x * t.nx + z * t.nz, nX * t.ux + nZ * t.uz, nY, nX * t.nx + nZ * t.nz);
        fbRec[v] = r; fbIdx[v] = si;
        if (facade.on && r.out && si < r.baked) fb.set(r.out.subarray(si * 4, si * 4 + 4), v * 4);
      }
    }
  }
  /** The little scene that shades one kind of tile: the wall behind, and the slabs, knee walls and top rails of it and its neighbours. */
  function facadeScene(t) {
    const tr = [];
    const bx = (cx, cy, cz, sx, sy, sz) => {
      const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
      const q = (a, b, c, d) => tr.push(...a, ...b, ...c, ...a, ...c, ...d);
      q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); q([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
      q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]); q([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
      q([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]); q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    };
    bx(0, 5, -.5, 120, 90, 1); // the building behind
    if (t.balcony) for (let c = t.lone ? 0 : -1; c <= (t.lone ? 0 : 1); c++) for (let j = -1; j <= 1; j++) {
      const ox = c * (t.w + 1.2), oy = j * FLOOR_H;
      if (j === 1 && t.top) { bx(ox, oy + .35, 2.75, t.w, .7, 5.5); continue; } // the roof slab over the top floor
      bx(ox, oy + .35, 2.75, t.w, .7, 5.5); bx(ox - t.w / 2 + .3, oy + 2.45, 2.75, .6, 3.5, 5.5); bx(ox + t.w / 2 - .3, oy + 2.45, 2.75, .6, 3.5, 5.5); bx(ox, oy + 3.95, 5.35, t.w - 1.2, .4, .55);
    }
    const tris = new Float32Array(tr), cols = new Float32Array(tris.length).fill(.78);
    return { tris, cols };
  }
  let facadeTestSun = null; // the tablet test bakes for an afternoon sun whatever the hour
  const fSun = () => facadeTestSun || sunNowDir;
  const facadeSunKey = () => style === 'showcase' && fSun().y > .03 ? Math.round(fSun().alt * 60 / Math.PI) + '_' + Math.round(Math.atan2(fSun().x, fSun().z) * 60 / Math.PI) : '';
  /** Work out (or work out again) whatever isn't baked for this sun yet; fills the tiles in when it's done. */
  async function facadeAsk() {
    const key = facadeSunKey();
    if (key !== facade.sunKey) { facade.sunKey = key; facade.gen++; facade.recs.forEach(r => { r.out = null; r.baked = 0; }); facade.on = false; shadeMat.visible = sideShade.visible = true; }
    if (!key || facade.busy) return;
    const todo = [...facade.recs.values()].filter(r => r.samples.length / 6 > r.baked);
    if (!todo.length) return;
    facade.busy = true;
    const gen = facade.gen, t0 = performance.now(), d = fSun();
    try {
      const { bakeFacade } = await import('./rbaker.js');
      const jobs = todo.map(r => ({ ...facadeScene(r.t), samples: new Float32Array(r.samples), sun: sunAngles(d.x * r.t.ux + d.z * r.t.uz, d.y, d.x * r.t.nx + d.z * r.t.nz, 3) }));
      const outs = await bakeFacade(jobs);
      if (gen === facade.gen) {
        todo.forEach((r, i) => { r.out = outs[i]; r.baked = outs[i].length / 4; });
        facade.ms = Math.round(performance.now() - t0); facade.keys = facade.recs.size; facade.samples = todo.reduce((a, r) => a + r.baked, 0);
        facade.on = true; facadeFill();
      }
    } catch (e) {
      facade.busy = false;
      if (String(e.message) === 'stopped') return; // a close-up took the workers: asked again at the next rebuild
      import('./state.js').then(m => m.logEvent('model', 'facade light: ' + e.message)); facade.err = e.message;
    }
    facade.busy = false;
    if ([...facade.recs.values()].some(r => r.samples.length / 6 > r.baked) && !facade.err) facadeAsk();
  }
  function facadeFill() {
    tiles.children.forEach(m => {
      const u = m.userData; if (!u || !u.fbRec) return;
      const a = m.geometry.attributes.fbake; if (!a) return;
      for (let v = 0; v < a.count; v++) { const r = u.fbRec[v], si = u.fbIdx[v]; if (r && r.out && si >= 0 && si < r.baked) a.array.set(r.out.subarray(si * 4, si * 4 + 4), v * 4); }
      a.needsUpdate = true;
    });
    // the painted-in shading under the slabs stood in for this: put it away while the real thing is on
    shadeMat.visible = sideShade.visible = !facade.on;
    if (glints) { const a = glints.geometry.attributes.vis; glintRef.forEach(([r, si], i) => { a.array[i] = r.out && si < r.baked ? r.out[si * 4 + 3] : 1; }); a.needsUpdate = true; }
    poke(); // raster only: the tracer works its own light out, so a traced picture in progress is left alone
  }
  function facadeSun() { if (facadeSunKey() !== facade.sunKey) facadeAsk(); }

  // ---------- fg-48: sun glints on the glass, as small sprites (one draw call) instead of a full-screen bloom ----------
  const glintAt = [], glintRef = [];
  let glints = null;
  const glintMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
    uniforms: { sunDir: { value: new THREE.Vector3(0, 1, 0) }, tint: { value: new THREE.Color(1, .93, .8) }, scale: { value: 1 } },
    vertexShader: `attribute vec3 nrm; attribute float vis; uniform vec3 sunDir; uniform float scale; varying float k;
      void main(){ vec3 V = normalize(cameraPosition - position); vec3 R = reflect(-sunDir, nrm);
        k = pow(max(dot(R, V), 0.0), 260.0) * vis * step(0.02, dot(nrm, sunDir)) * step(0.0, dot(nrm, V)) * step(0.03, sunDir.y);
        vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = k > 0.02 ? clamp(scale * (0.45 + k) * 2600.0 / -mv.z, 3.0, 56.0) : 0.0; }`,
    fragmentShader: `uniform vec3 tint; varying float k;
      void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; float r = length(p);
        float core = exp(-r * r * 9.0), star = exp(-abs(p.x) * 14.0) * exp(-abs(p.y) * 2.2) + exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 2.2);
        float a = (core + star * 0.55) * k * smoothstep(1.0, 0.6, r); if (a < 0.004) discard; gl_FragColor = vec4(tint * a * 1.6, a); }`,
  });
  function buildGlints() {
    if (glints) { scene.remove(glints); glints.geometry.dispose(); glints = null; }
    glintRef.length = 0;
    if (style !== 'showcase' || !glintAt.length) return;
    const n = glintAt.length, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), vis = new Float32Array(n).fill(1);
    glintAt.forEach((g, i) => {
      const t = g.tref, h = Math.sin(i * 12.9898) * 43758.5453, j = (h - Math.floor(h) - .5) * .05, h2 = Math.sin(i * 78.233) * 12543.123, j2 = (h2 - Math.floor(h2) - .5) * .03;
      pos.set([t.cx + t.ux * g.along + t.nx * (g.out + .35), t.base + g.y, t.cz + t.uz * g.along + t.nz * (g.out + .35)], i * 3);
      // no pane of glass is perfectly flat or plumb: a small tilt each, so they catch the sun one after another as you move
      const nx = t.nx + t.ux * j, nz = t.nz + t.uz * j, l = Math.hypot(nx, j2, nz); nrm.set([nx / l, j2 / l, nz / l], i * 3);
      const r = facadeRec(t), si = facadeSample(r, g.along, g.y, g.out + .2, 0, 0, 1); glintRef.push([r, si]);
      if (facade.on && r.out && si < r.baked) vis[i] = r.out[si * 4 + 3];
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('nrm', new THREE.BufferAttribute(nrm, 3)); geo.setAttribute('vis', new THREE.BufferAttribute(vis, 1));
    glints = new THREE.Points(geo, glintMat); glints.frustumCulled = false; glints.renderOrder = 6; glints.name = 'glints';
    scene.add(glints);
  }
  /** What a tap hit: for a merged tile mesh, the unit the touched triangle came from. */
  const hitData = h => { const u = h.object.userData; return u && u.merged ? (u.uds[u.owners[h.faceIndex]] || {}) : u; };

  function rebuild() {
    tiles.children.forEach(m => { if (m.userData && m.userData.merged) m.geometry.dispose(); });
    tiles.clear(); labels.clear(); pins.clear(); repMarks.clear(); repBadges = [];
    const drawnRep = new Set(), showRep = on('repairs') && (viewMode === 'status' || viewMode === 'repairs') && !setupMode && !stageMode;
    const trims = [], blades = [];
    glintAt.length = 0;
    Object.keys(unitSpots).forEach(k => delete unitSpots[k]);
    const stackSpots = {};
    Object.keys(DROPS).forEach(drop => {
      const w0 = dropWall(drop); if (!w0) return;
      const { ax, az, ux, uz, nx, nz, len } = w0;
      const map = S.stackMap[drop];
      const stacks = map && map.stacks && map.stacks.length ? map.stacks : [null];
      const n = stacks.length;
      const rot = -Math.atan2(uz, ux);
      const balcony = BALCONY.has(+drop);
      // fg-56: a balcony at a building corner with the unit's window column and the stair tower beside it (Drops 1 and 2, west wall)
      const lay = balcony && n === 1 ? dropLayout(drop, len, ux * nz - uz * nx >= 0 ? 1 : -1) : null;
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n, w = len * (t1 - t0) - 1.2;
        const bA = lay ? lay.bal.a : 0, bW = lay ? lay.bal.w - .6 : w; // where the balcony sits on the tile and how wide it is
        for (let f = 1; f <= FLOORS; f++) {
          if (f > cutFloor) continue;
          const unit = stacks[k] ? unitNum(f, stacks[k]) : null;
          const col = unitColor(unit);
          const tc = (t0 + t1) / 2, base = (f - 1) * FLOOR_H;
          const ud = { drop, unit, floor: f, stack: stacks[k] };
          const cx = ax + ux * len * tc, cz = az + uz * len * tc;
          if (unit) unitSpots[unit] = unitSpots[unit] || { x: cx, z: cz, y: base + 5, nx, nz, drop };
          // fg-48: which kind of tile this is for the baked light (same kind and facing = same light, worked out once)
          const tref = { key: (balcony ? 'b' : 'w') + (Math.round(bW * 2) / 2) + '|' + Math.round(Math.atan2(nz, nx) * 12 / Math.PI) + (ux * nz - uz * nx >= 0 ? '+' : '-') + (f === FLOORS ? 't' : '') + (lay ? 'c' + lay.c : ''), cx: cx + ux * bA, cz: cz + uz * bA, base, ux, uz, nx, nz, w: bW, balcony, top: f === FLOORS, lone: !!lay };
          const put = (m, along, out, y, shadow) => {
            m.position.set(cx + ux * along + nx * out, base + y, cz + uz * along + nz * out);
            m.rotation.y = rot; m.userData = ud; m.tref = tref; if (shadow) m.castShadow = true; tiles.add(m);
          };
          const sel = selected === unit;
          // showcase with nothing to report: the building as it looks, no status colours
          const natural = style === 'showcase' && (viewMode === 'status' || viewMode === 'repairs') && !sel && !setupMode && !stageMode;
          const showG = style === 'showcase';
          // one instanced box: where it sits on this wall, its size, and a turn about the vertical
          const inst = (list, along, out, y, sx, sy, sz, yaw) => {
            dummy.position.set(cx + ux * along + nx * out, base + y, cz + uz * along + nz * out);
            dummy.rotation.set(0, rot + (yaw || 0), 0); dummy.scale.set(sx, sy, sz); dummy.updateMatrix(); list.push(dummy.matrix.clone());
          };
          const hash = (f * 31 + k * 17 + (+drop || 7) * 13) % 97;
          // storm shutters and weather walls as logged in the field app; until a sync carries them, a steady scatter of about one unit in four
          const ops = unit ? openingsFor(unit, drop, balcony) : null;
          const hasShut = ops ? ops.some(o => o.shut && o.shut.st === 'in') : ((f * 5 + (+stacks[k] || 0) * 3) % 11) < 3;
          const wallUp = !!ops && ops.some(o => o.rep && (o.rep.st === 'wall' || o.rep.st === 'new'));
          if (balcony) {
            put(new THREE.Mesh(box(Math.max(.5, bW), .7, 5.5), slabMat), bA, 2.75, .35, true);
            put(new THREE.Mesh(box(Math.max(.5, bW - 1.5), FLOOR_H - 3.2, .3), style === 'night' && ((f * 7 + k * 3 + +drop) % 3) ? litMat : showG ? (bW > 16 ? glass4 : glass2) : glassMat), bA, .25, FLOOR_H / 2);
            if (showG && !wallUp) glintAt.push({ tref, along: bA, out: .5, y: FLOOR_H / 2 });
            if (wallUp) put(new THREE.Mesh(box(Math.max(.5, bW - 1.3), FLOOR_H - 2.6, .25), plyMat), bA, .55, FLOOR_H / 2 + .2, true); // weather wall where the sliders came out
            // side knee walls and the front railing in the unit's colour
            if (showG) {
              // the slab above keeps the top of the opening in shade; the side walls a little too
              const sh = new THREE.Mesh(plane(Math.max(.5, bW - 1.3), FLOOR_H * .62), shadeMat); put(sh, bA, .46, FLOOR_H - FLOOR_H * .31 - .35);
              const fl = new THREE.Mesh(plane(Math.max(.5, bW - 1.3), 3.4), sideShade); fl.rotation.x = -Math.PI / 2; put(fl, bA, 1.9, .72); fl.rotation.set(-Math.PI / 2, 0, -rot);
            }
            if (showG && hasShut && bW > 6) {
              // accordion storm shutters at the balcony edge: stacked at one side, or drawn part of the way across
              const cover = [.1, .34, .1, .55][hash % 4], from = hash % 2 ? -1 : 1, nB = Math.round(cover * (bW - 1.6) / .36);
              for (let b = 0; b < nB; b++) inst(blades, bA + from * ((bW - 1.6) / 2 - .2 - b * .36), 4.75, FLOOR_H / 2 + .25, .46, FLOOR_H - 1.3, .05, b % 2 ? .62 : -.62);
            }
            put(new THREE.Mesh(box(.6, 3.5, 5.5), slabMat), bA - bW / 2 + .3, 2.75, 2.45, true);
            put(new THREE.Mesh(box(.6, 3.5, 5.5), slabMat), bA + bW / 2 - .3, 2.75, 2.45, true);
            put(new THREE.Mesh(box(Math.max(.5, bW - 1.2), 3.1, natural ? .08 : .3), natural ? picket(bW) : tmat(col, sel)), bA, 5.35, 2.35);
            put(new THREE.Mesh(box(Math.max(.5, bW - 1.2), .4, .55), railMat), bA, 5.35, 3.95); // white top rail
            if (lay) {
              // the unit's window column beside the balcony, its face out level with the balcony front (Drop 2 photos), then the stair
              // tower standing a little prouder still
              const wa = lay.win.a, cw = Math.min(4.6, lay.win.w - 2.4), wh = FLOOR_H - 4.6, F = 5.5;
              put(new THREE.Mesh(box(lay.win.w, FLOOR_H, F), slabMat), wa, F / 2, FLOOR_H / 2, true);
              if (!natural) put(new THREE.Mesh(box(lay.win.w - .4, FLOOR_H - 2.2, .3), tmat(col, sel)), wa, F + .2, FLOOR_H / 2);
              if (wallUp) put(new THREE.Mesh(box(cw + 1.4, wh + 1.4, .2), plyMat), wa, F + .72, FLOOR_H / 2 + .3, true);
              if (showG && !wallUp) glintAt.push({ tref, along: wa, out: F + .7, y: FLOOR_H / 2 + .3 });
              put(new THREE.Mesh(box(cw, wh, .3), style === 'night' && ((f + +drop) % 3) ? litMat : showG ? ((hash % 10) < 6 ? winShut : winDark) : glassMat), wa, F + .45, FLOOR_H / 2 + .3);
              if (showG) inst(trims, wa, F + .27, FLOOR_H / 2 + .3, cw + 1.2, wh + 1.2, .54);
              if (lay.stair.w > .5) put(new THREE.Mesh(box(lay.stair.w, FLOOR_H, F + .7), slabMat), lay.stair.a, (F + .7) / 2, FLOOR_H / 2, true);
            }
          } else {
            if (!natural) put(new THREE.Mesh(box(Math.max(.5, w), FLOOR_H - 2.2, .3), tmat(col, sel)), 0, .2, FLOOR_H / 2);
            const cols = w > 14 ? 2 : 1, cw = Math.min(5.5, (w - 2) / cols - 1.2);
            for (let c = 0; c < cols; c++) {
              const along = cols === 1 ? 0 : (c === 0 ? -w / 4 : w / 4);
              const wh = FLOOR_H - 4.6, hw = (hash + c * 5) % 10;
              if (wallUp) put(new THREE.Mesh(box(Math.max(1, cw) + 1.4, wh + 1.4, .2), plyMat), along, f === FLOORS && showG && natural ? 2.35 : .72, FLOOR_H / 2 + .3, true); // weather wall over the window opening
              if (showG && natural && f === FLOORS && cw > 2.5) {
                // top floor: each window sits in a boxed bay that stands out from the wall, with a wider window in it
                inst(trims, along, 1.1, FLOOR_H / 2 + .25, cw + 3.4, FLOOR_H - 2.7, 2.2);
                put(new THREE.Mesh(box(cw + 2, wh - .9, .16), winTop), along, 2.2, FLOOR_H / 2 + .35);
                continue;
              }
              if (showG && !wallUp && cw > 2.5) glintAt.push({ tref, along, out: .7, y: FLOOR_H / 2 + .3 });
              put(new THREE.Mesh(box(Math.max(.8, cw), wh, .3), style === 'night' && ((f + c + +drop) % 3) ? litMat : showG ? (cw > 2.5 ? (hw < 6 ? winShut : winDark) : glass1) : glassMat), along, .45, FLOOR_H / 2 + .3);
              if (showG && cw > 2.5) {
                // raised white surround, and on most windows the folded accordion shutters at each side
                inst(trims, along, .27, FLOOR_H / 2 + .3, cw + 1.2, wh + 1.2, .54);
                if (hasShut) [-1, 1].forEach(sd => { for (let b = 0; b < 4; b++) inst(blades, along + sd * (cw / 2 + .8 + b * .15), .6, FLOOR_H / 2 + .3, .5, wh + .7, .06, b % 2 ? 1.15 : -1.15); });
              }
            }
          }
          if (showRep && unit) {
            const mine = repairsFor(unit).filter(r => !drawnRep.has(r.id) && stageAt(r) > -2 && (repStage == null || stageAt(r) === repStage) && (String(r.drop || '') === String(drop) || !dropsForUnit(unit).map(String).includes(String(r.drop || ''))));
            if (mine.length) {
              const bt = balcony ? balconyFor(unit, drop) : null;
              const g = { cx: cx + ux * bA, cz: cz + uz * bA, ux, uz, nx, nz, base, rot, w: bW, balcony, ud, sgn: ux * nz - uz * nx >= 0 ? 1 : -1, Wsrc: bt ? +bt.width || 14 : Math.max(8, w + 1.2), Dsrc: balcony ? (bt && +bt.depth) || 6 : 0 };
              const loose = mine.filter(r => !(r.pos && r.pos.p));
              mine.forEach(r => { drawnRep.add(r.id); repairMark(r, loose.indexOf(r), loose.length, g); });
            }
          }
          // photo pins: one marker per photo, spread across the unit
          if (viewMode === 'pins' && unit && on('pins')) {
            const ss = shotsFor(unit);
            ss.slice(0, 8).forEach((s, i) => {
              const pin = new THREE.Mesh(pinGeo, tmat(s.saved ? 0x378add : 0xf29a1f, true));
              const along = (ss.length === 1 ? 0 : (i / (Math.min(8, ss.length) - 1) - .5) * (w - 3));
              pin.position.set(cx + ux * along + nx * 6.5, base + 6.5, cz + uz * along + nz * 6.5);
              pin.userData = { ...ud, shot: s.id }; pins.add(pin);
            });
          }
        }
      }
      (map && map.stacks || []).forEach((s, k) => {
        const tc = (k + .5) / map.stacks.length;
        const acc = (stackSpots[s] = stackSpots[s] || [0, 0, 0]);
        acc[0] += ax + ux * len * tc; acc[1] += az + uz * len * tc; acc[2]++;
      });
      if (setupMode || stageMode) {
        const sp = label(String(drop), stageMode && stageOn(drop));
        sp.position.set(ax + ux * len / 2 + nx * 8, bodyH + 8, az + uz * len / 2 + nz * 8);
        sp.userData = { drop }; labels.add(sp);
      }
    });
    if (!setupMode && !stageMode) Object.entries(stackSpots).forEach(([s, [x, z, n]]) => {
      const sp = label('S' + s, true);
      sp.position.set(x / n * .82, bodyH + 9, z / n * .9);
      labels.add(sp);
    });
    roofStuff.visible = cutFloor >= FLOORS;
    clip.constant = cutFloor >= FLOORS ? 1000 : cutFloor * FLOOR_H - .05;
    batchTiles();
    ptStale = true; // soft: a picture being traced keeps going until you move (see photoStep)
    buildRigs();
    setDetail(style === 'showcase' ? trims : [], style === 'showcase' ? blades : []);
    litAll();
  }

  // ---------- swing stages ----------
  function stageOn(drop) {
    const o = S.stageAt[drop];
    if (o && o.on === false) return false;
    if (o && o.on) return true;
    return S.plan.date === today() && (S.plan.drops || []).map(String).includes(String(drop));
  }
  const rigYellow = new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: .5, metalness: .2 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: .4, metalness: .7 });
  function buildRigs() {
    rigs.clear();
    if (!on('stages')) return;
    Object.keys(DROPS).forEach(drop => {
      if (!stageOn(drop)) return;
      const w0 = dropWall(drop); if (!w0) return;
      const { ax, az, ux, uz, nx, nz, len } = w0;
      const cx = ax + ux * len / 2, cz = az + uz * len / 2, rot = -Math.atan2(uz, ux);
      const fl = Math.max(1, Math.min(FLOORS, (S.stageAt[drop] && S.stageAt[drop].floor) || FLOORS));
      const y = (fl - 1) * FLOOR_H + 3.2, span = Math.min(28, len - 2);
      const g = new THREE.Group();
      const plat = new THREE.Mesh(box(span, .5, 2.4), rigYellow); plat.position.set(0, y, 7.8); g.add(plat);
      const rail = new THREE.Mesh(box(span, .25, .25), rigYellow); rail.position.set(0, y + 3.4, 9); g.add(rail);
      [-1, 1].forEach(sd => {
        const x = sd * (span / 2 - .5);
        const stir = new THREE.Mesh(box(.4, 3.6, 2.4), rigYellow); stir.position.set(x, y + 1.8, 7.8); g.add(stir);
        const cab = new THREE.Mesh(new THREE.CylinderGeometry(.06, .06, bodyH + 6 - y), steel); cab.position.set(x, (bodyH + 6 + y) / 2, 7.8); g.add(cab);
        const beam = new THREE.Mesh(box(.5, .6, 14), steel); beam.position.set(x, bodyH + 6.3, 2.5); g.add(beam);
        const cw = new THREE.Mesh(box(1.6, 1.4, 1.6), steel); cw.position.set(x, bodyH + 1, -3.5); g.add(cw);
      });
      g.position.set(cx, 0, cz); g.rotation.y = rot;
      // the group's local +z must point out of the wall
      const out = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot);
      if (out.x * nx + out.z * nz < 0) g.rotation.y += Math.PI;
      g.traverse(o => { o.castShadow = true; o.userData = { drop, rig: true }; });
      rigs.add(g);
    });
  }

  // ---------- wind ----------
  let wind = null;
  function buildWind() {
    windGroup.clear();
    if (!wind || !on('wind')) return;
    const lim = S.settings.windLimit || 25, v = Math.max(wind.gust || 0, wind.speed || 0);
    const col = v >= lim ? 0xe24b4a : v >= lim * .8 ? 0xf29a1f : 0x5aa02c;
    const mat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: .4 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(.8, .8, 22, 10), mat); shaft.rotation.z = Math.PI / 2; shaft.position.x = -3;
    const head = new THREE.Mesh(new THREE.ConeGeometry(2.6, 7, 12), mat); head.rotation.z = -Math.PI / 2; head.position.x = 11;
    const a = new THREE.Group(); a.add(shaft, head);
    // wind comes FROM dir (degrees from north, clockwise); the arrow points where it goes
    const to = ((wind.dir || 0) + 180) * Math.PI / 180;
    const dx = Math.cos(to), dz = Math.sin(to);
    a.rotation.y = -Math.atan2(dz, dx);
    a.position.set(0, bodyH + 28, 0);
    const sp = textSprite(Math.round(wind.speed) + (wind.gust ? '–' + Math.round(wind.gust) : '') + ' mph', 'rgba(20,19,18,.85)', '#fff', 20, 7);
    sp.position.set(0, bodyH + 38, 0);
    windGroup.add(a, sp);
  }

  // ---------- style and quality ----------
  let level = 2, autoQ = true;
  function applyQuality() {
    const qn = QUALITY[level];
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, [1, 1.25, 1.6, 2][level]));
    const shadows = level >= 1 && on('sun');
    renderer.shadowMap.enabled = shadows;
    sun.castShadow = shadows;
    const size = [512, 1024, 2048, 4096][level];
    if (sun.shadow.mapSize.x !== size) { sun.shadow.mapSize.set(size, size); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    waterUni.waves.value = level >= 2 ? 1 : 0;
    sky.visible = level >= 1 && style !== 'clean' && style !== 'showcase';
    sky2.visible = style === 'showcase';
    fronds.count = level === 0 ? palmSpots.length * 5 : palmSpots.length * 8;
    shrubs.visible = level >= 1 && style !== 'showcase';
    lounge.visible = umb.visible = level >= 1;
    scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); });
    resize();
    return qn;
  }
  function applyStyle() {
    const night = style === 'night', clean = style === 'clean';
    site.visible = on('surroundings');
    job.visible = on('jobsite');
    marks.visible = true;
    if (clean) {
      scene.background = new THREE.Color(matchMedia('(prefers-color-scheme: dark)').matches ? 0x1b1d20 : 0xeef0f1);
      scene.fog = new THREE.Fog(scene.background, 500, 1200);
      ground.material.map = null; ground.material.color.set(0xdedad2);
      wallMat.map = null; wallMat.color.set(0xffffff);
      [beach, road, deck].forEach(m => m.material.color && m.material.color.setHSL(0, 0, .82)); pave.color.setHSL(0, 0, .78);
    } else {
      ground.material.map = grassTex; ground.material.color.set(night ? 0x3a4a3a : 0xffffff);
      wallMat.map = stuccoTex; wallMat.color.set(night ? 0xb8b6b0 : 0xf8f8f5);
      beach.material.color.set(0xffffff); road.material.color.set(0x5d5d5b); pave.color.set(0x6f6e6a); deck.material.color.set(0xeeebe3);
    }
    [ground.material, wallMat, beach.material, road.material, pave, deck.material].forEach(m => { m.needsUpdate = true; });
    stars.visible = night;
    const show = style === 'showcase';
    // showcase: real sky and reflections, bumpy stucco, reflecting water, a slow turn until you touch it; labels put away
    if (!show) scene.environment = null;
    ocean.material = show ? water2 : waterMat; lagoon.material = show ? water3 : waterMat;
    wallMat.normalMap = show ? stuccoN : null; wallMat.normalScale.set(.45, .45);
    if (show) { wallMat.color.set(0xf1ece2); road.material.normalMap = roughN; road.material.normalScale.set(.25, .25); ground.material.color.set(0xa9bb98); }
    else { road.material.normalMap = null; }
    job.visible = on('jobsite') && !show;
    scene.traverse(o => { if (o.material) [].concat(o.material).forEach(envDim); });
    [slabMat, railMat, glassMat, litMat].forEach(envDim);
    [wallMat, road.material, pave].forEach(m => { m.needsUpdate = true; });
    labels.visible = marks.visible = windGroup.visible = !show;
    detail.visible = hedges.visible = show; shrubs.visible = !show;
    foot.visible = show;
    fronds2.visible = show; fronds.visible = !show;
    shrubs.material.flatShading = !show; shrubs.material.color.set(show ? 0x365f2c : 0x4d7a3c); shrubs.material.needsUpdate = true;
    M('frond').color.set(0x3f7a35);
    sun.shadow.radius = show ? 2.2 : 1;
    controls.autoRotate = show && !photoWanted(); controls.autoRotateSpeed = .35;
    Object.keys(tileMats).forEach(k => delete tileMats[k]);
    updateSun();
    applyQuality();
    rebuild();
  }
  let sunNowDir = { x: 0, y: 1, z: 0, alt: 1 };
  function updateSun() {
    const night = style === 'night', clean = style === 'clean';
    let d;
    if (night) d = { x: -.3, y: .55, z: .2, alt: .6 };
    else d = modelSun(); // golden hour, the real time, or the hour picked in Settings (rsun.js)
    sunNowDir = d;
    const up = Math.max(.08, d.y);
    sun.position.set(d.x * 600, up * 600, d.z * 600);
    sun.target.position.set(0, 0, 0);
    const day = !night && d.alt > 0;
    const low = Math.max(0, Math.min(1, d.alt / .5));
    sun.intensity = night ? .45 : clean ? 1.8 : day ? 0.6 + 2.0 * low : .45;
    sun.color.set(night ? 0x9fb4ff : new THREE.Color().setHSL(.09, .6 * (1 - low), .55 + .45 * low));
    hemi.intensity = night ? .55 : clean ? 1.15 : day ? .55 + .6 * low : .75;
    hemi.color.set(night ? 0x34406a : 0xffffff);
    fill.intensity = night ? .15 : .45;
    renderer.toneMappingExposure = night ? .9 : 1.05;
    if (style === 'showcase') {
      const l = Math.hypot(d.x, up, d.z);
      setSky([d.x / l, up / l, d.z / l], low);
      glintMat.uniforms.sunDir.value.set(d.x / l, up / l, d.z / l); glintMat.uniforms.tint.value.setHSL(.09, .75 * (1 - low), .62 + .3 * low);
      renderer.toneMappingExposure = .36;
      sun.intensity = 2.4 + 5.6 * low; hemi.intensity = .16; hemi.color.set(0xcfe0ff); fill.intensity = 0;
      const k = Math.min(1, low * 2.2), haze = new THREE.Color(0xf0c8a4).lerp(new THREE.Color(0xb9d2ea), k * k * (3 - 2 * k)); // warm near sunrise and sunset, blue-white by day
      scene.background = haze; scene.fog = new THREE.Fog(haze, 800, 2600);
      return;
    }
    if (!clean) {
      const top = night ? 0x050a18 : day ? new THREE.Color().setHSL(.58, .55, .3 + .25 * low) : new THREE.Color(0x1a2240);
      const bottom = night ? 0x1a2238 : day ? new THREE.Color().setHSL(.08 + .48 * low, .55, .62 + .2 * low) : new THREE.Color(0x3a3050);
      skyMat.uniforms.top.value.set(top); skyMat.uniforms.bottom.value.set(bottom);
      scene.background = new THREE.Color(bottom);
      scene.fog = new THREE.Fog(scene.background, 650, 1500);
      waterUni.deep.value.set(night ? 0x0b2238 : 0x1f6f99); waterUni.shallow.value.set(night ? 0x1d3d5a : 0x3fa3c4);
    }
  }
  setInterval(() => { if (bPhoto === 'on') return; /* a traced picture keeps its sun; checked again next minute */ if (on('sun') && S.settings.model.sunLive && style !== 'night' && !goldMode()) { updateSun(); facadeSun(); } }, 60000);

  // ---------- picking ----------
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY, performance.now()]; poke(); pointerHeld = true; lastCam = performance.now(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(k => renderer.domElement.addEventListener(k, () => { pointerHeld = false; }));
  renderer.domElement.addEventListener('wheel', () => { lastCam = performance.now(); }, { passive: true });
  renderer.domElement.addEventListener('pointerup', e => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 8 || performance.now() - downAt[2] > 600) return;
    const r = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects([...repMarks.children, ...pins.children, ...tiles.children, ...labels.children, ...rigs.children], true)[0];
    if (!hit) return;
    const d = hitData(hit);
    if (stageMode && d.drop) { onStage && onStage(d.drop); return; }
    if (d.repair) { onRepair && onRepair(d.repair, d); return; }
    if (d.shot) { onPick && onPick(d.unit, d); return; }
    if (setupMode || (!d.unit && d.drop)) { onDrop && onDrop(d.drop, d); return; }
    if (d.unit) onPick && onPick(d.unit, d);
  });

  // ---------- camera moves ----------
  let fly = null;
  function flyTo(target, pos, ms = 900) {
    fly = { t0: performance.now(), ms, fromT: controls.target.clone(), fromP: camera.position.clone(), toT: target, toP: pos };
    poke();
  }
  function flyToUnit(u) {
    const s = unitSpots[u]; if (!s) return false;
    const t = new THREE.Vector3(s.x, s.y, s.z);
    const p = new THREE.Vector3(s.x + s.nx * 115 + s.nz * 30, s.y + 40, s.z + s.nz * 115 - s.nx * 30);
    flyTo(t, p);
    return true;
  }

  // ---------- render loop with automatic quality ----------
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
    glintMat.uniforms.scale.value = renderer.getPixelRatio();
  }
  const ro = new ResizeObserver(resize); ro.observe(host);

  // ---------- fg-48: photo mode for the whole building (Settings > Building model; off unless switched on; Showcase look) ----------
  const note = document.createElement('div'); note.className = 'uv-note'; host.appendChild(note);
  const say = t => { if (note.textContent !== t) note.textContent = t; };
  // ptStale = the traced scene is out of date. staleHard = start the picture again now (you changed the view, the look, the sun);
  // otherwise (a save or sync rebuilding the model in the background) the picture keeps going and is rebuilt when you next move.
  // fg-49: Daniel saw the building picture start over at ~170 passes; background rebuilds and the live sun did that.
  let staleHard = false, staleWhy = '';
  const hard = why => { ptStale = staleHard = true; staleWhy = why; };
  let photo = null, bPhoto = 'off', ptStale = true, photoErr = '', photoEnv = null, photoEnvKey = '';
  const photoScale = () => Math.min(1, 1 / (window.devicePixelRatio || 1)); // traced at one picture point per screen point; the picture itself is at full sharpness by then
  const plog = t => import('./state.js').then(m => m.logEvent('model', 'building photo mode: ' + t));
  const photoAsked = () => !!(S.settings.model || {}).photoBld;
  /** Why photo mode can't run right now ('' = it can). Shown on screen and written to the troubleshooting log, once per reason. */
  function photoBlock() {
    if (!photoAsked()) return '';
    if (photoErr) return 'stopped: ' + photoErr;
    if (glLost) return 'waiting for the graphics chip';
    if (style !== 'showcase') return 'style';
    if (setupMode) return 'not while setting stacks';
    if (stageMode) return 'not while placing stages';
    return '';
  }
  function photoWanted() { return photoAsked() && !photoBlock(); }
  let blockSaid = '';
  note.addEventListener('click', () => { // "Photo mode needs the Showcase look: tap to switch"
    if (photoBlock() !== 'style') return;
    S.settings.model.style = 'showcase'; import('./state.js').then(m => m.save());
    style = 'showcase'; applyStyle(); poke(); onQuality && onQuality(QUALITY[level]); plog('switched to the Showcase look from the note');
  });
  function photoNote() {
    const b = photoBlock();
    note.style.pointerEvents = b === 'style' ? 'auto' : ''; note.style.cursor = b === 'style' ? 'pointer' : '';
    if (b !== blockSaid) { blockSaid = b; if (b) plog(b === 'style' ? 'switched on, but the look is ' + style + ' (it runs in Showcase)' : b); }
    if (b) say(b === 'style' ? 'Photo mode needs the Showcase look · tap to switch' : 'Photo mode: ' + b);
    return b;
  }
  const photoOff = why => { photoErr = why; bPhoto = 'off'; photoNote(); };
  /** An instanced mesh as one plain mesh (the path tracer doesn't know instances). */
  function expand(im) {
    const g = im.geometry.index ? im.geometry.toNonIndexed() : im.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, n = P.count, c = im.count;
    const pos = new Float32Array(n * c * 3), nor = new Float32Array(n * c * 3), uv = new Float32Array(n * c * 2), mx = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
    for (let i = 0; i < c; i++) {
      im.getMatrixAt(i, mx); nm.getNormalMatrix(mx);
      for (let k = 0; k < n; k++) {
        v.fromBufferAttribute(P, k).applyMatrix4(mx); pos.set([v.x, v.y, v.z], (i * n + k) * 3);
        if (N) { v.fromBufferAttribute(N, k).applyMatrix3(nm).normalize(); nor.set([v.x, v.y, v.z], (i * n + k) * 3); }
        if (U) { uv[(i * n + k) * 2] = U.getX(k); uv[(i * n + k) * 2 + 1] = U.getY(k); }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const m = new THREE.Mesh(geo, im.material); im.updateWorldMatrix(true, false); m.matrixAutoUpdate = false; m.matrix.copy(im.matrixWorld);
    return m;
  }
  /** A mesh with several materials as one mesh per material. */
  function split(o) {
    const g = o.geometry, out = [];
    o.updateWorldMatrix(true, false);
    o.material.forEach((mat, k) => {
      const idx = [];
      g.groups.forEach(gr => { if (gr.materialIndex !== k) return; for (let i = gr.start; i < gr.start + gr.count; i++) idx.push(g.index ? g.index.getX(i) : i); });
      if (!idx.length || !mat || !mat.isMeshStandardMaterial) return;
      const ng = new THREE.BufferGeometry();
      ['position', 'normal', 'uv'].forEach(a => { if (g.attributes[a]) ng.setAttribute(a, g.attributes[a].clone()); });
      ng.setIndex(idx);
      const m = new THREE.Mesh(ng, mat); m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); out.push(m);
    });
    return out;
  }
  /** The traced copy of the scene: the sky (with the sun as a disc in it) is the only light; what the tracer can't read is left out. */
  function tracePrep() {
    const hidden = [], temps = [], hide = o => { if (o.visible) { o.visible = false; hidden.push(o); } };
    const shown = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
    scene.traverse(o => {
      if (!o.isMesh || !shown(o)) return;
      const m = [].concat(o.material)[0];
      if (o.isInstancedMesh) { if (m && m.isMeshStandardMaterial && o.count > 0) temps.push(expand(o)); hidden.push(o); return; }
      if (Array.isArray(o.material)) { temps.push(...split(o)); hidden.push(o); return; } // one material a mesh: 0.0.23 miscounts the others otherwise
      if (!m || m.isShaderMaterial || m === shadeMat || m === sideShade || o === foot || o === sky || o === sky2) hidden.push(o);
    });
    hidden.forEach(o => { o.visible = false; });
    [sun, hemi, fill].forEach(hide);
    temps.forEach(t => scene.add(t));
    const env = scene.environment, bg = scene.background;
    scene.environment = photoEnv; scene.background = photoEnv;
    try { photo.prepare(scene, camera); } finally {
      scene.environment = env; scene.background = bg;
      temps.forEach(t => { scene.remove(t); t.geometry.dispose(); });
      hidden.forEach(o => { o.visible = true; });
    }
    ptStale = staleHard = false; staleWhy = '';
  }
  let photoT0 = 0, photoOnAt = 0, photoWarned = false;
  async function photoStart() {
    bPhoto = 'loading'; say('Photo mode: getting ready…'); photoT0 = performance.now();
    try {
      if (!photo) { const { createPhoto } = await import('./rphoto.js'); photo = await createPhoto(renderer, { kind: 'building', scale: photoScale(), textureSize: 512, bounces: 4 }); }
      const d = fSun(), l = Math.hypot(d.x, Math.max(.08, d.y), d.z), a = sunAngles(d.x / l, Math.max(.08, d.y) / l, d.z / l, 2), key = a.elev + '_' + a.azim;
      if (key !== photoEnvKey) {
        const { skyPicture } = await import('./rbaker.js');
        let pic = null;
        // a close-up closing can take the workers away mid-way: ask again rather than give up
        for (let i = 0; i < 3 && !pic; i++) { try { pic = await skyPicture(a); } catch (e) { if (String(e.message) !== 'stopped' || i === 2) throw e; } }
        if (photoEnv) photoEnv.dispose();
        photoEnv = withSun(makeSky(a), pic.data, pic.w, pic.h); photoEnvKey = key; ptStale = true;
      }
      bPhoto = 'ready';
      plog('ready after ' + Math.round(performance.now() - photoT0) + ' ms');
    } catch (e) { photoOff(e.message || String(e)); }
  }
  let photoShown = false, doneSaid = false;
  function photoLeave() { if (bPhoto === 'on') { bPhoto = 'ready'; photoShown = false; say(''); } }
  let lastCam = performance.now(), pointerHeld = false;
  /** Draws what the tracer can't (unit labels, repair numbers) on top of its picture. */
  function drawOver() {
    const keep = [labels, repMarks, pins].filter(g => g.visible && g.children.length); if (!keep.length) return;
    const vis = scene.children.map(c => c.visible), bg = scene.background, fog = scene.fog, ac = renderer.autoClear;
    scene.children.forEach(c => { c.visible = keep.includes(c); }); scene.background = null; scene.fog = null;
    renderer.autoClear = false; renderer.clearDepth(); renderer.render(scene, camera); renderer.autoClear = ac;
    scene.children.forEach((c, i) => { c.visible = vis[i]; }); scene.background = bg; scene.fog = fog;
  }
  const photoDraw = () => { const ex = renderer.toneMappingExposure; renderer.toneMappingExposure = PHOTO_EXPOSURE; photo.draw(); renderer.toneMappingExposure = ex; drawOver(); };
  const PHOTO_EXPOSURE = .6;
  /** One frame's worth of photo mode. True = the traced picture is on the screen, don't draw the fast one. */
  function photoStep(now) {
    if (!photoAsked()) { if (bPhoto === 'on') photoLeave(); if (blockSaid) { blockSaid = ''; say(''); } note.style.pointerEvents = ''; return false; }
    if (photoNote()) { photoLeave(); return false; }
    try {
      // fetched and made ready as soon as it is switched on, so the wait after you stop is short
      if (bPhoto === 'off') { photoStart(); return false; }
      if (bPhoto === 'loading') { if (now - photoT0 > 30000 && !photoWarned) { photoWarned = true; plog('still getting ready after 30 s'); } return false; }
      // still = the camera itself has not moved for a second (other things redrawing the model don't count)
      const still = !fly && !controls.autoRotate && !pointerHeld && now - lastCam > 1000;
      if (!still) { photoLeave(); return false; }
      if (bPhoto === 'on' && ptStale && staleHard) { plog('started again at ' + Math.floor(photo.samples) + ' passes: ' + staleWhy); photoLeave(); }
      if (bPhoto === 'ready') {
        if (facadeSunKeyPhoto() !== photoEnvKey) { bPhoto = 'off'; return false; }
        // traced at one picture point per screen point (photoScale) only if the screen is at full sharpness: set it before the size is fixed
        const dpr = window.devicePixelRatio || 1;
        if (Math.abs(renderer.getPixelRatio() - dpr) > .01) { renderer.setPixelRatio(dpr); resize(); sharp = sharpFresh = dpr > basePR(); }
        // the glide after you let go crawls on for a long while at the slow frame rate tracing leaves; end it here so the camera holds still
        // (one crawl step crossing the "moved" line restarted the picture ~30 s in)
        if (controls.enableDamping) { controls.enableDamping = false; controls.update(); controls.enableDamping = true; camLast.copy(camera.position); camQ.copy(camera.quaternion); }
        if (ptStale) { say('Photo mode: getting ready…'); const t = performance.now(); tracePrep(); plog('scene built in ' + Math.round(performance.now() - t) + ' ms'); } else photo.moved();
        bPhoto = 'on'; photoShown = false; photoOnAt = now; doneSaid = false;
      }
      if (bPhoto !== 'on') return false;
      if (photo.done) { if (!doneSaid) { doneSaid = true; say('Photo mode · finished, ' + photo.maxSamples + ' passes'); plog('finished: ' + photo.maxSamples + ' passes in ' + Math.round((now - photoOnAt) / 1000) + ' s'); } }
      else {
        photo.step();
        if (photo.gaveUp) throw new Error('too slow on this tablet: ' + photo.gaveUp);
        say(photo.label);
        if (photo.shown) { if (!photoShown) plog('first picture ' + Math.round(now - photoOnAt) + ' ms after the view came to rest, slowest step ' + photo.worst + ' ms'); photoDraw(); photoShown = true; }
        else if (now - photoOnAt > 90000) throw new Error('no picture after 90 s (the tracing shaders did not finish compiling)');
        else if (now - photoOnAt > 20000 && !photoWarned) { photoWarned = true; plog('no picture yet after 20 s' + (photo.compiling ? ' (shaders still compiling)' : '')); }
      }
      // while the first picture is on its way the fast view is only redrawn now and then: the chip's time goes to the tracing
      return photoShown || frames % 8 !== 0;
    } catch (e) { photoOff(e.message || String(e)); return false; }
  }
  const facadeSunKeyPhoto = () => { const d = fSun(), l = Math.hypot(d.x, Math.max(.08, d.y), d.z), a = sunAngles(d.x / l, Math.max(.08, d.y) / l, d.z / l, 2); return a.elev + '_' + a.azim; };
  let lastPoke = performance.now();
  const poke = () => { lastPoke = performance.now(); };
  // the controls report tiny changes even at rest, so "moving" is judged from where the camera actually is (see loop)
  const camLast = new THREE.Vector3(), camQ = new THREE.Quaternion();
  let lastTouch = 0;
  controls.addEventListener('start', () => { controls.autoRotate = false; lastTouch = performance.now(); });
  controls.addEventListener('end', () => { lastTouch = performance.now(); });
  let frames = 0, tAcc = 0, lastT = performance.now(), slowRun = 0, fastRun = 0, running = true;
  let benching = false; // the tablet test is timing frames: the usual loop stays out of the way
  // sharp when still: the moving view runs at the quality tier's resolution; once the camera rests it is drawn again at the
  // screen's full sharpness (the tablet test: full sharpness costs ~60 ms a frame, fine for a still picture, too slow to move)
  let sharp = false, sharpFresh = false;
  const MV_MIN = .5; let mv = .7, mvAcc = 0, mvN = 0, mvHold = 0, mvFast = 0;
  const basePR = () => Math.min(window.devicePixelRatio || 1, [1, 1.25, 1.6, 2][level]);
  const clock = new THREE.Clock();
  function loop() {
    if (!running) return;
    requestAnimationFrame(loop);
    if (!host.offsetParent || benching || glLost) return;
    const now = performance.now(), dt = now - lastT; lastT = now;
    const idle = now - lastPoke > 4000;
    // idle and nothing moving: a few frames a second is plenty
    if (idle && level < 2 && frames % 6 && !photoAsked()) { frames++; return; }
    const still = now - lastPoke > 700 && !fly && !controls.autoRotate;
    // a traced picture in progress: the size stays put (the tracer starts over on any change of size, and a save or sync in the
    // background pokes the view without the camera moving). photoStep lets go as soon as the camera itself moves.
    const tracing = bPhoto === 'on';
    if (!tracing && still && !sharp && basePR() < (window.devicePixelRatio || 1)) { sharp = sharpFresh = true; renderer.setPixelRatio(window.devicePixelRatio || 1); resize(); }
    else if (!tracing && !still && sharp) { sharp = false; }
    // fg-49: fewer pixels while the picture moves (mv adapts toward 16 ms a frame), the tier's full sharpness as soon as it rests
    if (!sharp && !tracing) {
      const want = Math.max(Math.min(.8, basePR()), basePR() * (still ? 1 : mv));
      if (Math.abs(want - renderer.getPixelRatio()) > .04) { renderer.setPixelRatio(want); resize(); mvAcc = mvN = 0; }
    }
    if (sharp && !sharpFresh && frames % 12 && !photoAsked()) { frames++; return; } // the still picture only needs the water to move now and then
    if (fly) {
      const k = Math.min(1, (now - fly.t0) / fly.ms), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      controls.target.lerpVectors(fly.fromT, fly.toT, e); camera.position.lerpVectors(fly.fromP, fly.toP, e);
      if (k >= 1) fly = null; poke();
    }
    waterUni.t.value = clock.getElapsedTime();
    if (style === 'showcase') {
      const t = clock.getElapsedTime();
      waveN.offset.set(t * .012, t * .02); waveN2.offset.set(-t * .008, t * .011);
      // the slow turn stops when you take hold and comes back after a quiet while
      if (!controls.autoRotate && now - lastTouch > 12000 && !selected && !photoWanted()) controls.autoRotate = true;
      if (controls.autoRotate) poke();
    }
    controls.update();
    const tr = bPhoto === 'on'; // while a picture is traced only a real move counts (over ~1 in or a hair of a turn)
    if (camera.position.distanceToSquared(camLast) > (tr ? 6e-3 : 4e-4) || 1 - Math.abs(camera.quaternion.dot(camQ)) > (tr ? 1e-6 : 1e-7)) { // the glide's last crawl counts as still
      camLast.copy(camera.position); camQ.copy(camera.quaternion); poke(); lastCam = now;
    }
    if (repBadges.length) sizeBadges();
    if (photoStep(now)) { frames++; return; } // photo mode has the picture
    renderer.render(scene, camera);
    frames++; sharpFresh = false;
    if (!still && dt < 250) {
      mvAcc += dt;
      if (++mvN >= 18) {
        const avg = mvAcc / mvN; mvAcc = mvN = 0;
        if (avg > 19 && mv > MV_MIN) { mv = Math.max(MV_MIN, mv - (avg > 30 ? .2 : .1)); mvHold = now + 4000; mvFast = 0; }
        else if (avg < 13.5 && mv < 1 && now > mvHold) { if (++mvFast >= 3) { mv = Math.min(1, mv + .1); mvFast = 0; } }
        else mvFast = 0;
      }
    }
    if (autoQ && !idle && !sharp) {
      tAcc += dt;
      if (frames % 60 === 0) {
        const avg = tAcc / 60; tAcc = 0;
        if (avg > 42) { slowRun++; fastRun = 0; } else if (avg < 20) { fastRun++; slowRun = 0; } else { slowRun = fastRun = 0; }
        // the moving resolution takes up the slack first: the tier only drops when that is at its floor, and only rises when it is back at full
        if (slowRun >= 2 && level > 0 && mv <= MV_MIN + .01) { level--; slowRun = 0; applyQuality(); onQuality && onQuality(QUALITY[level]); }
        if (fastRun >= 6 && level < 3 && mv >= .99) { level++; fastRun = 0; applyQuality(); onQuality && onQuality(QUALITY[level]); }
      }
    }
  }
  let onQuality = null;

  style = on('styles') ? (S.settings.model.style || 'realistic') : 'realistic';
  const q0 = S.settings.model.quality || 'auto';
  autoQ = q0 === 'auto'; level = autoQ ? 2 : Math.max(0, QUALITY.indexOf(q0));
  applyStyle();
  resize();
  loop();

  return {
    refresh() { rebuild(); buildWind(); poke(); },
    select(u) { selected = u; rebuild(); hard('unit picked'); poke(); },
    setup(onOff) { setupMode = onOff; rebuild(); hard('setup mode'); poke(); },
    stageMode(onOff) { stageMode = onOff; rebuild(); hard('stage mode'); poke(); },
    focusDrop(drop) { const w = dropWall(drop); if (!w) return; flyTo(new THREE.Vector3(w.ax + w.ux * w.len / 2, 30, w.az + w.uz * w.len / 2), new THREE.Vector3(w.ax + w.ux * w.len / 2 + w.nx * 160, 90, w.az + w.uz * w.len / 2 + w.nz * 160)); },
    flyToUnit,
    setView(m) { viewMode = m; rebuild(); hard('view changed'); poke(); },
    setStyle(s) { style = s; applyStyle(); poke(); },
    setQuality(qq) { autoQ = qq === 'auto'; if (!autoQ) level = Math.max(0, QUALITY.indexOf(qq)); applyQuality(); poke(); return QUALITY[level]; },
    quality: () => QUALITY[level],
    onQuality(fn) { onQuality = fn; },
    setCutaway(n) { cutFloor = n; rebuild(); hard('cutaway'); poke(); },
    setReplay(ms) { replayAt = ms; rebuild(); hard('replay'); poke(); },
    setStageFilter(i) { repStage = i; rebuild(); hard('stage filter'); poke(); },
    setWind(w) { wind = w; buildWind(); poke(); },
    sunNow() { updateSun(); facadeSun(); if (bPhoto === 'on' && facadeSunKeyPhoto() !== photoEnvKey) hard('sun changed'); poke(); },
    /**
     * Tablet test: how long one frame of the model takes with each look and quality, from far and from close. After each
     * frame one pixel is read back, so the time includes the graphics chip finishing its work. Puts everything back after.
     */
    async bench(step) {
      const gl = renderer.getContext(), px = new Uint8Array(4), out = [];
      const keep = { style, level, autoQ, p: camera.position.clone(), t: controls.target.clone(), rot: controls.autoRotate };
      const frame = () => { waterUni.t.value += .016; renderer.render(scene, camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
      const time = n => { const t0 = performance.now(); for (let i = 0; i < n; i++) frame(); return (performance.now() - t0) / n; };
      const views = { far: [[-250, 210, 300], [0, 18, 0]], close: [[-128, 34, -52], [-60, 30, -34]] };
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const one = (label, extra) => {
        for (const [vn, [p, t]] of Object.entries(views)) {
          camera.position.set(p[0], p[1], p[2]); controls.target.set(t[0], t[1], t[2]); controls.update();
          time(3); // first frames compile shaders and fill the shadow map
          const ms = time(10), i = renderer.info.render;
          renderer.getDrawingBufferSize(size);
          out.push(Object.assign({ what: label, view: vn, ms: Math.round(ms * 10) / 10, calls: i.calls, tris: i.triangles, px: size.x + 'x' + size.y }, extra || {}));
        }
      };
      const pause = () => new Promise(r => setTimeout(r, 40));
      autoQ = false; controls.autoRotate = false; benching = true;
      try {
        for (const st of ['clean', 'realistic', 'showcase']) for (let lv = 0; lv < 4; lv++) {
          style = st; level = lv; applyStyle();
          step && step(st + ' ' + QUALITY[lv]);
          await pause();
          one(st + ' ' + QUALITY[lv], { style: st, quality: QUALITY[lv] });
        }
        // what each part costs, on the showcase look at high quality
        style = 'showcase'; level = 2; applyStyle(); await pause();
        step && step('shadows');
        renderer.shadowMap.autoUpdate = false; one('showcase high, shadow drawn once');
        renderer.shadowMap.autoUpdate = true;
        renderer.shadowMap.enabled = false; sun.castShadow = false; scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); });
        one('showcase high, no shadows');
        for (const pr of [1, 1.5, 2]) {
          level = 2; applyQuality(); renderer.setPixelRatio(pr); resize(); await pause();
          step && step('sharpness ' + pr);
          one('showcase high, pixel ratio ' + pr);
        }
      } finally {
        renderer.shadowMap.autoUpdate = true; benching = false;
        style = keep.style; level = keep.level; autoQ = keep.autoQ; applyStyle();
        camera.position.copy(keep.p); controls.target.copy(keep.t); controls.autoRotate = keep.rot; poke();
      }
      return out;
    },
    /** The settings changed (photo mode switch, sun). */
    settingsChanged() { photoErr = ''; photoWarned = false; updateSun(); facadeSun(); if (style === 'showcase') controls.autoRotate = !photoWanted() && !selected; hard('settings changed'); lastPoke = performance.now() - 300; if (!photoAsked()) { photoLeave(); blockSaid = ''; say(''); } else plog('switched on (look: ' + style + ')'); },
    /** For tests: the baked facade light and photo mode. */
    realismInfo: () => ({ facade: { on: facade.on, ms: facade.ms, kinds: facade.recs.size, corners: [...facade.recs.values()].reduce((a, r) => a + r.samples.length / 6, 0), sunKey: facade.sunKey, err: facade.err || '' }, glints: glintAt.length, photo: bPhoto, photoErr, samples: photo ? photo.samples : 0, tiles: photo ? photo.tiles : 0, shown: photoShown, block: photoBlock(), note: note.textContent, phase: photo ? photo.phase : '' }),
    /**
     * Tablet test, fg-48: the numbers behind the realism choices. Measures only; puts everything back.
     * facade bake time; a full-screen bloom at full / half / quarter size and an ambient-occlusion pass (each against drawing straight
     * to the screen); how the frame time grows with triangles at a fixed number of draw calls, and with draw calls at fixed triangles;
     * photo mode passes a second on the whole building.
     */
    async benchLimits(step) {
      const gl = renderer.getContext(), px = new Uint8Array(4), out = {};
      const keep = { style, level, autoQ, p: camera.position.clone(), t: controls.target.clone(), rot: controls.autoRotate };
      const fin = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const time = (fn, n = 8) => { for (let i = 0; i < 2; i++) { fn(); fin(); } const t0 = performance.now(); for (let i = 0; i < n; i++) { fn(); fin(); } return Math.round((performance.now() - t0) / n * 10) / 10; };
      const pause = () => new Promise(r => setTimeout(r, 40));
      autoQ = false; controls.autoRotate = false; benching = true;
      const made = [];
      try {
        style = 'showcase'; level = 2; applyStyle();
        camera.position.set(-128, 34, -52); controls.target.set(-60, 30, -34); controls.update(); await pause();
        // 0. fg-49: the Showcase surface shader, full against cheap, at the tier's sharpness and at the moving one
        step && step('surface shader');
        {
          const frame = () => { renderer.setRenderTarget(null); renderer.render(scene, camera); }, sz = new THREE.Vector2();
          const row = (what, cheap, k) => { cheapOn = cheap; applyQuality(); renderer.setPixelRatio(Math.max(.5, basePR() * k)); resize(); const ms = time(frame); renderer.getDrawingBufferSize(sz); return { what, ms, px: sz.x + 'x' + sz.y }; };
          out.showcase = [row('full shader, tier sharpness', false, 1), row('cheap shader, tier sharpness', true, 1), row('full shader, moving sharpness', false, .6), row('cheap shader, moving sharpness', true, .6)];
          out.showcase.forEach(r => { r.amb = !!amb.ok; });
          cheapOn = true; applyQuality();
        }
        // 1. the facade light
        step && step('facade light');
        { const t = new Date(); t.setHours(15, 0, 0, 0); facadeTestSun = sunDir(t); }
        while (facade.busy) await pause();
        facade.sunKey = '?'; await facadeAsk();
        out.facadeBake = { ms: facade.ms, kinds: facade.recs.size, corners: [...facade.recs.values()].reduce((a, r) => a + r.samples.length / 6, 0), workers: Math.max(1, Math.min(7, (navigator.hardwareConcurrency || 4) - 1)), err: facade.err || '' };
        // 2. full-screen passes
        step && step('bloom and shading passes');
        const size = renderer.getDrawingBufferSize(new THREE.Vector2()), W = size.x, H = size.y;
        const rtOpt = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
        // the screen is drawn with 4x smoothing of edges, so the off-screen picture gets the same (a second one, without, carries the depth the shading pass reads)
        const aa = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0);
        const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, samples: aa }); made.push(rt);
        const rtD = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthTexture: new THREE.DepthTexture(W, H) }); made.push(rtD);
        const oc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), qs = new THREE.Scene(); qs.add(quad); made.push(quad.geometry);
        const vs = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
        const sm = (fs, uniforms) => { const m = new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false }); made.push(m); return m; };
        const pass = (mat, target) => { quad.material = mat; renderer.setRenderTarget(target); renderer.render(qs, oc); };
        const outTail = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';
        const copy = sm('uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor = texture2D(t, vUv); ' + outTail + ' }', { t: { value: rt.texture } });
        const bright = sm('uniform sampler2D t; varying vec2 vUv; void main(){ vec3 c = texture2D(t, vUv).rgb; float l = dot(c, vec3(.2126,.7152,.0722)); gl_FragColor = vec4(c * smoothstep(1.0, 1.6, l), 1.0); }', { t: { value: rt.texture } });
        const blur = sm('uniform sampler2D t; uniform vec2 d; varying vec2 vUv; void main(){ vec3 c = texture2D(t, vUv).rgb * .227; c += (texture2D(t, vUv + d * 1.385).rgb + texture2D(t, vUv - d * 1.385).rgb) * .316; c += (texture2D(t, vUv + d * 3.231).rgb + texture2D(t, vUv - d * 3.231).rgb) * .07; c += (texture2D(t, vUv + d * 5.1).rgb + texture2D(t, vUv - d * 5.1).rgb) * .02; c += (texture2D(t, vUv + d * 7.0).rgb + texture2D(t, vUv - d * 7.0).rgb) * .005; gl_FragColor = vec4(c, 1.0); }', { t: { value: null }, d: { value: new THREE.Vector2() } });
        const add = sm('uniform sampler2D t; uniform sampler2D b; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(t, vUv).rgb + texture2D(b, vUv).rgb * .6, 1.0); ' + outTail + ' }', { t: { value: rt.texture }, b: { value: null } });
        const ao = sm(`uniform sampler2D dep; uniform vec2 px; uniform float near; uniform float far; varying vec2 vUv;
          float lin(vec2 uv){ float z = texture2D(dep, uv).x * 2.0 - 1.0; return 2.0 * near * far / (far + near - z * (far - near)); }
          void main(){ float d0 = lin(vUv), occ = 0.0; for (int i = 0; i < 12; i++) { float a = float(i) * 2.399963, r = (float(i) + 1.0) * 2.2; float d = lin(vUv + vec2(cos(a), sin(a)) * r * px); occ += clamp((d0 - d) / max(0.02 * d0, 0.05), 0.0, 1.0) * step(d0 - d, d0 * 0.08); } gl_FragColor = vec4(vec3(1.0 - occ / 12.0), 1.0); }`, { dep: { value: rtD.depthTexture }, px: { value: new THREE.Vector2(1 / W, 1 / H) }, near: { value: camera.near }, far: { value: camera.far } });
        const mul = sm('uniform sampler2D t; uniform sampler2D b; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(t, vUv).rgb * texture2D(b, vUv).r, 1.0); ' + outTail + ' }', { t: { value: rtD.texture }, b: { value: null } });
        const tm = renderer.toneMapping;
        const sceneToRt = () => { renderer.setRenderTarget(rt); renderer.render(scene, camera); };
        const post = [];
        post.push({ what: 'straight to the screen (as the app does)', ms: time(() => { renderer.setRenderTarget(null); renderer.render(scene, camera); }) });
        post.push({ what: 'through an off-screen picture, no effect', ms: time(() => { sceneToRt(); pass(copy, null); }) });
        for (const [nm, k] of [['full size', 1], ['half size', .5], ['quarter size', .25]]) {
          const a = new THREE.WebGLRenderTarget(Math.max(2, W * k | 0), Math.max(2, H * k | 0), rtOpt), b = new THREE.WebGLRenderTarget(Math.max(2, W * k | 0), Math.max(2, H * k | 0), rtOpt); made.push(a, b);
          post.push({ what: 'bloom at ' + nm, ms: time(() => { sceneToRt(); pass(bright, a); blur.uniforms.t.value = a.texture; blur.uniforms.d.value.set(1 / a.width, 0); pass(blur, b); blur.uniforms.t.value = b.texture; blur.uniforms.d.value.set(0, 1 / a.height); pass(blur, a); add.uniforms.b.value = a.texture; pass(add, null); }), px: a.width + 'x' + a.height });
        }
        { const a = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false }); made.push(a);
          post.push({ what: 'ambient occlusion pass (12 taps, no edge smoothing)', ms: time(() => { renderer.setRenderTarget(rtD); renderer.render(scene, camera); pass(ao, a); mul.uniforms.b.value = a.texture; pass(mul, null); }), px: W + 'x' + H }); }
        renderer.setRenderTarget(null); renderer.toneMapping = tm;
        post.forEach(p => { p.px = p.px || W + 'x' + H; p.extraMs = Math.round((p.ms - post[0].ms) * 10) / 10; });
        out.post = post;
        // 3. triangles against draw calls: a lit, tiled sheet that always covers the same part of the screen
        step && step('triangles and draw calls');
        const sc = new THREE.Scene(); sc.background = new THREE.Color(0x8899aa); sc.add(new THREE.HemisphereLight(0xffffff, 0x556655, 1)); const dl = new THREE.DirectionalLight(0xffffff, 2); dl.position.set(3, 5, 4); sc.add(dl);
        const cam2 = new THREE.PerspectiveCamera(38, camera.aspect, 1, 800); cam2.position.set(0, 90, 120); cam2.lookAt(0, 0, 0);
        const smat = new THREE.MeshStandardMaterial({ color: 0xd8d4c8, roughness: .8 }); made.push(smat);
        const sheet = (meshes, trisTotal) => {
          const g = new THREE.Group(), cols = Math.ceil(Math.sqrt(meshes * 1.6)), rows = Math.ceil(meshes / cols), seg = Math.max(1, Math.round(Math.sqrt(trisTotal / meshes / 2)));
          const geo = new THREE.PlaneGeometry(160 / cols, 100 / rows, seg, seg); geo.rotateX(-Math.PI / 2);
          for (let i = 0; i < meshes; i++) { const m = new THREE.Mesh(geo, smat); m.frustumCulled = false; m.position.set((i % cols + .5) * 160 / cols - 80, 0, (Math.floor(i / cols) + .5) * 100 / rows - 50); g.add(m); }
          sc.add(g);
          const ms = time(() => { renderer.setRenderTarget(null); renderer.render(sc, cam2); }, 6), i = renderer.info.render;
          const row = { ms, calls: i.calls, tris: i.triangles };
          sc.remove(g); geo.dispose(); return row;
        };
        out.trisSweep = [40000, 160000, 640000, 1600000].map(t => sheet(20, t));
        out.callsSweep = [20, 100, 400, 1200].map(n => sheet(n, 160000));
        // 4. photo mode on the whole building
        step && step('photo mode, whole building');
        try {
          const t0 = performance.now(); bPhoto = 'off'; photoErr = ''; photoEnvKey = '';
          const { createPhoto } = await import('./rphoto.js');
          photo = photo || await createPhoto(renderer, { kind: 'building', scale: photoScale(), textureSize: 512, bounces: 4 });
          const d = fSun(), a = sunAngles(d.x, d.y, d.z, 2), { skyPicture } = await import('./rbaker.js'), pic = await skyPicture(a);
          if (photoEnv) photoEnv.dispose(); photoEnv = withSun(makeSky(a), pic.data, pic.w, pic.h); photoEnvKey = '';
          const t1 = performance.now(), { timePhoto } = await import('./rphoto.js');
          const r = await timePhoto(photo, tracePrep, fin, 8000), k = photoScale();
          out.photoBuilding = { loadMs: Math.round(t1 - t0), ...r, px: Math.floor(size.x * k) + 'x' + Math.floor(size.y * k) };
        } catch (e) { out.photoBuilding = { err: e.message }; }
        ptStale = true; bPhoto = 'off';
      } catch (e) { out.err = e.message; } finally {
        made.forEach(x => { try { if (x.depthTexture) x.depthTexture.dispose(); x.dispose(); } catch (e) { /* gone */ } });
        renderer.setRenderTarget(null);
        facadeTestSun = null; benching = false;
        style = keep.style; level = keep.level; autoQ = keep.autoQ; applyStyle();
        camera.position.copy(keep.p); controls.target.copy(keep.t); controls.autoRotate = keep.rot; poke();
        facadeAsk();
      }
      return out;
    },
    /** For tests: why the picture is or isn't in its sharp still mode. */
    stillInfo() { return { cam: camera.position.toArray().map(v => +v.toFixed(2)), target: controls.target.toArray().map(v => +v.toFixed(2)), sharp, sinceMove: Math.round(performance.now() - lastPoke), turning: controls.autoRotate, flying: !!fly, pr: renderer.getPixelRatio(), mv, cheap: cheapOn, amb: amb.ok }; },
    /** For tests: how many visible meshes each top-level group holds (draw-call budget). */
    census() {
      const out = {};
      scene.children.forEach((g, i) => {
        let n = 0, inst = 0;
        g.traverse(o => { if ((o.isMesh || o.isLine || o.isPoints) && o.visible) { n++; if (o.isInstancedMesh) inst++; } });
        const nm = g.name || (g.isGroup ? 'group' + i : g.type + i);
        out[nm] = { meshes: n, instanced: inst, kids: g.children.length };
      });
      return out;
    },
    /** Put the camera somewhere (for stills and tests). */
    lookFrom(p, t) { controls.autoRotate = false; lastTouch = performance.now() + 1e9; camera.position.set(p[0], p[1], p[2]); controls.target.set(t[0], t[1], t[2]); poke(); },
    resetView() { flyTo(new THREE.Vector3(0, 18, 0), new THREE.Vector3(-250, 210, 300)); },
    /** A still of the building with this unit picked out, as a JPEG data URL. */
    snapshot(u) {
      const keepSel = selected, keepT = controls.target.clone(), keepP = camera.position.clone(), keepView = viewMode;
      selected = u; viewMode = 'status'; rebuild();
      const s = unitSpots[u];
      if (s) { controls.target.set(s.x, s.y, s.z); camera.position.set(s.x + s.nx * 140 + s.nz * 60, s.y + 70, s.z + s.nz * 140 - s.nx * 60); }
      const w = 900, h = 600, pr = renderer.getPixelRatio();
      renderer.setPixelRatio(1); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); camera.lookAt(controls.target);
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL('image/jpeg', .9);
      selected = keepSel; viewMode = keepView; controls.target.copy(keepT); camera.position.copy(keepP);
      renderer.setPixelRatio(pr); rebuild(); resize();
      return url;
    },
  };
}
