// The full tablet test (Settings): measures this tablet once, so the model, video and storage settings can be chosen from
// numbers. It changes no setting. The result is kept in S.tabletTest (so it rides in the Drive backup) and sent to Drive
// "App sync/Frame Grabber tablet test.json".
import { S, save, logEvent, queueDrive } from './state.js';
import { N, onNative, nativeInfo } from './native.js';
import { SYNC_FOLDER } from './sync.js';

let running = false, line = '', heard = null;
export const testRunning = () => running;
export const testLine = () => line;
onNative('ttest', t => { if (heard) heard(String(t)); });

function gpu() {
  const o = {};
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return { webgl2: false };
    const dbg = gl.getExtension('WEBGL_debug_renderer_info'), an = gl.getExtension('EXT_texture_filter_anisotropic');
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    Object.assign(o, {
      webgl2: true,
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      version: gl.getParameter(gl.VERSION),
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE), maxCube: gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE),
      maxRenderbuffer: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), maxSamples: gl.getParameter(gl.MAX_SAMPLES),
      maxTextureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS), maxAniso: an ? gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0,
      highp: hp ? hp.precision : 0, ext: gl.getSupportedExtensions(),
    });
    const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
  } catch (e) { o.err = e.message; }
  return o;
}

async function webgpu() {
  if (!navigator.gpu) return { has: false };
  try {
    const a = await navigator.gpu.requestAdapter();
    if (!a) return { has: true, adapter: false };
    const i = a.info || (a.requestAdapterInfo ? await a.requestAdapterInfo() : {});
    return { has: true, adapter: true, vendor: i.vendor || '', architecture: i.architecture || '', device: i.device || '', description: i.description || '',
      fallback: !!a.isFallbackAdapter, features: [...a.features], maxTexture: a.limits.maxTextureDimension2D };
  } catch (e) { return { has: true, err: e.message }; }
}

const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what + ' did not answer in ' + Math.round(ms / 1000) + ' s')), ms))]);
const part = async (R, key, fn) => { const t0 = Date.now(); try { R[key] = await fn(); } catch (e) { R[key] = { err: e.message }; } R.took[key] = Math.round((Date.now() - t0) / 100) / 10; };

/** The videos the video part reads: one iPhone HDR video at 1080p and one at 4K, when the library has them. */
function pickVideos() {
  const all = Object.values(S.videos || {}).filter(v => !v.trashed && !v.dupOf && v.uri && (v.duration || 0) > 20000);
  const short = v => Math.min(v.w || 0, v.h || 0);
  const hdr = all.filter(v => v.hdr || v.needsCopy);
  const pool = hdr.length ? hdr : all;
  const hd = pool.find(v => short(v) >= 1000 && short(v) < 2000), uhd = pool.find(v => short(v) >= 2000);
  const out = [hd, uhd].filter(Boolean);
  return out.length ? out : pool.slice(0, 1);
}

function library() {
  const o = {};
  Object.values(S.videos || {}).forEach(v => {
    if (v.trashed || v.dupOf) return;
    const s = Math.min(v.w || 0, v.h || 0);
    const k = (v.vcodec || 'not read yet').replace('video/', '') + (v.hdr ? ' HDR' : '') + ' ' + (s >= 2000 ? '4K' : s >= 1000 ? '1080p' : s ? s + 'p' : '?') + ' ' + (v.fps ? Math.round(v.fps) + 'fps' : '');
    o[k] = (o[k] || 0) + 1;
  });
  return o;
}

