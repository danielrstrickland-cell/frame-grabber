'use strict';
// Port of Pdfs.java: the per-unit pre-existing conditions report (with optional 3D cover image, signatures page)
// and the printable QR unit cards. Same pages, positions, text and data fields as the Android build.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const U = require('./pdfutil');
const { text, lay, draw, block, imageInfo, drawImage, writePdf, line } = U;

const W = 612, H = 792, M = 40; // US Letter in points

// org.json opt* helpers
const has = v => v !== undefined && v !== null;
const optString = (o, k, def = '') => (o && has(o[k]) ? String(o[k]) : def);
const optInt = (o, k, def = 0) => { const v = o && has(o[k]) ? Number(o[k]) : NaN; return Number.isFinite(v) ? Math.trunc(v) : def; };
const optArray = (o, k) => (o && Array.isArray(o[k]) ? o[k] : null);
const asObj = v => (typeof v === 'string' ? JSON.parse(v) : v || {});

/** A text style like Pdfs.tp(size, bold, color). */
const tp = (size, bold, color) => ({ size, bold, color: typeof color === 'number' ? U.argb(color).hex : color });
const BLACK = '#000000', WHITE = '#ffffff';

function newPage(doc) { doc.addPage({ size: [W, H], margin: 0 }); }

function fillCircle(doc, cx, cy, r, col) {
  doc.save().circle(cx, cy, r).fillColor(col.hex, col.alpha).fill().restore();
}

/** A numbered finding badge in its status colour (orange pre-existing, red during work, green repaired, blue reference). */
function badge(doc, cx, cy, n, hex) {
  fillCircle(doc, cx, cy, 7.5, U.color(hex, U.argb(0xFFF29A1F)));
  const t = tp(8.5, true, WHITE), s = String(n);
  text.at(doc, s, cx - text.width(doc, s, t) / 2, cy + 3, t);
}

function header(doc, left, pageNo) {
  const small = tp(9, false, 0xFF555555);
  text.at(doc, left, M, M, small);
  const pg = 'p' + pageNo;
  text.at(doc, pg, W - M - text.width(doc, pg, small), M, small);
  line(doc, M, M + 6, W - M, M + 6, 0.5, '#999999');
}

/** Keeps a running y and starts a new page (with the header) when a block would not fit. */
class Pager {
  constructor(doc, y, pageNo, title) { this.doc = doc; this.y = y; this.pageNo = pageNo; this.title = title; }
  /** True when it had to start a new page. */
  need(h) {
    if (this.y + h <= H - M) return false;
    this.pageNo++;
    newPage(this.doc);
    header(this.doc, this.title, this.pageNo);
    this.y = M + 30;
    return true;
  }
}

const fileIn = (filesDir, rel) => (rel ? path.join(filesDir, rel) : null);
const isFile = f => { try { return !!f && fs.statSync(f).isFile(); } catch (e) { return false; } };

