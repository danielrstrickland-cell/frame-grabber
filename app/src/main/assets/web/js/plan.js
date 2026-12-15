// Floor plan geometry, traced from the "Simplified Typical Floor Plan" (drop numbers) in Drive.
// Page pixels -> feet (about 0.25 ft per pixel). +x is north, +z is east (S Ocean Blvd), -z west (Intracoastal).
export const FT = 0.25, CX = 480, CY = 630, FLOOR_H = 10;
export const P = (x, y) => [(x - CX) * FT, (y - CY) * FT];

export const OUTLINE = [[310,140],[600,140],[600,215],[605,215],[605,425],[630,425],[630,565],[610,565],[610,625],[618,625],[618,668],[632,668],[632,725],[618,725],[618,768],[600,768],[600,828],[625,828],[625,860],[680,860],[680,820],[790,820],[790,840],[840,840],[840,975],[825,975],[825,1118],[635,1118],[635,1100],[530,1100],[530,1082],[420,1082],[420,1098],[310,1098],[310,1115],[128,1115],[128,980],[118,980],[118,845],[165,845],[165,830],[255,830],[255,860],[305,860],[305,835],[335,835],[335,770],[318,770],[318,725],[305,725],[305,675],[318,675],[318,630],[325,630],[325,565],[305,565],[305,430],[318,430],[318,230],[310,230]];

// Drop segments around the outside wall (start and end on the plan).
export const DROPS = {
  1: [[458,140],[598,140]], 2: [[318,140],[458,140]],
  3: [[310,145],[310,230]], 4: [[318,232],[318,345]], 5: [[318,345],[318,430]], 6: [[305,430],[305,565]],
  7: [[325,565],[325,630]], 8: [[318,630],[318,675]], 9: [[305,675],[305,725]], 10: [[318,725],[318,770]],
  11: [[335,770],[335,835]], 12: [[305,835],[305,860]], 13: [[255,860],[305,860]], 14: [[165,830],[255,830]],
  15: [[118,845],[165,845]], 16: [[118,845],[118,980]], 17: [[128,980],[128,1115]], 18: [[128,1115],[220,1115]],
  19: [[220,1115],[310,1115]], 20: [[310,1098],[420,1098]], 21: [[420,1082],[530,1082]], 22: [[530,1100],[635,1100]],
  23: [[635,1118],[735,1118]], 24: [[735,1118],[825,1118]], 25: [[825,975],[825,1118]], 26: [[840,840],[840,975]],
  27: [[680,820],[790,820]], 28: [[680,820],[680,860]], 29: [[625,828],[625,860]], 30: [[600,768],[600,828]],
  31: [[618,725],[618,768]], 32: [[632,668],[632,725]], 33: [[618,625],[618,668]], 34: [[610,565],[610,625]],
  35: [[630,425],[630,565]], 36: [[605,320],[605,425]], 37: [[605,215],[605,320]], 38: [[600,140],[600,215]],
};


// fg-56 from Daniel's photos of the west wall (12/15): Drop 1 (stack 6) and Drop 2 (stack 7) are the only balconies on that side. Each
// balcony sits at a building corner (Drop 1 at the north end, Drop 2 at the south end); on its inner side comes the unit's window column,
// then the stair tower between the two drops. corner = which end the corner is at, as seen from outside ('L' | 'R').
export const DROP_ENDS = { 1: { corner: 'L' }, 2: { corner: 'R' } };
/** What is beside a drop's balcony, as seen from outside: [left, right], each 'bal' (another balcony), 'corner' or 'win' (a wall with windows). */
export function dropSides(drop) {
  const e = DROP_ENDS[drop];
  return !e ? ['bal', 'bal'] : e.corner === 'L' ? ['corner', 'win'] : ['win', 'corner'];
}
/** A corner-balcony drop along its wall: middles (feet from the middle of the drop, along +u) and widths of the balcony, the window column
 *  and the stair tower. sgn = which way +u runs seen from outside (1 = to the right). */
export function dropLayout(drop, len, sgn) {
  const e = DROP_ENDS[drop]; if (!e) return null;
  const c = e.corner === 'L' ? -sgn : sgn, bl = Math.min(len - 4, 20.85), wl = 8, sl = Math.max(0, len - bl - wl); // balcony 243 in outside to outside (+ the gap the tiles leave)
  return { c, bal: { a: c * (len / 2 - bl / 2), w: bl }, win: { a: c * (len / 2 - bl - wl / 2), w: wl }, stair: { a: c * (len / 2 - bl - wl - sl / 2), w: sl } };
}

export function inside(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** A drop's wall in feet: start, direction, outward normal, length. */
export function dropWall(drop) {
  const seg = DROPS[drop]; if (!seg) return null;
  const [a, b] = seg;
  const [ax, az] = P(...a), [bx, bz] = P(...b);
  const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
  let nx = -dz / len, nz = dx / len;
  const mid = [(a[0] + b[0]) / 2 + nx * 6, (a[1] + b[1]) / 2 + nz * 6];
  if (inside(mid, OUTLINE)) { nx = -nx; nz = -nz; }
  return { ax, az, ux: dx / len, uz: dz / len, nx, nz, len };
}
