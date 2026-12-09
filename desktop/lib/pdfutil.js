'use strict';
// Shared drawing helpers for the PDF ports (pdfs.js, asbuilt.js, scalecard.js). They stand in for Android's
// Canvas.drawText (text on a baseline), StaticLayout (wrapped text, line spacing 1.1) and ZXing's QR rendering.
const fs = require('fs');
const QRCode = require('qrcode');

// Roboto metrics (Android's sans-serif), as fractions of the text size, so wrapped blocks are as tall as on the tablet.
const TOP = 1.056, ASC = 0.928, DESC = 0.244, BOTTOM = 0.271, SPACING = 1.1;

// Characters the standard PDF fonts (WinAnsi) can show; anything else becomes a close match or '?'.
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const SUBST = { '→': '->', '←': '<-', '≤': '<=', '≥': '>=', '−': '-', '‑': '-', '‐': '-', ' ': ' ', ' ': ' ', ' ': ' ', '′': "'", '″': '"', '✕': 'x', '✓': 'v', '✔': 'v' };
function clean(s) {
  s = s == null ? '' : String(s);
  let o = '';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c === 10 || (c >= 32 && c < 127) || (c >= 160 && c <= 255) || WIN_ANSI_EXTRA.includes(ch)) o += ch;
    else if (SUBST[ch]) o += SUBST[ch];
    else if (c === 9) o += ' ';
    else if (c === 13) continue;
    else if (c >= 0xfe00 && c <= 0xfe0f) continue; // variation selectors
    else o += '?';
  }
  return o;
}

function font(doc, st) {
  doc.font(st.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(st.size);
}

const text = {
  /** Canvas.drawText: s with its baseline at y. */
  at(doc, s, x, y, st) {
    s = clean(s);
    if (!s) return;
    font(doc, st);
    doc.fillColor(st.color || '#000000', st.opacity == null ? 1 : st.opacity);
    doc.text(s.replace(/\n/g, ' '), x, y, { lineBreak: false, baseline: 'alphabetic' });
  },
  width(doc, s, st) { font(doc, st); return doc.widthOfString(clean(s)); },
};

/** StaticLayout: wraps s to width (at spaces, or inside a word too long for a line). Returns {lines, height, st}. */
function lay(doc, s, st, width) {
  width = Math.max(10, width);
  s = clean(s);
  font(doc, st);
  const lines = [];
  const w = t => doc.widthOfString(t);
  for (const para of s.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const tok of words) {
      if (!tok) continue;
      if (/^\s+$/.test(tok)) { line += tok; continue; }
      if (w(line + tok) <= width) { line += tok; continue; }
      if (line.trim()) { lines.push(line.replace(/\s+$/, '')); line = ''; }
      // a word wider than the line: break it by characters
      let word = tok;
      while (w(word) > width && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && w(word.slice(0, n)) > width) n--;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  const n = s.length ? lines.length : 1;
  const lh = (ASC + DESC) * st.size;
  const height = s.length ? (TOP - ASC) * st.size + n * lh + (n - 1) * lh * (SPACING - 1) + (BOTTOM - DESC) * st.size : 0;
  return { lines: s.length ? lines : [], height: s.length ? height : lh + (TOP - ASC + BOTTOM - DESC) * st.size, st };
}

/** Draws a layout with its top at y. */
function draw(doc, l, x, y) {
  const lh = (ASC + DESC) * l.st.size * SPACING;
  let by = y + TOP * l.st.size;
  for (const line of l.lines) { text.at(doc, line, x, by, l.st); by += lh; }
}

/** Pdfs.text: wrapped text with its top at y; returns its height (0 for nothing). */
function block(doc, s, st, x, y, width) {
  if (s == null || s === '') return 0;
  const l = lay(doc, s, st, width);
  draw(doc, l, x, y);
  return l.height;
}

/** Color.parseColor: '#RRGGBB', '#AARRGGBB' or a name; {hex, alpha} or the fallback. */
const NAMES = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#00ff00', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', magenta: '#ff00ff', gray: '#888888', grey: '#888888', lightgray: '#cccccc', darkgray: '#444444' };
function color(hex, fallback) {
  if (hex == null || hex === '') return fallback;
  const s = String(hex).trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return { hex: s, alpha: 1 };
  if (/^#[0-9a-f]{8}$/i.test(s)) return { hex: '#' + s.slice(3), alpha: parseInt(s.slice(1, 3), 16) / 255 };
  if (NAMES[s.toLowerCase()]) return { hex: NAMES[s.toLowerCase()], alpha: 1 };
  return fallback;
}
const argb = n => ({ hex: '#' + (n & 0xffffff).toString(16).padStart(6, '0'), alpha: ((n >>> 24) & 0xff) / 255 });

/**
 * ZXing QRCodeWriter.encode(text, QR_CODE, size, size, {ERROR_CORRECTION, MARGIN}): a size x size matrix with the bare code
 * scaled by a whole number and centred. Returns {size, get(x, y)}.
 */
function qrMatrix(payload, ecl, size, quiet) {
  const q = QRCode.create(payload, { errorCorrectionLevel: ecl });
  const n = q.modules.size, data = q.modules.data;
  const qrWidth = n + quiet * 2, out = Math.max(size, qrWidth);
  const mult = Math.floor(out / qrWidth), pad = Math.floor((out - n * mult) / 2);
  return {
    size: out,
    get(x, y) {
      const ix = Math.floor((x - pad) / mult), iy = Math.floor((y - pad) / mult);
      if (x < pad || y < pad || ix >= n || iy >= n) return false;
      return !!data[iy * n + ix];
    },
  };
}

/** Image size in pixels (as stored; EXIF orientation ignored like BitmapFactory), or null if it can't be read. */
function imageInfo(doc, file) {
  try {
    if (!file || !fs.statSync(file).isFile()) return null;
    const img = doc.openImage(file);
    return { img, width: img.width, height: img.height };
  } catch (e) { return null; }
}
function drawImage(doc, info, x, y, w, h) {
  doc.image(info.img, x, y, { width: w, height: h, ignoreOrientation: true });
}

function writePdf(doc, out) {
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(out);
    ws.on('finish', resolve);
    ws.on('error', reject);
    doc.on('error', reject);
    doc.pipe(ws);
    doc.end();
  });
}

/** Stroked line in one call. */
function line(doc, x0, y0, x1, y1, width, col, dash) {
  doc.save();
  if (dash) doc.dash(dash[0], { space: dash[1] });
  doc.moveTo(x0, y0).lineTo(x1, y1).lineWidth(width || 1).strokeColor(col.hex || col, col.alpha == null ? 1 : col.alpha).stroke();
  doc.restore();
}

module.exports = { clean, text, lay, draw, block, color, argb, qrMatrix, imageInfo, drawImage, writePdf, line, font };
