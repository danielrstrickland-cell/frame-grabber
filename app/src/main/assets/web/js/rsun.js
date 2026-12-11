// The sun over La Palma: where it is at a given time, and which sun the model should use (Settings > Building model > Sun).
import { S, on } from './state.js';
const LAT = 26.663, LON = -80.037;

/** Sun direction for Palm Beach at a given time: {x north, y up, z east}, altitude in radians. */
export function sunDir(date) {
  const rad = Math.PI / 180, d = date.valueOf() / 864e5 - 0.5 + 2440588 - 2451545;
  const M = rad * (357.5291 + 0.98560028 * d);
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + rad * 102.9372 + Math.PI, e = rad * 23.4397;
  const dec = Math.asin(Math.sin(L) * Math.sin(e)), ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = rad * (280.16 + 360.9856235 * d) - rad * -LON - ra, phi = rad * LAT;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI;
  return { x: Math.cos(az) * Math.cos(alt), y: Math.sin(alt), z: Math.sin(az) * Math.cos(alt), alt };
}
/** Golden hour today: the afternoon moment the sun is about 12 degrees up (over the Intracoastal). */
export function goldenDir() {
  const t = new Date(); t.setHours(12, 0, 0, 0);
  let d = sunDir(t);
  for (let i = 0; i < 110 && d.alt > 12 * Math.PI / 180; i++) { t.setMinutes(t.getMinutes() + 5); d = sunDir(t); }
  return d;
}
/** fg-48: is the model lit by a fixed golden hour (true) or by the time of day (false)? */
export const goldMode = () => (S.settings.model || {}).sunMode === 'gold';
/** The sun the model uses now: golden hour, the real time, or the hour picked in Settings. */
export function modelSun() {
  const m = S.settings.model || {};
  if (goldMode()) return goldenDir();
  if (on('sun') && m.sunLive) return sunDir(new Date());
  const dt = new Date(); dt.setHours(m.sunHour == null ? 14 : m.sunHour, 0, 0, 0);
  return sunDir(dt);
}
