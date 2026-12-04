// Draws markups, the stamp and the DR watermark. Coordinates in markups are 0..1 of the frame,
// so the same markup draws on the small screen preview and on the full-resolution photo.
import { S } from './state.js';

export const lineW = (W, H, a) => Math.max(2, Math.round(Math.max(W, H) * 0.0042)) * ((a && a.size) || 1);

const srcSize = src => src ? [src.videoWidth || src.naturalWidth || src.width || 0, src.videoHeight || src.naturalHeight || src.height || 0] : [0, 0];

export function drawAnn(g, a, W, H, src) {
  const lw = lineW(W, H, a);
  const X = v => v * W, Y = v => v * H;
  g.save();
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = g.fillStyle = a.color || '#e3262b';
  g.lineWidth = lw;
  const x0 = X(Math.min(a.x0, a.x1)), x1 = X(Math.max(a.x0, a.x1)), y0 = Y(Math.min(a.y0, a.y1)), y1 = Y(Math.max(a.y0, a.y1));
  switch (a.type) {
    case 'circle':
      g.beginPath(); g.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.max(1, (x1 - x0) / 2), Math.max(1, (y1 - y0) / 2), 0, 0, Math.PI * 2); g.stroke(); break;
    case 'rect':
      g.strokeRect(x0, y0, x1 - x0, y1 - y0); break;
    case 'arrow': {
      const ax = X(a.x0), ay = Y(a.y0), bx = X(a.x1), by = Y(a.y1);
      const ang = Math.atan2(by - ay, bx - ax), h = lw * 5;
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
      g.beginPath(); g.moveTo(bx, by); g.lineTo(bx - h * Math.cos(ang - .45), by - h * Math.sin(ang - .45));
      g.lineTo(bx - h * Math.cos(ang + .45), by - h * Math.sin(ang + .45)); g.closePath(); g.fill(); break;
    }
    case 'pen':
      g.beginPath(); (a.pts || []).forEach((p, i) => i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1]))); g.stroke(); break;
    case 'text': {
      const fs = lw * 6.5;
      g.font = `700 ${fs}px Archivo, Roboto, sans-serif`;
      const w = g.measureText(a.text || '').width, p = fs * .3, tx = X(a.x0), ty = Y(a.y0);
      g.fillStyle = 'rgba(0,0,0,.72)'; g.fillRect(tx - p, ty - fs - p * .3, w + p * 2, fs + p * 1.4);
      g.fillStyle = a.color || '#fff'; g.fillText(a.text || '', tx, ty); break;
    }
    case 'callout': {
      const r = lw * 4.6, cx = X(a.x0), cy = Y(a.y0);
      if (a.x1 != null && Math.hypot(X(a.x1) - cx, Y(a.y1) - cy) > r * 1.5) {
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(X(a.x1), Y(a.y1)); g.stroke();
      }
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      g.lineWidth = Math.max(1.5, lw * .5); g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = '#fff'; g.font = `800 ${r * 1.25}px Archivo, Roboto, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(a.n || '?'), cx, cy + r * .06); break;
    }
    case 'blur': {
      const [sw, sh] = srcSize(src);
      if (src && sw && x1 - x0 > 2 && y1 - y0 > 2) {
        const bw = x1 - x0, bh = y1 - y0, cells = Math.max(6, Math.round(Math.max(bw, bh) / (lw * 4)));
        const t = document.createElement('canvas');
        t.width = Math.max(1, Math.round(bw / Math.max(bw, bh) * cells)); t.height = Math.max(1, Math.round(bh / Math.max(bw, bh) * cells));
        t.getContext('2d').drawImage(src, x0 / W * sw, y0 / H * sh, bw / W * sw, bh / H * sh, 0, 0, t.width, t.height);
        g.imageSmoothingEnabled = false; g.drawImage(t, x0, y0, bw, bh);
      } else { g.fillStyle = 'rgba(60,60,60,.92)'; g.fillRect(x0, y0, x1 - x0, y1 - y0); }
      break;
    }
    case 'zoom': {
      const [sw, sh] = srcSize(src);
      const r = (a.r || .12) * Math.min(W, H), cx = X(a.cx), cy = Y(a.cy);
      g.lineWidth = Math.max(2, lw * .6); g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      const ang = Math.atan2(cy - (y0 + y1) / 2, cx - (x0 + x1) / 2);
      g.beginPath(); g.moveTo((x0 + x1) / 2, (y0 + y1) / 2); g.lineTo(cx - r * Math.cos(ang), cy - r * Math.sin(ang)); g.stroke();
      if (src && sw) {
        g.save(); g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.clip();
        const bw = x1 - x0, bh = y1 - y0, s = (2 * r) / Math.max(bw, bh, 1);
        g.drawImage(src, x0 / W * sw, y0 / H * sh, Math.max(1, bw / W * sw), Math.max(1, bh / H * sh), cx - bw * s / 2, cy - bh * s / 2, bw * s, bh * s);
        g.restore();
      }
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.lineWidth = lw * 1.2; g.strokeStyle = '#fff'; g.stroke();
      g.lineWidth = lw * .7; g.strokeStyle = a.color || '#e3262b'; g.stroke();
      break;
    }
  }
  g.restore();
}

export function drawAnns(g, anns, W, H, src) { (anns || []).forEach(a => drawAnn(g, a, W, H, src)); }

/** Bounding box hit-test in 0..1 space, for selecting a markup by tapping it. */
export function hitAnn(a, x, y, tol) {
  const t = tol || .02;
  if (a.type === 'callout' || a.type === 'text') return Math.hypot(a.x0 - x, a.y0 - y) < t * 2.5;
  if (a.type === 'pen') return (a.pts || []).some(p => Math.hypot(p[0] - x, p[1] - y) < t);
  if (a.type === 'zoom' && Math.hypot(a.cx - x, a.cy - y) < (a.r || .12)) return true;
  const x0 = Math.min(a.x0, a.x1) - t, x1 = Math.max(a.x0, a.x1) + t, y0 = Math.min(a.y0, a.y1) - t, y1 = Math.max(a.y0, a.y1) + t;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/** Stamp line, e.g. "La Palma · Unit 406 · Stack 6 · Dec 4, 2026 2:05 PM" */
export function stampText(unit, when, gps) {
  const st = S.settings.stamp, parts = ['La Palma'];
  if (st.unit && unit) parts.push('Unit ' + unit);
  if (st.stack && unit && String(unit).length > 2) parts.push('Stack ' + (+String(unit).slice(-2)));
  if (st.date && when) parts.push(new Date(when).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }));
  if (st.gps && gps) parts.push(gps);
  return parts.join('  ·  ');
}

/** Same stamp with {time} where the clock goes, for clips (the time ticks with the video). */
export function stampTemplate(unit, gps) {
  const st = S.settings.stamp, parts = ['La Palma'];
  if (st.unit && unit) parts.push('Unit ' + unit);
  if (st.stack && unit && String(unit).length > 2) parts.push('Stack ' + (+String(unit).slice(-2)));
  if (st.date) parts.push('{time}');
  if (st.gps && gps) parts.push(gps);
  return parts.join('  ·  ');
}

export function drawStampAndMark(g, W, H, unit, when, gps) {
  const corner = S.settings.wmCorner || 'tr';
  const fs = Math.max(12, Math.round(H / 38));
  const pad = fs * .6;
  if (S.settings.stamp.logo) {
    const s = fs * 1.6;
    g.save();
    g.font = `800 ${s}px Archivo, Roboto, sans-serif`;
    const tw = g.measureText('DR').width, bw = tw + s * .55, bh = s * 1.15;
    const x = corner[1] === 'l' ? pad * 1.5 : W - bw - pad * 1.5;
    const y = corner[0] === 't' ? pad * 1.5 : H - bh - pad * 1.5 - (corner === 'bl' || corner === 'br' ? 0 : 0);
    g.globalAlpha = .82;
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(x, y, bw, bh);
    g.lineWidth = Math.max(2, s * .07); g.strokeStyle = '#fff'; g.strokeRect(x, y, bw, bh);
    g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText('DR', x + (bw - tw) / 2, y + bh / 2 + s * .04);
    g.restore();
  }
  const txt = stampText(unit, when, gps);
  if (!txt) return;
  g.save();
  g.font = `700 ${fs}px Archivo, Roboto, sans-serif`;
  const w = g.measureText(txt).width;
  const left = corner !== 'bl';
  const x = left ? pad : W - w - pad * 3;
  const y = H - fs * 2.2;
  g.fillStyle = 'rgba(0,0,0,.62)'; g.fillRect(x, y, w + pad * 2, fs * 1.7);
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(txt, x + pad, y + fs * .86);
  g.restore();
}

export function loadImage(url) {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Could not load image'));
    i.src = url;
  });
}

/** Full-resolution photo with markups, stamp and watermark, as base64 JPEG. */
export async function renderPhoto(img, anns, unit, when, gps) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  drawAnns(g, anns, W, H, img);
  drawStampAndMark(g, W, H, unit, when, gps);
  return c.toDataURL('image/jpeg', .93).split(',')[1];
}
