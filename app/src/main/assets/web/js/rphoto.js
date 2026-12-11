// fg-48 realism: photo mode. While the camera rests, the picture is refined by tracing light paths on the graphics chip
// (three-gpu-pathtracer), a few screen tiles a frame so the page stays responsive, and shown through a smoothing pass.
// The moment the camera moves the caller goes back to the fast view. The path tracer is only loaded when first needed.
import * as THREE from '../vendor/three.module.js';

// three r160 scenes have no environment / background rotation yet; the path tracer reads them
if (!('environmentRotation' in THREE.Scene.prototype)) {
  THREE.Scene.prototype.environmentRotation = new THREE.Euler(); THREE.Scene.prototype.backgroundRotation = new THREE.Euler(); THREE.Scene.prototype.environmentIntensity = 1;
}
let lib = null;
const load = () => lib || (lib = import('../vendor/three-gpu-pathtracer.module.js'));
/** Tiles a side remembered per kind of view, so the second time starts at the size this chip managed. */
const learned = {};

/**
 * createPhoto(renderer, { kind, scale, bounces, textureSize, maxSamples })
 *   .prepare(scene, camera)  build the traced copy of the scene (call again when the scene itself changes)
 *   .moved()                 the camera moved: start over on the next step
 *   .step()                  trace one tile; returns samples so far
 *   .draw()                  put the traced picture on the canvas (smoothed)
 */
export async function createPhoto(renderer, { kind = 'close', scale = 1, bounces = 5, textureSize = 1024, maxSamples = 300 } = {}) {
  const gl = renderer.getContext();
  if (!renderer.capabilities.isWebGL2 || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) throw new Error('this graphics chip cannot draw to the picture format photo mode needs');
  const { WebGLPathTracer, DenoiseMaterial, FullScreenQuad } = await load();
  const pt = new WebGLPathTracer(renderer);
  let tiles = learned[kind] || 3;
  pt.tiles.set(tiles, tiles);
  pt.bounces = bounces; pt.transmissiveBounces = 8; pt.filterGlossyFactor = 0.5;
  pt.renderDelay = 0; pt.minSamples = 0; pt.fadeDuration = 0; pt.dynamicLowRes = false; pt.rasterizeScene = false; pt.renderToCanvas = false;
  pt.renderScale = scale; pt.textureSize.set(textureSize, textureSize);
  const dn = new DenoiseMaterial({ map: null, sigma: 2.6, threshold: 0.045, kSigma: 1.0, transparent: true, premultipliedAlpha: true });
  dn.toneMapped = true;
  const quad = new FullScreenQuad(dn);
  let ready = false, lastT = 0, slow = 0, quick = 0, whole = 0;
  return {
    get samples() { return ready ? pt.samples : 0; },
    get tiles() { return tiles; },
    maxSamples,
    prepare(scene, camera) {
      // a fresh scene reader each time: 0.0.23 keeps each mesh's material numbers from the last scene, and they go stale when
      // meshes come and go (hedges turned up with the water's material)
      pt._generator = new pt._generator.constructor();
      pt.setScene(scene, camera); ready = true; lastT = 0;
    },
    moved() { if (ready) pt.updateCamera(); lastT = 0; },
    setScale(s) { pt.renderScale = s; pt.reset(); },
    step() {
      if (!ready) return 0;
      const now = performance.now();
      // keep each step short: more, smaller tiles when a step takes long; fewer when there is room (changed between whole samples)
      if (lastT) { const dt = now - lastT; if (dt > 180) { slow++; quick = 0; } else if (dt < 45) { quick++; slow = 0; } else slow = quick = 0; }
      lastT = now;
      const w = Math.floor(pt.samples + 1e-6);
      if (w !== whole) {
        whole = w;
        if (slow >= 2 && tiles < 8) { tiles++; slow = 0; } else if (quick >= tiles * tiles * 2 && tiles > 1) { tiles--; quick = 0; }
        if (pt.tiles.x !== tiles) { pt.tiles.set(tiles, tiles); learned[kind] = tiles; }
      }
      if (pt.samples < maxSamples) pt.renderSample();
      return pt.samples;
    },
    draw() {
      if (!ready) return;
      dn.map = pt.target.texture;
      const ac = renderer.autoClear;
      renderer.setRenderTarget(null); renderer.autoClear = false; renderer.clear(); quad.render(renderer); renderer.autoClear = ac;
    },
    dispose() { try { quad.dispose(); dn.dispose(); pt._pathTracer.dispose(); pt._lowResPathTracer.dispose(); } catch (e) { /* already gone */ } },
  };
}
