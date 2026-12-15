// fg-48 realism: photo mode. While the camera rests, the picture is refined by tracing light paths on the graphics chip
// (three-gpu-pathtracer), a few screen tiles a frame so the page stays responsive, and shown through a smoothing pass.
// The moment the camera moves the caller goes back to the fast view. The path tracer is only loaded when first needed.
// fg-49: two stages. A quick picture at half size first (a quarter of the pixels, so it is up in a moment), kept on screen
// while the full-size picture gathers its first passes, then the full-size one takes over and keeps refining.
import * as THREE from '../vendor/three.module.js';

// three r160 scenes have no environment / background rotation yet; the path tracer reads them
if (!('environmentRotation' in THREE.Scene.prototype)) {
  THREE.Scene.prototype.environmentRotation = new THREE.Euler(); THREE.Scene.prototype.backgroundRotation = new THREE.Euler(); THREE.Scene.prototype.environmentIntensity = 1;
}
let lib = null;
/** Fetch the path tracer ahead of time (the close-up calls this as it opens). */
export const preload = () => lib || (lib = import('../vendor/three-gpu-pathtracer.module.js'));
/** Tiles a side remembered per kind of view, so the second time starts at the size this chip managed. */
const learned = {}, learnedLow = {};
const LOW_SHOW = 5, LOW_END = 14, FULL_SHOW = 4;
// fg-58 (Daniel, 12/15: "not responding" in the close-up): on the tablet the WebView draws on the app's own drawing thread, so one long
// burst of tracing holds up the whole app and Android offers to close it. Each step is timed from the frame it was drawn on; a slow
// step gets smaller tiles at once (not only between whole passes) and a rest of about its own length before the next, so the tablet
// is never kept busy back to back. Two steps over GIVE_UP ms and photo mode stops for this kind of view until the app is opened again.
const SLOW = 150, DANGER = 400, GIVE_UP = 2500, MAX_TILES = 12;
const gaveUp = {};

/**
 * createPhoto(renderer, { kind, scale, bounces, textureSize, maxSamples })
 *   .prepare(scene, camera)  build the traced copy of the scene (call again when the scene itself changes); its shaders
 *                            compile in the background from here on
 *   .moved()                 the camera moved: start over on the next step
 *   .step()                  trace one tile
 *   .shown                   is there a picture worth putting up?   .draw() puts it on the canvas (smoothed)
 *   .label                   what to tell the person (quick picture, or passes so far)
 */
