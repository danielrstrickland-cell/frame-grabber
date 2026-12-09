'use strict';
// Port of ScaleCard.java: the smart scale card sheet and find() (multi-QR in a photo).
// Card layout in inches from the card's top-left: code side 0.8, code A at (0.15, 0.2), code B at (2.65, 0.2),
// payload "FGSCALE:A:2.5" / "FGSCALE:B:2.5". find() returns {w, h, codes:[{text, pts:[[x,y] bottomLeft, topLeft, topRight]}]}.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const ZX = require('@zxing/library');
const FinderPatternFinder = require('@zxing/library/cjs/core/qrcode/detector/FinderPatternFinder').default;
const FinderPatternInfo = require('@zxing/library/cjs/core/qrcode/detector/FinderPatternInfo').default;
const Detector = require('@zxing/library/cjs/core/qrcode/detector/Detector').default;
const Decoder = require('@zxing/library/cjs/core/qrcode/decoder/Decoder').default;
const QRCodeDecoderMetaData = require('@zxing/library/cjs/core/qrcode/decoder/QRCodeDecoderMetaData').default;
const { text, writePdf, qrMatrix } = require('./pdfutil');

const SIDE = 0.8, AX = 0.15, AY = 0.2, SPACING = 2.5, CW = 3.5, CH = 2;

async function sheet(filesDir) {
  const dir = path.join(filesDir, 'pdf');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'DR_scale_cards.pdf');
  const W = 612, H = 792, inch = 72, left = (W - 2 * CW * inch) / 2, top = (H - 5 * CH * inch) / 2;
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false });
  doc.addPage({ size: [W, H], margin: 0 });
  // ZXing: error correction M, margin 0, 21 x 21 asked for (it gives the bare code at 1 px a module)
  const codes = ['FGSCALE:A:2.5', 'FGSCALE:B:2.5'].map(t => qrMatrix(t, 'M', 21, 0));
  const small = { size: 6.5, bold: false, color: '#333333' }, mid = { size: 8, bold: true, color: '#000000' };
  for (let k = 0; k < 10; k++) {
    const ox = left + (k % 2) * CW * inch, oy = top + Math.floor(k / 2) * CH * inch;
    doc.save().rect(ox, oy, CW * inch, CH * inch).lineWidth(0.5).strokeColor('#bbbbbb').stroke().restore();
    for (let q = 0; q < 2; q++) {
      const m = codes[q];
      const cell = SIDE * inch / m.size;
      const qx = ox + (AX + q * SPACING) * inch, qy = oy + AY * inch;
      for (let yy = 0; yy < m.size; yy++)
        for (let xx = 0; xx < m.size; xx++)
          if (m.get(xx, yy)) doc.rect(qx + xx * cell, qy + yy * cell, cell + 0.05, cell + 0.05);
      doc.fillColor('#000000').fill();
    }
    const mt = '2.50 in between code centers';
    text.at(doc, mt, ox + CW * inch / 2 - text.width(doc, mt, small) / 2, oy + (AY + SIDE / 2) * inch + 2, small);
    text.at(doc, 'DR', ox + CW * inch / 2 - text.width(doc, 'DR', mid) / 2, oy + (AY + SIDE / 2) * inch - 10, mid);
    // 2 inch check bar
    const by = oy + 1.45 * inch, bx = ox + 0.75 * inch;
    doc.save().moveTo(bx, by).lineTo(bx + 2 * inch, by).lineWidth(2).strokeColor('#000000').stroke().restore();
    for (let t = 0; t <= 4; t++) {
      const d = t % 2 === 0 ? 5 : 3;
      doc.save().moveTo(bx + t * 0.5 * inch, by - d).lineTo(bx + t * 0.5 * inch, by + d).lineWidth(0.8).strokeColor('#000000').stroke().restore();
    }
    text.at(doc, '2 in', bx + 2 * inch + 4, by + 2.5, small);
    const foot = 'DR scale card · print at 100% (actual size), check the bar, laminate';
    text.at(doc, foot, ox + CW * inch / 2 - text.width(doc, foot, small) / 2, oy + 1.8 * inch, small);
  }
  await writePdf(doc, out);
  return out;
}