async function unitReport(filesDir, data) {
  const j = asObj(data);
  const unit = optString(j, 'unit');
  const dir = path.join(filesDir, 'pdf');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'Unit' + unit + '_PreExisting.pdf');
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false });
  let pageNo = 1;
  const company = optString(j, 'company', 'DR Building and Restoration');

  // Cover
  newPage(doc);
  const ink = tp(11, false, BLACK), inkB = tp(13, true, BLACK), mute = tp(10, false, 0xFF555555);
  text.at(doc, company, M, M + 4, inkB);
  doc.save().rect(W - M - 30, M - 12, 30, 20).lineWidth(1.5).strokeColor(BLACK).stroke().restore();
  const dr = tp(12, true, BLACK);
  text.at(doc, 'DR', W - M - 15 - text.width(doc, 'DR', dr) / 2, M + 3, dr);
  line(doc, M, M + 14, W - M, M + 14, 1.5, BLACK);
  let y = M + 50;
  text.at(doc, 'Pre-existing conditions', M, y, tp(24, true, BLACK));
  y += 30;
  text.at(doc, 'Unit ' + unit, M, y, tp(20, true, BLACK));
  y += 18;
  y += block(doc, optString(j, 'address'), mute, M, y, W - 2 * M) + 14;
  const photosA = optArray(j, 'photos'), clipsA = optArray(j, 'clips');
  const rows = [
    ['Stack / floor', optString(j, 'stack') + ' / ' + optString(j, 'floor')],
    ['Inspected', optString(j, 'date')],
    ['Inspector', optString(j, 'inspector')],
    ['Photos / clips', photosA == null ? '0' : photosA.length + ' / ' + (clipsA == null ? 0 : clipsA.length)],
  ];
  // 3D view of the building with this unit picked out, beside the details
  const model = optString(j, 'model') === '' ? null : fileIn(filesDir, optString(j, 'model'));
  const hasModel = isFile(model);
  if (hasModel) {
    const mb = imageInfo(doc, model);
    if (mb) {
      const bw = 250, bh = Math.min(170, bw * mb.height / mb.width);
      drawImage(doc, mb, W - M - bw, y - 12, bw, bh);
    }
  }
  for (const r of rows) {
    text.at(doc, r[0], M, y, mute);
    text.at(doc, r[1], M + 110, y, ink);
    y += 16;
  }
  y += 16;
  if (hasModel) y = Math.max(y, M + 50 + 30 + 18 + 190);
  const summary = optString(j, 'summary');
  if (summary !== '') {
    text.at(doc, 'Summary', M, y, inkB);
    y += 8;
    y += block(doc, summary, ink, M, y, W - 2 * M) + 16;
  }
  const ops = optArray(j, 'openings');
  if (ops && ops.length > 0) {
    text.at(doc, 'Shutters, screens and doors', M, y, inkB);
    y += 8;
    for (let i = 0; i < ops.length; i++) y += block(doc, '• ' + (has(ops[i]) ? String(ops[i]) : ''), ink, M, y, W - 2 * M) + 4;
    y += 12;
  }
  const title = 'Unit ' + unit + ' · Pre-existing conditions';
  // pages that run on: a new page with a header when the next block would not fit
  const pg = new Pager(doc, y, pageNo, title);

  // what was checked: every element, found or fine, so nothing reads as skipped
  const checked = optArray(j, 'checked');
  if (checked && checked.length > 0) {
    pg.need(40);
    text.at(doc, 'What was checked', M, pg.y, inkB);
    pg.y += 8;
    const c1 = M, c2 = M + 150, c3 = W - M - 52;
    const th = tp(9.5, true, 0xFF333333), td = tp(9.5, false, BLACK);
    doc.save().rect(M, pg.y, W - 2 * M, 16).fillColor('#f0eee9').fill().restore();
    text.at(doc, 'Element', c1 + 4, pg.y + 11, th); text.at(doc, 'Condition', c2 + 4, pg.y + 11, th); text.at(doc, 'Photos', c3 + 4, pg.y + 11, th);
    pg.y += 16;
    for (const r of checked) {
      const le = lay(doc, optString(r, 'el'), td, Math.trunc(c2 - c1 - 8)), lc = lay(doc, optString(r, 'cond'), td, Math.trunc(c3 - c2 - 8));
      const h = Math.max(le.height, lc.height) + 6;
      if (pg.need(h + 2)) { text.at(doc, 'What was checked (continued)', M, pg.y, inkB); pg.y += 8; }
      draw(doc, le, c1 + 4, pg.y + 3); draw(doc, lc, c2 + 4, pg.y + 3);
      text.at(doc, optString(r, 'photos'), c3 + 4, pg.y + 12, td);
      line(doc, M, pg.y + h, W - M, pg.y + h, 0.5, '#bbbbbb');
      pg.y += h;
    }
    pg.y += 18;
  }

  pg.need(40);
  text.at(doc, 'Findings', M, pg.y, inkB);
  pg.y += 8;
  line(doc, M, pg.y, W - M, pg.y, 0.5, '#999999');
  pg.y += 16;
  const callouts = optArray(j, 'callouts');
  if (!callouts || callouts.length === 0) {
    text.at(doc, 'No numbered findings were marked.', M, pg.y, mute);
    pg.y += 16;
  } else {
    for (const co of callouts) {
      const l = lay(doc, optString(co, 'desc', '(no description)'), ink, W - 2 * M - 90);
      if (pg.need(Math.max(18, l.height + 6))) { text.at(doc, 'Findings (continued)', M, pg.y, inkB); pg.y += 16; }
      badge(doc, M + 8, pg.y - 4, optInt(co, 'n'), optString(co, 'color'));
      draw(doc, l, M + 24, pg.y - 10);
      text.at(doc, optString(co, 'ref'), W - M - 50, pg.y, mute);
      pg.y += Math.max(18, l.height + 6);
    }
  }
  const legend = optArray(j, 'legend');
  if (legend && legend.length > 0) {
    pg.need(18);
    let lx = M;
    const lp = tp(8.5, false, 0xFF444444);
    for (const le of legend) {
      fillCircle(doc, lx + 4, pg.y - 3, 4, U.color(optString(le, 'color'), U.argb(0xFFF29A1F)));
      text.at(doc, optString(le, 'label'), lx + 11, pg.y, lp);
      lx += 18 + text.width(doc, optString(le, 'label'), lp);
    }
    pg.y += 14;
  }
  const clips = optArray(j, 'clips');
  if (clips && clips.length > 0) {
    pg.y += 12;
    pg.need(30);
    text.at(doc, 'Video clips', M, pg.y, inkB);
    pg.y += 16;
    for (const cl of clips) {
      const note = optString(cl, 'note');
      const l = lay(doc, optString(cl, 'name') + '  ·  ' + optString(cl, 'range') + (note === '' ? '' : '  ·  ' + note), ink, W - 2 * M);
      pg.need(l.height + 6);
      draw(doc, l, M, pg.y - 10);
      pg.y += l.height + 6;
    }
  }
  pageNo = pg.pageNo;

  // Photos, two per page
  const photos = optArray(j, 'photos');
  if (photos) {
    const slotH = Math.trunc((H - 2 * M - 30) / 2);
    for (let i = 0; i < photos.length; i += 2) {
      pageNo++;
      newPage(doc);
      header(doc, title, pageNo);
      for (let k = 0; k < 2 && i + k < photos.length; k++) {
        const p = photos[i + k] || {};
        const top = M + 20 + k * (slotH + 10);
        const f = fileIn(filesDir, optString(p, 'file'));
        let imgBottom = top;
        if (isFile(f)) {
          const b = imageInfo(doc, f);
          if (b) {
            const maxW = W - 2 * M, maxH = slotH - 70;
            const s = Math.min(maxW / b.width, maxH / b.height);
            const dw = b.width * s, dh = b.height * s;
            drawImage(doc, b, M, top, dw, dh);
            imgBottom = top + dh;
          }
        }
        let ty = imgBottom + 16;
        text.at(doc, optString(p, 'title'), M, ty, inkB);
        ty += 4;
        ty += block(doc, optString(p, 'sub'), mute, M, ty, W - 2 * M) + 2;
        const fsx = optArray(p, 'findings');
        const note = optString(p, 'note');
        let noteIsFinding = false;
        if (fsx) for (const fo of fsx) if (note === optString(fo, 'text')) noteIsFinding = true;
        if (!noteIsFinding) ty += block(doc, note, ink, M, ty, W - 2 * M) + 3;
        const limit = top + slotH - 4;
        if (fsx) for (let q = 0; q < fsx.length && ty < limit - 10; q++) {
          const fo = fsx[q] || {};
          badge(doc, M + 7, ty + 6, optInt(fo, 'n'), optString(fo, 'color'));
          ty += Math.max(14, block(doc, optString(fo, 'text'), ink, M + 20, ty, W - 2 * M - 20)) + 2;
        }
      }
    }
  }
  // statement, inspector, and the original files with their fingerprints
  const statement = optString(j, 'statement');
  const files = optArray(j, 'files');
  if (statement !== '' || (files && files.length > 0)) {
    pageNo++;
    newPage(doc);
    const fp = new Pager(doc, M + 30, pageNo, title);
    header(doc, fp.title, pageNo);
    if (statement !== '') {
      text.at(doc, 'Statement', M, fp.y, inkB);
      fp.y += 8;
      fp.y += block(doc, statement, ink, M, fp.y, W - 2 * M) + 14;
      text.at(doc, 'Inspector: ' + optString(j, 'inspector') + '  ·  ' + company + '  ·  ' + optString(j, 'date'), M, fp.y, ink);
      fp.y += 28;
    }
    if (files && files.length > 0) {
      text.at(doc, 'Original files', M, fp.y, inkB);
      fp.y += 8;
      fp.y += block(doc, "Each file's SHA-256 fingerprint was recorded by the tablet when the file was first read. Running SHA-256 on the original again gives the same value if it is unchanged. Marked photos are made from these unmarked frames; the drawing is kept separately.", mute, M, fp.y, W - 2 * M) + 8;
      const fb = tp(9, true, BLACK), fm = tp(7.5, false, 0xFF333333);
      for (const f of files) {
        if (fp.need(34)) { text.at(doc, 'Original files (continued)', M, fp.y, inkB); fp.y += 14; }
        const sz = optInt(f, 'size');
        const when = optString(f, 'when'), changes = optInt(f, 'changes');
        text.at(doc, optString(f, 'name') + '   ' + optString(f, 'what') + (when === '' ? '' : '   ' + when)
          + (sz > 0 ? '   ' + (sz > 1 << 20 ? (sz / 1048576).toFixed(1) + ' MB' : (sz / 1024).toFixed(0) + ' KB') : '')
          + (changes > 0 ? '   ' + changes + ' changes logged' : ''), M, fp.y, fb);
        fp.y += 11;
        const sha = optString(f, 'sha');
        text.at(doc, sha === '' ? 'fingerprint not recorded yet' : 'SHA-256 ' + sha, M, fp.y, fm);
        fp.y += 16;
      }
    }
    pageNo = fp.pageNo;
  }
  const sigs = optArray(j, 'signatures');
  if (sigs && sigs.length > 0) signatures(doc, filesDir, sigs, title, ++pageNo);
  await writePdf(doc, out);
  return out;
}

