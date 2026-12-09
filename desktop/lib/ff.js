// FFmpeg on the PC: what Media, Soft, Transcode and Clips do on the tablet. A PC decodes iPhone HEVC / Dolby Vision
// in software fast enough (and with the graphics chip when it can), so there is one way for everything.
'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const unpacked = p => p && p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const FF = unpacked(require('ffmpeg-static'));
const FP = unpacked(require('ffprobe-static').path);

let last = ''; // how the last copy was made, for the troubleshooting log (Soft.last)
const secs = ms => (Math.max(0, ms) / 1000).toFixed(3);

/** Runs ffmpeg. opts: { durMs, onPct, idleS (no progress for this long = abandoned), job (cancel handle) }. */
function run(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const full = ['-hide_banner', '-nostdin', '-progress', 'pipe:1', '-nostats'].concat(args);
    const p = spawn(FF, full, { windowsHide: true });
    if (opts.job) opts.job.kill = () => { opts.job.stopped = true; try { p.kill('SIGKILL'); } catch (e) {} };
    let err = '', lastPct = -1, lastMove = Date.now(), outMs = 0;
    p.stdout.on('data', d => {
      const s = d.toString();
      const m = /out_time_(?:us|ms)=(\d+)/g; let k, us = null;
      while ((k = m.exec(s))) us = +k[1];
      if (us != null && us / 1000 > outMs) { outMs = us / 1000; lastMove = Date.now(); }
      if (opts.durMs > 0 && opts.onPct) {
        const pct = Math.max(0, Math.min(99, Math.floor(outMs * 100 / opts.durMs)));
        if (pct !== lastPct) { lastPct = pct; opts.onPct(pct); }
      }
    });
    p.stderr.on('data', d => { err += d.toString(); if (err.length > 20000) err = err.slice(-12000); });
    const idle = (opts.idleS || 180) * 1000;
    const watch = setInterval(() => { if (Date.now() - lastMove > idle) { try { p.kill('SIGKILL'); } catch (e) {} } }, 5000);
    p.on('error', e => { clearInterval(watch); reject(e); });
    p.on('close', code => {
      clearInterval(watch);
      if (opts.job && opts.job.stopped) return reject(new Error('STOPPED'));
      if (code === 0) resolve(err);
      else {
        const lines = err.split(/\r?\n/).filter(l => l.trim() && !/^\s*(built with|configuration:|lib\w+ +\d)/.test(l));
        reject(new Error(lines.slice(-3).join(' · ') || ('ffmpeg exit ' + code)));
      }
    });
  });
}

/** Lists the encoders and filters this ffmpeg build has (once). */
let caps = null;
function ffCaps() {
  if (caps) return caps;
  caps = new Promise(res => {
    execFile(FF, ['-hide_banner', '-encoders'], { windowsHide: true, maxBuffer: 8 << 20 }, (e, out) => {
      const enc = String(out || '');
      execFile(FF, ['-hide_banner', '-filters'], { windowsHide: true, maxBuffer: 8 << 20 }, (e2, out2) => {
        const flt = String(out2 || '');
        res({
          enc: ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264', 'h264_mf', 'mpeg4'].filter(n => new RegExp('\\s' + n + '\\s').test(enc)),
          colorspace: /\scolorspace\s/.test(flt), zscale: /\szscale\s/.test(flt),
        });
      });
    });
  });
  return caps;
}

// ---------- probe ----------
const MIMES = { h264: 'video/avc', hevc: 'video/hevc', vp9: 'video/x-vnd.on2.vp9', av1: 'video/av01', mpeg4: 'video/mp4v-es', prores: 'video/prores' };

