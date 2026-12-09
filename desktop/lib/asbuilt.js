'use strict';
// Port of AsBuilt.java: as-built repair report (letter) and to-scale elevation drawings per drop
// (11x17 at 1/8" = 1', dropping to 1/16" when it doesn't fit, or letter "fit to page"). Data comes ready-made from the page.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const U = require('./pdfutil');
const { text, block, imageInfo, drawImage, writePdf, line } = U;
const { header, tp, optString, optInt, optArray, asObj } = require('./pdfs');

const W = 612, H = 792, M = 40;
const BLACK = '#000000', WHITE = '#ffffff';

const has = v => v !== undefined && v !== null;
const optDouble = (o, k, def) => { const v = o && has(o[k]) ? Number(o[k]) : NaN; return Number.isFinite(v) ? v : def; };
const optObj = (o, k) => (o && o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? o[k] : null);
const optBool = (o, k) => !!(o && (o[k] === true || o[k] === 'true'));
const safe = s => s.replace(/[^A-Za-z0-9 ._-]/g, '').trim().replace(/ /g, '_');
const isFile = f => { try { return !!f && fs.statSync(f).isFile(); } catch (e) { return false; } };
const circle = (doc, cx, cy, r, col) => doc.save().circle(cx, cy, r).fillColor(col.hex, col.alpha).fill().restore();

function drBox(doc) {
  doc.save().rect(W - M - 30, M - 12, 30, 20).lineWidth(1.5).strokeColor(BLACK).stroke().restore();
  const dr = tp(12, true, BLACK);
  text.at(doc, 'DR', W - M - 15 - text.width(doc, 'DR', dr) / 2, M + 3, dr);
}

/**
 * j: {title, scope, company, address, date, inspector, stages[], totals[{type,unit,qty,count}],
 *     repairs[{no, code, type, where, stage, color, dates[[name,date]], size, notes, photos{before[],during[],after[]}}]}
 */
