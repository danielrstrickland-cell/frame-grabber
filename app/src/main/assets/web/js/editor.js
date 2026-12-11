// The markup bench: video with timed markups and a clip range, and the still-photo editor.
import { logEvent } from './state.js';
import { S, save, uid, fmtTime, fmtClock, nextCallout, safeName, shotsFor, esc, queueDrive } from './state.js';
import { N, mediaUrl, fileUrl, onNative } from './native.js';
import { drawAnns, drawAnn, hitAnn, drawStampAndMark, loadImage, renderPhoto, stampTemplate } from './render.js';
import { STATUS, ELEMENTS, PRESETS, elById, condById, momentsFrom, captionOf, checkFor, SCRIPT, SCRIPT_RULES } from './checklist.js';
import { unitMeta } from './state.js';

const $ = id => document.getElementById(id);
const FRAME = 1 / 30;

export function createEditor(ui, onNote) {
  const vid = $('vid'), ov = $('ov'), stage = $('ed-stage');
  const g = ov.getContext('2d');
  const E = {
    mode: 'video',          // 'video' | 'photo'
    video: null, shot: null, img: null,
    tool: 'circle', color: S.settings.color || '#e3262b', size: 1,
    sel: null, drag: null, undo: [], redo: [],
    clipIn: null, clipOut: null,
    preset: null, nextEl: 'floor', status: 'pre', pendingMoment: null, // pre-existing findings: what the next tap on a photo marks
  };

  const anns = () => E.mode === 'photo' && E.shot ? (E.shot.anns = E.shot.anns || []) : E.video ? (E.video.anns = E.video.anns || []) : [];
  const visible = () => {
    if (E.mode === 'photo') return anns();
    const t = vid.currentTime;
    return anns().filter(a => t >= (a.t0 || 0) - 1e-3 && t <= (a.t1 == null ? 1e9 : a.t1) + 1e-3);
  };
  const snap = () => { E.undo.push(JSON.stringify(anns())); if (E.undo.length > 80) E.undo.shift(); E.redo = []; };
  const restore = (json) => { const arr = JSON.parse(json); if (E.mode === 'photo' && E.shot) E.shot.anns = arr; else if (E.video) E.video.anns = arr; };

  // ----- zoom: pinch with two fingers, the mouse wheel or the trackpad; with the arrow tool, drag to move around -----
  const Z = { k: 1, x: 0, y: 0, q: 1 };
  const zb = $('ed-zoom');
  let zT = 0, pinch = null, pan = null;
  const pts = new Map();
  const zMax = () => E.nvOn ? 1 : 8; // the phone's player draws under the page, so it stays at fit
  const wantQ = r => Math.max(1, Math.min(3, Z.k, 4096 / (Math.max(r.w, r.h) * Math.min(2, window.devicePixelRatio || 1))));
  function setTransform() {
    const r = contentRect();
    vid.style.transformOrigin = ov.style.transformOrigin = '0 0';
    vid.style.transform = Z.k === 1 ? '' : `translate(${Z.x}px,${Z.y}px) scale(${Z.k})`;
    ov.style.transform = Z.k === 1 ? '' : `translate(${Z.x + (Z.k - 1) * r.x}px,${Z.y + (Z.k - 1) * r.y}px) scale(${Z.k})`;
    zb.hidden = Z.k === 1;
    if (Z.k > 1) zb.textContent = (Math.round(Z.k * 10) / 10) + '× · Fit';
  }
  function applyZoom() {
    const sw = stage.clientWidth, sh = stage.clientHeight;
    Z.k = Math.max(1, Math.min(zMax(), Z.k));
    if (Z.k <= 1.001) { Z.k = 1; Z.x = Z.y = 0; }
    Z.x = Math.min(0, Math.max(sw - Z.k * sw, Z.x)); Z.y = Math.min(0, Math.max(sh - Z.k * sh, Z.y));
    setTransform();
    // redraw the markups (and a photo) sharper once the fingers stop
    clearTimeout(zT); zT = setTimeout(() => { if (Math.abs(wantQ(contentRect()) - Z.q) > .15) layout(); }, 180);
  }
  function zoomAt(cx, cy, k) {
    const px = (cx - Z.x) / Z.k, py = (cy - Z.y) / Z.k;
    Z.k = Math.max(1, Math.min(zMax(), k));
    Z.x = cx - Z.k * px; Z.y = cy - Z.k * py;
    applyZoom();
  }
  function resetZoom() { Z.k = 1; Z.x = Z.y = 0; applyZoom(); }
  zb.addEventListener('click', resetZoom);
  stage.addEventListener('wheel', e => {
    if (!E.video && !E.shot) return;
    e.preventDefault();
    const sr = stage.getBoundingClientRect();
    zoomAt(e.clientX - sr.left, e.clientY - sr.top, Z.k * Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015)));
  }, { passive: false });
  ov.addEventListener('pointerdown', e => {
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size !== 2) return;
    // a second finger: this is a pinch, not a drawing
    E.drag = null; pan = null;
    const [a, b] = [...pts.values()], sr = stage.getBoundingClientRect();
    pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, k: Z.k, px: ((a[0] + b[0]) / 2 - sr.left - Z.x) / Z.k, py: ((a[1] + b[1]) / 2 - sr.top - Z.y) / Z.k };
    draw();
  });
  ov.addEventListener('pointermove', e => {
    if (pts.has(e.pointerId)) pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()], sr = stage.getBoundingClientRect();
      Z.k = Math.max(1, Math.min(zMax(), pinch.k * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d));
      Z.x = (a[0] + b[0]) / 2 - sr.left - Z.k * pinch.px; Z.y = (a[1] + b[1]) / 2 - sr.top - Z.k * pinch.py;
      applyZoom();
    } else if (pan && pan.id === e.pointerId) {
      Z.x = pan.zx + e.clientX - pan.x; Z.y = pan.zy + e.clientY - pan.y;
      applyZoom();
    }
  });
  const zEnd = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (pan && pan.id === e.pointerId) pan = null; };
  ov.addEventListener('pointerup', zEnd);
  ov.addEventListener('pointercancel', zEnd);

  // ----- layout: keep the overlay exactly over the shown picture -----
  function contentRect() {
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const nw = E.mode === 'photo' ? (E.img ? E.img.naturalWidth : 16) : (vid.videoWidth || 16);
    const nh = E.mode === 'photo' ? (E.img ? E.img.naturalHeight : 9) : (vid.videoHeight || 9);
    const s = Math.min(sw / nw, sh / nh);
    const w = nw * s, h = nh * s;
    return { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
  }
  function layout() {
    const r = contentRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    Object.assign(ov.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    Z.q = wantQ(r); // more pixels when zoomed in, so markups and photos stay sharp
    ov.width = Math.max(1, Math.round(r.w * dpr * Z.q)); ov.height = Math.max(1, Math.round(r.h * dpr * Z.q));
    setTransform();
    draw();
    placeNative();
  }
  new ResizeObserver(layout).observe(stage);

  function draw() {
    const W = ov.width, H = ov.height;
    g.clearRect(0, 0, W, H);
    if (!E.video && !E.shot) return;
    const src = E.mode === 'photo' ? E.img : vid;
    if (E.mode === 'photo' && E.img) g.drawImage(E.img, 0, 0, W, H);
    const list = visible();
    drawAnns(g, list, W, H, src);
    if (E.drag && E.drag.creating) drawAnn(g, E.drag.a, W, H, src);
    if (E.sel) {
      const a = anns().find(x => x.id === E.sel);
      if (a && list.includes(a)) {
        g.save(); g.setLineDash([8, 6]); g.strokeStyle = '#fff'; g.lineWidth = 2;
        const xs = a.type === 'pen' ? a.pts.map(p => p[0]) : [a.x0, a.x1 == null ? a.x0 : a.x1];
        const ys = a.type === 'pen' ? a.pts.map(p => p[1]) : [a.y0, a.y1 == null ? a.y0 : a.y1];
        const pad = .015;
        g.strokeRect((Math.min(...xs) - pad) * W, (Math.min(...ys) - pad) * H, (Math.max(...xs) - Math.min(...xs) + 2 * pad) * W, (Math.max(...ys) - Math.min(...ys) + 2 * pad) * H);
        g.restore();
      }
    }
    if (S.settings.stamp.logo || E.mode === 'photo') {
      const unit = E.mode === 'photo' ? E.shot.unit : E.video.unit;
      const when = E.mode === 'photo' ? E.shot.takenAt : (E.video.start + vid.currentTime * 1000);
      drawStampAndMark(g, W, H, unit, when, E.video && E.video.location);
    }
  }

  // ----- pointer: draw, select, move -----
  const pos = e => { const r = ov.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  ov.addEventListener('pointerdown', e => {
    if (!E.video && !E.shot) return;
    ov.setPointerCapture(e.pointerId);
    if (pts.size > 1) return; // pinching
    if (E.mode === 'video' && !vid.paused) vid.pause();
    const [x, y] = pos(e);
    const list = visible();
    if (E.tool === 'select') {
      for (let i = list.length - 1; i >= 0; i--) {
        const a = list[i];
        if (a.type === 'zoom' && Math.hypot(a.cx - x, (a.cy - y) * ov.height / ov.width) < (a.r || .12) * Math.min(1, ov.height / ov.width)) {
          snap(); E.sel = a.id; E.drag = { move: 'inset', a, x, y }; refresh(); return;
        }
        if (hitAnn(a, x, y)) { snap(); E.sel = a.id; E.drag = { move: 'all', a, x, y }; refresh(); return; }
      }
      E.sel = null;
      if (Z.k > 1) pan = { id: e.pointerId, x: e.clientX, y: e.clientY, zx: Z.x, zy: Z.y }; // nothing under the finger: move the picture
      refresh(); return;
    }
    const base = { id: uid('a'), type: E.tool, color: E.color, size: E.size, x0: x, y0: y, x1: x, y1: y };
    if (E.mode === 'video') { base.t0 = +vid.currentTime.toFixed(3); base.t1 = Math.min(vid.duration || 1e9, base.t0 + 4); }
    if (E.mode === 'photo' && E.preset) { base.type = 'circle'; base.color = STATUS[E.status].color; base.finding = true; }
    if (E.tool === 'text') {
      const t = $('ed-text').value.trim();
      if (!t) { ui.toast('Type the text first, then tap where it goes'); $('ed-text').focus(); return; }
      snap(); base.text = t; anns().push(base); E.sel = base.id; $('ed-text').value = ''; refresh(); return;
    }
    if (E.tool === 'callout') {
      const unit = E.mode === 'photo' ? E.shot.unit : E.video.unit;
      base.n = nextCallout(unit);
      base.desc = $('ed-text').value.trim();
    }
    if (E.tool === 'pen') base.pts = [[x, y]];
    E.drag = { creating: true, a: base };
    draw();
  });
  ov.addEventListener('pointermove', e => {
    if (!E.drag) return;
    const [x, y] = pos(e);
    const d = E.drag;
    if (d.creating) {
      d.a.x1 = x; d.a.y1 = y;
      if (d.a.type === 'pen') d.a.pts.push([x, y]);
    } else {
      const dx = x - d.x, dy = y - d.y; d.x = x; d.y = y;
      const a = d.a;
      if (d.move === 'inset') { a.cx += dx; a.cy += dy; }
      else {
        ['x0', 'x1', 'cx'].forEach(k => { if (a[k] != null) a[k] += dx; });
        ['y0', 'y1', 'cy'].forEach(k => { if (a[k] != null) a[k] += dy; });
        if (a.pts) a.pts.forEach(p => { p[0] += dx; p[1] += dy; });
      }
    }
    draw();
  });
  const end = () => {
    const d = E.drag; E.drag = null;
    if (!d) return;
    if (d.creating) {
      const a = d.a;
      const big = Math.hypot(a.x1 - a.x0, (a.y1 - a.y0) * ov.height / ov.width) > .012;
      if (a.type === 'callout') { if (!big) { a.x1 = null; a.y1 = null; } }
      else if (a.finding && !big) { const r = .05; a.x0 -= r * ov.height / ov.width; a.x1 = a.x0 + 2 * r * ov.height / ov.width; a.y0 -= r; a.y1 = a.y0 + 2 * r; } // a tap: a standard circle
      else if (a.type === 'pen' ? a.pts.length < 3 : !big) { draw(); return; }
      if (a.type === 'zoom') {
        const r = .13, bx = Math.max(a.x0, a.x1), by = Math.min(a.y0, a.y1);
        a.r = r; a.cx = Math.min(.98 - r * ov.height / ov.width, bx + r * 1.4 * ov.height / ov.width); a.cy = Math.max(r + .02, by - r * .2);
      }
      snap(); anns().push(a); E.sel = a.id;
      if (a.type === 'callout') $('ed-text').value = '';
      if (a.finding) addFinding(a);
    }
    save(); refresh();
  };
  ov.addEventListener('pointerup', end);
  ov.addEventListener('pointercancel', end);

  // ----- toolbar -----
  document.querySelectorAll('[data-tool]').forEach(b => b.addEventListener('click', () => { E.tool = b.dataset.tool; refreshTools(); }));
  $('ed-colors').addEventListener('click', e => {
    const b = e.target.closest('[data-color]'); if (!b) return;
    E.color = b.dataset.color; S.settings.color = E.color; save();
    const a = anns().find(x => x.id === E.sel); if (a) { snap(); a.color = E.color; }
    refreshTools(); draw();
  });
  $('ed-size').addEventListener('click', () => {
    E.size = E.size === 1 ? 1.6 : E.size === 1.6 ? .65 : 1;
    const a = anns().find(x => x.id === E.sel); if (a) { snap(); a.size = E.size; }
    refreshTools(); draw();
  });
  $('ed-undo').addEventListener('click', () => { if (!E.undo.length) return; E.redo.push(JSON.stringify(anns())); restore(E.undo.pop()); E.sel = null; save(); refresh(); });
  $('ed-redo').addEventListener('click', () => { if (!E.redo.length) return; E.undo.push(JSON.stringify(anns())); restore(E.redo.pop()); save(); refresh(); });
  $('ed-del').addEventListener('click', () => {
    if (!E.sel) return; snap();
    const arr = anns(); const i = arr.findIndex(a => a.id === E.sel);
    if (i >= 0) { const of = arr[i].of; arr.splice(i, 1); if (of) { const k = arr.findIndex(a => a.id === of); if (k >= 0) arr.splice(k, 1); } }
    E.sel = null; save(); refresh();
  });
  $('ed-text').addEventListener('change', () => {
    const a = anns().find(x => x.id === E.sel); if (!a) return;
    const v = $('ed-text').value.trim();
    if (a.type === 'text' && v) { snap(); a.text = v; }
    if (a.type === 'callout') { snap(); a.desc = v; }
    save(); refresh();
  });

  function refreshTools() {
    document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === E.tool));
    document.querySelectorAll('#ed-colors [data-color]').forEach(b => b.classList.toggle('on', b.dataset.color === E.color));
    $('ed-size').textContent = E.size === 1 ? 'M' : E.size > 1 ? 'L' : 'S';
    const a = anns().find(x => x.id === E.sel);
    const showText = E.tool === 'text' || E.tool === 'callout' || (a && (a.type === 'text' || a.type === 'callout'));
    $('ed-textrow').hidden = !showText;
    $('ed-text').placeholder = (E.tool === 'callout' || (a && a.type === 'callout')) ? 'What callout ' + (a && a.type === 'callout' ? a.n : 'next') + ' is (goes in the PDF summary)' : 'Label text, then tap the picture';
    if (a && document.activeElement !== $('ed-text')) $('ed-text').value = a.type === 'text' ? a.text : a.type === 'callout' ? (a.desc || '') : $('ed-text').value;
    $('ed-del').hidden = !a;
  }

  // ----- video transport -----
  const step = d => { vid.pause(); vid.currentTime = Math.max(0, Math.min(vid.duration || 0, vid.currentTime + d)); };
  $('tp-play').addEventListener('click', () => vid.paused ? vid.play() : vid.pause());
  $('tp-b1').addEventListener('click', () => step(-1));
  $('tp-f1').addEventListener('click', () => step(1));
  $('tp-bf').addEventListener('click', () => step(-FRAME));
  $('tp-ff').addEventListener('click', () => step(FRAME));
  $('tp-rate').addEventListener('click', () => {
    const r = vid.playbackRate === 1 ? .5 : vid.playbackRate === .5 ? .25 : vid.playbackRate === .25 ? 2 : 1;
    vid.playbackRate = r; $('tp-rate').textContent = r + 'x';
  });
  vid.addEventListener('play', () => $('tp-play').classList.add('playing'));
  vid.addEventListener('pause', () => $('tp-play').classList.remove('playing'));
  // ----- players: several ways to show a video, tried in turn; the one that works is remembered -----
  const PLAYERS = {
    web: { label: 'web player' },
    phone: { label: "phone's own player", native: 'hw' },
    phoneSw: { label: "phone's player, software decoder", native: 'sw' },
    copySharp: { label: 'sharp 1080p copy', copy: 's1080' },
    copy: { label: 'full 1080p copy (every frame)', copy: '1080' },
    copy720: { label: 'quick 720p copy', copy: '720' },
    copyM3: { label: 'copy made a second way', copy: 'm3' },
    // 12/11: key frames only (about one picture a second), made many times faster; used until a full copy is there
    copyQuick: { label: 'quick look (one picture a second)', copy: 'quick', quick: true },
    phoneCopy: { label: "720p copy in the phone's player", copy: '720', native: 'hw' },
  };
  const kindOf = v => (v.vcodec || 'unknown') + (v.hdr ? '+hdr' : '');
  const redo = {};
  function playerOrder(v) {
    // the quick 720p copy comes before the full 1080p one: it's done in a fraction of the time
    // the copy quality picked in Settings goes first among the copies
    const want = { quick: 'copy720', sharp: 'copySharp', full: 'copy' }[S.settings.copyQuality] || 'copySharp';
    const copies = [want].concat(['copySharp', 'copy720', 'copy'].filter(k => k !== want));
    const base = v.needsCopy || !v.vcodec || v.vcodec === 'unknown' ? ['phone', 'phoneSw', copies[0], copies[1], 'phoneCopy', copies[2], 'copyM3', 'web'] : ['web', 'phone', 'phoneSw', copies[0], copies[1], 'phoneCopy', copies[2], 'copyM3'];
    // a copy at the quality asked for is already there (made by "Prepare all videos" or the cloud): straight to it
    if ((v.proxies || {})[PLAYERS[want].copy]) return [want].concat(base.filter(k => k !== want));
    // any full copy there (another quality): use it before making a new one
    const have = ['copySharp', 'copy720', 'copy'].find(k => (v.proxies || {})[PLAYERS[k].copy]);
    if (have) return [have].concat(base.filter(k => k !== have));
    // no full copy yet on a video that needs one: the quick look first, so you can start in a minute or two
    if (S.settings.quickLook !== false && (v.hdr || v.hwPlays === false)) return ['copyQuick'].concat(base.filter(k => k !== 'phone' && k !== 'phoneSw' || v.hwPlays !== false));
    let won = (S.settings.playback || {})[kindOf(v)];
    if (won === 'copy720' || won === 'copySharp' || won === 'copy') won = want; // a copy is what works: make it at the quality asked for
    const order = won && PLAYERS[won] ? [won].concat(base.filter(k => k !== won)) : base;
    // the tablet said none of its decoders can show this one (HDR, or bigger than 2560 like 4K): skip the phone's own player
    return v.hwPlays === false ? order.filter(k => k !== 'phone' && k !== 'phoneSw') : order;
  }
  const showMsg = t => { $('ed-msg').textContent = t; $('ed-msg').hidden = false; };
  let attemptTimer = 0;
  function tryPlayers(v, list, i, errs) {
    clearTimeout(attemptTimer);
    if (E.video !== v) return;
    if (i >= list.length) {
      E.try = null; nvOff();
      showMsg(`None of the ${list.length} ways could play this video on this tablet:\n` + errs.map((e, k) => `${k + 1}. ${e}`).join('\n') + '\nFrame grabs still work: drag the timeline and tap Grab photo.');
      return;
    }
    const key = list[i], P = PLAYERS[key];
    E.try = { v, list, i, errs, key };
    const fail = why => {
      if (!E.try || E.try.key !== key || E.video !== v) return;
      logEvent('player', v.name + ' · ' + P.label + ': ' + why);
      // a copy left from an earlier try that won't play: throw it away and make it again, once
      if (E.try.reused && !redo[v.id + key] && !/no phone player/.test(why)) {
        redo[v.id + key] = 1;
        const rel = v.proxies[P.copy]; delete v.proxies[P.copy]; if (v.proxy === rel) delete v.proxy;
        try { N.deleteFile(rel); } catch (e) {}
        save(); tryPlayers(v, list, i, errs); return;
      }
      errs.push(P.label + ': ' + why); tryPlayers(v, list, i + 1, errs);
    };
    E.try.fail = fail;
    if (i > 0) showMsg(`Trying ${i + 1} of ${list.length}: ${P.label}…`);
    const arm = (ms) => { clearTimeout(attemptTimer); attemptTimer = setTimeout(() => fail('no picture after ' + Math.round(ms / 1000) + ' s'), ms); };
    E.try.arm = arm;
    if (P.native && !P.copy) { webOff(); nvOn(v, P.native); arm(12000); return; }
    nvOff();
    if (!P.copy) { webPlay(mediaUrl(v.uri)); arm(9000); return; }
    const have = (v.proxies || {})[P.copy];
    const go = rel => { if (P.native) { webOff(); nvOn(v, P.native, 'rel:' + rel); arm(12000); } else { webPlay(fileUrl(rel, Date.now())); arm(9000); } };
    if (have) { E.try.reused = true; go(have); return; }
    E.try.why = errs.length ? '\n' + errs.map(x => '✗ ' + x).join('\n') : '';
    showMsg(`Trying ${i + 1} of ${list.length}: making a ${P.label}… 0%\nIf the tablet's own decoders can't read this video, the built-in one takes over. That is slower: a few minutes for a long video. You only wait once per video. The first long video of each kind also gets a short speed test (it sits near 0% for a minute or two).` + E.try.why);
    webOff();
    N.makeProxy(v.uri, v.id, P.copy).then(r => {
      v.proxies = v.proxies || {}; v.proxies[P.copy] = r.rel; save();
      if (r.how) logEvent('player', v.name + ' · ' + P.label + ' made: ' + r.how);
      if (!E.try || E.try.key !== key || E.video !== v) return;
      go(r.rel);
    }).catch(e => fail('could not make it (' + e.message + ')'));
  }
  function played() {
    clearTimeout(attemptTimer);
    const t = E.try; if (!t) return;
    E.try = null;
    $('ed-msg').hidden = true;
    const P = PLAYERS[t.key];
    if (P.copy && !P.quick) t.v.proxy = (t.v.proxies || {})[P.copy] || t.v.proxy; // the quick look is never used as a stand-in for the original
    S.settings.playback = S.settings.playback || {};
    if (P.quick) {
      // not remembered as the way for this kind of video: a full copy takes over as soon as one is there
      setTimeout(() => { if (E.video === t.v && E.try === null) { showMsg('Quick look: about one picture a second, sound and timing exact. Photos you grab still come from the original at full quality. The smooth copy comes from Prepare all videos or the cloud.'); setTimeout(() => { $('ed-msg').hidden = true; }, 9000); } }, 300);
    } else if (S.settings.playback[kindOf(t.v)] !== t.key) { S.settings.playback[kindOf(t.v)] = t.key; }
    E.playerName = P.label;
    logEvent('player', t.v.name + ' played with the ' + P.label + (t.errs.length ? ' after: ' + t.errs.join(' | ') : ''));
    save();
  }
  onNative('proxy', p => { if (E.try && PLAYERS[E.try.key].copy && E.mode === 'video' && E.video && (!p.id || String(p.id).indexOf(E.video.id + '_') === 0)) showMsg(`Trying ${E.try.i + 1} of ${E.try.list.length}: making a ${PLAYERS[E.try.key].label}… ${p.pct}%` + (E.try.why || '')); });

  // web player
  vid.poster = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  let webSeq = 0;
  function webPlay(url) { vid.style.visibility = ''; webSeq++; vid.src = url; vid.load(); }
  function webOff() { webSeq++; vid.removeAttribute('src'); vid.load(); }
  const frames = () => { try { return vid.getVideoPlaybackQuality().totalVideoFrames; } catch (e) { return 0; } };
  vid.addEventListener('loadeddata', () => {
    if (E.nvOn || !E.try) return;
    const seq = webSeq, t = E.try;
    if (!vid.videoWidth) { t.fail('sound but no picture'); return; }
    let done = false;
    const ok = () => { if (done || seq !== webSeq || E.try !== t) return; done = true; played(); };
    if (vid.requestVideoFrameCallback) vid.requestVideoFrameCallback(ok);
    // a paused video may not hand over a frame until it moves: nudge it, then check what was decoded
    setTimeout(() => {
      if (done || seq !== webSeq || E.try !== t) return;
      if (frames() > 0) { ok(); return; }
      const was = vid.muted; vid.muted = true;
      vid.play().catch(() => {}).finally(() => setTimeout(() => {
        vid.pause(); vid.muted = was;
        if (done || seq !== webSeq || E.try !== t) return;
        if (frames() > 0) { vid.currentTime = 0; ok(); } else t.fail('sound but no picture');
      }, 1200));
    }, 1500);
  });
  vid.addEventListener('error', () => {
    if (E.nvOn || !E.try) return;
    const t = E.try, P = PLAYERS[t.key], rel = P.copy && (t.v.proxies || {})[P.copy];
    if (rel && N.inspect) N.inspect(rel).then(i => logEvent('player', t.v.name + ' · ' + P.label + ' file: ' + JSON.stringify(i).slice(0, 1500))).catch(() => {});
    t.fail('error ' + (vid.error ? vid.error.code + (vid.error.message ? ' ' + vid.error.message : '') : ''));
  });

  // the phone's own player draws under the page, lined up with the stage; the video element stands in for it
  const NV = { t: 0, dur: NaN, paused: true, rate: 1, w: 0, h: 0, ready: 0 };
  const NV_PROPS = {
    currentTime: { get: () => NV.t, set: x => { NV.t = Math.max(0, +x || 0); N.nvSeek(NV.t * 1000); } },
    duration: { get: () => NV.dur }, paused: { get: () => NV.paused }, readyState: { get: () => NV.ready },
    playbackRate: { get: () => NV.rate, set: r => { NV.rate = +r || 1; N.nvRate(NV.rate); } },
    videoWidth: { get: () => NV.w }, videoHeight: { get: () => NV.h }, error: { get: () => null },
  };
  function nvOn(v, mode, src) {
    nvOff();
    webOff();
    Object.assign(NV, { t: 0, dur: NaN, paused: true, rate: 1, w: 0, h: 0, ready: 0 });
    Object.entries(NV_PROPS).forEach(([k, d]) => Object.defineProperty(vid, k, { ...d, configurable: true }));
    vid.play = () => { N.nvPlay(); return Promise.resolve(); };
    vid.pause = () => N.nvPause();
    vid.load = () => {};
    vid.style.visibility = 'hidden';
    stage.classList.add('native');
    resetZoom();
    E.nvOn = v.id;
    N.nvOpen(v.id, src || v.uri, mode);
    placeNative();
  }
  function nvOff() {
    if (!E.nvOn) return;
    E.nvOn = null;
    Object.keys(NV_PROPS).concat(['play', 'pause', 'load']).forEach(k => { delete vid[k]; });
    vid.style.visibility = '';
    stage.classList.remove('native');
    N.nvClose();
  }
  function placeNative() {
    if (!E.nvOn) return;
    const ed = $('v-editor'), show = E.mode === 'video' && ed && !ed.hidden;
    const sr = stage.getBoundingClientRect();
    let r = contentRect();
    if (!(r.w > 1 && r.h > 1)) r = { x: 0, y: 0, w: sr.width, h: sr.height };
    N.nvRect(sr.left + r.x, sr.top + r.y, r.w, r.h, show);
  }
  const fire = t => vid.dispatchEvent(new Event(t));
  onNative('nv', e => {
    if (!E.nvOn || !E.video || e.id !== E.nvOn) return;
    switch (e.type) {
      case 'size': NV.w = e.w; NV.h = e.h; layout(); break;
      case 'ready': if (!(NV.dur > 0)) { NV.dur = e.dur; NV.ready = Math.max(NV.ready, 1); fire('loadedmetadata'); layout(); } break;
      case 'frame': NV.ready = 2; fire('loadeddata'); played(); placeNative(); break;
      case 'time': NV.t = e.t; fire('timeupdate'); break;
      case 'seeked': NV.t = e.t; fire('seeked'); break;
      case 'play': NV.paused = false; fire('play'); break;
      case 'pause': NV.paused = true; fire('pause'); break;
      case 'ended': NV.paused = true; fire('pause'); fire('ended'); break;
      case 'error': if (E.try) E.try.fail(e.msg || 'error'); else showMsg("The phone's player stopped: " + (e.msg || '')); break;
    }
  });
  let raf = 0;
  const tick = () => { raf = 0; draw(); playhead(); };
  vid.addEventListener('timeupdate', () => { if (!raf) raf = requestAnimationFrame(tick); });
  vid.addEventListener('seeked', () => { if (!raf) raf = requestAnimationFrame(tick); });
  (function loop() { requestAnimationFrame(loop); if (!vid.paused && E.mode === 'video') { draw(); playhead(); } })();

  // ----- timeline: playhead, clip range, one bar per markup -----
  const tl = $('tl');
  const tAt = (clientX) => { const r = $('tl-track').getBoundingClientRect(); return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (vid.duration || 0); };
  function playhead() {
    const d = vid.duration || 0;
    $('tp-time').textContent = fmtTime(vid.currentTime) + ' / ' + fmtClock(d);
    $('tl-head').style.left = (d ? vid.currentTime / d * 100 : 0) + '%';
  }
  function timeline() {
    if (E.mode !== 'video' || !E.video) return;
    const d = vid.duration || E.video.duration / 1000 || 1;
    const clip = $('tl-clip');
    if (E.clipIn != null) {
      const a = E.clipIn, b = E.clipOut == null ? Math.min(d, a + 5) : E.clipOut;
      clip.hidden = false; clip.style.left = (a / d * 100) + '%'; clip.style.width = (Math.max(0, b - a) / d * 100) + '%';
    } else clip.hidden = true;
    $('tl-rows').innerHTML = anns().map(a => {
      const l = (a.t0 || 0) / d * 100, w = Math.max(.8, ((a.t1 == null ? d : a.t1) - (a.t0 || 0)) / d * 100);
      const name = a.type === 'callout' ? 'callout ' + a.n : a.type === 'text' ? '“' + (a.text || '').slice(0, 14) + '”' : a.type;
      return `<div class="tl-row"><div class="tl-bar${a.id === E.sel ? ' sel' : ''}" data-id="${a.id}" style="left:${l}%;width:${w}%;--c:${esc(a.color)}"><span class="h l" data-h="0"></span><b>${esc(name)}</b><span class="h r" data-h="1"></span></div></div>`;
    }).join('');
    const ms = E.video.moments || [];
    // chips stack in up to three lanes so findings said close together don't cover each other
    const tw = $('tl-track').clientWidth || 600, ends = [];
    let lanes = 1;
    const html = ms.map((m, i) => {
      const bad = m.cond && m.cond.length;
      if (!bad && !m.ok && !m.na) return '';
      const label = (m.shot ? '✓ ' : '') + (bad ? captionOf(m).replace(/ — .*/, '') : captionOf(m));
      const px = m.t / d * tw, w = Math.min(180, label.length * 6.4 + 22);
      let lane = ends.findIndex(e => e < px - w / 2 - 4);
      if (lane < 0) lane = ends.length < 3 ? ends.length : ends.indexOf(Math.min(...ends));
      ends[lane] = px + w / 2; lanes = Math.max(lanes, lane + 1);
      const l = Math.min(97, Math.max(3, m.t / d * 100));
      return `<button class="tl-m${bad ? '' : ' ok'}${m.shot ? ' done' : ''}" data-m="${i}" style="left:${l}%;top:${lane * 30}px" title="${esc(m.text || '')}">${esc(label)}</button>`;
    }).join('');
    $('tl-moments').innerHTML = html;
    $('tl-moments').style.height = (html ? lanes * 30 : 0) + 'px';
    playhead();
  }
  $('tl-track').addEventListener('pointerdown', e => {
    const mv = ev => { vid.currentTime = tAt(ev.clientX); };
    mv(e); vid.pause();
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });
  $('tl-rows').addEventListener('pointerdown', e => {
    const bar = e.target.closest('.tl-bar'); if (!bar) return;
    const a = anns().find(x => x.id === bar.dataset.id); if (!a) return;
    e.preventDefault();
    E.sel = a.id; snap();
    const h = e.target.dataset.h;
    const t0 = a.t0 || 0, t1 = a.t1 == null ? vid.duration : a.t1, start = tAt(e.clientX);
    const mv = ev => {
      const dt = tAt(ev.clientX) - start, d = vid.duration || 1e9;
      if (h === '0') a.t0 = Math.max(0, Math.min(t1 - .2, t0 + dt));
      else if (h === '1') a.t1 = Math.min(d, Math.max(a.t0 + .2, t1 + dt));
      else { const len = t1 - t0; a.t0 = Math.max(0, Math.min(d - len, t0 + dt)); a.t1 = a.t0 + len; }
      vid.currentTime = h === '1' ? a.t1 : a.t0;
      timeline(); draw();
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); save(); refresh(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
    refresh();
  });
  $('clip-in').addEventListener('click', () => { E.clipIn = vid.currentTime; if (E.clipOut != null && E.clipOut <= E.clipIn) E.clipOut = null; timeline(); refreshClip(); });
  $('clip-out').addEventListener('click', () => { if (E.clipIn == null) E.clipIn = Math.max(0, vid.currentTime - 5); E.clipOut = Math.max(E.clipIn + .3, vid.currentTime); timeline(); refreshClip(); });
  $('clip-save').addEventListener('click', () => {
    if (E.clipIn == null || E.clipOut == null) { ui.toast('Set the clip start and end first'); return; }
    const v = E.video;
    if (!v.unit) { ui.pickUnit('', u => { if (!u) return; v.unit = u; v.tagSrc = 'you'; save(); refresh(); ui.changed(); $('clip-save').click(); }); return; }
    v.clips = v.clips || [];
    const units = Object.values(S.videos).filter(x => x.unit === v.unit).flatMap(x => x.clips || []);
    const clip = { id: uid('c'), t0: +E.clipIn.toFixed(2), t1: +E.clipOut.toFixed(2), note: '', created: Date.now(), seq: units.reduce((m, c) => Math.max(m, c.seq || 0), 0) + 1 };
    v.clips.push(clip);
    E.clipIn = E.clipOut = null; save(); timeline(); refreshClip(); ui.changed();
    exportClip(v, clip);
  });

  async function exportClip(v, clip) {
    const lab = (v.anns || []).filter(a => a.type === 'text' && a.t1 >= clip.t0 && a.t0 <= clip.t1).map(a => a.text)[0]
      || (v.anns || []).filter(a => a.type === 'callout' && a.desc && a.t1 >= clip.t0 && a.t0 <= clip.t1).map(a => a.desc)[0] || '';
    clip.name = `Unit${v.unit}_clip${String(clip.seq).padStart(2, '0')}${lab ? '_' + safeName(lab) : ''}.mp4`;
    clip.status = 'exporting'; clip.pct = 0; refreshClip();
    ui.toast('Cutting ' + clip.name + ' in the background');
    try {
      const r = await N.exportClip({
        id: clip.id, uri: v.uri, proxy: v.proxy || '', t0: clip.t0, t1: clip.t1, width: v.w || vid.videoWidth, height: v.h || vid.videoHeight, fps: 30,
        anns: (v.anns || []).filter(a => a.t1 >= clip.t0 && a.t0 <= clip.t1), unit: v.unit, startMs: v.start,
        corner: S.settings.wmCorner, logo: S.settings.stamp.logo, dateOn: S.settings.stamp.date, stamp: stampTemplate(v.unit, v.location),
        mute: !S.settings.clipSound,
      });
      clip.rel = r.rel; clip.status = 'done';
      const folders = ['Stack ' + (+String(v.unit).slice(-2)), 'Unit ' + v.unit];
      if (S.settings.output) {
        try { await N.exportFile(S.settings.output.tree, folders, clip.name, clip.rel, 'video/mp4'); clip.exported = true; }
        catch (e) { ui.toast('Clip made, but not saved to your folder: ' + e.message); }
      }
      try { clip.queued = await queueDrive(clip.rel, clip.name, 'video/mp4', folders); } catch (e) {}
      ui.toast(clip.name + ' is ready');
    } catch (e) { clip.status = 'failed'; clip.error = e.message; ui.toast('Clip failed: ' + e.message); }
    save(); refreshClip(); ui.changed();
  }
  onNative('clip', p => {
    const c = E.video && (E.video.clips || []).find(x => x.id === p.id);
    if (c) { c.pct = p.pct; refreshClip(); }
  });
  function refreshClip() {
    const has = E.clipIn != null;
    const busy = E.video && (E.video.clips || []).find(c => c.status === 'exporting');
    $('clip-info').textContent = has ? `Clip ${fmtTime(E.clipIn)} – ${E.clipOut == null ? '…' : fmtTime(E.clipOut)}`
      : busy ? `Cutting clip… ${busy.pct || 0}%`
      : (E.video && E.video.clips && E.video.clips.length ? E.video.clips.length + ' clip' + (E.video.clips.length > 1 ? 's' : '') + ' saved' : '');
  }

  // ----- grab a photo -----
  $('tp-grab').addEventListener('click', () => doGrab());
  async function doGrab() {
    if (!E.video) return;
    if (!E.video.unit) { ui.pickUnit('', u => { if (!u) return; E.video.unit = u; E.video.tagSrc = 'you'; save(); refresh(); ui.changed(); doGrab(); }); return; }
    vid.pause();
    const t = vid.currentTime, id = uid('s');
    $('tp-grab').disabled = true;
    try {
      const r = await N.grab(E.video.uri, Math.round(t * 1000), id, E.video.proxy);
      const unit = E.video.unit;
      const seq = shotsFor(unit).reduce((m, s) => Math.max(m, s.seq || 0), 0) + 1;
      const carried = visible().map(a => { const c = JSON.parse(JSON.stringify(a)); delete c.t0; delete c.t1; c.id = uid('a'); return c; });
      const shot = { id, unit, videoId: E.video.id, t, takenAt: E.video.start + t * 1000, raw: r.file, w: r.w, h: r.h, anns: carried, note: '', seq, created: Date.now(), saved: false };
      shot.log = [{ at: Date.now(), what: 'frame grabbed at ' + fmtTime(t) + ' of ' + E.video.name }];
      const m = momentNear(E.video, t);
      if (m) {
        m.shot = id;
        E.nextEl = m.el;
        E.preset = m.cond && m.cond.length ? { cond: m.cond[0], el: m.el, caption: captionOf(m), from: 'your narration at ' + fmtTime(m.t) } : null;
        shot.heard = captionOf(m);
        if (!shot.note) shot.note = shot.heard; // what you said beats the raw words around the grab
      }
      S.shots[id] = shot; save(); ui.changed();
      N.hashFile('rel', r.file).then(h => { shot.rawSha = h.sha256; shot.rawSize = h.size; save(); }).catch(() => {});
      await openPhoto(shot);
      noteFromAudio(shot, true);
      if (onNote) onNote(shot);
    } catch (e) { ui.toast('Could not grab that frame: ' + e.message); }
    finally { $('tp-grab').disabled = false; }
  }

  async function openPhoto(shot) {
    E.mode = 'photo'; E.shot = shot; E.sel = null; E.undo = []; E.redo = [];
    E.video = S.videos[shot.videoId] || E.video;
    try { E.img = await loadImage(fileUrl(shot.raw)); } catch (e) { ui.toast('Photo file is missing'); return; }
    vid.pause();
    resetZoom();
    ui.showView('editor');
    $('ed-note').value = shot.note || '';
    aiLine(shot);
    refresh(); layout();
  }
  // Claude's suggestion for this photo (from the field app), when there is one
  function aiLine(shot) {
    const box = $('ph-ai'); if (!box) return;
    const a = shot && shot.ai;
    const waiting = shot && Object.values(S.ai || {}).some(p => p.kind === 'note' && p.ref === shot.id);
    if (a && a.note && a.note !== shot.note) { $('ph-ai-t').textContent = '✦ Claude: ' + a.note + (a.typeName ? ' · ' + a.typeName : ''); $('ph-ai-use').hidden = false; box.hidden = false; }
    else if (waiting) { $('ph-ai-t').textContent = '✦ Waiting for Claude (field app)…'; $('ph-ai-use').hidden = true; box.hidden = false; }
    else box.hidden = true;
  }
  $('ph-ai-use').addEventListener('click', () => { const s = E.shot; if (!s || !s.ai) return; s.note = s.ai.note; $('ed-note').value = s.note; save(); aiLine(s); });

  async function noteFromAudio(shot, quiet) {
    const v = S.videos[shot.videoId];
    if (!v || !N.speechReady()) { if (!quiet) ui.toast('Download the speech model in Settings first'); return; }
    $('ph-audio').textContent = 'Listening…';
    try {
      const r = await N.transcribe(v.uri, Math.max(0, (shot.t - 6) * 1000), (shot.t + 3) * 1000);
      const text = (r && r.text || '').trim();
      if (text && (!shot.note || !quiet)) {
        shot.note = text.charAt(0).toUpperCase() + text.slice(1);
        if (E.shot === shot) $('ed-note').value = shot.note;
        save();
      } else if (!text && !quiet) ui.toast('Nothing said around that moment');
    } catch (e) { if (!quiet) ui.toast(e.message); }
    finally { $('ph-audio').textContent = 'Note from video audio'; }
  }
  $('ph-audio').addEventListener('click', () => E.shot && noteFromAudio(E.shot, false));

  $('ph-mic').addEventListener('click', async () => {
    try { const t = await N.dictate(); if (t) { $('ed-note').value = ($('ed-note').value ? $('ed-note').value + ' ' : '') + t; E.shot.note = $('ed-note').value; save(); } }
    catch (e) { ui.toast(e.message); }
  });
  $('ed-note').addEventListener('input', () => { if (E.shot) { E.shot.note = $('ed-note').value; save(); } });
  $('ph-back').addEventListener('click', () => backToVideo());
  $('ph-delete').addEventListener('click', () => {
    if (!E.shot) return;
    ui.confirm('Delete this photo?', 'The grabbed frame and its markups are removed from the app. Files already saved to your folder stay there.', 'Delete', () => {
      N.deleteFile(E.shot.raw); if (E.shot.final) N.deleteFile(E.shot.final);
      delete S.shots[E.shot.id]; save(); ui.changed(); backToVideo();
    });
  });
  $('ph-save').addEventListener('click', async () => {
    const shot = E.shot; if (!shot) return;
    const b = $('ph-save'); b.disabled = true; b.textContent = 'Saving…';
    try {
      await finalize(shot, E.img);
      ui.toast('Photo ' + shot.seq + ' saved for Unit ' + shot.unit);
      backToVideo();
    } catch (e) { ui.toast('Could not save: ' + e.message); }
    finally { b.disabled = false; b.textContent = 'Save photo'; }
  });

  async function finalize(shot, img) {
    img = img || await loadImage(fileUrl(shot.raw));
    const v = S.videos[shot.videoId];
    const b64 = await renderPhoto(img, shot.anns, shot.unit, shot.takenAt, v && v.location);
    shot.final = 'final/' + shot.id + '.jpg';
    await N.saveImage(shot.final, b64);
    const lab = (shot.anns || []).filter(a => a.type === 'text').map(a => a.text).join(' ') || (shot.anns || []).filter(a => a.type === 'callout' && a.desc).map(a => a.desc)[0] || '';
    shot.name = `Unit${shot.unit}_${String(shot.seq).padStart(2, '0')}${lab ? '_' + safeName(lab) : ''}.jpg`;
    shot.saved = true; shot.finalAt = Date.now(); shot.exported = false;
    const nf = (shot.anns || []).filter(a => a.type === 'callout').length;
    (shot.log = shot.log || []).push({ at: Date.now(), what: 'saved with ' + (shot.anns || []).length + ' markups' + (nf ? ', ' + nf + ' numbered findings' : '') });
    if (S.settings.output) {
      try {
        await N.exportFile(S.settings.output.tree, ['Stack ' + (+String(shot.unit).slice(-2)), 'Unit ' + shot.unit], shot.name, shot.final, 'image/jpeg');
        shot.exported = true;
      } catch (e) { ui.toast('Saved in the app, but not to your folder: ' + e.message); }
    }
    try { shot.queued = await queueDrive(shot.final, shot.name, 'image/jpeg', ['Stack ' + (+String(shot.unit).slice(-2)), 'Unit ' + shot.unit]); } catch (e) { ui.toast('Not queued for Drive: ' + e.message); }
    save(); ui.changed();
  }

  function backToVideo() {
    E.mode = 'video'; E.shot = null; E.img = null; E.sel = null; E.undo = []; E.redo = [];
    if (E.video) { refresh(); layout(); } else ui.showView('videos');
  }

  // ----- open a video -----
  function openVideo(v, atTime) {
    E.mode = 'video'; E.shot = null; E.img = null; E.sel = null; E.undo = []; E.redo = []; E.clipIn = E.clipOut = null;
    if (!E.video || E.video.id !== v.id) {
      resetZoom();
      E.video = v;
      $('ed-msg').hidden = true;
      startVideo(v);
      if (v.unit && !v.listened && N.speechReady()) setTimeout(() => { if (E.video === v) listen(v, false); }, 1500); // hear the narration once, in the background
    } else E.video = v;
    if (atTime != null) vid.addEventListener('loadedmetadata', () => { vid.currentTime = atTime; }, { once: true });
    ui.showView('editor');
    refresh(); layout();
  }

  // Find out what the file is, then try the players in the order most likely to work for it.
  async function startVideo(v) {
    nvOff(); webOff();
    if (v.vcodec === undefined || v.hdr === undefined) {
      showMsg('Opening…');
      try { const p = await N.probe(v.uri); v.vcodec = p.vcodec || 'unknown'; v.hdr = !!p.hdr; v.needsCopy = !!p.needsCopy; if (p.hwPlays != null) v.hwPlays = !!p.hwPlays; if (p.fps && !v.fps) v.fps = p.fps; save(); }
      catch (e) { v.vcodec = 'unknown'; v.hdr = false; v.needsCopy = false; }
    }
    if (E.video !== v) return;
    tryPlayers(v, playerOrder(v), 0, []);
  }

  function refresh() {
    const photo = E.mode === 'photo';
    stage.classList.toggle('photo', photo);
    vid.hidden = photo;
    setTimeout(placeNative, 0);
    $('ed-transport').hidden = photo;
    $('tl').hidden = photo;
    $('ed-photo').hidden = !photo;
    const v = E.video, unit = photo ? E.shot.unit : v && v.unit;
    $('ed-title').textContent = photo ? `Photo ${E.shot.seq} · Unit ${unit}` : (v ? v.name : 'No video open');
    $('ed-sub').textContent = photo ? `${fmtTime(E.shot.t)} into ${v ? v.name : ''}` : (v ? (unit ? 'Unit ' + unit + (v.tagSrc === 'qr' ? ' · read from QR' : v.tagSrc === 'group' ? ' · same group' : '') : 'No unit yet') : '');
    $('ed-unit').textContent = unit ? 'Unit ' + unit : 'Set unit';
    $('ed-unit').classList.toggle('none', !unit);
    $('ed-presets').hidden = !photo;
    if (photo) $('ed-msg').hidden = true; // a player message belongs to the video, not the photo
    refreshTools(); timeline(); refreshClip(); draw(); renderSide(); renderPresets();
  }
  $('ed-unit').addEventListener('click', () => {
    if (E.mode === 'photo') { ui.pickUnit(E.shot.unit, u => { if (!u) return; E.shot.unit = u; save(); refresh(); ui.changed(); }); return; }
    if (!E.video) return;
    ui.pickUnit(E.video.unit, u => { E.video.unit = u; E.video.tagSrc = u ? 'you' : ''; save(); refresh(); ui.changed(); });
  });

  // ---------- pre-existing conditions: narration moments, finding presets, the checklist ----------
  /** The moment you named closest before this time (you say it, then hold the camera on it). */
  function momentNear(v, t) {
    const ms = (v && v.moments) || [];
    if (E.pendingMoment != null && ms[E.pendingMoment] && Math.abs(ms[E.pendingMoment].t - t) < 15) { const m = ms[E.pendingMoment]; E.pendingMoment = null; return m; }
    let best = null;
    ms.forEach(m => { if (m.cond && m.cond.length && m.t <= t + 1.5 && t - m.t < 8 && (!best || m.t > best.t)) best = m; });
    return best;
  }
  $('tl-moments').addEventListener('click', e => {
    const b = e.target.closest('[data-m]'); if (!b || !E.video) return;
    const i = +b.dataset.m, m = (E.video.moments || [])[i]; if (!m) return;
    E.pendingMoment = i; vid.pause(); vid.currentTime = Math.min((vid.duration || 1e9) - .1, m.t + 1.2); // you name it, then point at it
    ui.toast(captionOf(m) + ' · tap Grab photo when it is in view');
  });

  /** A circle drawn with a finding preset gets its numbered badge, joined to it, and a caption. */
  function addFinding(circle) {
    const unit = E.shot.unit, p = E.preset || {};
    const el = p.el || E.nextEl, cond = p.cond;
    const x = Math.max(circle.x0, circle.x1), y = Math.min(circle.y0, circle.y1);
    const n = nextCallout(unit);
    const cap = p.caption && p.el === el && p.cond === cond ? p.caption : captionOf({ el, cond: cond ? [cond] : [] });
    const badge = { id: uid('a'), type: 'callout', color: circle.color, size: circle.size, n, x0: Math.min(.96, x + .035), y0: Math.max(.04, y - .02), x1: (circle.x0 + circle.x1) / 2 + (x - (circle.x0 + circle.x1) / 2) * .72, y1: (circle.y0 + circle.y1) / 2 - ((circle.y1 - circle.y0) / 2) * .72,
      desc: cap, el, cond: cond || '', status: E.status, of: circle.id, from: p.from || 'marked on the photo' };
    circle.of = badge.id;
    anns().push(badge);
    if (p.caption) E.preset = { cond: p.cond, el: p.el }; // the narration caption is used once; the button stays on for more of the same
    if (!E.shot.note) { E.shot.note = cap; $('ed-note').value = cap; }
    (E.shot.log = E.shot.log || []).push({ at: Date.now(), what: 'finding ' + n + ' added: ' + cap });
  }
  function setStatus(a, st) {
    snap(); a.status = st; a.color = STATUS[st].color;
    const c = anns().find(x => x.id === a.of); if (c) c.color = a.color;
    save(); refresh();
  }

  function renderPresets() {
    const box = $('ed-presets'); if (!box || box.hidden) return;
    box.innerHTML = '<span class="muted small">Finding:</span>' + PRESETS.map(id => `<button data-preset="${id}" class="${E.preset && E.preset.cond === id ? 'on' : ''}">${esc(condById(id).label)}</button>`).join('')
      + `<button data-preset="" class="${E.preset && !E.preset.cond ? 'on' : ''}">Other…</button>`;
  }
  $('ed-presets').addEventListener('click', e => {
    const b = e.target.closest('[data-preset]'); if (!b) return;
    const id = b.dataset.preset;
    E.preset = E.preset && E.preset.cond === id && !E.preset.caption ? null : { cond: id, el: E.nextEl };
    if (E.preset) { E.tool = 'circle'; refreshTools(); }
    renderPresets();
  });

  /** Listen to the whole video once and keep what you named (the words go in a file; only the moments stay in the state). */
  let listening = null;
  async function listen(v, loud) {
    if (!v || listening) return;
    if (!N.speechReady()) { if (loud) ui.toast('Download the speech model in Settings first'); return; }
    listening = v.id; renderSide();
    try {
      const r = await N.transcribe(v.uri, 0, (v.duration || 0) + 1000);
      const words = (r && r.words) || [];
      try { await N.writeText('speech/' + v.id + '.json', JSON.stringify(words)); } catch (x) { /* the moments are what matter */ }
      v.moments = momentsFrom(words); v.listened = Date.now(); save();
      logEvent('speech', `${v.name}: ${words.length} words, ${v.moments.filter(m => m.cond && m.cond.length).length} findings named`);
      if (loud) ui.toast(v.moments.length ? `Heard ${v.moments.filter(m => m.cond && m.cond.length).length} findings and ${v.moments.length} items` : 'Nothing from the checklist heard in this video');
    } catch (x) { if (loud) ui.toast('Could not listen: ' + x.message); }
    listening = null;
    if (E.video === v) { timeline(); renderSide(); }
  }

  function renderSide() {
    const box = $('ed-side'); if (!box) return;
    const photo = E.mode === 'photo';
    const unit = photo ? E.shot && E.shot.unit : E.video && E.video.unit;
    if (photo && E.shot) {
      const fs = (E.shot.anns || []).filter(a => a.type === 'callout').sort((a, b) => a.n - b.n);
      box.innerHTML = `<div class="panel"><h4>Next finding on</h4><select id="sd-el">${ELEMENTS.filter(e => !e.noCheck).map(e => `<option value="${e.id}"${E.nextEl === e.id ? ' selected' : ''}>${esc(e.label)}</option>`).join('')}</select>
        <div class="sd-st">${Object.entries(STATUS).map(([k, s]) => `<button data-st="${k}" class="${E.status === k ? 'on' : ''}" style="--c:${s.color}"><i></i>${esc(s.label)}</button>`).join('')}</div>
        <p class="muted small">Pick a finding above the photo, then tap or circle it.${E.preset && E.preset.from ? ' <b>From ' + esc(E.preset.from) + ':</b> ' + esc(E.preset.caption || '') : ''}</p></div>
        <div class="panel"><h4>Findings on this photo</h4>${fs.length ? fs.map(a => `<div class="sd-f" data-fid="${a.id}"><span class="sd-n" style="background:${esc(a.color)}">${a.n}</span><div class="grow">
          <input data-fdesc="${a.id}" value="${esc(a.desc || '')}" placeholder="What it is, where, how big">
          <div class="sd-st small">${Object.entries(STATUS).map(([k, s]) => `<button data-fst="${k}" data-for="${a.id}" class="${(a.status || 'pre') === k ? 'on' : ''}" style="--c:${s.color}"><i></i>${esc(s.label.split(' ')[0])}</button>`).join('')}</div></div>
          <button data-fdel="${a.id}" class="danger" aria-label="Remove finding">✕</button></div>`).join('') : '<p class="muted small">None yet.</p>'}
        ${E.shot.rawSha ? `<p class="muted small">🔒 Untouched frame kept · fingerprint ${esc(E.shot.rawSha.slice(0, 10))}… · ${(E.shot.log || []).length} changes logged</p>` : ''}</div>`;
      return;
    }
    if (!E.video) { box.innerHTML = ''; return; }
    const v = E.video, ms = v.moments || [];
    const rows = unit ? checkFor(unit) : [];
    const chip = r => r.st === 'noted' ? `<span class="st n">● ${r.n} noted</span>` : r.st === 'heard-noted' ? `<span class="st n">● on video</span>`
      : r.st === 'ok' ? `<span class="st ok">✓ no defects</span>` : r.st === 'na' ? `<span class="st na">— not present</span>` : r.st === 'heard' ? `<span class="st hd">◐ filmed</span>` : `<span class="st">○ not covered</span>`;
    box.innerHTML = `${unit ? `<div class="panel"><h4>Unit ${esc(unit)} · checklist</h4><div class="ck">${rows.map(r => `<button class="ck-row" data-ck="${r.id}"><span>${esc(r.label)}${r.type ? ` <small class="muted">${esc(r.type)}</small>` : ''}</span>${r.field ? `<span class="st fa">${esc(r.field)}</span>` : chip(r)}</button>`).join('')}</div>
        <p class="muted small">Fills in from your photos and narration. Tap a row to set it yourself.</p></div>` : '<div class="panel"><p class="small">Set the unit to see its checklist.</p></div>'}
      <div class="panel"><h4>Narration</h4>${listening === v.id ? '<p class="small">◐ Listening to the video…</p>'
        : v.listened ? `<p class="small">${ms.filter(m => m.cond && m.cond.length).length} findings and ${ms.length} items heard · ${ms.filter(m => m.shot).length} grabbed</p>` : '<p class="small muted">Not listened to yet.</p>'}
        <div class="row wrap"><button id="sd-listen">${v.listened ? 'Listen again' : 'Listen for findings'}</button><button id="sd-script">Walk-through script</button></div></div>`;
  }
  $('ed-side').addEventListener('change', e => {
    if (e.target.id === 'sd-el') { E.nextEl = e.target.value; if (E.preset) E.preset = { cond: E.preset.cond, el: E.nextEl }; renderSide(); return; }
    const id = e.target.dataset.fdesc;
    if (id) { const a = anns().find(x => x.id === id); if (a) { snap(); a.desc = e.target.value.trim(); (E.shot.log = E.shot.log || []).push({ at: Date.now(), what: 'finding ' + a.n + ' caption: ' + a.desc }); save(); draw(); } }
  });
  $('ed-side').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.st) { E.status = b.dataset.st; renderSide(); return; }
    if (b.dataset.fst) { const a = anns().find(x => x.id === b.dataset.for); if (a) setStatus(a, b.dataset.fst); return; }
    if (b.dataset.fdel) { E.sel = b.dataset.fdel; $('ed-del').click(); return; }
    if (b.id === 'sd-listen') { listen(E.video, true); return; }
    if (b.id === 'sd-script') { scriptSheet(); return; }
    if (b.dataset.ck) { checkSheet(E.video && E.video.unit, b.dataset.ck); return; }
  });

  function scriptSheet() {
    ui.modal(`<h3>Walk-through script</h3><p class="muted small">Film every unit in this order and say these phrases: the tablet listens for them, puts each defect on the timeline and fills in the checklist.</p>
      <ol class="script">${SCRIPT.map(x => `<li><b>${esc(x.say)}</b><div class="small">${esc(x.what)}</div></li>`).join('')}</ol>
      <h4>How to say it</h4><ul class="small">${SCRIPT_RULES.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
      <h4>Words it knows</h4><p class="small"><b>Elements:</b> ${ELEMENTS.filter(e => !e.noCheck).map(e => esc(e.words.slice(-1)[0] === e.words[0] ? e.words[0] : e.words.filter(w => !w.includes(' ')).slice(-1)[0] || e.words[0])).join(', ')}.<br>
      <b>Conditions:</b> ${PRESETS.concat(['spall', 'dent', 'bent', 'efflor', 'mildew', 'fogged', 'etched', 'stiff', 'prior']).map(id => esc(condById(id).words.slice(-1)[0])).join(', ')}, and “good” when there is nothing.</p>
      <div class="row"><button data-close class="go">Done</button></div>`, e => { if (e.target.closest('[data-close]')) ui.closeModal(); });
  }
  function checkSheet(unit, elId) {
    if (!unit) return;
    const e = elById(elId), m = unitMeta(unit); m.check = m.check || {}; const cur = m.check[elId] || {};
    ui.modal(`<h3>${esc(e.label)} · Unit ${esc(unit)}</h3>
      <div class="row wrap">${[['ok', 'No defects'], ['na', 'Not present'], ['', 'Not covered yet']].map(([k, l]) => `<button data-cst="${k}" class="${(cur.st || '') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${e.types ? `<h4>Type</h4><div class="row wrap">${e.types.map(t => `<button data-ctype="${esc(t)}" class="${cur.type === t ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>` : ''}
      <p class="muted small">Findings on photos always count, whatever is set here.</p><div class="row"><button data-close class="go">Done</button></div>`, ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.cst != null) { cur.st = b.dataset.cst || undefined; m.check[elId] = cur; save(); ui.closeModal(); renderSide(); return; }
      if (b.dataset.ctype) { cur.type = cur.type === b.dataset.ctype ? '' : b.dataset.ctype; m.check[elId] = cur; save(); checkSheet(unit, elId); renderSide(); return; }
      if (b.dataset.close != null) { ui.closeModal(); }
    });
  }

  refreshTools();
  return { openVideo, listen, openPhoto, finalize, back: () => { if (E.mode === 'photo') { backToVideo(); return true; } return false; }, get state() { return E; }, refresh, placeNative,
    aiLine: () => { if (E.mode === 'photo' && E.shot) aiLine(E.shot); },
    playersTried: () => (S.settings.playback || {}), resetPlayers: () => { S.settings.playback = {}; save(); } };
}