/** What the page needs to know about a video (same fields as Media.probe). webCaps: which codecs this PC's player shows. */
function probe(file, webCaps) {
  return new Promise((resolve, reject) => {
    execFile(FP, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { windowsHide: true, maxBuffer: 16 << 20 }, (e, out) => {
      if (e) return reject(new Error('Could not read the video: ' + String(e.message).split('\n').slice(-2).join(' ')));
      let j; try { j = JSON.parse(out); } catch (x) { return reject(new Error('Could not read the video')); }
      const v = (j.streams || []).find(s => s.codec_type === 'video') || {};
      const fmt = j.format || {}, tags = Object.assign({}, fmt.tags || {}, v.tags || {});
      let rot = 0;
      if (v.tags && v.tags.rotate) rot = +v.tags.rotate;
      (v.side_data_list || []).forEach(sd => { if (sd.rotation != null) rot = -(+sd.rotation); });
      rot = ((rot % 360) + 360) % 360;
      let w = +v.width || 0, h = +v.height || 0;
      if (rot === 90 || rot === 270) [w, h] = [h, w];
      const rate = s => { const m = /^(\d+)\/(\d+)$/.exec(s || ''); return m && +m[2] ? +m[1] / +m[2] : 0; };
      const fps = Math.round((rate(v.avg_frame_rate) || rate(v.r_frame_rate)) * 100) / 100;
      const dv = (v.side_data_list || []).some(sd => /DOVI/i.test(sd.side_data_type || '')) || /^dv/.test(v.codec_tag_string || '');
      const trc = v.color_transfer || '';
      const hdr = trc === 'smpte2084' || trc === 'arib-std-b67';
      const when = tags['com.apple.quicktime.creationdate'] || tags.creation_time || '';
      const recorded = Date.parse(when) || 0;
      const loc = tags['com.apple.quicktime.location.ISO6709'] || tags.location || '';
      const codec = v.codec_name || 'unknown';
      const mime = MIMES[codec] || ('video/' + codec);
      const tenBit = /10/.test(v.pix_fmt || '');
      const plays = !!(webCaps && (codec === 'h264' ? webCaps.avc !== false : codec === 'hevc' ? (tenBit ? webCaps.hevc10 : webCaps.hevc) : codec === 'vp9' ? webCaps.vp9 : codec === 'av1' ? webCaps.av1 : false));
      const o = {
        duration: Math.round((+fmt.duration || +v.duration || 0) * 1000), width: w, height: h, rotation: rot, fps,
        frames: +v.nb_frames || 0, recorded, vcodec: mime, hdr, dv, bt2020: (v.color_primaries || '') === 'bt2020',
        // the PC has no "phone player"; the page tries the web player first when it can show this codec
        hwPlays: false, needsCopy: !plays, webPlays: plays, pixFmt: v.pix_fmt || '', trc,
      };
      if (loc) o.location = loc;
      resolve(o);
    });
  });
}

// ---------- the picture chain (Soft.chain, "cs" way: 8-bit, resize, then BT.2020 colours to BT.709 on the small picture) ----------
function scaleExpr(maxShort) {
  return maxShort > 0 ? `scale=w='if(gt(iw,ih),-2,min(iw,${maxShort}))':h='if(gt(iw,ih),min(ih,${maxShort}),-2)':flags=bilinear` : 'scale=flags=bilinear';
}
function chain(p, maxShort, fpsCap, pixOut, c) {
  const f = (fpsCap > 0 && fpsCap < 60 && p.fps > fpsCap + 1 ? `fps=${fpsCap},` : '') + 'format=yuv420p,' + scaleExpr(maxShort);
  const wide = p.bt2020 || p.hdr;
  return f + (wide && c.colorspace ? ',colorspace=all=bt709:iall=bt2020:fast=1:format=yuv420p' : '') + ',format=' + pixOut;
}
const pixFor = enc => enc === 'h264_qsv' || enc === 'h264_mf' ? 'nv12' : 'yuv420p';
function encArgs(enc, rate) {
  const b = String(Math.round(rate));
  switch (enc) {
    case 'h264_nvenc': return ['-c:v', enc, '-preset', 'p4', '-rc', 'vbr', '-b:v', b, '-maxrate', String(Math.round(rate * 1.5))];
    case 'h264_qsv': return ['-c:v', enc, '-preset', 'faster', '-b:v', b];
    case 'h264_amf': return ['-c:v', enc, '-quality', 'speed', '-b:v', b];
    case 'h264_mf': return ['-c:v', enc, '-b:v', b];
    case 'libx264': return ['-c:v', enc, '-preset', 'veryfast', '-b:v', b, '-maxrate', String(Math.round(rate * 1.5)), '-bufsize', String(Math.round(rate * 2))];
    default: return ['-c:v', 'mpeg4', '-q:v', '4'];
  }
}
const badEnc = new Set(); // hardware encoders that failed this session are left out