async function report(filesDir, data) {
  const j = asObj(data);
  const dir = path.join(filesDir, 'pdf');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'AsBuilt_' + safe(optString(j, 'scope', 'repairs')) + '.pdf');
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false });
  let pageNo = 1;
  doc.addPage({ size: [W, H], margin: 0 });
  const ink = tp(10, false, BLACK), inkB = tp(12, true, BLACK), mute = tp(9, false, 0xFF555555);
  const thin = (x0, y0, x1, y1) => line(doc, x0, y0, x1, y1, 0.5, '#999999');
  text.at(doc, optString(j, 'company', 'DR Building and Restoration'), M, M + 4, inkB);
  drBox(doc);
  line(doc, M, M + 14, W - M, M + 14, 1.5, BLACK);
  let y = M + 50;
  text.at(doc, 'As-built repairs', M, y, tp(24, true, BLACK));
  y += 28;
  text.at(doc, optString(j, 'title'), M, y, tp(16, true, BLACK));
  y += 16;
  y += block(doc, optString(j, 'address'), mute, M, y, W - 2 * M) + 10;
  const reps = optArray(j, 'repairs');
  const rows = [['Date', optString(j, 'date')], ['Prepared by', optString(j, 'inspector')], ['Repairs', String(reps == null ? 0 : reps.length)]];
  for (const r of rows) { text.at(doc, r[0], M, y, mute); text.at(doc, r[1], M + 100, y, ink); y += 15; }

  // stage counts
  const stages = optArray(j, 'stages');
  if (stages && reps) {
    y += 10;
    text.at(doc, 'Where they stand', M, y, inkB);
    y += 6;
    thin(M, y, W - M, y);
    y += 14;
    let x = M;
    for (const st of stages) {
      let n = 0;
      for (const r of reps) if (String(st) === optString(r, 'stage')) n++;
      text.at(doc, st + '  ' + n, x, y, ink);
      x += (W - 2 * M) / stages.length;
    }
    y += 18;
  }
  // quantity totals
  const totals = optArray(j, 'totals');
  if (totals && totals.length > 0) {
    y += 8;
    text.at(doc, 'Quantities', M, y, inkB);
    y += 6;
    thin(M, y, W - M, y);
    y += 14;
    text.at(doc, 'Repair type', M, y, mute);
    text.at(doc, 'Count', M + 330, y, mute);
    text.at(doc, 'Quantity', M + 400, y, mute);
    y += 14;
    for (const t of totals) {
      if (y > H - M - 20) break;
      block(doc, optString(t, 'type'), ink, M, y - 10, 320);
      text.at(doc, String(optInt(t, 'count')), M + 330, y, ink);
      text.at(doc, optString(t, 'qty') + ' ' + optString(t, 'unit'), M + 400, y, ink);
      y += 15;
    }
  }

  // one block per repair, three photos across
  if (reps) {
    const blockH = 230;
    y = H;
    for (const r of reps) {
      if (y + blockH > H - M) {
        pageNo++;
        doc.addPage({ size: [W, H], margin: 0 });
        header(doc, optString(j, 'title') + ' · As-built repairs', pageNo);
        y = M + 24;
      }
      circle(doc, M + 6, y + 6, 6, U.color(optString(r, 'color'), U.argb(0xFF888780)));
      text.at(doc, optString(r, 'no') + '  ' + optString(r, 'type') + (optString(r, 'code') === '' ? '' : '  (' + optString(r, 'code') + ')'), M + 18, y + 10, inkB);
      const st = optString(r, 'stage');
      text.at(doc, st, W - M - text.width(doc, st, inkB), y + 10, inkB);
      let ty = y + 18;
      ty += block(doc, optString(r, 'where'), mute, M, ty, W - 2 * M) + 2;
      ty += block(doc, optString(r, 'size'), ink, M, ty, W - 2 * M) + 2;
      const dates = optArray(r, 'dates');
      if (dates && dates.length > 0) {
        let sb = '';
        for (const p of dates) {
          if (sb.length > 0) sb += '   ';
          const a = Array.isArray(p) ? p : [];
          sb += (has(a[0]) ? String(a[0]) : '') + ' ' + (has(a[1]) ? String(a[1]) : '');
        }
        ty += block(doc, sb, mute, M, ty, W - 2 * M) + 2;
      }
      if (optString(r, 'notes') !== '') ty += block(doc, optString(r, 'notes'), ink, M, ty, W - 2 * M) + 2;
      // photos
      const ph = optObj(r, 'photos');
      const kinds = ['before', 'during', 'after'];
      const pw = (W - 2 * M - 20) / 3, phH = Math.max(60, y + blockH - 18 - ty - 4);
      for (let k = 0; k < 3; k++) {
        const px = M + k * (pw + 10);
        const list = ph ? optArray(ph, kinds[k]) : null;
        const boxTop = ty + 4, boxBottom = ty + 4 + phH;
        doc.save().rect(px, boxTop, pw, phH).lineWidth(0.5).strokeColor('#bbbbbb').stroke().restore();
        if (list && list.length > 0) {
          const f = has(list[0]) && list[0] !== '' ? path.join(filesDir, String(list[0])) : null;
          const b = isFile(f) ? imageInfo(doc, f) : null;
          if (b) {
            const sc = Math.min(pw / b.width, phH / b.height);
            const dw = b.width * sc, dh = b.height * sc;
            drawImage(doc, b, px + (pw - dw) / 2, boxTop + (phH - dh) / 2, dw, dh);
          }
        }
        const lab = kinds[k].charAt(0).toUpperCase() + kinds[k].slice(1) + (list && list.length > 1 ? ' (+' + (list.length - 1) + ')' : '');
        text.at(doc, lab, px, boxBottom + 11, mute);
      }
      y += blockH;
      thin(M, y - 6, W - M, y - 6);
    }
  }
  await writePdf(doc, out);
  return out;
}

/**
 * Flat wall view of each drop. j: {company, address, date, mode:"scale"|"fit", drops:[{
 *   drop, widthFt, floors, floorH, units:[{floor, unit, x0, x1, balcony:{depth, rail, sides, sliders} | null}],
 *   repairs:[{n, x, y, w, h, kind, hidden, color}], key:[{n, text}]}]}
 * x along the wall from its left end, y up from the ground, all in feet.
 */
