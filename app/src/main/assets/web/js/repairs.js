// Repair records: the editor sheet (code, stage, size, photos, notes) and measuring on a photo.
import { S, save, uid, esc, today, on, codes, codeOf, stagesList, stageIdx, stageColor, qtyFor, round2, sizeText, nextRepairNum, stackOf, floorOf, shotsFor } from './state.js';
import { N, fileUrl } from './native.js';
import { SURFACES } from './unitview.js';
import { MARKS } from './rdecals.js';

export function newRepair({ unit, drop, pos }) {
  const r = {
    id: uid('r'), src: 'tab', unit: unit || '', drop: String(drop || ''), stack: unit ? stackOf(unit) : '', floor: unit ? floorOf(unit) : '',
    num: nextRepairNum(drop), sub: '', item: '', type: '', pos: pos || null, shape: null, dims: {}, where: '', notes: '', prev: false,
    st: { [stagesList()[0][0]]: { date: today() } }, photos: { before: [], during: [], after: [] }, created: Date.now(), updated: Date.now(),
  };
  S.repairs[r.id] = r;
  return r;
}

const fmtQty = r => { const q = qtyFor(r), c = codeOf(r.item); return q ? round2(q) + ' ' + (c ? c.unit : '') : ''; };

/** The editor sheet for one repair. ui: {modal, closeModal, toast, changed}. */
// ----- before and after -----
const shotRel = s => s.final || s.out || s.file || s.raw || '';
const fmtD = d => { const t = Date.parse(d); return isNaN(t) ? '' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
/** The pair shown side by side: the chosen (or first) before photo and the chosen (or last) after photo. */
export function pairOf(r) {
  const b = (r.photos && r.photos.before) || [], a = (r.photos && r.photos.after) || [], c = r.cmp || {};
  return { before: b[Math.min(c.before || 0, b.length - 1)] || '', after: a[c.after != null ? Math.min(c.after, a.length - 1) : a.length - 1] || '' };
}
function compare(r) {
  const p = pairOf(r); if (!p.before && !p.after) return '';
  const st = stagesList(), first = st.map(([k]) => r.st && r.st[k] && r.st[k].date).find(Boolean), last = st.map(([k]) => r.st && r.st[k] && r.st[k].date).filter(Boolean).pop();
  const side = (rel, lab, k) => rel ? `<div class="ba-s"><img src="${esc(fileUrl(rel))}" alt="${lab}"><span class="ba-l">${lab}</span></div>` : `<div class="ba-s ba-none"><span>${k === 'after' ? 'After photo goes here' : 'No before photo yet'}</span><span class="ba-l">${lab}</span></div>`;
  const n = k => ((r.photos || {})[k] || []).length;
  const pickers = k => n(k) > 1 ? `<span class="small muted">${k}: </span>` + r.photos[k].map((x, i) => `<button class="chip${pairOf(r)[k] === x ? ' on' : ''}" data-cmpuse="${k}:${i}">${i + 1}</button>`).join('') : '';
  return `<div class="ba">${side(p.before, 'BEFORE' + (first ? ' · ' + esc(fmtD(first)) : ''), 'before')}${side(p.after, 'AFTER' + (p.after && last ? ' · ' + esc(fmtD(last)) : ''), 'after')}</div>
    ${n('before') > 1 || n('after') > 1 ? `<div class="row wrap ba-pick">${pickers('before')} ${pickers('after')}</div>` : ''}`;
}
/** Pick one of the unit's pre-existing photos as this repair's "before". */
function pickBefore(ui, r, id) {
  const shots = shotsFor(r.unit).filter(shotRel);
  ui.modal(`<h3>Before photo · Unit ${esc(r.unit)}</h3><p class="small muted">Pre-existing photos of this unit. Tap the one that shows this spot.</p>
    <div class="ba-grid">${shots.map(s => `<button data-s="${esc(s.id)}"><img src="${esc(fileUrl(shotRel(s)))}" alt=""><span class="small">${esc((s.note || '').slice(0, 60) || 'Photo ' + (s.seq || ''))}</span></button>`).join('')}</div>
    <div class="bar"><span class="grow"></span><button data-x>Back</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.s) { const s = S.shots[b.dataset.s], rel = s && shotRel(s); if (rel && !r.photos.before.includes(rel)) { r.photos.before.push(rel); r.cmp = r.cmp || {}; r.cmp.before = r.photos.before.length - 1; r.updated = Date.now(); save(); ui.changed(); } }
    editRepair(ui, id);
  });
}

export function editRepair(ui, id, { fresh } = {}) {
  const r = S.repairs[id]; if (!r) return;
  r.photos = r.photos || { before: [], during: [], after: [] };
  r.dims = r.dims || {};
  const ST = stagesList(), si = stageIdx(r);
  const cs = codes();
  const thumbs = k => (r.photos[k] || []).map((rel, i) => `<div class="rp-th"><img src="${esc(fileUrl(rel))}" alt="" data-view="${k}:${i}"><button class="rp-x" data-delph="${k}:${i}" aria-label="Remove">×</button></div>`).join('');
  ui.modal(`<h3>Repair #${esc(r.num)}${esc(r.sub || '')} <span class="rp-st" style="background:${stageColor(si, ST.length)}">${esc(si < 0 ? 'Not started' : ST[si][1])}</span></h3>
    <p>${esc(['Unit ' + (r.unit || '?'), r.drop ? 'Drop ' + r.drop : '', r.pos ? SURFACES[r.pos.s] || r.pos.s : ''].filter(Boolean).join(' · '))}${r.src === 'field' ? ' · from the field app' : ''}</p>
    <div class="rp-grid">
      <div class="field"><label>Repair type</label><select id="rp-item"><option value="">Other (type it below)</option>${cs.map(c => `<option value="${esc(c.id)}"${c.id === r.item ? ' selected' : ''}>${esc(c.name)}${c.unit ? ' (' + esc(c.unit) + ')' : ''}</option>`).join('')}</select></div>
      <div class="field"><label>${r.item ? 'Note on the type' : 'Type'}</label><input id="rp-type" value="${esc(r.type || '')}" placeholder="Concrete spall"></div>
      <div class="field"><label>Where on the unit</label><select id="rp-surf"><option value="">Not pinned</option>${Object.entries(SURFACES).map(([k, l]) => `<option value="${k}"${r.pos && r.pos.s === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <div class="field"><label>Location note</label><input id="rp-where" value="${esc(r.where || '')}" placeholder="Left of center, by the drain"></div>
      <div class="field"><label>Marked out with</label><select id="rp-mk">${Object.entries(MARKS).map(([k, l]) => `<option value="${k}"${(r.mk || 'spray') === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    </div>
    <div class="rp-stages">${ST.map(([k, nm], i) => `<button data-stage="${esc(k)}" class="${r.st && r.st[k] ? 'on' : ''}" style="--c:${stageColor(i, ST.length)}">${esc(nm)}<small>${r.st && r.st[k] ? esc(r.st[k].date || '') : 'tap when done'}</small></button>`).join('')}</div>
    <div class="rp-dims">
      <div class="field"><label>Length ft</label><input id="rp-L" type="number" inputmode="decimal" step="0.1" value="${esc(r.dims.L || '')}"></div>
      <div class="field"><label>Width ft</label><input id="rp-W" type="number" inputmode="decimal" step="0.1" value="${esc(r.dims.W || '')}"></div>
      <div class="field"><label>Depth in</label><input id="rp-D" type="number" inputmode="decimal" step="0.25" value="${esc(r.dims.D || '')}"></div>
      <div class="field"><label>Count</label><input id="rp-n" type="number" inputmode="numeric" step="1" value="${esc(r.dims.count || '')}"></div>
    </div>
    <p class="rp-size" id="rp-size">${esc(sizeText(r) || 'Type the size, or measure it on a photo')}${fmtQty(r) ? ' · <b>' + esc(fmtQty(r)) + '</b> for the quantities' : ''}</p>
    ${on('measure') ? '<div class="bar tight"><button data-measure>Measure on photo</button></div>' : ''}
    ${compare(r)}
    <div class="rp-photos">${['before', 'during', 'after'].map(k => `<div><div class="rp-ph-h">${k[0].toUpperCase() + k.slice(1)}</div><div class="rp-ths">${thumbs(k)}</div>
      <div class="row"><button data-cam="${k}" aria-label="Camera">Camera</button><button data-gal="${k}" aria-label="Gallery">Gallery</button></div>
      ${k === 'before' && r.unit && shotsFor(r.unit).some(shotRel) ? '<div class="row"><button data-pre>From this unit\'s photos</button></div>' : ''}</div>`).join('')}</div>
    <div class="field"><label>Notes</label><textarea id="rp-notes" rows="2">${esc(r.notes || '')}</textarea></div>
    <div class="sw"><span>Previous contractor's repair</span><button class="tog${r.prev ? ' on' : ''}" data-prev aria-label="Previous contractor"></button></div>
    <div class="bar"><button class="danger" data-del>Delete</button><span class="grow"></span><button class="go" data-ok>Done</button></div>`, async e => {
    const b = e.target.closest('button'); const img = e.target.closest('[data-view]');
    if (img && !b) { const [k, i] = img.dataset.view.split(':'); N.openFile(r.photos[k][+i], 'image/jpeg'); return; }
    if (!b) return;
    collect();
    if (b.dataset.stage) {
      const k = b.dataset.stage;
      r.st = r.st || {};
      if (r.st[k]) delete r.st[k]; else r.st[k] = { date: today() };
      touch(); editRepair(ui, id); return;
    }
    if ('prev' in b.dataset) { r.prev = !r.prev; touch(); editRepair(ui, id); return; }
    if ('pre' in b.dataset) { pickBefore(ui, r, id); return; }
    if (b.dataset.cmpuse) { const [k, i] = b.dataset.cmpuse.split(':'); r.cmp = r.cmp || {}; r.cmp[k] = +i; touch(); editRepair(ui, id); return; }
    if (b.dataset.cam || b.dataset.gal) {
      const k = b.dataset.cam || b.dataset.gal;
      try {
        const got = await N.pickImage('repairs/' + r.id + '_' + k + '_' + Date.now().toString(36) + '.jpg', !!b.dataset.cam);
        if (got && got.rel) { r.photos[k].push(got.rel); touch(); }
      } catch (x) { ui.toast('No photo: ' + x.message); }
      editRepair(ui, id); return;
    }
    if (b.dataset.delph) { const [k, i] = b.dataset.delph.split(':'); r.photos[k].splice(+i, 1); touch(); editRepair(ui, id); return; }
    if ('measure' in b.dataset) { measureOnPhoto(ui, r, () => editRepair(ui, id)); return; }
    if ('del' in b.dataset) {
      ui.closeModal();
      ui.confirm('Delete repair #' + r.num + '?', r.src === 'field' ? 'It stays in the field app; this only hides it here.' : 'Its photos and measurements go too.', 'Delete', () => {
        if (r.src === 'field') r.deleted = true; else delete S.repairs[id];
        save(); ui.changed();
      });
      return;
    }
    if ('ok' in b.dataset) { touch(); ui.closeModal(); ui.changed(); }
  });
  const live = () => { collect(); const el = document.getElementById('rp-size'); if (el) el.innerHTML = esc(sizeText(r) || 'Type the size, or measure it on a photo') + (fmtQty(r) ? ' · <b>' + esc(fmtQty(r)) + '</b> for the quantities' : ''); };
  ['rp-L', 'rp-W', 'rp-D', 'rp-n', 'rp-item'].forEach(k => { const el = document.getElementById(k); if (el) el.addEventListener('input', live); });
  function collect() {
    const g = k => { const el = document.getElementById(k); return el ? el.value.trim() : null; };
    if (g('rp-item') == null) return;
    r.item = g('rp-item'); r.type = g('rp-type'); r.where = g('rp-where'); r.notes = g('rp-notes');
    const mk = g('rp-mk'); if (mk && (mk !== 'spray' || r.mk)) r.mk = mk; // added only when picked: missing = blue spray
    const s = g('rp-surf');
    if (s && (!r.pos || r.pos.s !== s)) r.pos = { s, p: r.pos && r.pos.p || null };
    if (!s) r.pos = r.pos && r.pos.p ? r.pos : null;
    r.dims = { L: g('rp-L'), W: g('rp-W'), D: g('rp-D'), count: g('rp-n') };
    Object.keys(r.dims).forEach(k => { if (!r.dims[k]) delete r.dims[k]; });
    r.qty = qtyFor(r) ? round2(qtyFor(r)) : '';
  }
  function touch() { r.updated = Date.now(); save(); }
  if (fresh) setTimeout(() => { const el = document.getElementById('rp-item'); if (el) el.focus(); }, 60);
}

/** Set a known length on a photo, then drag to measure lengths or a box. Fills the repair's length and width. */

// ---- smart scale card: photo pixels → card inches ----
// Card layout (inches, ScaleCard.java): code side 0.8 (21 modules), code A at (0.15, 0.2), B at (2.65, 0.2).
// ZXing gives finder centers as [bottomLeft, topLeft, topRight], which sit 3.5 / 17.5 modules in.
export function cardPoints(text) {
  const B = /^FGSCALE:B/.test(text), x0 = 0.15 + (B ? 2.5 : 0), y0 = 0.2, m = 0.8 / 21;
  return [[x0 + 3.5 * m, y0 + 17.5 * m], [x0 + 3.5 * m, y0 + 3.5 * m], [x0 + 17.5 * m, y0 + 3.5 * m]];
}
function solve(A, b) { // Gaussian elimination with partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
/** Builds a map from photo pixels to inches on the card's plane. Returns {map(p), codes, rms} or null. */
export function scaleFrom(found, imgW) {
  const codes = (found && found.codes || []).filter(c => /^FGSCALE:[AB]/.test(c.text) && c.pts && c.pts.length >= 3);
  if (!codes.length) return null;
  const k = found.w ? imgW / found.w : 1;
  const pick = ['A', 'B'].map(L => codes.find(c => c.text.startsWith('FGSCALE:' + L))).filter(Boolean);
  const pairs = [];
  pick.forEach(c => cardPoints(c.text).forEach((q, i) => pairs.push([[c.pts[i][0] * k, c.pts[i][1] * k], q])));
  // normalise pixels for a well-conditioned solve
  const cx = pairs.reduce((a, p) => a + p[0][0], 0) / pairs.length, cy = pairs.reduce((a, p) => a + p[0][1], 0) / pairs.length;
  const sc = Math.max(1, ...pairs.map(p => Math.hypot(p[0][0] - cx, p[0][1] - cy)));
  const nrm = p => [(p[0] - cx) / sc, (p[1] - cy) / sc];
  let f;
  if (pairs.length >= 6) { // homography, h33 = 1, least squares
    const A = [], b = [];
    pairs.forEach(([p, q]) => { const [x, y] = nrm(p), [X, Y] = q;
      A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
      A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y); });
    const AtA = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => A.reduce((s, r) => s + r[i] * r[j], 0)));
    const Atb = Array.from({ length: 8 }, (_, i) => A.reduce((s, r, n) => s + r[i] * b[n], 0));
    const h = solve(AtA, Atb); if (!h) return null;
    f = p => { const [x, y] = nrm(p), w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
  } else { // one code: affine from its 3 points
    const A = [], b = [];
    pairs.forEach(([p, q]) => { const [x, y] = nrm(p); A.push([x, y, 1, 0, 0, 0]); b.push(q[0]); A.push([0, 0, 0, x, y, 1]); b.push(q[1]); });
    const h = solve(A, b); if (!h) return null;
    f = p => { const [x, y] = nrm(p); return [h[0] * x + h[1] * y + h[2], h[3] * x + h[4] * y + h[5]]; };
  }
  const rms = Math.sqrt(pairs.reduce((s, [p, q]) => { const r = f(p); return s + (r[0] - q[0]) ** 2 + (r[1] - q[1]) ** 2; }, 0) / pairs.length);
  return { map: f, codes: pick.length, rms, px: pairs.map(p => p[0]) };
}

export function measureOnPhoto(ui, r, back) {
  const all = ['before', 'during', 'after'].flatMap(k => (r.photos[k] || []).map(rel => ({ k, rel })));
  if (!all.length) { ui.toast('Add a photo of the repair first, with a scale card, tape or something of known length in it'); back(); return; }
  let pick = 0, mode = 'ref', ref = null, refFt = 0, lines = [], boxR = null, img = new Image(), drag = null, card = null, looking = false;
  const cardCache = {};
  // feet between two photo points: from the scale card if one was found, else from the known length
  const ftOf = (a, b) => {
    if (card) { const p = card.map(a), q = card.map(b); return Math.hypot(q[0] - p[0], q[1] - p[1]) / 12; }
    return ref && refFt ? Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.hypot(ref[1][0] - ref[0][0], ref[1][1] - ref[0][1]) * refFt : 0;
  };
  // a box drawn on the photo: average its opposite edges (the card corrects for the angle)
  const boxFt = ([a, b]) => {
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    return [(ftOf([x0, y0], [x1, y0]) + ftOf([x0, y1], [x1, y1])) / 2, (ftOf([x0, y0], [x0, y1]) + ftOf([x1, y0], [x1, y1])) / 2];
  };
  const scaled = () => !!card || (!!ref && !!refFt);
  const draw = () => {
    const c = document.getElementById('mp-c'); if (!c || !img.width) return;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, c.width, c.height);
    const sc = c.width / img.width;
    const seg = (a, b, col, txt) => {
      g.strokeStyle = col; g.lineWidth = 4; g.beginPath(); g.moveTo(a[0] * sc, a[1] * sc); g.lineTo(b[0] * sc, b[1] * sc); g.stroke();
      [a, b].forEach(p => { g.fillStyle = col; g.beginPath(); g.arc(p[0] * sc, p[1] * sc, 7, 0, 7); g.fill(); });
      if (txt) { g.font = '600 20px sans-serif'; g.fillStyle = '#000'; g.fillRect((a[0] + b[0]) / 2 * sc - 4, (a[1] + b[1]) / 2 * sc - 22, g.measureText(txt).width + 8, 26); g.fillStyle = '#fff'; g.fillText(txt, (a[0] + b[0]) / 2 * sc, (a[1] + b[1]) / 2 * sc - 3); }
    };
    if (card) card.px.forEach(p => { g.fillStyle = '#1d9e75'; g.beginPath(); g.arc(p[0] * sc, p[1] * sc, 6, 0, 7); g.fill(); });
    if (ref && !card) seg(ref[0], ref[1], '#ffd23f', refFt ? refFt + ' ft known' : 'known length');
    lines.forEach(l => seg(l[0], l[1], '#e24b4a', ftOf(l[0], l[1]) ? round2(ftOf(l[0], l[1])) + ' ft' : ''));
    if (boxR) {
      const [a, b] = boxR; g.strokeStyle = '#378add'; g.lineWidth = 4; g.strokeRect(Math.min(a[0], b[0]) * sc, Math.min(a[1], b[1]) * sc, Math.abs(b[0] - a[0]) * sc, Math.abs(b[1] - a[1]) * sc);
      const [wf, hf] = boxFt(boxR);
      if (wf) { g.font = '600 20px sans-serif'; g.fillStyle = '#000'; const t = round2(wf) + ' × ' + round2(hf) + ' ft'; g.fillRect(Math.min(a[0], b[0]) * sc, Math.min(a[1], b[1]) * sc - 28, g.measureText(t).width + 10, 26); g.fillStyle = '#fff'; g.fillText(t, Math.min(a[0], b[0]) * sc + 5, Math.min(a[1], b[1]) * sc - 8); }
    }
    const out = document.getElementById('mp-out');
    if (out) {
      const last = lines[lines.length - 1];
      const head = card ? `Scale card found (${card.codes === 2 ? 'both codes, angle corrected' : 'one code'}). Measures on the surface the card lies on. ` : looking ? 'Looking for a scale card… ' : '';
      out.textContent = head + (!scaled() ? (!ref ? 'Drag along something of known length: a tape, a rail post, a block.' : 'Type the known length below.')
        : boxR ? `Box ${boxFt(boxR).map(round2).join(' × ')} ft`
        : last ? `Last line ${round2(ftOf(last[0], last[1]))} ft (${round2(ftOf(last[0], last[1]) * 12)} in)` : 'Now drag to measure a length, or switch to Box.');
    }
  };
  const open = () => {
    ui.modal(`<h3>Measure on photo</h3>
      <div class="row wrap">${all.length > 1 ? all.map((a, i) => `<button data-ph="${i}" class="${i === pick ? 'on' : ''}">${a.k} ${i + 1}</button>`).join('') : ''}</div>
      <div class="row wrap" style="margin:8px 0"><button data-mode="ref" class="${mode === 'ref' ? 'on' : ''}">Known length</button><button data-mode="line" class="${mode === 'line' ? 'on' : ''}">Length</button><button data-mode="box" class="${mode === 'box' ? 'on' : ''}">Box</button>
        <input id="mp-ft" type="number" inputmode="decimal" step="0.01" placeholder="Known ft" style="width:120px" value="${refFt || ''}"><button data-in>in</button></div>
      <canvas id="mp-c" style="width:100%;touch-action:none;border-radius:10px;background:#000"></canvas>
      <p id="mp-out" class="muted"></p>
      <div class="bar"><button data-clear>Clear</button><span class="grow"></span><button data-x>Cancel</button><button class="go" data-use>Use these</button></div>`, e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.ph != null) { pick = +b.dataset.ph; ref = null; refFt = 0; lines = []; boxR = null; card = null; open(); return; }
      if (b.dataset.mode) { mode = b.dataset.mode; document.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b)); return; }
      if ('in' in b.dataset) { const el = document.getElementById('mp-ft'); const v = parseFloat(el.value) || 0; if (v) { refFt = round2(v / 12); el.value = refFt; draw(); } return; }
      if ('clear' in b.dataset) { lines = []; boxR = null; draw(); return; }
      if ('x' in b.dataset) { ui.closeModal(); back(); return; }
      if ('use' in b.dataset) {
        if (!scaled()) { ui.toast('No scale card found: set the known length first'); return; }
        const f = ftOf;
        r.dims = r.dims || {};
        if (boxR) { const [w, h] = boxFt(boxR); r.dims.L = String(round2(w)); r.dims.W = String(round2(h)); }
        else if (lines.length) { r.dims.L = String(round2(f(lines[0][0], lines[0][1]))); if (lines[1]) r.dims.W = String(round2(f(lines[1][0], lines[1][1]))); }
        r.qty = qtyFor(r) ? round2(qtyFor(r)) : '';
        r.updated = Date.now(); save(); ui.closeModal(); back();
      }
    });
    const ftEl = document.getElementById('mp-ft');
    ftEl.addEventListener('input', () => { refFt = parseFloat(ftEl.value) || 0; draw(); });
    const c = document.getElementById('mp-c');
    img = new Image();
    img.onload = () => {
      c.width = Math.min(1400, img.width); c.height = Math.round(c.width * img.height / img.width); draw();
      const rel = all[pick].rel, mine = pick;
      const use = found => { if (mine !== pick) return; card = scaleFrom(found, img.width); looking = false;
        if (card && mode === 'ref') { mode = 'line'; document.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x.dataset.mode === 'line')); }
        draw(); };
      if (cardCache[rel]) use(cardCache[rel]);
      else { looking = true; draw(); N.findScale(rel).then(f => { cardCache[rel] = f; use(f); }).catch(() => { looking = false; draw(); }); }
    };
    img.src = fileUrl(all[pick].rel);
    const at = e => { const rc = c.getBoundingClientRect(); return [(e.clientX - rc.left) / rc.width * img.width, (e.clientY - rc.top) / rc.height * img.height]; };
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); drag = [at(e), at(e)]; });
    c.addEventListener('pointermove', e => {
      if (!drag) return; drag[1] = at(e);
      if (mode === 'ref') ref = drag; else if (mode === 'box') boxR = drag; else { if (lines._live) lines[lines.length - 1] = drag; else { lines.push(drag); lines._live = true; } }
      draw();
    });
    c.addEventListener('pointerup', () => { drag = null; lines._live = false; if (mode === 'ref') document.getElementById('mp-ft').focus(); draw(); });
  };
  open();
}

/** Repairs as rows for a list on the unit card. */
export function repairRows(list) {
  const ST = stagesList();
  return list.sort((a, b) => (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0)).map(r => {
    const i = stageIdx(r), c = codeOf(r.item);
    return `<button class="rp-row" data-repair="${esc(r.id)}"><span class="rp-dot" style="background:${stageColor(i, ST.length)}"></span>
      <span class="grow"><b>#${esc(r.num)}${esc(r.sub || '')}</b> ${esc(c ? c.name : r.type || 'Repair')}<small>${esc([i < 0 ? 'Not started' : ST[i][1], sizeText(r), r.pos ? SURFACES[r.pos.s] || '' : ''].filter(Boolean).join(' · '))}</small></span></button>`;
  }).join('');
}