/** Tries each encoder (graphics chip first, then the processor); hardware decoding first, then plain. */
async function encodeWith(buildArgs, opts) {
  const c = await ffCaps();
  const encs = c.enc.filter(e => !badEnc.has(e));
  const fails = [];
  for (const enc of encs.length ? encs : ['mpeg4']) {
    for (const hw of [true, false]) {
      try {
        await run(buildArgs(enc, hw, c), opts);
        last = enc + (hw ? ' + hardware decoding' : '');
        return last;
      } catch (e) {
        if (e.message === 'STOPPED') throw e;
        fails.push(`${enc}${hw ? '/hw' : ''}: ${e.message}`);
      }
    }
    if (enc !== 'libx264') badEnc.add(enc);
  }
  throw new Error(fails.slice(-4).join('  |  '));
}

/**
 * Playback copy (Clips.proxy). mode: "720" quick 720p 30 fps, "s1080" sharp 1080p 30 fps, "1080" every frame, "m3" = "1080".
 * Writes `out` (callers write to a .part file and rename).
 */
async function copy(file, out, mode, onPct, job) {
  const p = await probe(file);
  const small = mode === '720', sharp = mode === 's1080';
  const maxShort = small ? 720 : 1080, cap = small || sharp ? 30 : 0;
  const shortSide = Math.min(p.width || 1920, p.height || 1080), sw = Math.min(shortSide, maxShort);
  const fps = cap ? Math.min(cap, p.fps || 30) : (p.fps || 30);
  const rate = Math.min(40e6, Math.max(small ? 5e6 : 12e6, sw * sw * 16 / 9 * Math.min(60, Math.max(24, fps)) * 0.1));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return encodeWith((enc, hw, c) => [].concat(hw ? ['-hwaccel', 'auto'] : [], ['-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    '-vf', chain(p, maxShort, cap, pixFor(enc), c)], encArgs(enc, rate), ['-g', '30',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', '-max_muxing_queue_size', '4096', out]),
  { durMs: p.duration, onPct, job });
}

/** One frame as a JPEG at full size (exact) or a quick key frame, scaled to maxSide when > 0 (Soft.frame). */
async function frame(file, ms, out, maxSide, exact) {
  let p = {}; try { p = await probe(file); } catch (e) {}
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try { fs.unlinkSync(out); } catch (e) {}
  const c = await ffCaps();
  const sc = maxSide > 0 ? `scale=w='if(gt(iw,ih),min(iw,${maxSide}),-2)':h='if(gt(iw,ih),-2,min(ih,${maxSide}))'` : '';
  const wide = (p.bt2020 || p.hdr) && c.colorspace;
  const vf = wide ? ['format=yuv420p', sc, 'colorspace=all=bt709:iall=bt2020:fast=0:format=yuv420p', 'format=yuvj420p'].filter(Boolean).join(',')
    : [sc ? sc + ':out_color_matrix=bt709' : 'scale=out_color_matrix=bt709', 'format=yuvj420p'].join(',');
  const args = ['-y'].concat(exact ? [] : ['-noaccurate_seek'], ['-ss', secs(ms), '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', vf, '-q:v', '2', out]);
  await run(args, { idleS: 90 });
  if (!fs.existsSync(out) || fs.statSync(out).size < 500) throw new Error('no frame at that time');
  return jpegSize(out);
}

/** Width and height from a JPEG's header. */
function jpegSize(file) {
  const b = fs.readFileSync(file);
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xFF) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return { w: 0, h: 0 };
}

/** A frame as raw RGBA pixels, longest side maxSide (for reading QR codes and numbers). */
async function rgba(file, ms, p, maxSide) {
  const W0 = p.width || 1920, H0 = p.height || 1080, k = Math.min(1, maxSide / Math.max(W0, H0));
  const w = Math.max(2, Math.round(W0 * k / 2) * 2), h = Math.max(2, Math.round(H0 * k / 2) * 2);
  const data = await new Promise((resolve, reject) => {
    const a = ['-hide_banner', '-nostdin', '-v', 'error', '-noaccurate_seek', '-ss', secs(ms), '-i', file, '-map', '0:v:0', '-frames:v', '1',
      '-vf', `scale=${w}:${h}:out_color_matrix=bt709,format=rgba`, '-f', 'rawvideo', 'pipe:1'];
    const pr = spawn(FF, a, { windowsHide: true });
    const bufs = []; let err = '';
    pr.stdout.on('data', d => bufs.push(d));
    pr.stderr.on('data', d => { err += d; });
    pr.on('error', reject);
    pr.on('close', code => {
      const b = Buffer.concat(bufs);
      if (b.length < w * h * 4) return reject(new Error(err.trim().split('\n').pop() || 'no frame'));
      resolve(b.subarray(0, w * h * 4));
    });
  });
  return { w, h, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}

/** The audio between two times as 16 kHz mono 16-bit samples (Speech.decode16k). */
function audio16k(file, startMs, endMs) {
  return new Promise((resolve, reject) => {
    const a = ['-hide_banner', '-nostdin', '-v', 'error', '-ss', secs(startMs)].concat(endMs > startMs ? ['-t', secs(endMs - startMs)] : [],
      ['-i', file, '-map', '0:a:0?', '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1']);
    const pr = spawn(FF, a, { windowsHide: true });
    const bufs = []; let err = '';
    pr.stdout.on('data', d => bufs.push(d));
    pr.stderr.on('data', d => { err += d; });
    pr.on('error', reject);
    pr.on('close', code => {
      const b = Buffer.concat(bufs);
      if (code !== 0 && !b.length) return reject(new Error(err.trim().split('\n').pop() || 'no sound'));
      const even = b.length & ~1;
      resolve(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + even)));
    });
  });
}