export async function createPhoto(renderer, { kind = 'close', scale = 1, bounces = 5, textureSize = 1024, maxSamples = 300 } = {}) {
  const gl = renderer.getContext();
  if (!renderer.capabilities.isWebGL2 || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) throw new Error('this graphics chip cannot draw to the picture format photo mode needs');
  const { WebGLPathTracer, DenoiseMaterial, FullScreenQuad } = await preload();
  const pt = new WebGLPathTracer(renderer);
  let tiles = learned[kind] || 3;
  pt.bounces = bounces; pt.transmissiveBounces = 8; pt.filterGlossyFactor = 0.5;
  pt.renderDelay = 0; pt.minSamples = 0; pt.fadeDuration = 0; pt.dynamicLowRes = false; pt.rasterizeScene = false; pt.renderToCanvas = false;
  pt.textureSize.set(textureSize, textureSize);
  const dn = new DenoiseMaterial({ map: null, sigma: 2.6, threshold: 0.045, kSigma: 1.0, transparent: true, premultipliedAlpha: true });
  dn.toneMapped = true;
  const quad = new FullScreenQuad(dn);
  // the quick picture, kept (smoothed, not yet tone mapped) while the full-size one starts
  const copy = new THREE.ShaderMaterial({
    uniforms: { map: { value: null } }, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
  });
  const copyQuad = new FullScreenQuad(copy);
  let held = null, heldOk = false, phase = 'low', ready = false, lastT = 0, slow = 0, quick = 0, whole = 0;
  let lowTiles = learnedLow[kind] || 2, stepAt = 0, restUntil = 0, worst = 0, huge = 0;
  const startLow = () => { phase = 'low'; heldOk = false; pt.renderScale = scale * .5; pt.tiles.set(lowTiles, lowTiles); pt.reset(); lastT = 0; restUntil = 0; };
  function hold() {
    const w = pt.target.width, h = pt.target.height;
    if (!held || held.width !== w || held.height !== h) { if (held) held.dispose(); held = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }); }
    dn.map = pt.target.texture;
    const rt = renderer.getRenderTarget(), ac = renderer.autoClear;
    renderer.setRenderTarget(held); renderer.autoClear = true; quad.render(renderer); renderer.setRenderTarget(rt); renderer.autoClear = ac;
    heldOk = true;
  }
  return {
    get samples() { return ready ? pt.samples : 0; },
    get tiles() { return tiles; },
    get phase() { return phase; },
    get compiling() { return ready && pt.isCompiling; },
    get shown() { return ready && (phase === 'low' ? pt.samples >= LOW_SHOW : heldOk || pt.samples >= FULL_SHOW); },
    get done() { return ready && phase === 'full' && pt.samples >= maxSamples; },
    /** too slow on this chip: the caller switches photo mode off (and says why) */
    get gaveUp() { return gaveUp[kind] || ''; },
    get worst() { return Math.round(worst); },
    get label() { return !ready || pt.isCompiling ? 'Photo mode: getting ready…' : phase === 'low' || pt.samples < FULL_SHOW ? 'Photo mode: quick picture, sharpening…' : 'Photo mode · ' + Math.floor(pt.samples) + ' passes'; },
    maxSamples,
    prepare(scene, camera) {
      // a fresh scene reader each time: 0.0.23 keeps each mesh's material numbers from the last scene, and they go stale when
      // meshes come and go (hedges turned up with the water's material)
      pt._generator = new pt._generator.constructor();
      pt.setScene(scene, camera); ready = true; startLow();
    },
    moved() { if (!ready) return; pt.updateCamera(); startLow(); },
    setScale(s) { if (s === scale) return; scale = s; if (ready) startLow(); },
    step() {
      if (!ready || gaveUp[kind]) return ready ? pt.samples : 0;
      let now = performance.now();
      if (stepAt) {
        // what the last step cost: the time from drawing it to this frame (the chip finishing it)
        const cost = now - stepAt; stepAt = 0;
        if (cost > worst) worst = cost;
        if (cost > GIVE_UP && ++huge >= 2) { gaveUp[kind] = 'a single step took ' + Math.round(cost / 100) / 10 + ' s on this graphics chip'; return pt.samples; }
        restUntil = cost > SLOW ? now + Math.min(2000, cost) : 0;
        if (cost > DANGER) {
          if (phase === 'low' && lowTiles < MAX_TILES) { lowTiles = Math.min(MAX_TILES, lowTiles + (cost > 1000 ? 2 : 1)); learnedLow[kind] = lowTiles; pt.tiles.set(lowTiles, lowTiles); }
          if (phase === 'full' && tiles < MAX_TILES) { tiles = Math.min(MAX_TILES, tiles + (cost > 1000 ? 2 : 1)); learned[kind] = tiles; pt.tiles.set(tiles, tiles); slow = 0; }
        }
      }
      if (now < restUntil) return pt.samples;   // let the tablet breathe
      if (phase === 'low') {
        if (pt.samples >= LOW_END) { hold(); phase = 'full'; pt.renderScale = scale; pt.tiles.set(tiles, tiles); pt.reset(); lastT = 0; whole = 0; }
        pt.renderSample(); stepAt = performance.now();
        return pt.samples;
      }
      now = performance.now();
      // keep each step short: more, smaller tiles when a step takes long; fewer when there is room (changed between whole passes)
      if (lastT) { const dt = now - lastT; if (dt > 180) { slow++; quick = 0; } else if (dt < 45) { quick++; slow = 0; } else slow = quick = 0; }
      lastT = now;
      const w = Math.floor(pt.samples + 1e-6);
      if (w !== whole) {
        whole = w;
        if (slow >= 2 && tiles < MAX_TILES) { tiles++; slow = 0; } else if (quick >= tiles * tiles * 2 && tiles > 1) { tiles--; quick = 0; }
        if (pt.tiles.x !== tiles) { pt.tiles.set(tiles, tiles); learned[kind] = tiles; }
      }
      if (pt.samples < maxSamples) { pt.renderSample(); stepAt = performance.now(); }
      return pt.samples;
    },
    draw() {
      if (!ready) return;
      const ac = renderer.autoClear;
      renderer.setRenderTarget(null); renderer.autoClear = false; renderer.clear();
      if (phase === 'full' && pt.samples < FULL_SHOW && heldOk) { copy.uniforms.map.value = held.texture; copyQuad.render(renderer); }
      else { dn.map = pt.target.texture; quad.render(renderer); }
      renderer.autoClear = ac;
    },
    dispose() { try { quad.dispose(); dn.dispose(); copyQuad.dispose(); copy.dispose(); if (held) held.dispose(); pt._pathTracer.dispose(); pt._lowResPathTracer.dispose(); } catch (e) { /* already gone */ } },
  };
}

/**
 * Tablet test: how long until a picture is up, and how fast it refines. prep() builds the traced scene; fin() waits for the chip.
 * firstMs = from nothing to the first (quick) picture, shaders included; againMs = the same after the camera has moved;
 * fullMs = from that move until the full-size picture takes over; perS = full-size passes a second.
 */
export async function timePhoto(photo, prep, fin, ms = 8000) {
  const tick = () => new Promise(r => setTimeout(r, 0)), now = () => performance.now();
  const until = async (cond, limit) => { const t = now(); let n = 0; while (!cond() && now() - t < limit) { photo.step(); fin(); if (++n % 2 === 0 || photo.compiling) await tick(); } return Math.round(now() - t); };
  const t0 = now(); prep(); const prepMs = Math.round(now() - t0);
  const firstMs = prepMs + await until(() => photo.shown, 180000);
  photo.moved();
  const againMs = await until(() => photo.shown, 60000);
  const fullMs = againMs + await until(() => photo.phase === 'full' && photo.samples >= 4, 120000);
  const s0 = photo.samples, t1 = now(); let n = 0;
  while (now() - t1 < ms && !photo.done) { photo.step(); fin(); if (++n % 4 === 0) await tick(); }
  const sec = (now() - t1) / 1000;
  return { prepMs, firstMs, againMs, fullMs, passes: Math.round(photo.samples * 100) / 100, perS: Math.round((photo.samples - s0) / sec * 100) / 100, stepMs: Math.round(sec * 1000 / Math.max(1, n)), tiles: photo.tiles };
}