// ---- reading the photo ----

/** Decodes a JPEG or PNG to {w, h, lum} with ZXing's luminance (r + 2g + b) / 4. */
function readLuminance(file) {
  const buf = fs.readFileSync(file);
  let img;
  if (buf[0] === 0x89 && buf[1] === 0x50) img = PNG.sync.read(buf);
  else img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 400, maxMemoryUsageInMB: 2048 });
  const { width: w, height: h, data } = img;
  const lum = new Uint8ClampedArray(w * h);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    // transparent pixels read as white, like a bitmap drawn on paper
    const a = data[p + 3];
    const r = a === 255 ? data[p] : (data[p] * a + 255 * (255 - a)) / 255;
    const g = a === 255 ? data[p + 1] : (data[p + 1] * a + 255 * (255 - a)) / 255;
    const b = a === 255 ? data[p + 2] : (data[p + 2] * a + 255 * (255 - a)) / 255;
    lum[i] = (r + 2 * g + b) / 4;
  }
  return { w, h, lum };
}

/** Like BitmapFactory's inSampleSize: every s x s block becomes one pixel (averaged). */
function subsample(src, s) {
  if (s === 1) return src;
  const w = Math.floor(src.w / s), h = Math.floor(src.h / s), lum = new Uint8ClampedArray(w * h), n = s * s;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let yy = 0; yy < s; yy++) {
        const row = (y * s + yy) * src.w + x * s;
        for (let xx = 0; xx < s; xx++) sum += src.lum[row + xx];
      }
      lum[y * w + x] = sum / n;
    }
  return { w, h, lum };
}

// ZXing's MultiFinderPatternFinder (Java), ported onto @zxing/library's FinderPatternFinder.
const MAX_MODULE_COUNT_PER_EDGE = 180, MIN_MODULE_COUNT_PER_EDGE = 9, DIFF_MODSIZE_CUTOFF_PERCENT = 0.05, DIFF_MODSIZE_CUTOFF = 0.5;

function findMulti(image, tryHarder) {
  const finder = new FinderPatternFinder(image, undefined);
  const maxI = image.getHeight(), maxJ = image.getWidth();
  let iSkip = Math.floor((3 * maxI) / (4 * 97));
  if (iSkip < 3 || tryHarder) iSkip = 3;
  const sc = new Int32Array(5);
  const clear = () => { sc[0] = sc[1] = sc[2] = sc[3] = sc[4] = 0; };
  for (let i = iSkip - 1; i < maxI; i += iSkip) {
    clear();
    let cs = 0;
    for (let j = 0; j < maxJ; j++) {
      if (image.get(j, i)) {
        if ((cs & 1) === 1) cs++;
        sc[cs]++;
      } else if ((cs & 1) === 0) {
        if (cs === 4) {
          if (FinderPatternFinder.foundPatternCross(sc) && finder.handlePossibleCenter(sc, i, j, false)) { cs = 0; clear(); }
          else { sc[0] = sc[2]; sc[1] = sc[3]; sc[2] = sc[4]; sc[3] = 1; sc[4] = 0; cs = 3; }
        } else sc[++cs]++;
      } else sc[cs]++;
    }
    if (FinderPatternFinder.foundPatternCross(sc)) finder.handlePossibleCenter(sc, i, maxJ, false);
  }
  const centers = finder.getPossibleCenters().filter(fp => fp.getCount() >= 2);
  const size = centers.length;
  if (size < 3) return [];
  let sets = [];
  if (size === 3) sets = [centers.slice()];
  else {
    centers.sort((a, b) => b.getEstimatedModuleSize() - a.getEstimatedModuleSize());
    const dist = ZX.ResultPoint.distance;
    for (let i1 = 0; i1 < size - 2; i1++) {
      const p1 = centers[i1];
      for (let i2 = i1 + 1; i2 < size - 1; i2++) {
        const p2 = centers[i2];
        const m1 = p1.getEstimatedModuleSize(), m2 = p2.getEstimatedModuleSize();
        if (Math.abs(m1 - m2) > DIFF_MODSIZE_CUTOFF && (m1 - m2) / Math.min(m1, m2) >= DIFF_MODSIZE_CUTOFF_PERCENT) break;
        for (let i3 = i2 + 1; i3 < size; i3++) {
          const p3 = centers[i3], m3 = p3.getEstimatedModuleSize();
          if (Math.abs(m2 - m3) > DIFF_MODSIZE_CUTOFF && (m2 - m3) / Math.min(m2, m3) >= DIFF_MODSIZE_CUTOFF_PERCENT) break;
          const test = [p1, p2, p3];
          ZX.ResultPoint.orderBestPatterns(test);
          const info = new FinderPatternInfo(test);
          const dA = dist(info.getTopLeft(), info.getBottomLeft()), dC = dist(info.getTopRight(), info.getBottomLeft()), dB = dist(info.getTopLeft(), info.getTopRight());
          const count = (dA + dB) / (m1 * 2);
          if (count > MAX_MODULE_COUNT_PER_EDGE || count < MIN_MODULE_COUNT_PER_EDGE) continue;
          if (Math.abs((dA - dB) / Math.min(dA, dB)) >= 0.1) continue;
          const dCpy = Math.sqrt(dA * dA + dB * dB);
          if (Math.abs((dC - dCpy) / Math.min(dC, dCpy)) >= 0.1) continue;
          sets.push(test);
        }
      }
    }
  }
  return sets.map(p => { ZX.ResultPoint.orderBestPatterns(p); return new FinderPatternInfo(p); });
}