/**
 * Clip with markups burned in (Clips.export). overlays: [{file (PNG, full frame size), s, e}] in seconds from the clip start.
 * job: {uri, t0, t1, width, height, fps, mute}
 */
async function clip(job, out, overlays, onPct, handle) {
  const p = await probe(job.uri);
  const W = job.width > 0 ? job.width : (p.width || 1920), H = job.height > 0 ? job.height : (p.height || 1080);
  const fps = job.fps > 1 ? job.fps : (p.fps || 30);
  const rate = Math.min(80e6, Math.max(12e6, W * H * fps * 0.14));
  const len = Math.max(0.1, job.t1 - job.t0);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return encodeWith((enc, hw, c) => {
    const wide = (p.bt2020 || p.hdr) && c.colorspace;
    let g = `[0:v]format=yuv420p,scale=${W}:${H}:flags=bicubic` + (wide ? ',colorspace=all=bt709:iall=bt2020:fast=1:format=yuv420p' : '') + ',format=yuv420p[b0]';
    let cur = 'b0';
    overlays.forEach((o, i) => {
      g += `;[${cur}][${i + 1}:v]overlay=0:0:eof_action=repeat:enable='between(t,${o.s.toFixed(3)},${o.e.toFixed(3)})'[b${i + 1}]`;
      cur = 'b' + (i + 1);
    });
    g += `;[${cur}]format=${pixFor(enc)}[vout]`;
    const a = [].concat(hw ? ['-hwaccel', 'auto'] : [], ['-y', '-ss', secs(job.t0 * 1000), '-t', len.toFixed(3), '-i', job.uri]);
    overlays.forEach(o => a.push('-i', o.file));
    return a.concat(['-filter_complex', g, '-map', '[vout]'], job.mute === false ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '160k'] : ['-an'],
      encArgs(enc, rate), ['-g', String(Math.round(fps)), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
        '-movflags', '+faststart', '-max_muxing_queue_size', '4096', out]);
  }, { durMs: len * 1000, onPct, job: handle });
}

/** Speed and format facts for the PC test (Settings > the tablet test). */
async function speedTest(file, p, say) {
  const c = await ffCaps();
  const len = Math.min(6000, Math.max(1000, (p.duration || 6000) - 1000));
  const runs = [];
  const time = async (name, args) => {
    say && say(name);
    const t0 = Date.now();
    try { await run(args, { idleS: 120 }); runs.push({ name, s: (Date.now() - t0) / 1000 }); }
    catch (e) { runs.push({ name, err: e.message }); }
  };
  const pre = ['-ss', '1', '-t', secs(len), '-i', file, '-map', '0:v:0'];
  await time('decode', pre.concat(['-f', 'null', '-']));
  await time('decode with the graphics chip', ['-hwaccel', 'auto'].concat(pre, ['-f', 'null', '-']));
  await time('convert to a sharp 1080p copy picture', ['-hwaccel', 'auto'].concat(pre, ['-vf', chain(p, 1080, 30, 'yuv420p', c), '-f', 'null', '-']));
  return { sampleS: len / 1000, encoders: c.enc, filters: { colorspace: c.colorspace, zscale: c.zscale }, runs };
}

module.exports = { FF, FP, run, probe, copy, frame, rgba, audio16k, clip, jpegSize, ffCaps, speedTest, get last() { return last; } };