/** Printable QR cards, 2 x 5 per page (3.5 x 2 in), one per drop and unit. Payload LAPALMA:UNIT:408:D6 (unit 408 on drop 6). */
async function qrSheet(filesDir, units, title) {
  units = typeof units === 'string' ? JSON.parse(units) : units || [];
  if (title == null) title = 'La Palma';
  const dir = path.join(filesDir, 'pdf');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'Unit_QR_cards.pdf');
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false });
  // 10 cards a page (2 x 5), each 3.5 wide x 2 high (business card size), code about 1.6 in. Print at actual size (100%), cut on the dashes.
  const cols = 2, rows = 5, cw = 3.5 * 72, ch = 2 * 72; // exactly 3.5 x 2 in (Daniel, 12/11)
  const mx = (W - cols * cw) / 2, my = (H - rows * ch) / 2;
  const big = tp(28, true, BLACK), sub = tp(9, false, 0xFF333333), tiny = tp(7, false, 0xFF666666);
  const per = cols * rows;
  const dash = (x0, y0, x1, y1) => line(doc, x0, y0, x1, y1, 0.5, '#aaaaaa', [4, 4]);
  for (let i = 0; i < units.length; i += per) {
    newPage(doc);
    const onPage = Math.min(per, units.length - i);
    // cut lines once per grid line (no doubled edges)
    const usedRows = Math.floor((onPage + cols - 1) / cols);
    for (let r = 0; r <= usedRows; r++) dash(mx, my + r * ch, W - mx, my + r * ch);
    for (let k = 0; k <= cols; k++) dash(mx + k * cw, my, mx + k * cw, my + usedRows * ch);
    for (let k = 0; k < onPage; k++) {
      const u = units[i + k] || {};
      const x = mx + (k % cols) * cw, y = my + Math.floor(k / cols) * ch;
      const qs = Math.trunc(ch - 30);
      const drop = optString(u, 'drop');
      const m = U.qrMatrix('LAPALMA:UNIT:' + optString(u, 'unit') + (drop === '' ? '' : ':D' + drop), 'H', 64, 1);
      const cell = qs / m.size;
      const qx = x + 8, qy = y + 10;
      for (let yy = 0; yy < m.size; yy++)
        for (let xx = 0; xx < m.size; xx++)
          if (m.get(xx, yy)) doc.rect(qx + xx * cell, qy + yy * cell, cell + 0.3, cell + 0.3);
      doc.fillColor(BLACK).fill();
      const tx = qx + qs + 6, room = x + cw - tx - 5;
      text.at(doc, 'UNIT', tx, y + 30, sub);
      text.at(doc, optString(u, 'unit'), tx, y + 58, big);
      if (drop !== '') {
        // the same words as the blue mark on the wall: D6 / 4 / A
        const mark = 'D' + drop + ' / ' + optString(u, 'floor') + (optString(u, 'letter') === '' ? '' : ' / ' + optString(u, 'letter'));
        const mk = tp(12, true, BLACK);
        while (text.width(doc, mark, mk) > room && mk.size > 7) mk.size -= 0.5;
        text.at(doc, mark, tx, y + 76, mk);
        text.at(doc, 'Drop ' + drop, tx, y + 92, sub);
        text.at(doc, 'Stack ' + optString(u, 'stack'), tx, y + 104, sub);
      } else {
        text.at(doc, 'Stack ' + optString(u, 'stack'), tx, y + 80, sub);
        text.at(doc, 'Floor ' + optString(u, 'floor'), tx, y + 92, sub);
      }
      text.at(doc, title + ' · hold near the lens at the start', x + 8, y + ch - 8, tiny);
    }
  }
  if (!units.length) newPage(doc); // a PDF needs a page
  await writePdf(doc, out);
  return out;
}

/** A last page with the signatures taken on the tablet: [{file, line}]. */
function signatures(doc, filesDir, sigs, title, pageNo) {
  newPage(doc);
  header(doc, title, pageNo);
  const ink = tp(11, false, 0xff222222), head = tp(15, true, 0xff111111);
  let y = M + 44;
  text.at(doc, 'Signatures', M, y, head);
  y += 18;
  for (let i = 0; i < sigs.length && y < H - M - 110; i++) {
    const g = sigs[i];
    if (!g || typeof g !== 'object') continue;
    const f = fileIn(filesDir, optString(g, 'file'));
    const b = isFile(f) ? imageInfo(doc, f) : null;
    const h = 80;
    if (b) {
      const s = Math.min(260 / b.width, h / b.height);
      drawImage(doc, b, M, y, b.width * s, b.height * s);
    }
    y += h + 4;
    line(doc, M, y, M + 300, y, 0.8, '#999999');
    y += 14;
    text.at(doc, optString(g, 'line'), M, y, ink);
    y += 30;
  }
}

module.exports = { unitReport, qrSheet, signatures, header, badge, tp, optString, optInt, optArray, asObj, W, H, M };