async function elevations(filesDir, data) {
  const j = asObj(data);
  const scale = optString(j, 'mode') !== 'fit';
  const pw = scale ? 1224 : 792, ph = scale ? 792 : 612; // 11x17 or letter, landscape
  const dir = path.join(filesDir, 'pdf');
  fs.mkdirSync(dir, { recursive: true });
  const drops = optArray(j, 'drops');
  const name = drops && drops.length === 1 ? 'Elevation_Drop' + safe(optString(drops[0], 'drop')) : 'Elevations';
  const out = path.join(dir, name + (scale ? '_11x17' : '_letter') + '.pdf');
  const doc = new PDFDocument({ size: [pw, ph], margin: 0, autoFirstPage: false });
  const ink = tp(8, false, BLACK), inkB = tp(11, true, BLACK), mute = tp(7, false, 0xFF555555), num = tp(7, true, WHITE);
  const fillRect = (x0, y0, x1, y1, col, a) => doc.save().rect(x0, y0, x1 - x0, y1 - y0).fillColor(col, a == null ? 1 : a).fill().restore();
  const strokeRect = (x0, y0, x1, y1, w, col, a, dash) => {
    doc.save();
    if (dash) doc.dash(dash[0], { space: dash[1] });
    doc.rect(x0, y0, x1 - x0, y1 - y0).lineWidth(w).strokeColor(col, a == null ? 1 : a).stroke().restore();
  };
  for (let di = 0; drops && di < drops.length; di++) {
    const d = drops[di] || {};
    doc.addPage({ size: [pw, ph], margin: 0 });
    const m = 30, keyW = scale ? 300 : 200;
    const areaW = pw - 2 * m - keyW - 20, areaH = ph - 2 * m - 70;
    const wft = Math.max(4, optDouble(d, 'widthFt', 30));
    const floors = optInt(d, 'floors', 6);
    const fh = optDouble(d, 'floorH', 10), hft = floors * fh + 4;
    // 1/8" = 1' is 9 pt per foot; drop to 1/16" if it doesn't fit the sheet
    let ppf = scale ? 9 : Math.min(areaW / wft, areaH / hft);
    let scaleTxt = 'Scale 1/8" = 1\'-0" on 11x17';
    if (scale && (wft * ppf > areaW || hft * ppf > areaH)) { ppf = 4.5; scaleTxt = 'Scale 1/16" = 1\'-0" on 11x17'; }
    if (!scale) scaleTxt = 'Fit to page, use the scale bar';
    const P = ppf;
    const ox = m + (areaW - wft * P) / 2, base = m + 20 + areaH - (areaH - hft * P) / 2;
    // ground line
    line(doc, ox - 10, base, ox + wft * P + 10, base, 0.8, BLACK);
    fillRect(ox, base - floors * fh * P, ox + wft * P, base, '#f4f1ea');
    strokeRect(ox, base - floors * fh * P, ox + wft * P, base, 0.6, BLACK);
    const slab = '#cbc4b4', glass = '#9db7c8';
    const units = optArray(d, 'units');
    for (let i = 0; units && i < units.length; i++) {
      const u = units[i] || {};
      const x0 = ox + optDouble(u, 'x0', 0) * P, x1 = ox + optDouble(u, 'x1', 0) * P;
      const fy = base - (optInt(u, 'floor') - 1) * fh * P;
      const b = optObj(u, 'balcony');
      // sliders / windows on the wall
      const sl = b ? Math.max(1, optInt(b, 'sliders', 2)) : 2;
      const gw = (x1 - x0) * 0.8 / sl, gx = x0 + (x1 - x0) * 0.1;
      for (let s = 0; s < sl; s++) fillRect(gx + s * gw + 1, fy - (fh - 1.5) * P, gx + (s + 1) * gw - 1, fy - 1.2 * P, glass);
      if (b) {
        const slabT = optDouble(b, 'slab', 8) / 12 * P, rail = optDouble(b, 'rail', 42) / 12 * P;
        fillRect(x0, fy - slabT, x1, fy, slab);
        strokeRect(x0, fy - slabT, x1, fy, 0.6, BLACK);
        const sides = optString(b, 'sides', 'both');
        const wallT = optDouble(b, 'sideThick', 6) / 12 * P;
        const left = sides !== 'right' && sides !== 'rail', right = sides !== 'left' && sides !== 'rail';
        if (left) fillRect(x0, fy - slabT - rail, x0 + wallT, fy - slabT, slab);
        if (right) fillRect(x1 - wallT, fy - slabT - rail, x1, fy - slabT, slab);
        const r0 = left ? x0 + wallT : x0, r1 = right ? x1 - wallT : x1;
        line(doc, r0, fy - slabT - rail, r1, fy - slabT - rail, 1, BLACK);
        const step = Math.fround(Math.max(3, 4 * P / 9));
        for (let px = Math.fround(r0); px <= Math.fround(r1); px = Math.fround(px + step)) line(doc, px, fy - slabT - rail, px, fy - slabT, 0.8, BLACK);
      }
      text.at(doc, optString(u, 'unit'), x0 + 3, fy - (fh - 2.2) * P, mute);
    }
    // floor lines
    for (let f = 1; f < floors; f++) line(doc, ox, base - f * fh * P, ox + wft * P, base - f * fh * P, 0.4, '#aaaaaa');
    // repairs
    const reps = optArray(d, 'repairs');
    for (let i = 0; reps && i < reps.length; i++) {
      const r = reps[i] || {};
      const col = U.color(optString(r, 'color'), U.argb(0xFFE24B4A));
      const rx = ox + optDouble(r, 'x', 0) * P, ry = base - optDouble(r, 'y', 0) * P;
      const rw = Math.max(2, optDouble(r, 'w', 0) * P), rh = Math.max(2, optDouble(r, 'h', 0) * P);
      const dash = optBool(r, 'hidden') ? [3, 2] : null;
      const kind = optString(r, 'kind', 'area');
      if (kind === 'line') line(doc, rx - rw / 2, ry, rx + rw / 2, ry - rh, 1.4, col, dash);
      else if (kind !== 'point') {
        fillRect(rx - rw / 2, ry - rh / 2, rx + rw / 2, ry + rh / 2, col.hex, 0x44 / 255);
        strokeRect(rx - rw / 2, ry - rh / 2, rx + rw / 2, ry + rh / 2, 1.4, col.hex, col.alpha, dash);
      }
      circle(doc, rx, ry, 5.5, col);
      const n = String(optInt(r, 'n'));
      text.at(doc, n, rx - text.width(doc, n, num) / 2, ry + 2.5, num);
    }
    // key
    const kx = pw - m - keyW;
    let ky = m + 30;
    text.at(doc, 'Drop ' + optString(d, 'drop') + ' elevation', kx, ky, tp(14, true, BLACK));
    ky += 16;
    text.at(doc, optString(j, 'address'), kx, ky, mute);
    ky += 18;
    const key = optArray(d, 'key');
    for (let i = 0; key && i < key.length && ky < ph - m - 70; i++) {
      const k = key[i] || {};
      circle(doc, kx + 5, ky - 3, 5, U.color(optString(k, 'color'), U.argb(0xFF888780)));
      const n = String(optInt(k, 'n'));
      text.at(doc, n, kx + 5 - text.width(doc, n, num) / 2, ky, num);
      ky += Math.max(12, block(doc, optString(k, 'text'), ink, kx + 16, ky - 9, Math.trunc(keyW) - 16) + 3);
    }
    if (!key || key.length === 0) text.at(doc, 'No repairs on this drop yet.', kx, ky, ink);
    text.at(doc, 'Dashed: on the soffit or balcony floor, shown where it sits along the wall', kx, ph - m - 54, mute);
    // title block and scale bar
    strokeRect(kx, ph - m - 46, pw - m, ph - m, 0.8, BLACK);
    text.at(doc, optString(j, 'company', 'DR Building and Restoration'), kx + 6, ph - m - 32, inkB);
    text.at(doc, scaleTxt + '  ·  ' + optString(j, 'date'), kx + 6, ph - m - 18, ink);
    text.at(doc, 'Sheet ' + (di + 1) + ' of ' + drops.length, kx + 6, ph - m - 6, mute);
    const sbx = m, sby = ph - m - 6;
    for (let s = 0; s < 4; s++) fillRect(sbx + s * 5 * P, sby - 4, sbx + (s + 1) * 5 * P, sby, s % 2 === 0 ? BLACK : WHITE);
    strokeRect(sbx, sby - 4, sbx + 20 * P, sby, 0.8, BLACK);
    text.at(doc, '0', sbx, sby - 7, mute);
    text.at(doc, '10 ft', sbx + 10 * P - 6, sby - 7, mute);
    text.at(doc, '20 ft', sbx + 20 * P - 8, sby - 7, mute);
  }
  if (!drops || !drops.length) doc.addPage({ size: [pw, ph], margin: 0 }); // a PDF needs a page
  await writePdf(doc, out);
  return out;
}

module.exports = { report, elevations };