/** QRCodeMultiReader.decodeMultiple: every code whose finder patterns line up. */
function decodeMultiple(lumImg, hints) {
  const src = new ZX.RGBLuminanceSource(lumImg.lum, lumImg.w, lumImg.h);
  const bits = new ZX.BinaryBitmap(new ZX.HybridBinarizer(src)).getBlackMatrix();
  const infos = findMulti(bits, true);
  const detector = new Detector(bits), decoder = new Decoder(), out = [];
  for (const info of infos) {
    try {
      const dr = detector.processFinderPatternInfo(info);
      const res = decoder.decodeBitMatrix(dr.getBits(), hints);
      const points = dr.getPoints();
      if (res.getOther() instanceof QRCodeDecoderMetaData) res.getOther().applyMirroredCorrection(points);
      out.push({ text: res.getText(), points });
    } catch (e) { /* ReaderException: skip this one */ }
  }
  return out;
}

/** Finds scale-card codes in a photo: {w, h, codes:[{text, pts:[[x,y] bottomLeft, topLeft, topRight]}]} in the photo's pixels. */
async function find(absImagePath) {
  const full = readLuminance(absImagePath);
  const fullW = full.w, fullH = full.h;
  const out = { w: fullW, h: fullH };
  let found = [];
  const hints = new Map([[ZX.DecodeHintType.TRY_HARDER, true]]);
  // try the whole photo at two sizes: small codes need the bigger one
  for (const target of [2400, 3600]) {
    let s = 1;
    while (Math.floor(Math.max(fullW, fullH) / (s * 2)) >= target) s *= 2;
    const b = subsample(full, s);
    const k = fullW / b.w;
    let rs;
    try { rs = decodeMultiple(b, hints); } catch (e) { rs = []; }
    found = [];
    for (const r of rs) {
      if (r.text == null || !r.text.startsWith('FGSCALE:')) continue;
      const p = r.points;
      if (!p || p.length < 3) continue;
      const pts = [];
      for (let i = 0; i < 3; i++) pts.push([p[i].getX() * k, p[i].getY() * k]);
      found.push({ text: r.text, pts });
    }
    if (found.length >= 2 || (found.length === 1 && s === 1)) break;
    if (s === 1) break;
  }
  out.codes = found;
  return out;
}

module.exports = { sheet, find, SIDE, AX, AY, SPACING, CW, CH };