/** fg-48: a standard balcony close-up, off screen: how long the light takes, a frame of the fast view, photo mode passes a second. */
async function closeupBench(say) {
  const { createUnitView } = await import('./unitview.js');
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${innerWidth}px;height:${innerHeight}px;opacity:0;pointer-events:none;z-index:-1`;
  document.body.appendChild(host);
  const bal = (S.settings.balconyTypes || [])[0] || { width: 14, depth: 6, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 2 };
  let view = null; const out = {};
  try {
    view = createUnitView(host, { unit: '', drop: null, balcony: bal, unitWidth: 14, bench: true, noKeep: true });
    const b = await within(view.whenBaked, 10 * 60000, 'The light');
    out.bake = b; out.cores = view.info().workers;
    await new Promise(r => setTimeout(r, 300));
    say('the fast view'); out.fast = view.timeFast(20);
    // fg-49: the same view at half sharpness, and at the sharpness the moving view settles on when it aims for 16 ms
    out.fastHalf = view.timeFast(20, .5); out.moving = view.timeMoving(12);
    say('photo mode');
    try { out.photo = await within(view.timePhoto(8000), 5 * 60000, 'Photo mode'); } catch (e) { out.photo = { err: e.message }; }
  } finally { try { view && view.dispose(); } catch (e) { /* gone */ } host.remove(); }
  return out;
}

/** Runs every part and returns the result. say(text) hears each step; bld is the building model (window.__bld). */
export async function runTabletTest(say, bld) {
  if (running) throw new Error('The test is already running');
  running = true;
  const tell = t => { line = t; try { say && say(t); } catch (e) { /* the card may be gone */ } };
  const R = { v: 1, app: nativeInfo().version || '', at: new Date().toISOString(), took: {} };
  const t00 = Date.now();
  let lock = null;
  try { lock = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) { /* the screen may dim: the video part keeps going anyway */ }
  try {
    tell('The tablet itself');
    await part(R, 'device', () => N.tabletTest('device'));
    R.page = { ua: navigator.userAgent, dpr: window.devicePixelRatio, cores: navigator.hardwareConcurrency || 0, memGb: navigator.deviceMemory || 0, win: innerWidth + 'x' + innerHeight };
    tell('The graphics chip');
    R.gpu = gpu();
    await part(R, 'webgpu', webgpu);
    tell('Video decoders and encoders');
    await part(R, 'codecs', () => N.tabletTest('codecs'));
    tell('Storage speed');
    await part(R, 'storage', () => within(N.tabletTest('storage'), 180000, 'Storage'));
    tell('Listing your video folders');
    await part(R, 'listing', async () => {
      const out = [];
      for (const src of S.settings.sources || []) {
        const t0 = Date.now();
        try { const l = await within(N.listVideos(src.tree), 120000, 'Listing'); out.push({ name: src.name || '', videos: l.length, ms: Date.now() - t0 }); }
        catch (e) { out.push({ name: src.name || '', err: e.message }); }
      }
      return out;
    });
    tell('Google Drive');
    const d = S.settings.drive || {};
    if (d.root) await part(R, 'drive', () => within(N.tabletTest('drive', { email: d.root.account || d.active || '', root: d.root.id }), 240000, 'Drive'));
    else R.drive = { err: 'Drive is not connected' };
    // the model first, while the tablet is still cool: the video part heats it up
    if (bld && bld.bench) {
      tell('The 3D model');
      await part(R, 'model', () => bld.bench(t => tell('The 3D model: ' + t)));
    } else R.model = { err: 'the model was not open' };
    // fg-48: the numbers behind the realism choices (light bake, close-up, photo mode, full-screen passes, triangles against draw calls)
    tell('The close-up: working out the light');
    await part(R, 'closeup', () => closeupBench(t => tell('The close-up: ' + t)));
    if (bld && bld.benchLimits) {
      tell('The 3D model: limits');
      await part(R, 'limits', () => within(bld.benchLimits(t => tell('The 3D model: ' + t)), 10 * 60000, 'The limits part'));
    }
    R.library = library();
    R.videos = [];
    for (const v of pickVideos()) {
      const short = Math.min(v.w || 0, v.h || 0), label = (short >= 2000 ? '4K' : short >= 1000 ? '1080p' : short + 'p') + ' ' + Math.round(v.fps || 60) + ' a second';
      tell('Video (' + label + ')');
      heard = t => tell('Video (' + label + '): ' + t);
      const row = { name: v.name, w: v.w, h: v.h, fps: v.fps || 0, durS: Math.round((v.duration || 0) / 1000), hdr: !!v.hdr, vcodec: v.vcodec || '' };
      const t0 = Date.now();
      try { row.test = await within(N.tabletTest('video', { uri: v.uri, durMs: v.duration || 0, fps: v.fps || 60 }), 45 * 60000, 'The video part'); }
      catch (e) { row.err = e.message; }
      row.tookS = Math.round((Date.now() - t0) / 1000);
      heard = null;
      R.videos.push(row);
    }
    const tv = pickVideos()[0];
    if (tv) {
      tell('Reading a unit tag');
      await part(R, 'tag', async () => { const r = await within(N.scanTag(tv.uri, tv.duration || 0, []), 180000, 'Tag reading'); return { found: !!(r && r.unit), how: (r && r.src) || '' }; });
    }
  } finally {
    running = false; heard = null; line = '';
    try { lock && lock.release(); } catch (e) { /* nothing to let go */ }
  }
  R.tookMin = Math.round((Date.now() - t00) / 6000) / 10;
  S.tabletTest = R; save(true);
  logEvent('test', 'tablet test: ' + summary(R).join(' | '));
  try {
    const rel = await N.writeText('sync/Frame Grabber tablet test.json', JSON.stringify(R));
    R.sent = await queueDrive(rel, 'Frame Grabber tablet test.json', 'text/plain', [SYNC_FOLDER]);
  } catch (e) { R.sent = false; }
  save();
  return R;
}

const fx = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toString();

/** The result in a few plain lines, for the Settings card and the log. */
export function summary(R) {
  const L = [];
  const dv = R.device || {};
  if (dv.model) L.push(`Tablet: ${dv.maker || ''} ${dv.model}${dv.soc ? ' · chip ' + (dv.socMaker || '') + ' ' + dv.soc : ''}${dv.ramGb ? ' · ' + dv.ramGb + ' GB memory' : ''} · Android ${dv.android || '?'}`);
  if (R.gpu && R.gpu.renderer) L.push(`Graphics: ${R.gpu.renderer}${R.webgpu && R.webgpu.adapter ? ' · WebGPU available' : ' · no WebGPU'}`);
  if (Array.isArray(R.model)) {
    const m = (what, view) => R.model.find(r => r.what === what && r.view === view);
    const sh = m('showcase high', 'close'), ns = m('showcase high, no shadows', 'close'), lo = m('showcase low', 'close');
    if (sh) L.push(`Model: showcase at high quality takes ${fx(sh.ms)} ms a frame up close (${Math.round(1000 / sh.ms)} a second)${ns ? `, ${fx(ns.ms)} ms without shadows` : ''}${lo ? `, ${fx(lo.ms)} ms at low quality` : ''}`);
  }
  const cu = R.closeup;
  if (cu && cu.bake && cu.bake.full) L.push(`Close-up light: worked out in ${fx(cu.bake.full.ms / 1000)} s on ${cu.bake.full.workers} core${cu.bake.full.workers === 1 ? '' : 's'} (${fx(cu.bake.full.rays / 1e6)} million rays)${cu.bake.quick ? `, first look after ${fx(cu.bake.quick.ms / 1000)} s` : ''}`);
  else if (cu && (cu.err || (cu.bake && cu.bake.err))) L.push('Close-up light: ' + (cu.err || cu.bake.err));
  if (cu && cu.fast) L.push(`Close-up fast view: ${fx(cu.fast.ms)} ms a frame (${Math.round(1000 / Math.max(.1, cu.fast.ms))} a second) at ${cu.fast.px}, ${cu.fast.calls} draw calls`);
  if (cu && cu.moving) L.push(`Close-up while moving: ${fx(cu.moving.ms)} ms a frame at ${cu.moving.px}${cu.fast ? ` (was ${fx(cu.fast.ms)} ms at full sharpness; full sharpness comes back when it rests)` : ''}`);
  const lm = R.limits, pb = lm && lm.photoBuilding;
  if (lm && Array.isArray(lm.showcase) && lm.showcase.length === 4) {
    const [a, b, c, d] = lm.showcase;
    L.push(`Showcase high, surface shader: full ${fx(a.ms)} ms, cheap ${fx(b.ms)} ms at ${a.px}; while moving (${d.px}) full ${fx(c.ms)} ms, cheap ${fx(d.ms)} ms${a.amb ? '' : ' (sky fill read-back not available: plain fill used)'}`);
  }
  const first = p => p && p.firstMs != null ? `${fx(p.firstMs / 1000)} s the first time, ${fx(p.againMs / 1000)} s after a move, full size after ${fx(p.fullMs / 1000)} s` : '';
  if ((cu && cu.photo && cu.photo.firstMs != null) || (pb && pb.firstMs != null)) L.push('Photo mode, time to a picture: close-up ' + (first(cu && cu.photo) || 'not run') + '; whole building ' + (first(pb) || 'not run'));
  if ((cu && cu.photo) || pb) L.push('Photo mode: close-up ' + (cu && cu.photo ? (cu.photo.err ? cu.photo.err : `${cu.photo.perS} passes a second at ${cu.photo.px}`) : 'not run') + '; whole building ' + (pb ? (pb.err ? pb.err : `${pb.perS} passes a second at ${pb.px}`) : 'not run'));
  if (lm && lm.facadeBake && !lm.facadeBake.err) L.push(`Building light: ${lm.facadeBake.kinds} kinds of facade tile worked out in ${fx(lm.facadeBake.ms / 1000)} s on ${lm.facadeBake.workers} core${lm.facadeBake.workers === 1 ? '' : 's'}`);
  if (lm && Array.isArray(lm.post) && lm.post.length) {
    const p = w => lm.post.find(x => x.what.includes(w)), ex = x => x ? (x.extraMs >= 0 ? '+' : '') + fx(x.extraMs) + ' ms' : '?';
    L.push(`Full-screen passes on showcase high (a frame is ${fx(lm.post[0].ms)} ms now): glow at full size ${ex(p('full size'))}, half ${ex(p('half size'))}, quarter ${ex(p('quarter size'))}; shading pass ${ex(p('occlusion'))}`);
  }
  if (lm && lm.trisSweep && lm.callsSweep) {
    const k = n => n >= 1e6 ? fx(n / 1e6) + 'M' : Math.round(n / 1000) + 'k';
    L.push('Triangles at 20 draw calls: ' + lm.trisSweep.map(r => `${k(r.tris)} = ${fx(r.ms)} ms`).join(', ') + '. Draw calls at 160k triangles: ' + lm.callsSweep.map(r => `${r.calls} = ${fx(r.ms)} ms`).join(', '));
  }
  (R.videos || []).forEach(v => {
    const t = v.test, short = Math.min(v.w || 0, v.h || 0), label = short >= 2000 ? '4K' : '1080p';
    if (!t) { L.push(`Video ${label}: ${v.err || 'no result'}`); return; }
    const run = n => (t.runs || []).find(r => r.name === n), s = r => r && r.s != null ? r.s + ' s' : 'failed';
    const conv = (t.runs || []).filter(r => r.name.startsWith('convert:') && r.s != null && !r.name.includes('no resize')).sort((a, b) => a.s - b.s)[0];
    L.push(`Video ${label} (${t.sampleS} s sample): reading alone ${s(run('decode'))}${t.skipWorks ? ', every other frame ' + s(run('decode, every other frame')) : ''}; converting as now ${s(run('convert: as the app does now'))}${conv ? `; fastest way "${conv.name.replace('convert: ', '')}" ${conv.s} s` : ''}; raw pictures to the app ${s(run('decode, raw pictures handed to the app'))}`);
    const own = (t.ownDecoders || []).filter(d => d.ok).map(d => d.decoder || d.asked);
    L.push(`Tablet's own decoders on this video: ${own.length ? own.join(', ') + ' can read it' : 'none can read it'}`);
    const cp = (t.copiesPlay || []).map(c => `${c.file} ${c.ok ? 'plays' : 'does not play'}`);
    if (cp.length) L.push('Test copies: ' + cp.join(', '));
  });
  if (Array.isArray(R.storage)) L.push('Storage: ' + R.storage.map(s => `${s.kind} ${s.err ? s.err : `${s.writeMbs} MB/s writing, ${s.freeGb} GB free`}`).join(' · '));
  if (R.drive) L.push(R.drive.err ? 'Drive: ' + R.drive.err : `Drive: sending ${R.drive.upMbps} Mbps, fetching ${R.drive.downMbps} Mbps`);
  return L;
}
