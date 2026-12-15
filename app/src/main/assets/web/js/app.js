import { findDuplicates, logEvent, codeOf, openingLines, stageIdx, unitNum, dailyLines } from './state.js';
import { ask, collect, pending as aiPending, ready as aiReady, around as aroundBox } from './claude.js';
import { S, loadState, save, replaceState, queueDrive, uid, knownUnits, unitMeta, unitStatus, shotsFor, videosFor, calloutsFor, regroup, fmtDate, fmtDay, fmtClock, fmtTime, esc, stackOf, floorOf,
  FLOORS, on, today, stagesList, stageColor, repairsFor, balconyFor, dropsForUnit, FEATURES } from './state.js';
import { newRepair, editRepair, repairRows } from './repairs.js';
import { SURFACES } from './unitview.js';
import { asBuilt, quantities, elevations } from './outputs.js';
import * as planMod from './plan.js';
import { pull, pullMeasure, pushSoon, dailySoon, photosSoon } from './sync.js';
import { N, onNative, fileUrl, isTablet, nativeInfo, nativeHas } from './native.js';
import { createEditor } from './editor.js';
import { runTabletTest, testRunning, testLine, summary as testSummary } from './tabtest.js';
import { checkedRows, STATUS } from './checklist.js';
import { HELP } from './help.js';
import { cloud, fullCopy, cloudOn, cloudState, cloudJobsSoon, cloudCheck, cloudSummary, GITHUB_SECRET, GOOGLE_KEYS, GOOGLE_AUDIENCE } from './cloud.js';

const $ = id => document.getElementById(id);
loadState();

// ---------- shell ----------
let view = 'building', selUnit = null, filterUnit = null, building = null, setupMode = false;
const ui = {
  toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, 3200);
  },
  showView(v) {
    view = v;
    document.querySelectorAll('.view').forEach(s => { s.hidden = s.id !== 'v-' + v; });
    document.querySelectorAll('#tabs [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'building') ensureBuilding();
    if (v === 'videos') renderVideos();
    if (v === 'settings') renderSettings();
    try { setTimeout(() => editor.placeNative(), 0); } catch (e) {}
  },
  changed() { dailySoon(); photosSoon(); cloudJobsSoon(); stats(); if (building) building.refresh(); if (closeup) closeup.refresh(); if (view === 'videos') renderVideos(); if (view === 'building') renderUnitCard(); pushSoon(); },
  pickUnit, confirm: confirmBox,
  modal: (h, f) => modal(h, f), closeModal: () => closeModal(),
};
document.querySelectorAll('#tabs [data-view]').forEach(b => b.addEventListener('click', () => ui.showView(b.dataset.view)));

function modal(html, onClick) {
  $('sheet').innerHTML = html;
  $('modal').hidden = false;
  $('sheet').onclick = onClick || null;
}
const closeModal = () => { $('modal').hidden = true; $('sheet').innerHTML = ''; };
$('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });

function confirmBox(title, body, okLabel, onOk) {
  modal(`<h3>${esc(title)}</h3><p>${esc(body)}</p><div class="bar"><span class="grow"></span><button data-x>Cancel</button><button class="go" data-ok>${esc(okLabel)}</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    closeModal(); if ('ok' in b.dataset) onOk();
  });
}

function pickUnit(cur, cb) {
  const units = knownUnits();
  const by = {};
  units.forEach(u => (by[u.stack] = by[u.stack] || []).push(u));
  const cols = Object.keys(by).sort((a, b) => (+a) - (+b));
  modal(`<h3>Which unit?</h3><p>Floor then stack: 406 is the 4th floor, stack 6.</p>
    <div class="ugrid">${cols.map(s => `<div class="col"><span>Stack ${esc(s)}</span>${by[s].sort((a, b) => (+b.unit) - (+a.unit)).map(u => `<button data-u="${esc(u.unit)}" class="${u.unit === cur ? 'on' : ''}">${esc(u.unit)}</button>`).join('')}</div>`).join('')}</div>
    <div class="bar"><input id="pu-other" type="text" inputmode="numeric" placeholder="Other unit, e.g. 1014" class="grow"><button data-other>Use</button></div>
    <div class="bar"><span class="grow"></span>${cur ? '<button data-u="">Clear unit</button>' : ''}<button data-x>Close</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if ('other' in b.dataset) { const v = $('pu-other').value.replace(/\D/g, ''); if (!v) return; closeModal(); cb(v); return; }
    closeModal(); cb(b.dataset.u);
  });
}

window.__back = () => {
  if (!$('modal').hidden) { closeModal(); return true; }
  if (closeup) { closeCloseup(); return true; }
  if (view === 'editor' && editor.back()) return true;
  if (view !== 'building') { ui.showView(view === 'editor' ? 'videos' : 'building'); return true; }
  return false;
};

function stats() {
  const units = knownUnits();
  const done = units.filter(u => unitStatus(u.unit) === 'done').length;
  $('top-stats').textContent = `${done} of ${units.length} known units done`;
  const untagged = Object.values(S.videos).filter(v => !v.unit && !v.trashed && !v.dupOf).length;
  $('badge-untagged').hidden = !untagged; $('badge-untagged').textContent = untagged;
}

// ---------- building ----------
let viewMode = 'status', stageMode = false, closeup = null, wind = null;
async function ensureBuilding() {
  if (building) { building.refresh(); renderUnitCard(); renderBar(); renderCards(); return; }
  try {
    const { createBuilding } = await import('./building.js');
    building = createBuilding($('b3d'), {
      onPick: (u, d) => {
        if (d && d.shot) { const s = S.shots[d.shot]; if (s) editor.openPhoto(s); return; }
        if (selUnit === u && on('closeup')) { openCloseup(u, d && d.drop); return; }
        selUnit = u; selDrop = d && d.drop; building.select(u); building.flyToUnit(u); renderUnitCard();
      },
      onRepair: id => editRepair(ui, id),
      onDrop: drop => editDrop(drop),
      onStage: drop => stageSheet(drop),
    });
    window.__bld = building; // for stills and tests
    building.onQuality(() => renderBar());
  } catch (e) {
    $('b3d').innerHTML = '<p class="hint" style="padding:16px;color:#fff">3D view could not start on this device: ' + esc(e.message) + '</p>';
  }
  renderUnitCard(); renderBar(); renderCards();
}
let selDrop = null;

function renderBar() {
  const views = [['status', 'Status', true], ['repairs', 'Repairs', on('repairs')], ['heat', 'Heat map', on('heat')], ['pins', 'Photo pins', on('pins')]].filter(v => v[2]);
  if (!views.some(v => v[0] === viewMode)) viewMode = 'status';
  const st = S.settings.model;
  const q = building ? building.quality() : '';
  $('b-bar').innerHTML = (views.length > 1 ? views.map(([k, l]) => `<button data-view="${k}" class="${viewMode === k ? 'on' : ''}">${l}</button>`).join('') : '')
    + '<span class="sp"></span>'
    + (on('styles') ? `<span class="seg">${[['realistic', 'Realistic'], ['clean', 'Clean'], ['night', 'Night'], ['showcase', 'Showcase']].map(([k, l]) => `<button data-style="${k}" class="${st.style === k ? 'on' : ''}">${l}</button>`).join('')}</span>
      <select id="b-q" aria-label="Quality">${[['auto', 'Auto' + (st.quality === 'auto' && q ? ' · ' + q : '')], ['low', 'Low'], ['med', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']].map(([k, l]) => `<option value="${k}"${st.quality === k ? ' selected' : ''}>${l}</option>`).join('')}</select>` : '');
  const L = {
    status: '<span><i class="lg done"></i>done</span><span><i class="lg progress"></i>in progress</span><span><i class="lg none"></i>not started</span><span><i class="lg unknown"></i>stack not set</span>',
    repairs: stagesList().map(([, n], i) => `<span><i class="lg" style="background:${stageColor(i, stagesList().length)}"></i>${esc(n)}</span>`).join('') + '<span><i class="lg" style="background:#d8d5ce"></i>no repairs</span><span class="small">A unit shows its least finished repair</span>',
    heat: '<span><i class="lg" style="background:#f5d33b"></i>a few</span><span><i class="lg" style="background:#e8742a"></i>more</span><span><i class="lg" style="background:#c4271d"></i>8 or more callouts and repairs</span>',
    pins: '<span><i class="lg" style="background:#378add"></i>saved photo</span><span><i class="lg" style="background:#f29a1f"></i>not saved yet</span><span class="small">Tap a pin to open the photo</span>',
  };
  // repairs by stage, with counts: tap one to show only those on the model
  const reps = on('repairs') ? Object.values(S.repairs).filter(r => !r.deleted) : [];
  const stageLegend = reps.length && (viewMode === 'status' || viewMode === 'repairs') ? `<div class="stlg"><b class="small">Repairs on the model</b>${[...stagesList().map(([, n], i) => [i, n]), [-1, 'Not started']].map(([i, n]) => {
    const c = reps.filter(r => stageIdx(r) === i).length; return c ? `<button class="chip${stageFilter === i ? ' on' : ''}" data-rstage="${i}"><i class="lg" style="background:${stageColor(i, stagesList().length)}"></i>${esc(n)} ${c}</button>` : ''; }).join('')}${stageFilter != null ? '<button class="chip" data-rstage="all">Show all</button>' : ''}</div>` : '';
  $('b-legend').innerHTML = L[viewMode] + (on('stages') ? '<span><i class="lg" style="background:#ffd23f"></i>swing stage</span>' : '') + stageLegend;
}
$('b-bar').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !building) return;
  if (b.dataset.view) { viewMode = b.dataset.view; building.setView(viewMode); renderBar(); }
  if (b.dataset.style) { S.settings.model.style = b.dataset.style; save(); building.setStyle(b.dataset.style); renderBar(); }
});
$('b-bar').addEventListener('change', e => {
  if (e.target.id === 'b-q' && building) { S.settings.model.quality = e.target.value; save(); building.setQuality(e.target.value); renderBar(); }
});

function renderCards() {
  const lim = S.settings.windLimit || 25;
  let h = '';
  if (on('wind')) {
    const v = wind ? Math.max(wind.speed, wind.gust || 0) : 0, cls = !wind ? '' : v >= lim ? 'wind-bad' : v >= lim * .8 ? 'wind-warn' : 'wind-ok';
    h += `<div class="bcard"><h4>Wind on the job</h4>${wind ? `<div class="big ${cls}">${Math.round(wind.speed)} mph <span class="small muted">${compass(wind.dir)}, gusts ${Math.round(wind.gust || 0)}</span></div>
      <div class="small ${cls}">${v >= lim ? 'Over your ' + lim + ' mph limit for the stages' : v >= lim * .8 ? 'Close to your ' + lim + ' mph limit' : 'Under your ' + lim + ' mph limit'}</div><div class="small muted">At 33 ft · updated ${esc(fmtDate(wind.at))}</div>`
      : '<div class="small muted">Checking the wind…</div>'}</div>`;
  }
  if (on('plan')) {
    const isToday = S.plan.date === today(), ds = isToday ? (S.plan.drops || []).map(String) : [];
    const units = ds.reduce((n, d) => n + ((S.stackMap[d] && S.stackMap[d].stacks.length) || 0) * FLOORS, 0);
    h += `<div class="bcard"><h4>Today's plan</h4><div>${ds.length ? 'Drops ' + ds.map(esc).join(', ') + ' · ' + units + ' units' : 'No drops picked for today'}</div>
      <div class="plan-drops">${Object.keys(S.stackMap).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(d => `<button data-plan="${esc(d)}" class="${ds.includes(d) ? 'on' : ''}">${esc(d)}</button>`).join('')}</div>
      <div class="small muted">Picked drops get a swing stage on the model and count toward today.</div></div>`;
  }
  if (on('cutaway')) h += `<div class="bcard"><h4>Floors shown</h4><input type="range" id="b-cut" min="1" max="${FLOORS}" step="1" value="${cutFloor}"><div class="small">1 to ${cutFloor}${cutFloor < FLOORS ? ' · floors above hidden' : ''}</div></div>`;
  if (on('replay')) {
    const t0 = replayStart(), span = Math.max(1, Date.now() - t0);
    h += `<div class="bcard"><h4>Replay progress</h4><input type="range" id="b-replay" min="0" max="100" step="1" value="${replayPct}"><div class="small">${replayPct >= 100 ? 'Today, live' : esc(fmtDay(t0 + span * replayPct / 100))}</div>
      <div class="row"><button id="b-play">${replayTimer ? '■ Stop' : '▶ Play'}</button><span class="small muted">Units and repairs appear as they happened</span></div></div>`;
  }
  $('b-cards').innerHTML = h;
}
let cutFloor = FLOORS, replayPct = 100, stageFilter = null, replayTimer = null;
$('b-legend').addEventListener('click', e => {
  const b = e.target.closest('[data-rstage]'); if (!b) return;
  const v = b.dataset.rstage; stageFilter = v === 'all' || stageFilter === +v ? null : +v;
  if (building) building.setStageFilter(stageFilter); renderBar();
});
// replay: the slider, or Play to watch the job from its first day to today
function setReplayPct(p) {
  replayPct = p; const t0 = replayStart(), at = t0 + (Date.now() - t0) * p / 100;
  if (building) building.setReplay(p >= 100 ? null : at);
  const sl = $('b-replay'); if (sl) { sl.value = p; sl.nextElementSibling.textContent = p >= 100 ? 'Today, live' : fmtDay(at); }
}
function playReplay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; setReplayPct(100); paintPlay(); return; }
  let p = 0; setReplayPct(0);
  replayTimer = setInterval(() => { p += 1; setReplayPct(Math.min(100, p)); if (p >= 100) { clearInterval(replayTimer); replayTimer = null; paintPlay(); } }, 140);
  paintPlay();
}
const paintPlay = () => { const b = $('b-play'); if (b) b.textContent = replayTimer ? '■ Stop' : '▶ Play'; };
const replayStart = () => Math.min(Date.now() - 864e5, ...Object.values(S.shots).map(s => s.takenAt || s.created), ...Object.values(S.videos).map(v => v.start || Date.now()), ...Object.values(S.units).map(m => m.doneAt || Date.now()),
  ...Object.values(S.repairs).flatMap(r => Object.values(r.st || {}).map(e => Date.parse(e.date) || Date.now())));
const compass = d => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(((d || 0) % 360) / 22.5) % 16];
$('b-cards').addEventListener('input', e => {
  if (e.target.id === 'b-cut') { cutFloor = +e.target.value; if (building) building.setCutaway(cutFloor); e.target.nextElementSibling.textContent = `1 to ${cutFloor}${cutFloor < FLOORS ? ' · floors above hidden' : ''}`; }
  if (e.target.id === 'b-replay') {
    replayPct = +e.target.value; const t0 = replayStart(), at = t0 + (Date.now() - t0) * replayPct / 100;
    if (building) building.setReplay(replayPct >= 100 ? null : at);
    e.target.nextElementSibling.textContent = replayPct >= 100 ? 'Today, live' : fmtDay(at);
  }
});
$('b-cards').addEventListener('click', e => {
  if (e.target.id === 'b-play') { playReplay(); return; }
  const b = e.target.closest('[data-plan]'); if (!b) return;
  const d = b.dataset.plan;
  if (S.plan.date !== today()) S.plan = { date: today(), drops: [] };
  const i = S.plan.drops.map(String).indexOf(d);
  if (i >= 0) S.plan.drops.splice(i, 1); else S.plan.drops.push(d);
  if (S.stageAt[d] && S.stageAt[d].on === false && i < 0) delete S.stageAt[d].on;
  save(); renderCards(); if (building) building.refresh();
});

async function fetchWind() {
  if (!on('wind')) return;
  try {
    const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=26.663&longitude=-80.037&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=mph&timezone=America%2FNew_York');
    const j = await r.json(), c = j.current || {};
    wind = { speed: c.wind_speed_10m || 0, dir: c.wind_direction_10m || 0, gust: c.wind_gusts_10m || 0, at: Date.now() };
    if (building) building.setWind(wind);
    if (view === 'building') renderCards();
  } catch (e) { /* offline: try again next round */ }
}
setInterval(fetchWind, 10 * 60e3);

function stageSheet(drop) {
  const cur = S.stageAt[drop] || {}, hung = building ? null : null;
  const planned = S.plan.date === today() && S.plan.drops.map(String).includes(String(drop));
  const isOn = cur.on === false ? false : cur.on || planned;
  modal(`<h3>Swing stage · Drop ${esc(drop)}</h3><p>${isOn ? 'A stage is hanging here' + (planned && !cur.on ? ' (from today’s plan)' : '') + '.' : 'No stage here right now.'} Pick the floor it’s at.</p>
    <div class="row wrap">${Array.from({ length: FLOORS }, (_, i) => FLOORS - i).map(f => `<button data-fl="${f}" class="${isOn && (cur.floor || FLOORS) === f ? 'on' : ''}">Floor ${f}</button>`).join('')}</div>
    <div class="bar"><span class="grow"></span>${isOn ? '<button class="danger" data-off>Take it down</button>' : ''}<button data-x>Close</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if ('off' in b.dataset) S.stageAt[drop] = { on: false };
    if (b.dataset.fl) S.stageAt[drop] = { on: true, floor: +b.dataset.fl };
    closeModal(); save(); if (building) building.refresh();
  });
}

function editDrop(drop) {
  const cur = S.stackMap[drop];
  const types = S.settings.balconyTypes;
  const bt = S.settings.dropBalcony[drop] || '';
  modal(`<h3>Drop ${esc(drop)}</h3><p>Which stack or stacks does this drop cover? Use a slash for two, like 8/9. Every floor in that column gets the unit numbers.</p>
    <div class="bar"><input id="dr-st" type="text" inputmode="numeric" value="${esc(cur ? cur.stacks.join('/') : '')}" placeholder="8/9" class="grow"></div>
    ${cur && cur.seeded ? '<p class="small">Filled in from your La Palma field app. Change it if it is off.</p>' : ''}
    <div class="field"><label>Balconies on this drop</label><select id="dr-bt"><option value="">Default for the drop</option>${types.map(t => `<option value="${esc(t.id)}"${bt === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}<option value="window"${bt === 'window' ? ' selected' : ''}>No balconies (windows)</option></select></div>
    <div class="bar"><span class="grow"></span>${cur ? '<button data-clear class="danger">Clear</button>' : ''}<button data-x>Cancel</button><button class="go" data-ok>Save</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if ('clear' in b.dataset) delete S.stackMap[drop];
    if ('ok' in b.dataset) {
      const st = $('dr-st').value.split(/[\/,\s]+/).map(s => s.replace(/\D/g, '')).filter(Boolean).map(s => String(+s));
      if (st.length) S.stackMap[drop] = { stacks: st }; else delete S.stackMap[drop];
      const v = $('dr-bt').value; if (v) S.settings.dropBalcony[drop] = v; else delete S.settings.dropBalcony[drop];
    }
    closeModal(); save(); ui.changed();
  });
  setTimeout(() => $('dr-st') && $('dr-st').focus(), 50);
}

$('b-setup').addEventListener('click', () => {
  setupMode = !setupMode; stageMode = false;
  $('b-setup').classList.toggle('on', setupMode); $('b-stagebtn').classList.remove('on');
  $('b-hint').textContent = setupMode ? 'Setup: tap any column of balconies to set which stack it is and its balcony type. Drop numbers show over the roof.' : 'Tap a unit to fly to it. Tap it again for the close-up.';
  if (building) { building.stageMode(false); building.setup(setupMode); }
});
$('b-stagebtn').addEventListener('click', () => {
  if (!on('stages')) { ui.toast('Swing stages are switched off in Settings'); return; }
  stageMode = !stageMode; setupMode = false;
  $('b-stagebtn').classList.toggle('on', stageMode); $('b-setup').classList.remove('on');
  $('b-hint').textContent = stageMode ? 'Stages: tap a drop number over the roof to hang, move or take down a stage.' : 'Tap a unit to fly to it. Tap it again for the close-up.';
  if (building) { building.setup(false); building.stageMode(stageMode); }
});
$('b-reset').addEventListener('click', () => { if (closeup) closeCloseup(); if (building) building.resetView(); });
// QR cards: one per drop and unit (a unit on two drops gets a card for each), 10 a page (3.5 x 2 in), labelled like the blue
// spray marks ("D6 / 4 / A"). Printed ones are remembered in S.qrPrinted["drop|unit"].
const dropOrder = (a, b) => (parseInt(a) - parseInt(b)) || String(a).localeCompare(String(b));
function cardsFor(drops) {
  const out = [];
  [...new Set(drops.map(String))].filter(d => S.stackMap[d]).sort(dropOrder).forEach(d => {
    const st = S.stackMap[d].stacks || [];
    st.forEach((stack, i) => { for (let f = 1; f <= FLOORS; f++) out.push({ unit: unitNum(f, stack), stack: String(stack), floor: String(f), drop: d, letter: st.length > 1 ? 'ABCDEFGH'[i] : '' }); });
  });
  return out;
}
const cardKey = c => c.drop + '|' + c.unit;
async function printCards(list) {
  try {
    await N.qrSheet(list, true);
    S.qrPrinted = S.qrPrinted || {};
    const now = Date.now(); list.forEach(c => { S.qrPrinted[cardKey(c)] = now; }); save();
    logEvent('qr', 'cards sent to print: ' + list.length + ' (' + Math.ceil(list.length / 10) + ' pages)');
  } catch (e) { ui.toast('Could not make the cards: ' + e.message); }
}
$('b-qr').addEventListener('click', () => {
  const allDrops = Object.keys(S.stackMap || {}).filter(d => (S.stackMap[d].stacks || []).length);
  if (!allDrops.length) { ui.toast('Set at least one stack first'); return; }
  const printed = c => !!(S.qrPrinted || {})[cardKey(c)], pages = n => Math.ceil(n / 15) + (Math.ceil(n / 15) === 1 ? ' page' : ' pages');
  // the drops you are working: today's planned drops and any drop with a stage up
  const mine = [...new Set((S.plan && S.plan.date === today() ? S.plan.drops : []).map(String)
    .concat(Object.entries(S.stageAt || {}).filter(([, v]) => v && v.on !== false && (v.on || v.floor)).map(([k]) => String(k))))].filter(d => S.stackMap[d]).sort(dropOrder);
  const onMine = cardsFor(mine), onMineNew = onMine.filter(c => !printed(c));
  const all = cardsFor(allDrops), allNew = all.filter(c => !printed(c));
  ui.modal(`<h3>QR cards for each drop and unit</h3><p class="muted small">10 cards a page, each 3.5 × 2 in (print at actual size), labelled like the blue marks (D6 / 4 / A). Hold the card up at the start of the video and the tablet files it under that unit and drop. Cut on the dashes; each card can be used again.</p>
    ${mine.length ? `<p class="small"><b>Your drops:</b> ${mine.map(d => 'Drop ' + esc(d)).join(', ')}</p>
      <div class="row wrap">${onMineNew.length ? `<button data-q="mine" class="go">Print ${onMineNew.length} cards · ${pages(onMineNew.length)}</button>` : '<span class="small">All cards for your drops have been printed.</span>'}${onMine.length !== onMineNew.length ? `<button data-q="mineall">Reprint all ${onMine.length}</button>` : ''}</div>`
      : '<p class="muted small">No drops marked for today and no stage up. Mark your drops on the Building tab, or type them below.</p>'}
    <p class="muted small" style="margin-top:12px">Other drops or single units:</p>
    <div class="row wrap"><input id="q-one" placeholder="Drops or units, e.g. 7 12 28A or 408" style="flex:1;min-width:200px"><button data-q="some">Print these</button></div>
    <p class="muted small" style="margin-top:12px">Whole building: ${all.length} cards over ${allDrops.length} drops.</p>
    <div class="row wrap">${allNew.length ? `<button data-q="new">Print the ${allNew.length} not printed yet · ${pages(allNew.length)}</button>` : ''}<button data-close>Cancel</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.close != null) { ui.closeModal(); return; }
    let list = null;
    if (b.dataset.q === 'mine') list = onMineNew;
    if (b.dataset.q === 'mineall') list = onMine;
    if (b.dataset.q === 'new') list = allNew;
    if (b.dataset.q === 'some') {
      const toks = ($('q-one').value.toUpperCase().match(/[0-9]+A?/g) || []);
      const drops = toks.filter(t => t.length <= 2 || /A$/.test(t)).map(t => t.replace(/^0+/, ''));
      const units = new Set(toks.filter(t => /^\d{3}$/.test(t)));
      list = cardsFor(drops).concat(all.filter(c => units.has(c.unit) && !drops.includes(c.drop)));
      if (!list.length) { ui.toast('No known drops or units in that'); return; }
    }
    if (list && list.length) { ui.closeModal(); printCards(list); }
  });
});
const findUnit = () => {
  const u = $('b-find').value.replace(/\D/g, ''); if (!u) return;
  if (!building || !building.flyToUnit(u)) { ui.toast('Unit ' + u + ' isn’t on the model. Check the stack is set.'); return; }
  selUnit = u; selDrop = null; building.select(u); renderUnitCard(); $('b-find').blur();
};
$('b-go').addEventListener('click', findUnit);
$('b-find').addEventListener('keydown', e => { if (e.key === 'Enter') findUnit(); });

// ---------- unit close-up ----------
async function openCloseup(u, drop) {
  drop = drop || dropsForUnit(u)[0];
  if (closeup) closeCloseup();
  const { createUnitView } = await import('./unitview.js');
  $('b-close').hidden = false;
  const w = (() => { const { dropWall } = planMod; const ww = drop && dropWall(drop); const n = drop && S.stackMap[drop] ? S.stackMap[drop].stacks.length : 1; return ww ? ww.len / n : 14; })();
  closeup = createUnitView($('uv3d'), {
    unit: u, drop, balcony: balconyFor(u, drop), unitWidth: w, wall: (drop && planMod.dropWall(drop)) || null,
    onPick: ev => {
      if (ev.repair) { editRepair(ui, ev.repair); return; }
      if (ev.place) {
        if (!on('repairs')) return;
        const r = newRepair({ unit: u, drop, pos: ev.place }); save();
        $('uv-hint').textContent = ''; uvBar(u, drop);
        editRepair(ui, r.id, { fresh: true }); closeup.refresh(); return;
      }
      if (ev.surface) $('uv-hint').textContent = SURFACES[ev.surface] + (on('repairs') ? '. Tap "+ Repair" first to pin a repair here.' : '');
    },
  });
  closeup.unit = u; closeup.drop = drop;
  uvBar(u, drop);
  $('uv-hint').textContent = 'Drag to turn, pinch to zoom. Floor, Soffit and Walls jump to a view.';
}
function uvBar(u, drop) {
  const b = balconyFor(u, drop);
  $('uv-bar').innerHTML = `<button data-uv="back">‹ Building</button><span class="seg">${[['free', 'Free look'], ['floor', 'Floor'], ['soffit', 'Soffit'], ['walls', 'Walls'], ['inside', 'From inside']].filter(([k]) => b || k === 'free' || k === 'walls').map(([k, l]) => `<button data-uv="${k}" class="${closeup && closeup.preset() === k ? 'on' : ''}">${l}</button>`).join('')}</span>
    <span class="sp"></span><button data-uv="type">${esc(b ? b.name : 'Windows')}</button>${on('repairs') ? '<button data-uv="add" class="on">+ Repair</button>' : ''}`;
}
$('uv-bar').addEventListener('click', e => {
  const b = e.target.closest('[data-uv]'); if (!b || !closeup) return;
  const k = b.dataset.uv;
  if (k === 'back') { closeCloseup(); return; }
  if (k === 'add') { closeup.placing(true); $('uv-hint').textContent = 'Tap the spot on the balcony where the repair is.'; return; }
  if (k === 'type') { balconySheet(closeup.unit, closeup.drop); return; }
  closeup.setPreset(k); uvBar(closeup.unit, closeup.drop);
});
window.__closeup = { open: (u, drop) => openCloseup(u, drop), view: () => closeup }; // for stills, tests and the tablet test
function closeCloseup() { if (!closeup) return; closeup.dispose(); closeup = null; $('b-close').hidden = true; $('uv-bar').innerHTML = ''; }

function balconySheet(u, drop) {
  const m = unitMeta(u), types = S.settings.balconyTypes, cur = m.custom ? 'custom' : m.balcony || '';
  const c = m.custom || { ...(balconyFor(u, drop) || types[0] || {}) };
  modal(`<h3>Balcony for Unit ${esc(u)}</h3><p>Use one of the standard types, or give this unit its own sizes.</p>
    <div class="row wrap">${types.map(t => `<button data-bt="${esc(t.id)}" class="${cur === t.id ? 'on' : ''}">${esc(t.name)}</button>`).join('')}<button data-bt="" class="${!cur ? 'on' : ''}">Drop default</button><button data-bt="window" class="${cur === 'window' ? 'on' : ''}">No balcony</button><button data-bt="custom" class="${cur === 'custom' ? 'on' : ''}">Custom</button></div>
    <div id="bt-custom" ${cur === 'custom' ? '' : 'hidden'}>${balconyFields(c, 'cu')}</div>
    <div class="bar"><span class="grow"></span><button data-x>Cancel</button><button class="go" data-ok>Save</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.bt != null) { document.querySelectorAll('[data-bt]').forEach(x => x.classList.toggle('on', x === b)); $('bt-custom').hidden = b.dataset.bt !== 'custom'; return; }
    if ('x' in b.dataset) { closeModal(); return; }
    if ('ok' in b.dataset) {
      const sel = document.querySelector('[data-bt].on'); const v = sel ? sel.dataset.bt : '';
      if (v === 'custom') { m.custom = readBalcony('cu', c); delete m.balcony; }
      else { delete m.custom; if (v) m.balcony = v; else delete m.balcony; }
      closeModal(); save(); ui.changed();
      if (closeup && closeup.unit === u) openCloseup(u, closeup.drop);
    }
  });
}
function balconyFields(b, p) {
  const f = (k, l, unit) => `<div class="field"><label for="${p}-${k}">${l}</label><input id="${p}-${k}" type="number" inputmode="decimal" step="0.1" value="${esc(b[k] == null ? '' : b[k])}" class="${b.guess ? 'guess' : ''}"></div>`;
  return `<div class="btype">${f('width', 'Width ft')}${f('depth', 'Depth ft')}${f('rail', 'Rail and side wall height in')}${f('slab', 'Slab thickness in')}${f('sideThick', 'Side wall thickness in')}${f('sliders', 'Slider panels')}
    <div class="field"><label for="${p}-floor">Floor</label><select id="${p}-floor">${[['tile', 'Tile'], ['coated', 'Coated deck'], ['concrete', 'Bare concrete']].map(([k, l]) => `<option value="${k}"${(b.floor || 'tile') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label for="${p}-sides">Sides</label><select id="${p}-sides">${[['both', 'Wall both sides'], ['left', 'Wall left only'], ['right', 'Wall right only'], ['rail', 'Railing all round']].map(([k, l]) => `<option value="${k}"${(b.sides || 'both') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div></div>
    ${+b.rail && +b.rail < 42 ? '<p class="small" style="color:var(--warn)">Rail under 42 in: below the usual minimum</p>' : ''}`;
}
function readBalcony(p, base) {
  const o = { ...base };
  ['width', 'depth', 'rail', 'slab', 'sideThick', 'sliders'].forEach(k => { const el = $(p + '-' + k); if (el && el.value !== '') o[k] = +el.value; });
  const s = $(p + '-sides'); if (s) o.sides = s.value;
  const fl = $(p + '-floor'); if (fl && (fl.value !== 'tile' || o.floor)) o.floor = fl.value;
  delete o.guess; return o;
}

function renderUnitCard() {
  const box = $('b-unit');
  if (!selUnit) { box.innerHTML = ''; return; }
  const u = selUnit, st = unitStatus(u), shots = shotsFor(u), vids = videosFor(u);
  const clips = vids.reduce((n, v) => n + (v.clips || []).length, 0), calls = calloutsFor(u).length;
  const meta = S.units[u] || {}, reps = on('repairs') ? repairsFor(u) : [];
  const drop = selDrop || dropsForUnit(u)[0], b = balconyFor(u, drop), acc = meta.access || {};
  box.innerHTML = `<div class="unit-card">
    <h2>Unit ${esc(u)}</h2>
    <div class="muted">Stack ${esc(stackOf(u))} · Floor ${esc(floorOf(u))}${drop ? ' · Drop ' + esc(drop) : ''} · ${esc(b ? b.name : 'Windows')}</div>
    <span class="st ${st}">${st === 'done' ? 'Done' : st === 'progress' ? 'In progress' : 'Not started'}</span>
    ${meta.doneNote ? `<div class="small muted">${esc(meta.doneNote)}</div>` : ''}
    <div class="stats"><div><b>${vids.length}</b>videos</div><div><b>${shots.length}</b>photos</div><div><b>${clips}</b>clips</div><div><b>${on('repairs') ? reps.length : calls}</b>${on('repairs') ? 'repairs' : 'callouts'}</div></div>
    ${on('access') && (acc.key || acc.pets || acc.call || acc.away || acc.note) ? `<div class="bcard"><h4>Access</h4>${[acc.key ? 'Key: ' + esc(acc.key) : '', acc.pets ? 'Pets' : '', acc.call ? 'Call first' : '', acc.away ? 'Resident away' : '', esc(acc.note || '')].filter(Boolean).join(' · ')}</div>` : ''}
    ${on('sign') && (meta.sigs || []).length ? `<div class="bcard"><h4>Signatures</h4>${meta.sigs.map((g, i) => `<div class="sigrow"><img src="${esc(fileUrl(g.rel))}" alt=""><div class="small"><b>${esc(g.name || g.who)}</b> · ${esc(g.who)}<br>${esc(g.what)} · ${esc(fmtDate(g.at))}</div><button class="chip danger" data-delsig="${i}">Remove</button></div>`).join('')}</div>` : ''}
    ${openingLines(u).length ? `<div class="bcard"><h4>Shutters, screens, doors · from the field app</h4>${openingLines(u).map(l => `<div class="small">${esc(l)}</div>`).join('')}</div>` : ''}
    ${on('claude') && meta.aiSummary ? `<div class="bcard"><h4>✦ Claude's summary · goes in the next PDF</h4><div class="small">${esc(meta.aiSummary)}</div></div>` : ''}
    ${on('claude') && aiPending().some(([, p]) => p.kind === 'summary' && p.ref === u) ? '<div class="small muted">✦ Waiting for Claude (field app)…</div>' : ''}
    ${shots.length ? `<div class="thumbs">${shots.map(s => `<div class="t${s.saved ? '' : ' unsaved'}" data-shot="${esc(s.id)}"><img loading="lazy" src="${esc(fileUrl(s.final || s.raw, s.finalAt || 1))}" alt=""><span>${s.seq}</span></div>`).join('')}</div>` : ''}
    ${reps.length ? `<div>${repairRows(reps)}</div>` : ''}
    <div class="actions">
      ${on('closeup') ? '<button data-a="close" class="go">Close-up</button>' : ''}
      ${on('repairs') ? '<button data-a="repair">+ Repair (no pin)</button>' : ''}
      <button data-a="videos">${vids.length ? 'Open its videos' : 'Find its videos'}</button>
      ${on('claude') && vids.length ? `<button data-a="pass">✦ First pass${passNew(u) ? ' · ' + passNew(u) + ' to review' : ''}</button>` : ''}
      <button data-a="pdf">Make PDF report</button>
      ${on('sign') ? '<button data-a="sign">Get a signature</button>' : ''}
      ${meta.pdf ? `<button data-a="openpdf">Open last PDF</button>` : ''}
      ${on('asbuilt') && reps.length ? '<button data-a="asbuilt">As-built for this unit</button>' : ''}
      ${vids.length ? `<button data-a="zip">${meta.zippedAt ? 'Zip originals again' : 'Zip original videos'}</button>` : ''}
      ${on('access') ? '<button data-a="access">Access notes</button>' : ''}
      ${on('claude') ? `<button data-a="aisum">✦ ${meta.aiSummary ? 'Ask Claude again' : 'Claude summary'}</button>` : ''}
      <button data-a="balc">Balcony type</button>
      <button data-a="done">${st === 'done' ? 'Mark not done' : 'Mark unit done'}</button>
    </div>
    ${meta.zippedAt ? `<p class="small muted">Originals zipped ${esc(fmtDate(meta.zippedAt))}${meta.zipWhere ? ' · ' + esc(meta.zipWhere) : ''}</p>` : ''}
    ${meta.pdfAt ? `<p class="small muted">Last PDF ${esc(fmtDate(meta.pdfAt))}${meta.pdfExported ? ', saved to your folder' : ''}</p>` : ''}
  </div>`;
}
$('b-unit').addEventListener('click', async e => {
  const t = e.target.closest('[data-shot]');
  if (t) { const s = S.shots[t.dataset.shot]; if (s) editor.openPhoto(s); return; }
  const rr = e.target.closest('[data-repair]');
  if (rr) { editRepair(ui, rr.dataset.repair); return; }
  const ds = e.target.closest('[data-delsig]');
  if (ds && selUnit) { const m = unitMeta(selUnit), g = (m.sigs || [])[+ds.dataset.delsig]; if (g) confirmBox('Remove this signature?', (g.name || g.who) + ' · ' + g.what + '. It also comes off the next unit report.', 'Remove', () => { m.sigs.splice(+ds.dataset.delsig, 1); save(); renderUnitCard(); }); return; }
  const b = e.target.closest('[data-a]'); if (!b || !selUnit) return;
  if (b.dataset.a === 'sign') { signSheet(selUnit); return; }
  if (b.dataset.a === 'pass') { const ps = (S.passes || {})[selUnit]; if (ps && (ps.busy || ps.picks.length || ps.asked > ps.answered)) passSheet(selUnit); else firstPass(selUnit); return; }
  const u = selUnit, a = b.dataset.a;
  if (a === 'close') openCloseup(u, selDrop);
  if (a === 'repair') { const r = newRepair({ unit: u, drop: selDrop || dropsForUnit(u)[0] }); save(); editRepair(ui, r.id, { fresh: true }); }
  if (a === 'asbuilt') asBuilt(ui, { unit: u }).catch(x => ui.toast('Could not make it: ' + x.message));
  if (a === 'access') accessSheet(u);
  if (a === 'aisum') {
    if (!aiReady()) { ui.toast('Pick your Drive folder and switch on the Claude helper in Settings first'); return; }
    const sh = shotsFor(u);
    await ask('summary', u, {
      unit: u, stack: stackOf(u), floor: floorOf(u),
      photos: sh.map(s => `Photo ${s.seq}: ${s.note || '(no note)'}`), callouts: calloutsFor(u).map(c => `${c.n}. ${c.desc}`),
      repairs: repairsFor(u).map(r => `#${r.num} ${(codeOf(r.item) || {}).name || r.type || 'repair'} ${r.where || ''}`),
    }, sh.slice(0, 4).map(s => s.final || s.raw));
    ui.toast('Asked Claude: the summary arrives when the field app is open'); renderUnitCard();
  }
  if (a === 'balc') balconySheet(u, selDrop || dropsForUnit(u)[0]);
  if (a === 'videos') { filterUnit = u; ui.showView('videos'); }
  if (a === 'done') { const m = unitMeta(u); m.done = !m.done; if (m.done) m.doneAt = Date.now(); else { delete m.doneNote; delete m.doneAt; } save(); ui.changed(); }
  if (a === 'openpdf') N.openFile(S.units[u].pdf, 'application/pdf');
  if (a === 'pdf') makePdf(u, b);
  if (a === 'zip') zipOriginals(u, b);
});

function accessSheet(u) {
  const m = unitMeta(u), a = m.access || {};
  const tg = (k, l) => `<div class="sw"><span>${l}</span><button class="tog${a[k] ? ' on' : ''}" data-t="${k}" aria-label="${l}"></button></div>`;
  modal(`<h3>Access · Unit ${esc(u)}</h3>
    <div class="field"><label for="ac-key">Key or code</label><input id="ac-key" value="${esc(a.key || '')}" placeholder="Front desk, lockbox 2214"></div>
    ${tg('pets', 'Pets in the unit')}${tg('call', 'Call before going in')}${tg('away', 'Resident away')}
    <div class="field"><label for="ac-note">Notes</label><textarea id="ac-note" rows="2">${esc(a.note || '')}</textarea></div>
    <div class="bar"><span class="grow"></span><button data-x>Cancel</button><button class="go" data-ok>Save</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.t) { b.classList.toggle('on'); return; }
    if ('x' in b.dataset) { closeModal(); return; }
    if ('ok' in b.dataset) {
      m.access = { key: $('ac-key').value.trim(), note: $('ac-note').value.trim() };
      document.querySelectorAll('[data-t]').forEach(x => { if (x.classList.contains('on')) m.access[x.dataset.t] = true; });
      closeModal(); save(); renderUnitCard();
    }
  });
}

const ZIP_MODES = { 'drive-unit': 'Drive, in the unit folder', 'drive-archive': 'Drive, in an Originals folder', 'sd': 'Tablet folder only' };
async function zipOriginals(u, btn) {
  const vids = videosFor(u);
  const mode = S.settings.zipMode || 'drive-unit';
  const toDrive = mode !== 'sd' && S.settings.drive.root;
  if (mode !== 'sd' && !S.settings.drive.root) { ui.toast('Pick your Drive folder in Settings first, or switch the originals zip to tablet only'); return; }
  if (mode === 'sd' && !S.settings.output) { ui.toast('Pick the tablet folder in Settings first'); return; }
  const folders = mode === 'drive-archive' ? ['Originals'] : ['Stack ' + stackOf(u), 'Unit ' + u];
  btn.disabled = true; btn.textContent = 'Zipping…';
  const off = onZip(p => { btn.textContent = `Zipping ${p.done} of ${p.of}…`; });
  try {
    const r = await N.zipOriginals({
      videos: vids.map(v => ({ uri: v.uri, name: v.name })), zipName: `Unit${u}_originals.zip`,
      outTree: S.settings.output ? S.settings.output.tree : '', folders,
      upload: toDrive ? { root: S.settings.drive.root.id, account: S.settings.drive.root.account || S.settings.drive.active, folders } : null,
    });
    const m = unitMeta(u); m.zippedAt = Date.now(); m.zipWhere = ZIP_MODES[mode];
    save(); ui.changed(); uploadPill();
    ui.toast(r && r.queued ? 'Zip made, uploading to Drive' : 'Zip saved on the tablet');
  } catch (e) { ui.toast('Could not zip: ' + e.message); }
  finally { off(); btn.disabled = false; renderUnitCard(); }
}
let zipListener = null;
onNative('zip', p => { if (zipListener) zipListener(p); });
const onZip = fn => { zipListener = fn; return () => { zipListener = null; }; };

async function makePdf(u, btn) {
  const shots = shotsFor(u);
  if (!shots.length) { ui.toast('No photos for Unit ' + u + ' yet'); return; }
  btn.disabled = true; btn.textContent = 'Making PDF…';
  try {
    for (const s of shots) if (!s.saved) await editor.finalize(s);
    const vids = videosFor(u);
    const data = {
      unit: u, stack: stackOf(u), floor: floorOf(u),
      inspector: S.settings.inspector, company: S.settings.company, address: S.settings.address,
      date: fmtDay(Math.max(...shots.map(s => s.takenAt || s.created))),
      photos: shots.map(s => ({ file: s.final, title: 'Photo ' + s.seq, sub: `${fmtTime(s.t)} into ${(S.videos[s.videoId] || {}).name || 'video'}`, note: s.note || '',
        findings: (s.anns || []).filter(a => a.type === 'callout').sort((a, b) => a.n - b.n).map(a => ({ n: a.n, text: a.desc || '', color: a.color || STATUS.pre.color })) })),
      callouts: calloutsFor(u).map(c => { const s = S.shots[c.shot]; const a = s && (s.anns || []).find(x => x.type === 'callout' && x.n === c.n); return { ...c, color: (a && a.color) || '' }; }),
      checked: checkedRows(u),
      legend: Object.values(STATUS).map(x => ({ label: x.label, color: x.color })),
      statement: (S.settings.statement || `These photos and videos record the conditions present at Unit ${u} before ${S.settings.company || 'D R Building & Restoration'} began work there. They describe what was visible on the day; they do not give a cause. The original video and unmarked frames are kept and can be supplied on request.`),
      files: vids.map(v => ({ name: v.name, what: 'Original video', when: fmtDate(v.start || v.modified), size: v.shaSize || v.size || 0, sha: v.sha256 || '' }))
        .concat(shots.map(s => ({ name: 'Photo ' + s.seq + ' (unmarked frame)', what: `${fmtTime(s.t)} into ${(S.videos[s.videoId] || {}).name || 'video'}`, when: fmtDate(s.created || s.takenAt), size: s.rawSize || 0, sha: s.rawSha || '', changes: (s.log || []).length }))),
      clips: vids.flatMap(v => (v.clips || []).map((c, i) => ({ name: `Unit${u}_clip${i + 1}`, range: `${fmtTime(c.t0)} – ${fmtTime(c.t1)} of ${v.name}`, note: c.note || '' }))),
    };
    if (on('modelpdf') && building) {
      try { const url = building.snapshot(u); data.model = await N.saveImage('model/Unit' + u + '.jpg', url.split(',')[1]); } catch (x) { console.warn('snapshot', x); }
    }
    if (on('claude') && S.units[u] && S.units[u].aiSummary) data.summary = S.units[u].aiSummary;
    if (openingLines(u).length) data.openings = openingLines(u);
    if (on('sign') && (unitMeta(u).sigs || []).length) data.signatures = unitMeta(u).sigs.map(g => ({ file: g.rel, line: `${g.name || g.who} · ${g.who} · ${g.what} · ${fmtDate(g.at)}` }));
    const rel = await N.unitPdf(data);
    const m = unitMeta(u);
    m.pdf = rel; m.pdfAt = Date.now(); m.pdfExported = false;
    if (S.settings.output) {
      try { await N.exportFile(S.settings.output.tree, ['Stack ' + stackOf(u), 'Unit ' + u], `Unit${u}_PreExisting.pdf`, rel, 'application/pdf'); m.pdfExported = true; }
      catch (e) { ui.toast('PDF made, but not saved to your folder: ' + e.message); }
    }
    try { m.pdfQueued = await queueDrive(rel, `Unit${u}_PreExisting.pdf`, 'application/pdf', ['Stack ' + stackOf(u), 'Unit ' + u]); } catch (e) { ui.toast('PDF not queued for Drive: ' + e.message); }
    save(); ui.changed(); uploadPill();
    ui.toast('PDF ready for Unit ' + u);
    N.openFile(rel, 'application/pdf');
  } catch (e) { ui.toast('Could not make the PDF: ' + e.message); }
  finally { btn.disabled = false; btn.textContent = 'Make PDF report'; }
}

// ---------- videos ----------
let scanning = false;
async function rescan(quiet) {
  if (scanning) return;
  if (!S.settings.sources.length) { if (!quiet) ui.toast('Add the folder your videos are in first'); return; }
  scanning = true; $('src-scan').textContent = 'Scanning…';
  const fresh = [];
  try {
    // the same file reached through another folder (SD card added twice, a subfolder) is the same video:
    // match on name + size so it isn't read again
    const byFile = {};
    Object.values(S.videos).forEach(v => { if (v.size) byFile[v.name + '|' + v.size] = v; });
    for (const src of S.settings.sources) {
      let list = [];
      try { list = await N.listVideos(src.tree); } catch (e) { ui.toast(`Can't read ${src.name}: ${e.message}`); continue; }
      list = list.filter(f => !String(f.name || '').startsWith('._')); // a Mac's info files next to the videos, not videos
      list.forEach(f => {
        const id = 'v' + hash(f.uri);
        const same = !S.videos[id] && byFile[f.name + '|' + f.size];
        if (same) { if (same.uri !== f.uri) { same.uri = f.uri; } return; }
        if (!S.videos[id]) { S.videos[id] = { id, uri: f.uri, name: f.name, folder: f.folder, size: f.size, modified: f.modified, start: f.modified, duration: 0, unit: '', tagSrc: '', anns: [], clips: [], probed: false, qr: false }; fresh.push(S.videos[id]); }
      });
    }
    renderVideos();
    for (const v of Object.values(S.videos).filter(v => !v.probed)) {
      try {
        const p = await N.probe(v.uri);
        v.duration = p.duration || 0; v.w = p.width; v.h = p.height; v.location = p.location || '';
        v.start = p.recorded ? p.recorded : (v.modified - v.duration);
        v.recorded = p.recorded || 0;
        ['vcodec', 'hdr', 'needsCopy', 'hwPlays', 'bt2020'].forEach(k => { if (p[k] != null) v[k] = p[k]; }); // cloud copies need to know which need one
        v.probed = true;
      } catch (e) { v.probed = true; }
      save();
    }
    // fingerprint new files, then mark copies of the same video
    const noFp = Object.values(S.videos).filter(v => !v.fp && !v.trashed);
    for (let i = 0; i < noFp.length; i++) {
      $('src-scan').textContent = `Checking for duplicates ${i + 1} of ${noFp.length}…`;
      try { noFp[i].fp = await N.fingerprint(noFp[i].uri); } catch (e) { noFp[i].fp = 'x:' + noFp[i].id; }
      if (i % 10 === 9) save();
    }
    const dups = findDuplicates();
    if (dups && noFp.length) ui.toast(`${dups} duplicate video${dups > 1 ? 's' : ''} found. They're hidden; see Duplicates on the Videos tab.`);
    regroup(); save(); renderVideos();
    const toRead = Object.values(S.videos).filter(v => !v.qr && v.tagSrc !== 'you' && !v.trashed && !v.dupOf);
    if (toRead.length) await readQr(toRead, true);
    fingerprintVideos(); // in the background, one video at a time
    if (!quiet || fresh.length) ui.toast(fresh.length ? `${fresh.length} new video${fresh.length > 1 ? 's' : ''}` : 'No new videos');
  } finally {
    scanning = false; $('src-scan').textContent = 'Rescan'; ui.changed();
  }
  cloudCheck(cloudChanged);
}
// cloud copies: look for finished ones at start, every 5 minutes and after each scan
const cloudChanged = () => { if (view === 'videos') renderVideos(); const c = document.getElementById('cloud-card'); if (c) c.innerHTML = cloudHtml(); };
setTimeout(() => cloudCheck(cloudChanged), 5000);
setInterval(() => cloudCheck(cloudChanged), 5 * 60e3);
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

/**
 * A SHA-256 of every video the first time it is seen, so a report can show the original is unchanged. Runs on its own thread,
 * one file at a time; a 4K video of a few GB takes under a minute. Videos already done are skipped.
 */
let fingerprinting = false;
async function fingerprintVideos() {
  if (fingerprinting || !isTablet) return;
  fingerprinting = true;
  let n = 0;
  try {
    for (const v of Object.values(S.videos)) {
      if (v.sha256 || v.trashed || v.dupOf || !v.uri) continue;
      try { const h = await N.hashFile('uri', v.uri); v.sha256 = h.sha256; v.shaSize = h.size; v.shaAt = Date.now(); n++; save(); }
      catch (x) { v.shaErr = x.message; }
    }
  } finally { fingerprinting = false; }
  if (n) logEvent('evidence', 'fingerprinted ' + n + ' videos');
}

async function readQr(list, quiet) {
  const btn = $('qr-read'); let found = 0, asked = 0;
  const valid = knownUnits().map(u => u.unit);
  const speech = N.speechReady();
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    btn.textContent = `Reading ${i + 1} of ${list.length}…`;
    try {
      const r = await N.scanTag(v.uri, v.duration || 0, valid);
      v.qr = true;
      if (r && r.unit) { v.unit = String(r.unit).replace(/\D/g, ''); if (r.drop) v.drop = String(r.drop); v.tagSrc = r.src === 'ocr' ? 'ocr' : 'qr'; found++; }
      else if (speech) {
        const t = await N.transcribe(v.uri, 0, Math.min(15000, v.duration || 15000));
        if (t && t.unit) { v.unit = t.unit; v.tagSrc = 'voice'; found++; }
      }
      if (!v.unit && aiReady() && asked < 40) {
        asked++;
        const rels = [];
        for (const [k, ms] of [[0, 1000], [1, 3000], [2, 6000]]) {
          if (v.duration && ms > v.duration) continue;
          try { const g = await N.grab(v.uri, ms, 'tag_' + v.id + '_' + k, v.proxy || ''); rels.push(g.file); } catch (e) {}
        }
        // the card or mark is usually held up near the middle: add a full-detail close-up of the first frame's middle
        if (rels.length) await ask('tag', v.id, { video: v.name, valid }, rels.map((r, k) => ({ rel: r, label: 'frame ' + (k + 1) + ' of the start' })).concat([{ rel: rels[0], crop: [.2, .15, .8, .85], label: 'close-up of the middle of frame 1' }]));
      }
    } catch (e) { v.qr = true; }
    save(); // keep each answer as it comes, so leaving the app mid-way doesn't mean reading these again
    renderVideos();
  }
  btn.textContent = 'Read unit tags';
  regroup(); save(); ui.changed();
  if (!quiet || found) ui.toast(`Read ${found} unit tag${found === 1 ? '' : 's'}`);
}
$('qr-read').addEventListener('click', () => {
  const list = Object.values(S.videos).filter(v => v.tagSrc !== 'you' && !v.trashed && !v.dupOf);
  list.forEach(v => { v.qr = false; });
  readQr(list);
});
$('src-scan').addEventListener('click', () => rescan());
$('src-add').addEventListener('click', async () => {
  try {
    const tree = await N.pickFolder('source'); if (!tree) return;
    if (S.settings.sources.some(s => s.tree === tree)) { ui.toast('Already watching that folder'); return; }
    let name = tree; try { name = await N.folderName(tree); } catch (e) {}
    S.settings.sources.push({ tree, name }); save(); renderVideos(); rescan();
  } catch (e) { ui.toast(e.message); }
});
// Whole SD card (12/11): Android's folder picker won't take the top of a card ("for privacy, create a folder") and moving the videos
// into a folder needs room the card doesn't have. With Photos and videos access the tablet reads every video on the card instead.
if (!nativeHas('mediaVolumes')) $('src-card').hidden = true;
$('src-card').addEventListener('click', async () => {
  let vols;
  try { vols = await N.mediaVolumes(); } catch (e) { ui.toast(e.message); return; }
  const add = v => {
    if (S.settings.sources.some(s => s.tree === v.tree)) { ui.toast('Already reading ' + v.name); return; }
    S.settings.sources.push({ tree: v.tree, name: v.name + ' (whole card)' }); save(); renderVideos(); rescan();
  };
  const cards = vols.filter(v => v.removable);
  if (cards.length === 1) { add(cards[0]); return; }
  if (!vols.length) { ui.toast('No SD card found. Check it is in, then try again.'); return; }
  modal(`<h3>Which storage?</h3><p class="muted small">Every video on it is read, in every folder.</p><div class="flist">${vols.map((v, i) => `<button data-i="${i}"><span>${esc(v.name)}</span><span class="muted small">${v.removable ? 'SD card' : 'tablet'}</span></button>`).join('')}</div><div class="bar"><span class="grow"></span><button data-x>Cancel</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    closeModal(); if (b.dataset.i != null) add(vols[+b.dataset.i]);
  });
});
$('src-browse').addEventListener('click', () => {
  if (!S.settings.sources.length) { ui.toast('Add a folder first, then browse inside it'); return; }
  browse(S.settings.sources[0], []);
});

async function browse(src, path) {
  const here = path[path.length - 1];
  modal(`<h3>Browse</h3><div class="row wrap">${S.settings.sources.map((s, i) => `<button data-src="${i}" class="${s === src ? 'on' : ''}">${esc(s.name)}</button>`).join('')}</div>
    <p class="small">${esc([src.name].concat(path.map(p => p.name)).join(' › '))}</p><div class="flist" id="fl"><p>Loading…</p></div>
    <div class="bar">${path.length ? '<button data-up>Up</button>' : ''}<span class="grow"></span><button data-x>Close</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if ('up' in b.dataset) { browse(src, path.slice(0, -1)); return; }
    if (b.dataset.src != null) { browse(S.settings.sources[+b.dataset.src], []); return; }
    if (b.dataset.i != null) {
      const f = items[+b.dataset.i];
      if (f.dir) { browse(src, path.concat([f])); return; }
      const id = 'v' + hash(f.uri);
      if (!S.videos[id]) S.videos[id] = { id, uri: f.uri, name: f.name, folder: path.map(p => p.name).join('/') + '/', size: f.size, modified: f.modified, start: f.modified, duration: 0, unit: '', tagSrc: '', anns: [], clips: [], probed: false, qr: false };
      save(); closeModal(); editor.openVideo(S.videos[id]); rescan(true);
    }
  });
  let items = [];
  try {
    items = (await N.listDir(src.tree, here ? here.docId : '')).filter(f => f.dir || f.video).sort((a, b) => (b.dir - a.dir) || String(a.name).localeCompare(b.name, undefined, { numeric: true }));
    $('fl').innerHTML = items.length ? items.map((f, i) => `<button data-i="${i}"><span>${f.dir ? '▸ ' : ''}${esc(f.name)}</span><span class="muted small">${f.dir ? '' : esc(fmtDate(f.modified))}</span></button>`).join('') : '<p>No folders or videos here.</p>';
  } catch (e) { $('fl').textContent = 'Could not open: ' + e.message; }
}

let vidMode = 'list', vidShow = 'all', prepNow = null;
// where a video stands for playback: copy on the tablet, plays without one, being copied, failed, or nothing yet
function copyState(v) {
  const st = prepNow || {};
  if (st.running && st.name && st.name === v.name) return ['run', '◐ Copying' + (st.pct ? ' ' + st.pct + '%' : '')];
  if (fullCopy(v)) return ['ok', '● Copy ready'];
  if (v.noCopy) return ['asis', '● Plays as it is'];
  if (cloud.fetching === v.id) return ['run', '☁ Downloading copy ' + (cloud.pct || 0) + '%'];
  if (cloudState(v) === 'coming') return ['wait', '☁ Cloud copy coming' + ((v.proxies || {}).quick ? ' · quick look ready' : '')];
  if ((v.proxies || {}).quick) return ['wait', '◐ Quick look ready · no full copy yet'];
  if (v.copyErr) return /No root for|I\/O er|ENOENT|not found/i.test(v.copyErr) ? ['bad', '▲ Card or file was missing · try again'] : ['bad', '▲ Copy failed'];
  return ['wait', st.running ? '○ Waiting for a copy' : '○ No copy yet'];
}
const copyBytes = v => Object.entries((prepNow || {}).sizes || {}).reduce((a, [n, b]) => a + (n.startsWith(v.id + '_') ? b : 0), 0);
const isReady = v => { const k = copyState(v)[0]; return k === 'ok' || k === 'asis'; };
async function dropCopies(vs) {
  const n = await N.delProxies(vs.map(v => v.id));
  vs.forEach(v => { delete v.proxies; delete v.proxy; delete v.copyErr; });
  save(); prepPoll(); return n;
}
function videoSheet(v) {
  const has = v.proxies && Object.keys(v.proxies).length, size = copyBytes(v), busy = copyState(v)[0] === 'run';
  modal(`<h3>${esc(v.name)}</h3><p class="muted small">${v.unit ? 'Unit ' + esc(v.unit) + ' · ' : ''}${fmtClock((v.duration || 0) / 1000)}${v.size ? ' · original ' + gb(v.size) : ''}</p>
    <div class="actions">
      ${has ? `<button data-vs="delcopy">Delete the playback copy <span class="muted small">· ${size ? 'frees ' + gb(size) + ' · ' : ''}can be made again</span></button>` : ''}
      ${busy ? '' : `<button data-vs="recopy">${has ? 'Make the copy again' : 'Make its copy now'}</button>`}
      <button data-vs="trash" class="danger">Move the video to Trash <span class="muted small">· the original stays until you empty Trash</span></button>
      <button data-vs="x">Cancel</button>
    </div>`, async e => {
    const b = e.target.closest('button[data-vs]'); if (!b) return;
    const a = b.dataset.vs; closeModal();
    try {
      if (a === 'delcopy') { const n = await dropCopies([v]); ui.toast('Copy deleted' + (n ? ': ' + gb(n) + ' freed' : '')); }
      if (a === 'recopy') {
        if (has) await dropCopies([v]);
        delete v.noCopy; save();
        applyPrep(await N.prepStart([{ id: v.id, uri: v.uri, name: v.name, mode: copyMode(), force: true }]));
        ui.toast('Making the copy. It keeps going with the screen off');
      }
      if (a === 'trash') { if (has) await dropCopies([v]); v.trashed = Date.now(); regroup(); save(); stats(); if (building) building.refresh(); ui.toast('Moved to Trash. Open Trash at the top of this list to restore it or delete the file'); }
    } catch (x) { ui.toast('Could not do that: ' + x.message); }
    renderVideos();
  });
}
function renderVideos() {
  const chips = S.settings.sources.map((s, i) => `<button class="chip" data-rm="${i}" title="Remove">${esc(s.name)} ×</button>`).join('');
  $('src-chips').innerHTML = chips || '<span class="muted">No video folder yet. Tap Add folder and pick the camera or SD card folder.</span>';
  const all = Object.values(S.videos), trash = all.filter(v => v.trashed), dups = all.filter(v => v.dupOf && !v.trashed);
  const live = all.filter(v => !v.trashed && !v.dupOf);
  if (vidMode === 'dups' && !dups.length) vidMode = 'list';
  if (vidMode === 'trash' && !trash.length) vidMode = 'list';
  const links = `${dups.length ? ` · <a href="#" data-vmode="dups">Duplicates (${dups.length})</a>` : ''}${trash.length ? ` · <a href="#" data-vmode="trash">Trash (${trash.length})</a>` : ''}`;
  $('vid-filter').innerHTML = vidMode === 'dups' ? `Duplicates: ${dups.length} · <a href="#" data-vmode="list">back to videos</a>`
    : vidMode === 'trash' ? `Trash: ${trash.length} · <a href="#" data-vmode="list">back to videos</a>`
    : (filterUnit ? `Showing Unit ${esc(filterUnit)} · <a href="#" id="clear-filter">show all</a>${links}` : `${live.length} videos${links}`)
      + ` <span class="vshow">${[['all', 'All ' + live.length], ['ready', 'Ready ' + live.filter(isReady).length], ['not', 'Not ready ' + live.filter(v => !isReady(v)).length]].map(([k, l]) => `<button class="chip${vidShow === k ? ' on' : ''}" data-vshow="${k}">${l}</button>`).join('')}</span>`;
  const SRC = { qr: 'QR card', ocr: 'written number', voice: 'spoken', group: 'same group', you: 'set by you', claude: 'read by Claude' };
  const meta = v => { const n = (v.anns || []).length, c = (v.clips || []).length, p = Object.values(S.shots).filter(s => s.videoId === v.id).length;
    return `${esc(fmtDate(v.start))} · ${fmtClock((v.duration || 0) / 1000)} · ${esc(v.folder || '')}${n || p || c ? ` · ${p} photo${p === 1 ? '' : 's'}, ${n} markup${n === 1 ? '' : 's'}, ${c} clip${c === 1 ? '' : 's'}` : ''}`; };
  if (vidMode === 'dups') {
    $('vid-list').innerHTML = `<div class="bar"><span class="grow muted small">Copies of the same video: same file under another name, or the same recording saved again. The one with your work on it is kept as the original.</span><button data-exact>Delete exact copies…</button><button class="danger" data-alldups>Move all ${dups.length} to trash</button></div>` +
      dups.map(v => { const o = S.videos[v.dupOf]; return `<div class="vrow" data-v="${esc(v.id)}"><span class="n">${esc(v.name)}</span>
        <span class="row"><button class="chip" data-cmp="${esc(v.id)}">Compare</button><button class="chip" data-notdup="${esc(v.id)}">Not a duplicate</button><button class="chip danger" data-totrash="${esc(v.id)}">Move to trash</button></span>
        <span class="m">Copy of ${esc(o ? o.name : '?')}${o && o.folder !== v.folder ? ' in ' + esc(o.folder || '') : ''} · ${meta(v)}</span></div>`; }).join('');
    return;
  }
  if (vidMode === 'trash') {
    $('vid-list').innerHTML = `<div class="bar"><span class="grow muted small">Videos here are hidden from the app. Their photos and markups stay. Deleting removes the file from the tablet or SD card for good.</span><button class="danger" data-empty>Delete all ${trash.length} files</button></div>` +
      trash.map(v => `<div class="vrow" data-v="${esc(v.id)}"><span class="n">${esc(v.name)}</span>
        <span class="row"><button class="chip" data-restore="${esc(v.id)}">Restore</button><button class="chip danger" data-delfile="${esc(v.id)}">Delete file</button></span>
        <span class="m">${v.dupOf ? 'Duplicate · ' : ''}${meta(v)}</span></div>`).join('');
    return;
  }
  const vids = live.filter(v => (!filterUnit || v.unit === filterUnit) && (vidShow === 'all' || isReady(v) === (vidShow === 'ready'))).sort((a, b) => a.start - b.start);
  const groups = {};
  vids.forEach(v => (groups[v.unit || ''] = groups[v.unit || ''] || []).push(v));
  const order = Object.keys(groups).sort((a, b) => a === '' ? -1 : b === '' ? 1 : (+a) - (+b));
  $('vid-list').innerHTML = order.length ? order.map(u => {
    let lastG = null;
    return `<div class="vgroup">${u ? 'Unit ' + esc(u) : 'No unit yet'}<span class="muted">${groups[u].length} video${groups[u].length > 1 ? 's' : ''}</span></div>` +
      groups[u].map(v => {
        const sep = lastG !== null && v.group !== lastG ? '<div class="gsep"></div>' : ''; lastG = v.group;
        const tag = v.unit ? `${esc(v.unit)}<small>${SRC[v.tagSrc] || 'set by you'}</small>` : 'Set unit';
        const [mk, mt] = copyState(v);
        return `${sep}<div class="vrow" data-v="${esc(v.id)}"><span class="n">${esc(v.name)}</span><button class="chip${v.unit ? '' : ' none'}" data-unit="${esc(v.id)}">${tag}</button><button class="more" data-more="${esc(v.id)}" aria-label="More for ${esc(v.name)}">⋮</button>
          <span class="m">${meta(v)} <span class="mk ${mk}" data-mk="${esc(v.id)}">${mt}</span></span></div>`;
      }).join('');
  }).join('') : `<p class="hint">${S.settings.sources.length ? 'No videos found yet. Tap Rescan.' : ''}</p>`;
}
$('vid-filter').addEventListener('click', e => {
  if (e.target.id === 'clear-filter') { e.preventDefault(); filterUnit = null; renderVideos(); }
  const m = e.target.closest('[data-vmode]'); if (m) { e.preventDefault(); vidMode = m.dataset.vmode; renderVideos(); }
  const sh = e.target.closest('[data-vshow]'); if (sh) { vidShow = sh.dataset.vshow; renderVideos(); }
});
$('src-chips').addEventListener('click', e => {
  const b = e.target.closest('[data-rm]'); if (!b) return;
  const s = S.settings.sources[+b.dataset.rm];
  confirmBox('Stop watching ' + s.name + '?', 'Videos already in the app stay, with their markups and photos.', 'Stop watching', () => { S.settings.sources.splice(+b.dataset.rm, 1); save(); renderVideos(); });
});
/**
 * Deletes only the duplicates that are byte-for-byte the same file as the original they copy (same SHA-256 and size, read in
 * full now), so nothing different can be lost (Daniel 12/11: "if there's 100% accuracy ... can we delete the duplicates?").
 * Left alone, with the reason: copies with your work on them, a copy in Google Drive (a backup), one with the same name as its
 * original (it could be the very same file reached two ways), and any that only look alike (same recording time and length).
 */
/**
 * Side by side: a duplicate and the original the app matched it to (Daniel 12/11: "open the dupe and the original ... to compare
 * myself"). Details, why they were matched, a byte-for-byte check, three frames from each at the same points, and buttons to open
 * either one in the editor, keep both, or move the copy to the trash.
 */
function compareSheet(v) {
  const o = S.videos[v.dupOf];
  if (!o) { ui.toast('The original is gone'); return; }
  const work = x => { const p = Object.values(S.shots).filter(s => s.videoId === x.id).length, n = (x.anns || []).length; return p || n ? `${p} photo${p === 1 ? '' : 's'}, ${n} markup${n === 1 ? '' : 's'}` : 'no work on it'; };
  const mb = x => x.size ? (x.size / 1048576 >= 1024 ? (x.size / 1073741824).toFixed(2) + ' GB' : Math.round(x.size / 1048576) + ' MB') : '?';
  const same = (a, b) => a === b ? ' class="ok"' : ' class="bad"';
  const why = [];
  if (v.fp && v.fp === o.fp) why.push('the start and end of the files are the same');
  if (v.recorded && v.recorded === o.recorded && Math.round((v.duration || 0) / 500) === Math.round((o.duration || 0) / 500)) why.push('same recording time and length');
  if (v.name === o.name && v.size === o.size) why.push('same name and size');
  const shaLine = () => v.sha256 && o.sha256 ? (v.sha256 === o.sha256 && v.shaSize === o.shaSize ? '<b class="ok">Byte for byte: identical</b> (SHA-256 match)' : '<b class="bad">Byte for byte: different files</b>') : '<button class="chip" data-sha>Check byte for byte</button> <span class="muted small">reads both files in full</span>';
  const col = (x, label) => `<div class="cmpcol"><div class="muted small">${label}</div><b>${esc(x.name)}</b>
    <table class="small"><tr><td>Folder</td><td>${esc(x.folder || '')}</td></tr><tr><td>Size</td><td${same(v.size, o.size)}>${mb(x)}</td></tr>
    <tr><td>Recorded</td><td${same(v.recorded || v.start, o.recorded || o.start)}>${esc(fmtDate(x.recorded || x.start))}</td></tr><tr><td>Length</td><td${same(Math.round((v.duration || 0) / 1000), Math.round((o.duration || 0) / 1000))}>${fmtClock((x.duration || 0) / 1000)}</td></tr>
    <tr><td>Picture</td><td>${x.w && x.h ? x.w + ' × ' + x.h : '?'}</td></tr><tr><td>Unit</td><td>${esc(x.unit || 'none')}</td></tr><tr><td>Work</td><td>${work(x)}</td></tr></table>
    <button class="chip" data-open="${esc(x.id)}">Open in the editor</button></div>`;
  const at = [.1, .5, .9];
  modal(`<h3>Compare</h3><p class="small">Matched because: ${why.length ? esc(why.join('; ')) : 'similar details'}. <span id="cmp-sha">${shaLine()}</span></p>
    <div class="cmpgrid">${col(v, 'Copy')}${col(o, 'Original')}</div>
    <p class="small muted" id="cmp-say">Getting frames at 10%, 50% and 90%…</p>
    <div class="cmpframes">${at.map((f, i) => `<div class="cmprow"><img id="cmp-v${i}" alt=""><img id="cmp-o${i}" alt=""><span class="small" id="cmp-d${i}">${Math.round(f * 100)}%</span></div>`).join('')}</div>
    <div class="bar"><button data-notdup>Not a duplicate</button><span class="grow"></span><button data-x>Close</button><button class="danger" data-trash>Move the copy to trash</button></div>`, async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.open) { closeModal(); ui.showView('editor'); editor.openVideo(S.videos[b.dataset.open]); return; }
    if ('notdup' in b.dataset) { delete v.dupOf; v.notDup = true; closeModal(); regroup(); save(); renderVideos(); stats(); return; }
    if ('trash' in b.dataset) { v.trashed = Date.now(); closeModal(); regroup(); save(); renderVideos(); stats(); return; }
    if ('sha' in b.dataset) {
      b.disabled = true; b.textContent = 'Reading both files…';
      try {
        for (const x of [o, v]) if (!(x.sha256 && x.shaSize)) { const h = await N.hashFile('uri', x.uri); x.sha256 = h.sha256; x.shaSize = h.size; x.shaAt = Date.now(); }
        save(); const el = $('cmp-sha'); if (el) el.innerHTML = shaLine();
      } catch (x) { b.textContent = "Couldn't read: " + x.message; }
      return;
    }
    if ('x' in b.dataset) closeModal();
  });
  (async () => {
    let alike = 0, got = 0;
    for (let i = 0; i < at.length; i++) {
      const sig = [];
      for (const [x, k] of [[v, 'v'], [o, 'o']]) {
        try {
          const g = await N.grab(x.uri, Math.round((x.duration || 0) * at[i]), 'cmp_' + x.id + '_' + i, x.proxy || '');
          const img = $('cmp-' + k + i); if (!img) return; // closed
          img.src = fileUrl(g.file, Date.now()); sig.push(await frameSig(g.file));
        } catch (err) { sig.push(null); }
      }
      const d = $('cmp-d' + i); if (!d) return;
      if (sig[0] && sig[1]) { got++; const same = sigDiff(sig[0], sig[1]) < 6; if (same) alike++; d.innerHTML = `${Math.round(at[i] * 100)}% · ${same ? '<b class="ok">look the same</b>' : '<b class="bad">look different</b>'}`; }
      else d.textContent = Math.round(at[i] * 100) + "% · couldn't get a frame";
    }
    const s = $('cmp-say'); if (s) s.textContent = got ? `${alike} of ${got} frame pairs look the same.` : "Couldn't get frames from these videos.";
  })();
}
async function deleteExactCopies(btn) {
  const dups = Object.values(S.videos).filter(v => v.dupOf && !v.trashed), sure = [], left = [];
  const work = v => (v.anns || []).length + (v.clips || []).length + Object.values(S.shots).filter(s => s.videoId === v.id).length;
  const sha = async v => { if (v.sha256 && v.shaSize) return; const h = await N.hashFile('uri', v.uri); v.sha256 = h.sha256; v.shaSize = h.size; v.shaAt = Date.now(); };
  try {
    for (let i = 0; i < dups.length; i++) {
      const v = dups[i], o = S.videos[v.dupOf];
      btn.textContent = `Checking ${i + 1} of ${dups.length}…`; btn.disabled = true;
      if (!o || o.trashed) { left.push([v, 'its original is gone']); continue; }
      if (work(v)) { left.push([v, 'has your photos or markups']); continue; }
      if (/apps\.docs/.test(v.uri || '')) { left.push([v, 'is in Google Drive (a backup)']); continue; }
      if (v.uri === o.uri || v.name === o.name) { left.push([v, 'has the same name as the original (could be the same file)']); continue; }
      try { await sha(o); await sha(v); } catch (e) { left.push([v, "couldn't be read: " + e.message]); continue; }
      if (v.sha256 === o.sha256 && v.shaSize === o.shaSize) sure.push(v); else left.push([v, 'looks the same but is not identical']);
    }
  } finally { save(); btn.disabled = false; btn.textContent = 'Delete exact copies…'; }
  const why = left.length ? `<p class="small"><b>${left.length} left alone:</b></p><ul class="small">${left.slice(0, 30).map(([v, w]) => `<li>${esc(v.name)} ${esc(w)}</li>`).join('')}${left.length > 30 ? `<li>…and ${left.length - 30} more</li>` : ''}</ul>` : '';
  logEvent('videos', `exact copies: ${sure.length} identical, ${left.length} left alone`);
  if (!sure.length) { modal(`<h3>No exact copies to delete</h3>${why}<div class="bar"><span class="grow"></span><button data-x>OK</button></div>`, e => { if (e.target.closest('button')) closeModal(); }); return; }
  modal(`<h3>Delete ${sure.length} exact cop${sure.length === 1 ? 'y' : 'ies'}?</h3>
    <p class="small">Each one was read in full and is byte-for-byte the same as its original (SHA-256). The originals stay, with all your work.</p>
    <ul class="small">${sure.slice(0, 30).map(v => `<li>${esc(v.name)} = ${esc((S.videos[v.dupOf] || {}).name || '')}</li>`).join('')}${sure.length > 30 ? `<li>…and ${sure.length - 30} more</li>` : ''}</ul>${why}
    <div class="bar"><span class="grow"></span><button data-x>Cancel</button><button class="danger" data-go>Delete ${sure.length} files</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    closeModal(); if ('go' in b.dataset) deleteFiles(sure);
  });
}
async function deleteFiles(vs) {
  let ok = 0, bad = 0;
  try { await N.delProxies(vs.map(v => v.id)); } catch (e) {}
  if (nativeHas('deleteDocs')) {
    // one call: files from the whole-card source get one Android "delete these videos?" question for all of them
    try {
      const r = await N.deleteDocs(vs.map(v => v.uri)), gone = new Set(r.done || []), why = new Map((r.failed || []).map(f => [f.uri, f.err]));
      vs.forEach(v => { if (gone.has(v.uri)) { ok++; delete S.videos[v.id]; } else { bad++; v.delErr = why.get(v.uri) || 'not deleted'; } });
    } catch (e) { bad = vs.length; ui.toast('Could not delete: ' + e.message); }
  } else for (const v of vs) {
    try { await N.deleteDoc(v.uri); ok++; delete S.videos[v.id]; } catch (e) { bad++; v.delErr = e.message; }
  }
  save(); renderVideos(); stats();
  ui.toast(`${ok} file${ok === 1 ? '' : 's'} deleted${bad ? `, ${bad} couldn't be (the folder may be read-only: re-add it with Add folder)` : ''}`);
}
$('vid-list').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b && b.dataset.more) { e.stopPropagation(); const v = S.videos[b.dataset.more]; if (v) videoSheet(v); return; }
  if (b && 'exact' in b.dataset) { deleteExactCopies(b); return; }
  if (b && b.dataset.cmp) { const v = S.videos[b.dataset.cmp]; if (v) compareSheet(v); return; }
  if (b && (b.dataset.totrash || b.dataset.notdup || b.dataset.restore || b.dataset.delfile || 'alldups' in b.dataset || 'empty' in b.dataset)) {
    if (b.dataset.totrash) { const v = S.videos[b.dataset.totrash]; v.trashed = Date.now(); }
    if (b.dataset.notdup) { const v = S.videos[b.dataset.notdup]; delete v.dupOf; v.notDup = true; }
    if (b.dataset.restore) { const v = S.videos[b.dataset.restore]; delete v.trashed; findDuplicates(); }
    if ('alldups' in b.dataset) Object.values(S.videos).forEach(v => { if (v.dupOf && !v.trashed) v.trashed = Date.now(); });
    if (b.dataset.delfile) { const v = S.videos[b.dataset.delfile]; confirmBox('Delete ' + v.name + '?', 'The video file is removed from the tablet or SD card for good. Photos and clips made from it stay.', 'Delete file', () => deleteFiles([v])); return; }
    if ('empty' in b.dataset) { const vs = Object.values(S.videos).filter(v => v.trashed); confirmBox(`Delete ${vs.length} video files?`, 'They are removed from the tablet or SD card for good. Photos and clips made from them stay.', 'Delete all', () => deleteFiles(vs)); return; }
    regroup(); save(); renderVideos(); stats(); if (building) building.refresh();
    return;
  }

  const c = e.target.closest('[data-unit]');
  if (c) { const v = S.videos[c.dataset.unit]; pickUnit(v.unit, u => { v.unit = u; v.tagSrc = u ? 'you' : ''; regroup(); save(); ui.changed(); }); return; }
  const r = e.target.closest('[data-v]');
  if (r) editor.openVideo(S.videos[r.dataset.v]);
});

// ---------- settings ----------
const openSecs = new Set(['fill']);
function fillList() {
  const st = S.settings, guess = st.balconyTypes.some(t => t.guess);
  const balDrops = Object.keys(S.stackMap).filter(d => planMod.DROPS[d]);
  return [
    { ok: !guess, t: 'Balcony type sizes: width, depth, slab, rail and side walls', sec: 'balcony' },
    { ok: Object.keys(st.dropBalcony).length >= Math.min(3, balDrops.length), t: 'Which drops have each balcony type', sec: 'balcony' },
    { ok: !!st.filled.wind, t: 'Wind limit for the swing stages', sec: 'model' },
    { ok: codesReady(), t: "Repair types and codes (sync the field app's bid items, or add your own)", sec: 'repairs' },
    { ok: !!st.inspector, t: 'Your name for the reports', sec: 'job' },
    { ok: !!st.drive.root, t: 'Google Drive folder', sec: 'drive' },
    { ok: !on('sync') || !!st.sync.lastAt, t: 'Field app sync, run once', sec: 'drive' },
  ];
}
const codesReady = () => !!((S.field && S.field.items && S.field.items.length) || (S.settings.codes && S.settings.codes.length));
// ----- prepare all videos: playback copies made in the background (a service keeps going with the screen off) -----
let prep = null, delArmed = false, prepStopping = false;
const copyMode = () => ({ quick: '720', sharp: 's1080', full: '1080' }[S.settings.copyQuality] || 's1080');
const gb = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round((b || 0) / 1e6) + ' MB';
// smallest first, so the most videos are ready soonest (the 4K ones take the longest)
const doneCopies = () => Object.values(S.videos).filter(v => v.unit && !v.trashed && v.proxies && Object.keys(v.proxies).length && unitStatus(v.unit) === 'done');
const prepTodo = () => { const m = copyMode(); return Object.values(S.videos).filter(v => !v.trashed && !v.dupOf && !v.noCopy && !(v.proxies || {})[m] && cloudState(v) !== 'coming').sort((a, b) => (a.size || 0) - (b.size || 0)); };
function prepHtml() {
  const st = prep || {}, todo = prepTodo(), m = copyMode();
  if (st.running) {
    const at = (st.total || 0) - (st.left || 0);
    return `<p><b>Working: ${at} of ${st.total}</b>${st.name ? ' · ' + esc(st.name) : ''}${st.pct ? ' · ' + st.pct + '%' : ''}</p>
      <div class="meter"><i style="width:${st.total ? Math.round(100 * (at - 1 + (st.pct || 0) / 100) / st.total) : 0}%"></i></div>
      <p class="muted small">${st.made || 0} copied · ${st.skipped || 0} didn't need one${st.failed ? ' · ' + st.failed + ' failed' : ''}. It keeps going with the screen off or while you use other apps. Leave the tablet on the charger. Opening a video moves it to the front of the line.</p>
      ${st.notif === false ? '<p class="small"><b>Notifications are off for this app</b>, so the progress can\'t show in the notification bar. It still runs. <button id="s-notif" class="chip">Allow notifications</button></p>' : '<p class="muted small">To check on it later: swipe down from the top for the Frame Grabber notification, or look for the chip at the top of this app.</p>'}
      <div class="row wrap"><button id="s-prepstop"${prepStopping ? ' disabled' : ''}>${prepStopping ? 'Stopping… a few seconds' : 'Stop'}</button></div>`;
  }
  const mins = todo.reduce((a, v) => a + (v.duration || 0), 0) / 60000, mbps = { '720': 5, s1080: 8, '1080': 16 }[m];
  return `<p class="muted small">iPhone HDR videos need a playback copy, and making one takes a few minutes per video. This makes them all in one go, in the background: you can turn the screen off or use other apps. Videos that already play are skipped. Best left overnight on the charger.</p>
    <p class="small">${todo.length ? `<b>${todo.length} video${todo.length > 1 ? 's' : ''}</b> to check${mins ? ` (${Math.round(mins)} min of video)` : ''}. Room needed: up to about ${gb(mins * mbps * 7.5e6)}` : 'Every video is ready.'}${st.free != null ? ` · ${gb(st.free)} free on the tablet` : ''}${st.used ? ` · copies use ${gb(st.used)}` : ''}</p>
    ${st.note ? `<p class="small"><b>Last run:</b> ${esc(st.note)}</p>` : ''}
    <div class="row wrap">${todo.length ? `<button class="go" id="s-prep">Prepare ${todo.length} video${todo.length > 1 ? 's' : ''}</button>` : ''}
    ${doneCopies().length ? `<button id="s-prepdone">Delete copies of finished units (${doneCopies().length} video${doneCopies().length > 1 ? 's' : ''})</button>` : ''}
    ${st.used ? `<button id="s-prepdel" class="${delArmed ? 'danger' : ''}">${delArmed ? 'Tap again to delete the copies' : 'Delete all copies (frees ' + gb(st.used) + ')'}</button>` : ''}</div>`;
}
// ---------- cloud copies (cloud.js): setup and status ----------
let cloudStep = '';
function cloudHtml() {
  const c = S.settings.cloud || {};
  if (c.on && cloudStep !== 'paste') return `<p class="small">GitHub makes copies of the videos that are in your Google Drive and the tablet downloads them, instead of converting here.</p>
    <p class="small"><b>${esc(cloudSummary())}</b></p>
    <div class="row wrap"><button id="s-cnow"${cloud.checking ? ' disabled' : ''}>${cloud.checking ? 'Checking…' : 'Check now'}</button><button id="s-cpaste">Set up the key again</button><button id="s-coff">Turn off</button></div>`;
  if (cloudStep === 'paste') return `<p class="small"><b>Signed in. The key is copied.</b> Last step: open GitHub, name the secret <b>FG_DRIVE</b>, paste the key into Secret and tap Add secret. Nobody can read it there afterwards, not even you.</p>
    <div class="row wrap"><button class="go" data-url="${GITHUB_SECRET}">Open GitHub</button><button id="s-ccopy">Copy the key again</button><button id="s-cdone">Done</button></div>`;
  return `<p class="small">Much faster than copying on the tablet: GitHub makes the copies of the videos that are in your Google Drive, and the tablet downloads them. One-time setup:</p>
    <ol class="small"><li>In Google Cloud, make a key: Create credentials > OAuth client ID > Desktop app. <button class="chip" data-url="${GOOGLE_KEYS}">Open</button></li>
    <li>Set the app's audience to <b>In production</b> (Publish app), or the key stops after 7 days. <button class="chip" data-url="${GOOGLE_AUDIENCE}">Open</button></li>
    <li>Paste the two parts here, tap Connect and sign in to Google. Google may say the app isn't verified: it's yours, tap Advanced, then Go to it.</li></ol>
    <label class="small">Client ID <input id="s-cid" autocomplete="off" placeholder="….apps.googleusercontent.com"></label>
    <label class="small">Client secret <input id="s-csec" autocomplete="off" type="password"></label>
    <div class="row wrap"><button class="go" id="s-cconn">Connect cloud copies</button></div>`;
}
const openUrl = u => { if (nativeHas('openUrl') && isTablet) N.openUrl(u); else window.open(u, '_blank'); };
document.addEventListener('click', async e => {
  const b = e.target.closest('#cloud-card button'); if (!b) return;
  const card = $('cloud-card');
  if (b.dataset.url) { openUrl(b.dataset.url); return; }
  if (b.id === 's-cconn') {
    const id = $('s-cid').value.trim(), sec = $('s-csec').value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(id) || !sec) { ui.toast('Paste the Client ID (ends in .apps.googleusercontent.com) and the Client secret first'); return; }
    b.disabled = true; b.textContent = 'Waiting for Google sign-in in the browser…';
    try { await N.cloudConnect(id, sec); S.settings.cloud = Object.assign(S.settings.cloud || {}, { on: true, at: Date.now(), sent: '' }); save(); cloudStep = 'paste'; logEvent('cloud', 'connected'); cloudJobsSoon(); }
    catch (x) { ui.toast('Not connected: ' + x.message); }
    card.innerHTML = cloudHtml(); return;
  }
  if (b.id === 's-ccopy') { ui.toast(N.cloudCopyAgain() ? 'Key copied again' : 'The key is only kept until the app closes: tap Set up the key again'); return; }
  if (b.id === 's-cdone') { cloudStep = ''; card.innerHTML = cloudHtml(); cloudCheck(cloudChanged); return; }
  if (b.id === 's-cpaste') { S.settings.cloud.on = false; save(); cloudStep = ''; card.innerHTML = cloudHtml(); return; }
  if (b.id === 's-coff') { S.settings.cloud.on = false; save(); card.innerHTML = cloudHtml(); ui.toast('Cloud copies off on this tablet. GitHub keeps the key until you delete the FG_DRIVE secret.'); return; }
  if (b.id === 's-cnow') { b.disabled = true; b.textContent = 'Checking…'; cloudJobsSoon(); const n = await cloudCheck(cloudChanged); ui.toast(n ? n + ' cloud cop' + (n === 1 ? 'y' : 'ies') + ' downloaded' : 'Nothing new from the cloud yet'); card.innerHTML = cloudHtml(); }
});

// ---------- updates: the newest build on GitHub, checked at start (at most every 6 hours) and from About ----------
let upd = null, updPct = -1, updBusy = false;
const updNew = () => upd && upd.latest > upd.have && upd.url;
function updHtml() {
  if (updBusy) return `<p class="small">◐ Downloading the update${updPct >= 0 ? ' ' + updPct + '%' : ''}…</p>`;
  if (updNew()) return `<p class="small"><b>A newer build is ready: ${esc(upd.tag)}</b>${upd.size ? ' · ' + gb(upd.size) : ''}</p><div class="row wrap"><button id="s-upd-get" class="p">Update now</button></div><p class="muted small">Android asks you to confirm. Your units, photos and settings stay.</p>`;
  return `<div class="row wrap"><button id="s-upd-check" class="chip">Check for an update</button></div>${upd ? `<p class="muted small">This is the newest build (${esc(upd.tag)}).</p>` : ''}`;
}
const paintUpd = () => { const el = $('upd-card'); if (el) el.innerHTML = updHtml(); topPills(); };
async function checkUpd(loud) {
  try { upd = await N.checkUpdate(); S.settings.updAt = Date.now(); save(); }
  catch (x) { if (loud) ui.toast('Could not check: ' + x.message); }
  paintUpd();
}
onNative('update', p => { if (p.err) { updBusy = false; ui.toast('Could not open the installer: ' + p.err); } else updPct = p.pct; paintUpd(); });

// the full tablet test: a Run button, the step it is on, and the last result in plain lines
function ttestHtml() {
  if (testRunning()) return `<p class="small"><b>◐ Testing:</b> ${esc(testLine() || 'starting')}</p><p class="muted small">Leave this screen open until it finishes.</p>`;
  const R = S.tabletTest;
  return `<div class="row wrap"><button id="s-ttest">${R ? 'Run the test again' : 'Run the full test'}</button></div>`
    + (R ? `<p class="small"><b>Last run ${esc(fmtDate(Date.parse(R.at)))}</b> · took ${esc(R.tookMin)} min · ${R.sent === false ? 'kept on the tablet (Drive is not connected)' : 'sent to Drive'}</p><ul class="small">${testSummary(R).map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : '');
}
const paintTtest = () => { const el = $('ttest-card'); if (el) el.innerHTML = ttestHtml(); };
// what the tablet's own speed tests found, per kind of video
function learnedHtml() {
  const L = Object.entries((prep || {}).learned || {});
  if (!L.length) return '<p class="muted small">Speed test: the first long video of each kind (1080p, 4K) is tried a few ways for a few seconds, and the fastest way is kept. Nothing tested yet.</p>';
  return `<p class="small"><b>What the speed tests found</b></p><ul class="small">${L.map(([k, v]) => `<li><b>${esc(k.replace(/^ff[\d.]+ /, ''))}:</b> ${esc(v.way)}${v.speed ? ` · whole copies take ${esc(v.speed)}× the video's length` : ''}<br><span class="muted">${esc(v.test)}</span></li>`).join('')}</ul>
    <div class="row wrap"><button id="s-tune" class="chip">Test speeds again</button></div>`;
}
function paintPrep() {
  const el = $('prep-card'); if (el) el.innerHTML = prepHtml() + learnedHtml();
  // a chip in the top bar, on every tab, while the run is going
  const st = prep || {}, pill = $('top-prep');
  if (pill) { pill.hidden = !st.running; if (st.running) pill.textContent = `Preparing videos ${(st.total || 0) - (st.left || 0)}/${st.total}${st.pct ? ' · ' + st.pct + '%' : ''}`; }
}
let prepWas = false;
const seenTests = new Set(), seenHow = new Set();
function applyPrep(st) {
  if (!st) return;
  const was = prepNow && (prepNow.name + '|' + prepNow.running + '|' + (prepNow.made || 0) + (prepNow.failed || 0) + (prepNow.skipped || 0));
  prep = prepNow = st; let ch = false;
  if (st.running && !prepWas) logEvent('prep', `run started: ${st.total} videos, ${copyMode()} copies`);
  if (!st.running && prepWas && st.note) { logEvent('prep', 'run ended: ' + st.note); save(true); }
  // the speed test results go in the log once each, so they can be read from the Drive backup
  Object.entries(st.learned || {}).forEach(([k, v]) => { const sig = k + v.test; if (v.test && !seenTests.has(sig) && !(S.log || []).some(e => e.kind === 'speed' && e.text.indexOf(v.test) >= 0)) { seenTests.add(sig); logEvent('speed', k + ' → ' + v.test); } });
  prepWas = !!st.running;
  if (!st.running) prepStopping = false;
  // copies on the tablet, by file name: finds them again even if the app was closed while they were made
  const have = new Set(st.files || []);
  if (st.files) Object.values(S.videos).forEach(v => ['720', 's1080', '1080'].forEach(m => {
    const rel = 'proxy/' + v.id + '_' + m + '.mp4';
    if (have.has(v.id + '_' + m + '.mp4') && (v.proxies || {})[m] !== rel) { v.proxies = v.proxies || {}; v.proxies[m] = rel; if (!v.proxy) v.proxy = rel; ch = true; }
  }));
  Object.entries(st.results || {}).forEach(([id, r]) => {
    const v = S.videos[id]; if (!v) return;
    if (r.probe) ['vcodec', 'hdr', 'needsCopy', 'fps', 'hwPlays'].forEach(k => { if (r.probe[k] != null && v[k] == null) { v[k] = r.probe[k]; ch = true; } });
    if (r.rel && r.how && !seenHow.has(id + r.how)) { seenHow.add(id + r.how); logEvent('prep', v.name + ': ' + r.how); if (v.copyErr) { delete v.copyErr; ch = true; } }
    if (r.rel && (v.proxies || {})[r.mode] !== r.rel) { v.proxies = v.proxies || {}; v.proxies[r.mode] = r.rel; v.proxy = r.rel; delete v.copyErr; ch = true; }
    if (r.skip === 'plays as it is' && !v.noCopy) { v.noCopy = true; ch = true; }
    if (r.err && v.copyErr !== r.err) { v.copyErr = r.err; ch = true; logEvent('prep', v.name + ' failed: ' + r.err); }
  });
  if (ch) save();
  paintPrep();
  // the markers on the Videos tab follow along: a full redraw only when a video starts or finishes
  if (was !== st.name + '|' + st.running + '|' + (st.made || 0) + (st.failed || 0) + (st.skipped || 0) && !$('v-videos').hidden) renderVideos();
}
const prepPoll = () => N.prepStatus().then(applyPrep).catch(() => {});
onNative('prep', applyPrep);
onNative('proxy', p => {
  if (!(prep && prep.running)) return;
  prep.pct = p.pct; paintPrep();
  const v = Object.values(S.videos).find(x => x.name === prep.name && !x.dupOf && !x.trashed), el = v && document.querySelector('[data-mk="' + v.id + '"]');
  if (el) { el.className = 'mk run'; el.textContent = '◐ Copying ' + p.pct + '%'; }
});
$('top-prep').addEventListener('click', () => { openSecs.add('videos'); ui.showView('settings'); });
setTimeout(() => { try { if (findDuplicates()) save(); } catch (e) {} prepPoll(); }, 1200);

function sec(id, title, sub, body) {
  return `<details class="sec" data-sec="${id}"${openSecs.has(id) ? ' open' : ''}><summary>${title}${sub ? `<small>${sub}</small>` : ''}</summary><div class="sec-body">${body}</div></details>`;
}
let prepAt = 0;
function renderSettings() {
  if (Date.now() - prepAt > 3000) { prepAt = Date.now(); prepPoll(); }
  setTimeout(uploadPill, 0);
  const st = S.settings, tog = (k, on2, attr = 'data-stamp') => `<button class="tog${on2 ? ' on' : ''}" ${attr}="${k}" aria-label="${k}"></button>`;
  const corners = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' };
  const fl = fillList(), left = fl.filter(f => !f.ok).length;
  const sy = st.sync, m = st.model;
  const balDrops = Object.keys(S.stackMap).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const field = S.field;
  const html = [];
  html.push(`<div class="set-search"><input id="s-find" type="search" placeholder="Search settings: wind, balcony, Drive, stamp"></div>`);
  if (left) html.push(sec('fill', 'Info to fill in', left + ' of ' + fl.length + ' left', `<div class="card fill-card"><ul>${fl.map(f => `<li class="${f.ok ? 'ok' : ''}">${esc(f.t)} ${f.ok ? '' : `<button class="chip" data-goto="${f.sec}">Fill in</button>`}</li>`).join('')}</ul></div>`));
  html.push(sec('job', 'Job and report', '', `<div class="card">
    <div class="field"><label for="s-insp">Inspector name</label><input id="s-insp" placeholder="Your name, printed on each PDF" value="${esc(st.inspector)}"></div>
    <div class="field"><label for="s-co">Company</label><input id="s-co" value="${esc(st.company)}"></div>
    <div class="field"><label for="s-addr">Address line</label><input id="s-addr" value="${esc(st.address)}"></div></div>`));
  html.push(sec('model', 'Building model', 'style, quality, sun, wind', `<div class="card"><h3>Look</h3>
    <div class="row wrap">${[['realistic', 'Realistic'], ['clean', 'Clean model'], ['night', 'Night'], ['showcase', 'Showcase']].map(([k, l]) => `<button data-mstyle="${k}" class="${m.style === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="field"><label for="s-q">Quality</label><select id="s-q">${[['auto', 'Auto: as high as stays smooth'], ['low', 'Low: saves battery'], ['med', 'Medium'], ['high', 'High: shadows, moving water'], ['ultra', 'Ultra: sharpest shadows']].map(([k, l]) => `<option value="${k}"${m.quality === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div></div>
    <div class="card"><h3>Sun</h3>
    <div class="row wrap">${[['real', 'Real time of day'], ['gold', 'Golden hour']].map(([k, l]) => `<button data-msun="${k}" class="${(m.sunMode || 'real') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${m.sunMode === 'gold' ? '<p class="muted small">A warm, low sun all day. The close-up and the building keep this light whatever the hour.</p>' : `<div class="sw"><span>Shadows follow the real time of day</span>${tog('sunLive', m.sunLive, 'data-m')}</div>
    ${m.sunLive ? '<p class="muted small">The light is worked out again in the background as the sun moves.</p>' : `<div class="field"><label for="s-hour">Sun at ${esc(m.sunHour)}:00</label><input id="s-hour" type="range" min="6" max="19" step="1" value="${esc(m.sunHour)}"></div>`}`}</div>
    <div class="card"><h3>Photo mode</h3><p class="muted small">When the view rests for a second, the picture is refined with traced light and reflections. It stops the moment you move.</p>
    <div class="sw"><span>In the unit close-up</span>${tog('photoClose', m.photoClose !== false, 'data-m')}</div>
    <div class="sw"><span>On the whole building <small class="muted">(Showcase look; slow on this tablet)</small></span>${tog('photoBld', !!m.photoBld, 'data-m')}</div></div>
    <div class="card"><h3>Wind limit for the stages</h3><p class="muted small">The wind card and arrow turn orange near this and red over it. Gusts count.</p>
    <div class="field"><label for="s-wind">Limit in mph</label><input id="s-wind" type="number" min="5" max="60" step="1" value="${esc(st.windLimit)}"></div></div>`));
  html.push(sec('balcony', 'Balcony types', st.balconyTypes.length + ' types', `<div class="card"><p class="muted small">Front railing, a knee wall on each side, the wall with sliders at the back. Grey numbers are guesses from the floor plan until you type over them. A single unit can get its own sizes from its card (Balcony type, Custom).</p>
    ${st.balconyTypes.map(t => `<div class="bcard" data-btid="${esc(t.id)}"><div class="row"><input class="grow" id="bn-${esc(t.id)}" value="${esc(t.name)}" aria-label="Name"><button class="danger" data-btdel="${esc(t.id)}">Delete</button></div>${balconyFields(t, 'bt-' + t.id)}<div class="bar tight"><span class="grow small muted">${Object.values(st.dropBalcony).filter(v => v === t.id).length} drops · ${Object.values(S.units).filter(u => u.balcony === t.id).length} single units</span><button class="go" data-btsave="${esc(t.id)}">Save ${esc(t.name)}</button></div></div>`).join('')}
    <div class="bar"><button data-btadd>Add a balcony type</button></div></div>
    <div class="card"><h3>Drops and their balconies</h3><div class="btype">${balDrops.map(d => `<div class="field"><label for="db-${esc(d)}">Drop ${esc(d)}</label><select id="db-${esc(d)}" data-dropbal="${esc(d)}"><option value="">${planMod.DROPS[d] && BALC_DROPS.has(d) ? 'Balconies (default)' : 'Windows (default)'}</option>${st.balconyTypes.map(t => `<option value="${esc(t.id)}"${st.dropBalcony[d] === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}<option value="window"${st.dropBalcony[d] === 'window' ? ' selected' : ''}>Windows</option></select></div>`).join('')}</div></div>`));
  html.push(sec('repairs', 'Repairs and as-builts', 'codes, stages, outputs', `<div class="card"><h3>Repair types</h3>
    ${field && field.items && field.items.length ? `<p class="muted small">${field.items.length} bid items from the field app.</p><ul class="small">${field.items.map(i => `<li>${esc(i.name)}${i.unit ? ' (' + esc(i.unit) + ')' : ''}</li>`).join('')}</ul>` : '<p class="muted small">No bid items from the field app yet. Sync it below, or add your own types here.</p>'}
    ${(st.codes || []).map((c, i) => `<div class="row"><span class="grow">${esc(c.code ? c.code + ' · ' : '')}${esc(c.name)} (${esc(c.unit)})</span><button class="danger" data-codedel="${i}">Remove</button></div>`).join('')}
    <div class="btype"><div class="field"><label for="cd-code">Code</label><input id="cd-code" placeholder="C-2"></div><div class="field"><label for="cd-name">Name</label><input id="cd-name" placeholder="Concrete spall repair"></div>
    <div class="field"><label for="cd-unit">Measured in</label><select id="cd-unit"><option>SF</option><option>LF</option><option>CF</option><option>EA</option></select></div></div>
    <div class="bar tight"><button data-codeadd>Add type</button></div></div>
    <div class="card"><h3>Smart scale cards</h3><p class="muted small">Business-card size, a QR code at each end 2.5 in apart. Lay one flat next to a repair in the photo and Measure on photo sets the scale and corrects the angle by itself. Print at 100% (actual size), check the 2 in bar with a tape, then laminate.</p>
    <div class="row wrap"><button id="s-scale">Print scale cards</button><button id="s-scale-pdf">Open the PDF</button></div></div>
    <div class="card"><h3>Stages</h3><p class="small">${stagesList().map(([, n], i) => `<span class="st" style="background:${stageColor(i, stagesList().length)};color:#fff">${esc(n)}</span>`).join(' ')}</p><p class="muted small">From the field app when synced, so both apps match.</p></div>
    <div class="card"><h3>Make documents</h3>
    <div class="field"><label for="s-adrop">Drop</label><select id="s-adrop"><option value="">All drops</option>${balDrops.map(d => `<option value="${esc(d)}">Drop ${esc(d)}</option>`).join('')}</select></div>
    <div class="row wrap">${on('asbuilt') ? '<button data-out="asbuilt">As-built PDF</button>' : ''}${on('quantities') ? '<button data-out="qty">Quantities sheet</button>' : ''}${on('elevations') ? '<button data-out="elev">Elevation drawings</button>' : ''}</div>
    <p class="muted small">Saved to the As-builts folder on the tablet and in Drive.</p>
    <div class="field"><label>Elevation format</label><div class="row wrap">${[['scale', '11x17 to scale'], ['fit', 'Letter, fit'], ['both', 'Ask each time']].map(([k, l]) => `<button data-elev="${k}" class="${st.elevMode === k ? 'on' : ''}">${l}</button>`).join('')}</div></div></div>`));
  html.push(sec('videos', 'Videos and markup', 'speech, stamp, grouping, QR', `<div class="card"><h3>Speech from the videos</h3>
    <p class="muted small">Turns what you say in a video into the photo's note, and picks up "unit four oh six" at the start of a clip. Runs on the tablet, offline, after a one-time 40 MB download.</p>
    ${N.speechReady() ? '<p><b>Ready</b></p>' : '<button id="s-speech">Download speech model</button> <span class="muted small" id="s-speech-pct"></span>'}</div>
    <div class="card"><h3>Stamp on photos and clips</h3>
    <div class="sw"><span>Date and time</span>${tog('date', st.stamp.date)}</div>
    <div class="sw"><span>Unit number</span>${tog('unit', st.stamp.unit)}</div>
    <div class="sw"><span>Stack</span>${tog('stack', st.stamp.stack)}</div>
    <div class="sw"><span>GPS (when the video has it)</span>${tog('gps', st.stamp.gps)}</div>
    <div class="sw"><span>DR watermark</span>${tog('logo', st.stamp.logo)}</div>
    <div class="sw"><span>Keep sound in clips <small class="muted">(off: residents' voices stay out of anything shared)</small></span>${tog('clipSound', st.clipSound, 'data-set')}</div>
    <p class="muted small">Watermark corner</p>
    <div class="corners">${Object.entries(corners).map(([k, l]) => `<button data-corner="${k}" class="${st.wmCorner === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="card"><h3>Playback copy quality</h3><p class="muted small">iPhone HDR videos can't be decoded by this tablet's chip, so the app makes a copy to play. Sharper copies take longer to make; each video is only copied once. Grab photo always uses the original at full size, whatever you pick here.</p>
    <div class="row wrap">${[['quick', 'Quick · 720p'], ['sharp', 'Sharp · 1080p'], ['full', 'Full · 1080p, every frame (slowest)']].map(([k, l]) => `<button data-copyq="${k}" class="${(st.copyQuality || 'sharp') === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="card"><h3>Prepare all videos</h3><div id="prep-card">${prepHtml() + learnedHtml()}</div></div>
    ${nativeHas('cloudList') ? `<div class="card"><h3>Cloud copies</h3><div id="cloud-card">${cloudHtml()}</div></div>` : ''}
    <div class="card"><h3>Full tablet test</h3><p class="muted small">Run it once, plugged in, with the screen on: about 15 to 20 minutes. It times the 3D model, the video decoders and every way of making copies, storage and Drive, and saves the numbers to Drive so the app can be set up for this tablet. It changes no setting by itself.</p>
    <div id="ttest-card">${ttestHtml()}</div></div>
    <div class="card"><h3>Video players</h3><p class="muted small">Each video tries several ways to play: the web player, the phone's own player (hardware, then software decoder), and playback copies. The way that works is remembered for that kind of file.</p>
    ${Object.keys(st.playback || {}).length ? `<ul class="small">${Object.entries(st.playback).map(([k, w]) => `<li>${esc(k.replace('video/', '').toUpperCase())}: ${esc({ web: 'web player', phone: "phone's player", phoneSw: "phone's player, software", copy: 'full 1080p copy', copySharp: 'sharp 1080p copy', copy720: 'quick 720p copy', copyM3: 'copy, second way', phoneCopy: "copy in the phone's player" }[w] || w)}</li>`).join('')}</ul>` : '<p class="muted small">Nothing learned yet.</p>'}
    <button id="s-players">Forget and try them all again</button></div>
    <div class="card"><h3>Grouping</h3><div class="field"><label for="s-gap">Clips shot within this many minutes count as the same unit</label><input id="s-gap" type="number" min="1" max="120" value="${esc(st.groupGapMin)}"></div></div>
    <div class="card"><h3>QR unit cards</h3><p class="muted small">Hold one up to the camera for a second at the start of each video.</p><button id="s-qr">Print QR cards for every known unit</button></div>
    <div class="card"><h3>Original videos zip</h3><p class="muted small">Where "Zip original videos" on a unit puts the zip. A copy also stays in the tablet folder when one is set.</p>
    <div class="row wrap">${Object.entries(ZIP_MODES).map(([k, l]) => `<button data-zip="${k}" class="${(st.zipMode || 'drive-unit') === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>`));
  html.push(sec('reports', 'Reports and PDFs', 'tablet folder', `<div class="card"><h3>Where photos and PDFs go on the tablet</h3>
    <p class="muted small">Saved as Stack N › Unit NNN inside this folder; as-builts in As-builts.</p>
    <div class="bar"><span class="grow">${st.output ? esc(st.output.name) : '<span class="muted">Not set. Photos stay inside the app until you pick one.</span>'}</span><button id="s-out">${st.output ? 'Change' : 'Pick folder'}</button></div></div>`));
  html.push(sec('drive', 'Drive and field app sync', '', `<div class="card"><h3>Google Drive</h3>
    <p class="muted small">Saved photos, PDFs and zips go to Stack N › Unit NNN inside this Drive folder. Uploads wait for a connection and pick back up on their own.</p>
    <div class="row wrap">${(st.drive.accounts || []).map(a => `<button class="chip${a === st.drive.active ? ' on' : ''}" data-acct="${esc(a)}">${esc(a)}</button>`).join('')}<button id="s-addacct">${st.drive.accounts.length ? 'Add account' : 'Sign in to Google'}</button></div>
    <div class="bar"><span class="grow">${st.drive.root ? 'Folder: <b>' + esc(st.drive.root.name) + '</b> <span class="muted small">(' + esc(st.drive.root.account || '') + ')</span>' : '<span class="muted">No Drive folder picked yet</span>'}</span>${st.drive.active ? '<button id="s-droot">' + (st.drive.root ? 'Change folder' : 'Pick folder') + '</button>' : ''}</div>
    <div class="sw"><span>Big files (zips) only on Wi-Fi</span><button class="tog${st.wifiOnly ? ' on' : ''}" id="s-wifi" aria-label="Wi-Fi only"></button></div>
    <div class="bar"><span class="grow muted small" id="s-queue"></span><button id="s-retry">Retry uploads</button></div></div>
    ${on('sync') ? `<div class="card"><h3>La Palma field app</h3>
    <p class="muted small">The field app saves its repairs, drops and bid items to "App sync" in the Drive folder above; this app reads the newest. Its backup file in a tablet folder works too, offline.</p>
    <div class="sw"><span>Read repairs, drops and bid items from the field app</span>${tog('read', sy.read, 'data-sync')}</div>
    <div class="sw"><span>Send repairs made here back to the field app</span>${tog('write', sy.write, 'data-sync')}</div>
    <div class="bar"><span class="grow">${sy.backupTree ? 'Backup folder: <b>' + esc(sy.backupName || 'picked') + '</b>' : '<span class="muted">No tablet backup folder (Downloads usually)</span>'}</span><button id="s-bfold">${sy.backupTree ? 'Change' : 'Pick folder'}</button></div>
    ${on('claude') ? `<div class="bar"><span class="grow small muted">✦ Claude helper: ${aiPending().length ? aiPending().length + ' waiting for the field app' : 'nothing waiting'}. Answers come when the field app is open somewhere with Tablet app sync on.</span><button id="s-aipoll">Check for answers</button></div>
    <div class="bar"><span class="grow small muted">✦ First pass: Claude looks through each unit's videos and suggests the photos and notes. ${Object.keys(S.passes || {}).length} unit${Object.keys(S.passes || {}).length === 1 ? '' : 's'} done.</span><button id="s-passall">${passAll ? 'Stop' : 'First pass on every unit'}</button></div>` : ''}
    <div class="bar"><span class="grow small muted">${sy.lastAt ? 'Last read ' + esc(fmtDate(sy.lastAt)) + ' · ' + esc(sy.lastFrom || '') : 'Not read yet'}</span><button class="go" id="s-syncnow">Sync now</button></div></div>` : ''}`));
  const groups = {};
  FEATURES.forEach(([k, l, g]) => (groups[g] = groups[g] || []).push([k, l]));
  html.push(sec('features', 'Feature switches', 'turn off what you don’t use', `<div class="card"><p class="muted small">Switching a feature off hides it; its data stays, ready if you switch it back on.</p>
    ${Object.entries(groups).map(([g, list]) => `<h3>${esc(g)}</h3>${list.map(([k, l]) => `<div class="sw"><span>${esc(l)}</span>${tog(k, on(k), 'data-feat')}</div>`).join('')}`).join('')}</div>`));
  html.push(sec('backup', 'Backup and about', '', `<div class="card"><h3>Backup</h3>
    <p class="muted small">Your tags, markups, repairs and notes are copied to “Frame Grabber backup” in the tablet folder every couple of minutes.</p>
    ${st.output ? '<button id="s-restore">Restore from that backup</button>' : '<p class="muted small">Pick a tablet folder under Reports and PDFs to turn this on.</p>'}</div>
    <div class="card"><h3>About</h3><p class="muted small">Frame Grabber ${esc(nativeInfo().version || '')}${isTablet ? '' : ' (browser preview)'}</p><div id="upd-card">${updHtml()}</div></div>`));
  const hl = st.helpLang === 'es' ? 'es' : 'en';
  html.push(sec('help', hl === 'es' ? 'Ayuda' : 'Help', hl === 'es' ? 'cómo funciona cada cosa nueva' : 'how each new thing works', `<div class="card"><div class="row wrap"><button data-helplang="en" class="${hl === 'en' ? 'on' : ''}">English</button><button data-helplang="es" class="${hl === 'es' ? 'on' : ''}">Español</button></div>
    ${HELP[hl].map(([t, x]) => `<h3>${esc(t)}</h3><p class="small">${esc(x)}</p>`).join('')}</div>`));
  $('settings').innerHTML = html.join('');
  const q = $('s-find'); if (q && lastFind) { q.value = lastFind; filterSettings(lastFind); }
}
const BALC_DROPS = new Set(['1', '2', '6', '9', '14', '20', '22', '23', '27', '32', '35']);
let lastFind = '';
function filterSettings(t) {
  lastFind = t; const qq = t.trim().toLowerCase();
  document.querySelectorAll('#settings details.sec').forEach(d => {
    if (!qq) { d.hidden = false; d.querySelectorAll('.card').forEach(c => { c.hidden = false; }); return; }
    let any = d.querySelector('summary').textContent.toLowerCase().includes(qq);
    d.querySelectorAll('.sec-body > .card').forEach(c => { const hit = any || c.textContent.toLowerCase().includes(qq); c.hidden = !hit; any = any || hit; });
    d.hidden = !any; if (any) d.open = true;
  });
}
$('settings').addEventListener('input', e => { if (e.target.id === 's-find') filterSettings(e.target.value); });
$('settings').addEventListener('toggle', e => { const d = e.target; if (d.dataset && d.dataset.sec) { if (d.open) openSecs.add(d.dataset.sec); else openSecs.delete(d.dataset.sec); } }, true);
$('settings').addEventListener('change', e => {
  const id = e.target.id, v = e.target.value;
  if (id === 's-insp') S.settings.inspector = v.trim();
  if (id === 's-co') S.settings.company = v.trim();
  if (id === 's-addr') S.settings.address = v.trim();
  if (id === 's-gap') { S.settings.groupGapMin = Math.max(1, +v || 10); regroup(); }
  if (id === 's-q') { S.settings.model.quality = v; if (building) building.setQuality(v); }
  if (id === 's-hour') { S.settings.model.sunHour = +v; if (building) building.sunNow(); if (closeup) closeup.settingsChanged(); renderSettings(); }
  if (id === 's-wind') { S.settings.windLimit = Math.max(5, +v || 25); S.settings.filled.wind = true; renderCards(); if (building && wind) building.setWind(wind); }
  if (e.target.dataset.dropbal) { const d = e.target.dataset.dropbal; if (v) S.settings.dropBalcony[d] = v; else delete S.settings.dropBalcony[d]; if (building) building.refresh(); }
  save();
});
$('settings').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.goto) { openSecs.add(b.dataset.goto); renderSettings(); const d = document.querySelector(`[data-sec="${b.dataset.goto}"]`); if (d) d.scrollIntoView({ block: 'start' }); return; }
  if (b.dataset.set) { S.settings[b.dataset.set] = !S.settings[b.dataset.set]; save(); renderSettings(); return; }
  if (b.dataset.stamp) { S.settings.stamp[b.dataset.stamp] = !S.settings.stamp[b.dataset.stamp]; save(); renderSettings(); }
  if (b.dataset.corner) { S.settings.wmCorner = b.dataset.corner; save(); renderSettings(); }
  if (b.dataset.mstyle) { S.settings.model.style = b.dataset.mstyle; save(); if (building) building.setStyle(b.dataset.mstyle); renderSettings(); }
  if (b.dataset.m === 'sunLive') { S.settings.model.sunLive = !S.settings.model.sunLive; save(); if (building) building.sunNow(); if (closeup) closeup.settingsChanged(); renderSettings(); }
  if (b.dataset.m === 'photoClose' || b.dataset.m === 'photoBld') { const k = b.dataset.m; S.settings.model[k] = k === 'photoClose' ? S.settings.model[k] === false : !S.settings.model[k]; save(); if (building) building.settingsChanged(); if (closeup) closeup.settingsChanged(); renderSettings(); }
  if (b.dataset.msun) { S.settings.model.sunMode = b.dataset.msun; save(); if (building) building.sunNow(); if (closeup) closeup.settingsChanged(); renderSettings(); }
  if (b.dataset.helplang) { S.settings.helpLang = b.dataset.helplang; save(); renderSettings(); }
  if (b.dataset.feat) {
    const k = b.dataset.feat; S.settings.features[k] = !on(k); save(); renderSettings();
    if (building) { if (['styles', 'sun', 'surroundings'].includes(k)) building.setStyle(on('styles') ? S.settings.model.style : 'realistic'); building.refresh(); }
    if (k === 'wind' && on('wind')) fetchWind();
  }
  if (b.dataset.sync) { S.settings.sync[b.dataset.sync] = !S.settings.sync[b.dataset.sync]; save(); renderSettings(); if (b.dataset.sync === 'write') pushSoon(); }
  if (b.id === 's-bfold') {
    try { const tree = await N.pickFolder('backup'); if (!tree) return; let name = tree; try { name = await N.folderName(tree); } catch (x) {} S.settings.sync.backupTree = tree; S.settings.sync.backupName = name; save(); renderSettings(); } catch (x) { ui.toast(x.message); }
  }
  if (b.id === 's-syncnow') syncNow(true);
  if (b.id === 's-aipoll') aiPoll(true);
  if (b.id === 's-passall') { firstPassAll(); setTimeout(renderSettings, 300); return; }
  if (b.id === 's-scale' || b.id === 's-scale-pdf') { try { const rel = await N.scaleCards(b.id === 's-scale'); if (b.id === 's-scale-pdf') N.openFile(rel, 'application/pdf'); } catch (x) { ui.toast('Could not make them: ' + x.message); } }
  if (b.dataset.btsave) {
    const t = S.settings.balconyTypes.find(x => x.id === b.dataset.btsave); if (!t) return;
    Object.assign(t, readBalcony('bt-' + t.id, t)); delete t.guess; delete t.measured; // typed by you: the measurements file leaves it alone
    const nm = $('bn-' + t.id); if (nm && nm.value.trim()) t.name = nm.value.trim();
    save(); renderSettings(); if (building) building.refresh(); ui.toast(t.name + ' saved');
  }
  if ('btadd' in b.dataset) {
    const used = new Set(S.settings.balconyTypes.map(t => t.id)); let id = 'D'; for (const c of 'DEFGHIJKLMNOPQRSTUVWXYZ') { if (!used.has(c)) { id = c; break; } }
    S.settings.balconyTypes.push({ id, name: 'Type ' + id, width: 14, depth: 6, rail: 42, slab: 8, sideThick: 6, sides: 'both', sliders: 2 });
    save(); renderSettings();
  }
  if (b.dataset.btdel) {
    const id = b.dataset.btdel;
    confirmBox('Delete this balcony type?', 'Drops and units using it go back to their default.', 'Delete', () => {
      S.settings.balconyTypes = S.settings.balconyTypes.filter(t => t.id !== id);
      Object.keys(S.settings.dropBalcony).forEach(d => { if (S.settings.dropBalcony[d] === id) delete S.settings.dropBalcony[d]; });
      Object.values(S.units).forEach(u => { if (u.balcony === id) delete u.balcony; });
      save(); renderSettings(); if (building) building.refresh();
    });
  }
  if ('codeadd' in b.dataset) {
    const name = $('cd-name').value.trim(); if (!name) { ui.toast('Give the type a name'); return; }
    const code = $('cd-code').value.trim();
    (S.settings.codes = S.settings.codes || []).push({ id: 'own_' + (code || name).replace(/\W+/g, '_').toLowerCase() + '_' + Date.now().toString(36), code, name, unit: $('cd-unit').value });
    save(); renderSettings();
  }
  if (b.dataset.codedel) { S.settings.codes.splice(+b.dataset.codedel, 1); save(); renderSettings(); }
  if (b.dataset.elev) { S.settings.elevMode = b.dataset.elev; save(); renderSettings(); }
  if (b.dataset.out) {
    const d = $('s-adrop').value;
    try {
      if (b.dataset.out === 'asbuilt') await asBuilt(ui, d ? { drop: d } : {});
      if (b.dataset.out === 'qty') await quantities(ui);
      if (b.dataset.out === 'elev') await elevations(ui, d ? [d] : null);
    } catch (x) { ui.toast('Could not make it: ' + x.message); }
  }
  if (b.dataset.copyq) { S.settings.copyQuality = b.dataset.copyq; save(); renderSettings(); ui.toast('Videos opened from now on get a ' + b.textContent.split(' · ')[0].toLowerCase() + ' copy'); return; }
  if (b.id === 's-prep') {
    findDuplicates(); save();
    const m = copyMode(), jobs = prepTodo().map(v => ({ id: v.id, uri: v.uri, name: v.name, mode: m }));
    try { applyPrep(await N.prepStart(jobs)); ui.toast('Started. You can turn the screen off: it keeps going'); } catch (x) { ui.toast('Could not start: ' + x.message); }
    return;
  }
  if (b.id === 's-notif') { N.notifSettings(); return; }
  if (b.id === 's-upd-check') { checkUpd(true); return; }
  if (b.id === 's-upd-get') {
    if (!updNew() || updBusy) return;
    updBusy = true; updPct = 0; paintUpd();
    try { await N.getUpdate(upd.url); logEvent('update', 'downloaded ' + upd.tag + ', installer opened'); }
    catch (x) { ui.toast(x.message); }
    updBusy = false; paintUpd();
    return;
  }
  if (b.id === 's-ttest') {
    if (testRunning()) return;
    if (prepNow && prepNow.running) { ui.toast('Wait for Prepare all videos to finish (or stop it) first'); return; }
    const p = runTabletTest(paintTtest, window.__bld);
    paintTtest();
    try { const R = await p; ui.toast(`Tablet test done in ${R.tookMin} min` + (R.sent === false ? '' : ': results sent to Drive')); }
    catch (x) { ui.toast('The test stopped: ' + x.message); logEvent('test', 'tablet test stopped: ' + x.message); }
    paintTtest();
    return;
  }
  if (b.id === 's-tune') { try { applyPrep(await N.tuneReset()); ui.toast('The next long video of each kind gets tested again'); } catch (x) {} return; }
  if (b.id === 's-prepdone') {
    const vs = doneCopies();
    confirmBox(`Delete the copies of ${vs.length} video${vs.length > 1 ? 's' : ''}?`, 'Only the playback copies of units marked Done are removed. The original videos, photos, clips and reports stay, and a copy can be made again.', 'Delete copies', async () => {
      try { const n = await dropCopies(vs); ui.toast('Deleted: ' + gb(n) + ' freed'); } catch (x) { ui.toast('Could not delete: ' + x.message); }
      renderSettings();
    });
    return;
  }
  if (b.id === 's-prepstop') {
    prepStopping = true; paintPrep(); logEvent('prep', 'stop pressed' + (prep && prep.name ? ' during ' + prep.name + ' at ' + (prep.pct || 0) + '%' : ''));
    try { applyPrep(await N.prepStop()); } catch (x) {}
    [1500, 5000, 15000].forEach(ms => setTimeout(prepPoll, ms)); return;
  }
  if (b.id === 's-prepdel') {
    if (!delArmed) { delArmed = true; paintPrep(); setTimeout(() => { delArmed = false; paintPrep(); }, 4000); return; }
    delArmed = false;
    try { const n = await N.clearProxies(); Object.values(S.videos).forEach(v => { delete v.proxies; delete v.proxy; }); save(); ui.toast('Deleted the copies: ' + gb(n) + ' freed'); } catch (x) { ui.toast('Could not delete: ' + x.message); }
    prepPoll(); return;
  }
  if (b.id === 's-players') { S.settings.playback = {}; Object.values(S.videos).forEach(v => { delete v.proxies; }); save(); renderSettings(); ui.toast('Players reset: the next video tries them all'); }
  if (b.id === 's-qr') $('b-qr').click();
  if (b.dataset.zip) { S.settings.zipMode = b.dataset.zip; save(); renderSettings(); }
  if (b.id === 's-speech') {
    b.disabled = true; b.textContent = 'Downloading…';
    try { await N.downloadSpeech(); ui.toast('Speech model ready'); } catch (x) { ui.toast('Download failed: ' + x.message); }
    renderSettings();
  }
  if (b.id === 's-wifi') { S.settings.wifiOnly = !S.settings.wifiOnly; N.setWifiOnly(S.settings.wifiOnly); save(); renderSettings(); }
  if (b.id === 's-retry') { N.retryUploads(); ui.toast('Retrying uploads'); setTimeout(uploadPill, 1500); }
  if (b.dataset.acct) { S.settings.drive.active = b.dataset.acct; save(); renderSettings(); }
  if (b.id === 's-addacct') {
    try {
      const r = await N.driveSignIn('');
      const d = S.settings.drive;
      if (r && r.email) { if (!d.accounts.includes(r.email)) d.accounts.push(r.email); d.active = r.email; save(); renderSettings(); ui.toast('Signed in as ' + r.email); }
    } catch (x) { ui.toast(x.message); }
  }
  if (b.id === 's-droot') driveBrowse([{ id: '', name: 'My Drive' }]);
  if (b.id === 's-restore') {
    try {
      const raw = await N.readBackup(S.settings.output.tree);
      if (!raw) { ui.toast('No backup found in that folder'); return; }
      const obj = JSON.parse(raw);
      confirmBox('Restore the backup?', `It has ${Object.keys(obj.videos || {}).length} videos, ${Object.keys(obj.shots || {}).length} photos and ${Object.keys(obj.repairs || {}).length} repairs. What's in the app now gets replaced.`, 'Restore', () => {
        replaceState(obj); save(true); ui.toast('Restored'); renderSettings(); ui.changed();
      });
    } catch (x) { ui.toast('Could not read the backup: ' + x.message); }
  }
  if (b.id === 's-out') {
    try {
      const tree = await N.pickFolder('output'); if (!tree) return;
      let name = tree; try { name = await N.folderName(tree); } catch (x) {}
      S.settings.output = { tree, name }; save(); renderSettings();
    } catch (x) { ui.toast(x.message); }
  }
});

let syncing = false;
async function syncNow(loud) {
  if (syncing || !on('sync')) return; syncing = true;
  try {
    const r = await pull();
    if (r) { if (loud || r.added) ui.toast(`Field app: ${r.added} new, ${r.updated} updated repairs`); ui.changed(); }
    else if (loud) ui.toast('No field app sync file found yet. Turn on "Sync to Drive" in the field app, or pick its backup folder.');
  } catch (x) { logEvent('sync', x.message); noteDriveError(x.message); if (loud) ui.toast('Sync: ' + x.message); }
  try { const m = await pullMeasure(loud); if (m && m.changed) { ui.changed(); if (loud) ui.toast(`Measurements: ${m.applied} balconies applied`); } } catch (x) {}
  syncing = false; if (view === 'settings') renderSettings();
}

async function driveBrowse(path) {
  const d = S.settings.drive, here = path[path.length - 1];
  modal(`<h3>Pick the Drive folder</h3><p>Pick the folder that holds (or will hold) the Stack folders. Account: ${esc(d.active)}</p>
    <p class="small">${esc(path.map(p => p.name).join(' › '))}</p><div class="flist" id="dfl"><p>Loading…</p></div>
    <div class="bar">${path.length > 1 ? '<button data-up>Up</button>' : ''}<span class="grow"></span><button data-x>Cancel</button>${here.id ? '<button class="go" data-use>Use this folder</button>' : ''}</div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if ('up' in b.dataset) { driveBrowse(path.slice(0, -1)); return; }
    if ('use' in b.dataset) { d.root = { id: here.id, name: here.name, account: d.active }; save(); closeModal(); renderSettings(); ui.toast('Drive folder set'); return; }
    if (b.dataset.i != null) driveBrowse(path.concat([list[+b.dataset.i]]));
  });
  let list = [];
  try {
    list = await N.driveFolders(d.active, here.id);
    $('dfl').innerHTML = list.length ? list.map((f, i) => `<button data-i="${i}"><span>▸ ${esc(f.name)}</span></button>`).join('') : '<p>No folders in here.</p>';
  } catch (e) { $('dfl').textContent = 'Could not open Drive: ' + e.message; }
}

let pillTimer = null, pillQ = {};
/** Drive asked for a fresh sign-in somewhere (uploads, sync, Claude requests): the pill says so and signs in when tapped. */
let signInLapsed = false;
function noteDriveError(msg) { if (/sign-in (needed|was not finished)/i.test(String(msg || ''))) { signInLapsed = true; topPills(); } }
function topPills() {
  const q = pillQ, n = (q.waiting || 0) + (q.wifi || 0), f = q.failed || 0;
  let t = '';
  if (q.needsSignIn || signInLapsed) t = '⚠ Sign in to Drive again';
  else if (n) t = `${n} upload${n > 1 ? 's' : ''} waiting${q.wifi ? ' (some for Wi-Fi)' : ''}`;
  if (f) t += (t ? ', ' : '') + `${f} failed`;
  if (!t && updNew()) t = '⬆ Update ready: ' + upd.tag;
  const el = $('s-queue'); if (el) el.textContent = ((q.needsSignIn || signInLapsed) ? 'Drive sign-in has lapsed: tap the pill at the top or Sign in again' : n || f ? t : 'All uploads done');
  $('top-up').textContent = t; $('top-up').hidden = !t;
}
function uploadPill() {
  pillQ = N.uploadStatus();
  topPills();
  clearTimeout(pillTimer);
  if ((pillQ.waiting || 0) + (pillQ.wifi || 0) || pillQ.needsSignIn || signInLapsed) pillTimer = setTimeout(uploadPill, 5000);
}
$('top-up').addEventListener('click', async () => {
  if (pillQ.needsSignIn || signInLapsed) {
    const d = S.settings.drive, who = (d.root && d.root.account) || d.active || '';
    try {
      const r = await N.driveSignIn(who);
      signInLapsed = false; N.retryUploads(); logEvent('drive', 'signed in again' + (r && r.email ? ' as ' + r.email : ''));
      ui.toast('Signed in again. Uploads and sync carry on'); setTimeout(uploadPill, 1500); syncNow(false);
    } catch (x) { ui.toast(x.message); }
    return;
  }
  ui.showView('settings');
  if (updNew()) setTimeout(() => { const el = $('upd-card'); if (el) { const d = el.closest('details'); if (d) d.open = true; el.scrollIntoView({ block: 'center' }); } }, 120);
});

onNative('speech', p => { const el = $('s-speech-pct'); if (el) el.textContent = p.pct + '%'; });

// ---------- start ----------
// On the tablet the page is see-through so the phone's video player can show under the editor;
// the same colour is painted behind it.
if (isTablet) {
  document.documentElement.classList.add('tablet');
  const paint = () => N.setBackdrop(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#141312');
  paint(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
}
const editor = createEditor(ui, shot => {
  if (!aiReady()) return;
  ask('note', shot.id, { unit: shot.unit, video: (S.videos[shot.videoId] || {}).name || '', at: fmtTime(shot.t) }, notePictures(shot))
    .then(() => { editor.aiLine(); }).catch(e => logEvent('claude', e.message));
});
// answers from Claude (via the field app) land here
function applyAnswer(a, p) {
  if (p.kind === 'note') {
    const s = S.shots[p.ref]; if (!s) return;
    const c = codeOf(a.type);
    s.ai = { note: String(a.note || '').trim(), type: a.type || '', typeName: c ? c.name : '' };
    if (!s.note && s.ai.note) { s.note = s.ai.note; s.noteBy = 'claude'; }
    editor.aiLine();
  }
  if (p.kind === 'summary') { const m = unitMeta(p.ref); m.aiSummary = String(a.text || '').trim(); m.aiAt = Date.now(); }
  if (p.kind === 'pass') {
    const [u, at] = String(p.ref).split(':'), ps = (S.passes || {})[u]; if (!ps || String(ps.at) !== at) return;
    const fr = (ps.batches || {})[p.ref] || [];
    ps.answered = (ps.answered || 0) + 1;
    (a.picks || []).forEach(k => { const f = fr[(+k.i || 0) - 1]; if (f) ps.picks.push({ id: uid('k'), videoId: f.v, t: f.t, rel: f.rel, note: String(k.note || '').trim(), type: k.type || '', state: 'new' }); });
    if (ps.batches) delete ps.batches[p.ref];
    if (passOpen === u) passSheet(u);
  }
  if (p.kind === 'tag') {
    const v = S.videos[p.ref], u = String(a.unit || '').replace(/\D/g, '');
    if (v && !v.unit && u && knownUnits().some(k => k.unit === u)) { v.unit = u; v.tagSrc = 'claude'; regroup(); }
  }
}
/** The whole frame, then a full-detail close-up of each circled finding (or of the middle when nothing is circled). */
function notePictures(shot) {
  const pics = [{ rel: shot.raw, label: 'whole frame' }];
  const circles = (shot.anns || []).filter(a => a.of && a.type !== 'callout' && a.x1 != null);
  circles.slice(0, 3).forEach(c => {
    const b = (shot.anns || []).find(x => x.id === c.of) || {};
    pics.push({ rel: shot.raw, crop: aroundBox((c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2, Math.abs(c.x1 - c.x0), Math.abs(c.y1 - c.y0)), label: 'close-up of finding ' + (b.n || '') + (b.desc ? ' (' + b.desc + ')' : '') });
  });
  if (pics.length === 1) pics.push({ rel: shot.raw, crop: [.2, .2, .8, .8], label: 'close-up of the middle of the frame' });
  return pics;
}
// ---------- Claude first pass: frames from a unit's videos go to Claude in small batches; you review what it picks ----------
let passOpen = null, passAll = false;
const passNew = u => (((S.passes || {})[u] || {}).picks || []).filter(k => k.state === 'new').length;
/** A tiny grey thumbnail of a grabbed frame, to drop frames that look like the one before. */
function frameSig(rel) {
  return new Promise(res => {
    const im = new Image();
    im.onload = () => { try { const c = document.createElement('canvas'); c.width = 16; c.height = 12; const g = c.getContext('2d'); g.drawImage(im, 0, 0, 16, 12); const d = g.getImageData(0, 0, 16, 12).data, o = []; for (let i = 0; i < d.length; i += 4) o.push((d[i] + d[i + 1] * 2 + d[i + 2]) >> 2); res(o); } catch (e) { res(null); } };
    im.onerror = () => res(null); im.src = fileUrl(rel);
  });
}
const sigDiff = (a, b) => a && b ? a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length : 99;
async function firstPass(u, quiet) {
  if (!aiReady()) { ui.toast('Sign in to Google and pick the Drive folder in Settings first: Claude is reached through the field app'); return; }
  const vids = videosFor(u).filter(v => !v.dupOf);
  if (!vids.length) { ui.toast('No videos are tagged to Unit ' + u + ' yet'); return; }
  S.passes = S.passes || {};
  const old = S.passes[u], ps = S.passes[u] = { at: Date.now(), frames: 0, asked: 0, answered: 0, busy: true, batches: {}, picks: ((old && old.picks) || []).filter(k => k.state === 'kept') };
  save(); if (!quiet) passSheet(u);
  let batch = [], last = null;
  const flush = async () => {
    if (!batch.length) return; const b = batch; batch = [];
    const ref = u + ':' + ps.at + ':' + ps.asked;
    ps.batches[ref] = b.map(f => ({ v: f.v.id, t: f.t, rel: f.rel }));
    try { if (await ask('pass', ref, { unit: u, frames: b.map((f, i) => ({ i: i + 1, video: f.v.name, at: fmtClock(f.t) })) }, b.map(f => f.rel))) ps.asked++; } catch (e) { delete ps.batches[ref]; }
    save(); if (passOpen === u) passSheet(u);
  };
  for (const v of vids) {
    const dur = v.duration || 0, n = Math.max(1, Math.min(36, Math.floor(dur / 2500))), step = dur / (n + 1);
    for (let i = 1; i <= n; i++) {
      const ms = Math.round(step * i);
      try {
        const g = await N.grab(v.uri, ms, 'pass_' + v.id + '_' + i, v.proxy || '');
        const sig = await frameSig(g.file);
        if (sigDiff(sig, last) < 5) continue; // the camera hadn't moved
        last = sig; batch.push({ v, t: ms / 1000, rel: g.file }); ps.frames++;
        if (batch.length === 4) await flush();
      } catch (e) {}
    }
  }
  await flush(); ps.busy = false; save();
  if (passOpen === u) passSheet(u); else if (!quiet) ui.toast('Unit ' + u + ': frames sent to Claude');
}
async function keepPick(u, k) {
  const v = S.videos[k.videoId]; if (!v) throw new Error('its video is gone');
  const id = uid('s'), r = await N.grab(v.uri, Math.round(k.t * 1000), id, v.proxy || ''), c = codeOf(k.type);
  const seq = shotsFor(u).reduce((m, s) => Math.max(m, s.seq || 0), 0) + 1;
  S.shots[id] = { id, unit: u, videoId: v.id, t: k.t, takenAt: (v.start || Date.now()) + k.t * 1000, raw: r.file, w: r.w, h: r.h, anns: [], note: k.note, noteBy: 'claude',
    ai: { note: k.note, type: k.type || '', typeName: c ? c.name : '' }, seq, created: Date.now(), saved: false };
  k.state = 'kept'; k.shot = id;
}
function passSheet(u) {
  const ps = (S.passes || {})[u]; if (!ps) return; passOpen = u;
  const fresh = ps.picks.filter(k => k.state === 'new'), kept = ps.picks.filter(k => k.state === 'kept').length, waiting = ps.asked - (ps.answered || 0);
  const pct = ps.asked ? Math.round((ps.answered || 0) * 100 / ps.asked) : 0;
  modal(`<h3>✦ First pass · Unit ${esc(u)}</h3>
    <p class="small muted">${videosFor(u).length} video${videosFor(u).length > 1 ? 's' : ''} · ${ps.frames} frames ${ps.busy ? 'so far' : 'checked'} · ${ps.picks.length} picked${kept ? ' · ' + kept + ' kept' : ''}</p>
    <div class="prog"><i style="width:${ps.busy ? Math.max(8, pct) : pct}%"></i></div>
    <p class="small muted">${ps.busy ? 'Pulling frames from the videos… ' : ''}${ps.asked ? `${ps.answered || 0} of ${ps.asked} batches answered` : 'Nothing sent yet'}${waiting > 0 ? ' · open the field app (Tablet app sync on) so Claude can answer' : ''}</p>
    <div class="picks">${fresh.map(k => { const v = S.videos[k.videoId], c = codeOf(k.type); return `<div class="pick"><img src="${esc(fileUrl(k.rel))}" alt="">
      <div><div class="small">${c ? `<span class="mk asis">${esc(c.name)}</span> ` : ''}<b>${fmtClock(k.t)}</b> · ${esc(v ? v.name : '')}</div><div>${esc(k.note || 'No note')}</div>
      <div class="row"><button class="go" data-keep="${k.id}">✓ Keep</button><button data-edit="${k.id}">Edit</button><button data-skip="${k.id}">Skip</button></div></div></div>`; }).join('')
      || `<p class="hint">${waiting > 0 || ps.busy ? 'Picks show up here as Claude answers.' : ps.picks.length ? 'All reviewed.' : 'Claude found nothing worth a photo in these frames.'}</p>`}</div>
    <div class="bar">${fresh.length > 1 ? `<button class="go" data-keepall>Keep all ${fresh.length}</button>` : ''}<button data-check>Check for answers</button><span class="grow"></span>${!ps.busy && !waiting ? '<button data-again>Run again</button>' : ''}<button data-x>Close</button></div>`, async e => {
    const b = e.target.closest('button'); if (!b) return;
    const pick = id => ps.picks.find(k => k.id === id);
    try {
      if ('x' in b.dataset) { passOpen = null; closeModal(); ui.changed(); return; }
      if ('check' in b.dataset) { await aiPoll(true); passSheet(u); return; }
      if ('again' in b.dataset) { firstPass(u); return; }
      if (b.dataset.skip) pick(b.dataset.skip).state = 'skipped';
      if (b.dataset.keep) { b.disabled = true; await keepPick(u, pick(b.dataset.keep)); }
      if ('keepall' in b.dataset) { b.disabled = true; b.textContent = 'Keeping…'; for (const k of fresh) await keepPick(u, k); ui.toast(fresh.length + ' photos added to Unit ' + u); }
      if (b.dataset.edit) { const k = pick(b.dataset.edit), v = S.videos[k.videoId]; k.state = 'skipped'; save(); passOpen = null; closeModal(); if (v) { ui.showView('editor'); editor.openVideo(v, k.t); } return; }
    } catch (x) { ui.toast('Could not do that: ' + x.message); }
    save(); passSheet(u);
  });
}
/** Every unit that has videos and no first pass yet, one after another. */
async function firstPassAll() {
  if (passAll) { passAll = false; return; }
  const todo = knownUnits().map(k => k.unit).filter(u => videosFor(u).some(v => !v.dupOf) && !(S.passes || {})[u]);
  if (!todo.length) { ui.toast('Every unit with videos has had its first pass'); return; }
  passAll = true; ui.toast(`First pass started on ${todo.length} units. Keep the field app open so Claude can answer`);
  for (const u of todo) { if (!passAll) break; await firstPass(u, true); if (view === 'settings') renderSettings(); }
  passAll = false; if (view === 'settings') renderSettings();
}

// ---------- signature on the tablet ----------
function signSheet(u) {
  const WHAT = ['Pre-existing report', 'Shutter removal', 'Screen removal'], WHO = ['Owner', 'Building manager', 'Other'];
  let what = WHAT[0], who = WHO[0], inked = false;
  const chips = (list, cur, key) => list.map(x => `<button class="chip${x === cur ? ' on' : ''}" data-${key}="${esc(x)}">${esc(x)}</button>`).join('');
  modal(`<h3>Signature · Unit ${esc(u)}</h3>
    <div class="small muted">Signing for</div><div class="row wrap sgc" id="sg-what">${chips(WHAT, what, 'what')}</div>
    <div class="small muted">Who is signing</div><div class="row wrap sgc" id="sg-who">${chips(WHO, who, 'who')}</div>
    <div class="field"><label>Printed name</label><input id="sg-name" type="text" autocomplete="off"></div>
    <canvas id="sg-pad" width="900" height="300"></canvas>
    <p class="small muted">Sign in the box with a finger or the pen · ${esc(fmtDate(Date.now()))}</p>
    <div class="bar"><button data-clear>Clear</button><span class="grow"></span><button data-x>Cancel</button><button class="go" data-ok>Save signature</button></div>`, async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.what) { what = b.dataset.what; $('sg-what').innerHTML = chips(WHAT, what, 'what'); return; }
    if (b.dataset.who) { who = b.dataset.who; $('sg-who').innerHTML = chips(WHO, who, 'who'); return; }
    if ('clear' in b.dataset) { g.fillStyle = '#fff'; g.fillRect(0, 0, pad.width, pad.height); inked = false; return; }
    if ('x' in b.dataset) { closeModal(); return; }
    if ('ok' in b.dataset) {
      if (!inked) { ui.toast('Nothing signed yet'); return; }
      const name = $('sg-name').value.trim();
      if (!name) { ui.toast('Type the printed name first'); $('sg-name').focus(); return; }
      try {
        const id = uid('g'), rel = await N.saveImage('sign/' + u + '_' + id + '.jpg', pad.toDataURL('image/jpeg', .9).split(',')[1]);
        const m = unitMeta(u); (m.sigs = m.sigs || []).push({ id, what, who, name, at: Date.now(), rel: typeof rel === 'string' ? rel : 'sign/' + u + '_' + id + '.jpg' });
        save(); closeModal(); ui.changed(); renderUnitCard(); ui.toast('Signature saved. It prints on the next unit report');
      } catch (x) { ui.toast('Could not save it: ' + x.message); }
    }
  });
  const pad = $('sg-pad'), g = pad.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, pad.width, pad.height); g.strokeStyle = '#111'; g.lineWidth = 4; g.lineCap = g.lineJoin = 'round';
  const at = ev => { const r = pad.getBoundingClientRect(); return [(ev.clientX - r.left) * pad.width / r.width, (ev.clientY - r.top) * pad.height / r.height]; };
  let down = false;
  pad.addEventListener('pointerdown', ev => { ev.preventDefault(); down = true; try { pad.setPointerCapture(ev.pointerId); } catch (x) {} const [x, y] = at(ev); g.beginPath(); g.moveTo(x, y); });
  pad.addEventListener('pointermove', ev => { if (!down) return; const [x, y] = at(ev); g.lineTo(x, y); g.stroke(); inked = true; });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(n => pad.addEventListener(n, () => { down = false; }));
}

// ---------- search: photo notes, repairs, unit summaries, videos, shutter records ----------
function searchSheet() {
  const hit = (text, words) => { const t = String(text || '').toLowerCase(); return words.every(w => t.includes(w)); };
  const mark = (text, words) => { let h = esc(String(text || '')); words.forEach(w => { if (w.length > 1) h = h.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>'); }); return h; };
  const run = q => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return '<p class="hint">Type a word or two: a unit, a kind of damage, a place.</p>';
    const G = [];
    const shots = Object.values(S.shots).filter(s => hit([s.note, s.unit, 'unit ' + s.unit, s.ai && s.ai.typeName].join(' '), words));
    if (shots.length) G.push(['Photos', shots.length, shots.slice(0, 30).map(s => `<button class="srow" data-sr="shot:${esc(s.id)}">${s.raw ? `<img src="${esc(fileUrl(s.final || s.raw))}" alt="">` : '<span class="sic">▣</span>'}<span><b>Unit ${esc(s.unit)}</b> · ${mark(s.note || 'No note yet', words)}</span></button>`)]);
    const reps = Object.values(S.repairs).filter(r => !r.deleted && hit([r.num, r.unit, 'unit ' + r.unit, 'drop ' + r.drop, r.where, r.type, r.notes, (codeOf(r.item) || {}).name, r.pos && r.pos.s].join(' '), words));
    if (reps.length) G.push(['Repairs', reps.length, reps.slice(0, 30).map(r => `<button class="srow" data-sr="rep:${esc(r.id)}"><span class="sic">${esc(String(r.num || '?'))}</span><span><b>Unit ${esc(r.unit || '?')} · Drop ${esc(r.drop || '?')}</b> · ${mark([r.where || r.type, (codeOf(r.item) || {}).name, r.notes].filter(Boolean).join(' · ') || 'Repair', words)}</span></button>`)]);
    const units = knownUnits().map(k => k.unit).filter(u => { const m = S.units[u] || {}; return hit([u, 'unit ' + u, m.aiSummary, m.access, m.notes, ...openingLines(u)].join(' '), words); });
    if (units.length) G.push(['Units', units.length, units.slice(0, 20).map(u => { const m = S.units[u] || {}, t = [m.aiSummary, ...openingLines(u)].filter(x => x && hit(x, words))[0] || `Stack ${stackOf(u)} · Floor ${floorOf(u)}`; return `<button class="srow" data-sr="unit:${esc(u)}"><span class="sic">${esc(u)}</span><span>${mark(t.slice(0, 160), words)}</span></button>`; })]);
    const vids = Object.values(S.videos).filter(v => !v.trashed && !v.dupOf && hit([v.name, v.unit, 'unit ' + v.unit].join(' '), words));
    if (vids.length) G.push(['Videos', vids.length, vids.slice(0, 20).map(v => `<button class="srow" data-sr="vid:${esc(v.id)}"><span class="sic">▶</span><span><b>${mark(v.name, words)}</b>${v.unit ? ' · Unit ' + esc(v.unit) : ''} · ${fmtClock((v.duration || 0) / 1000)}</span></button>`)]);
    return G.length ? G.map(([n, c, rows]) => `<div class="sgh">${n} · ${c}</div>${rows.join('')}`).join('') : '<p class="hint">Nothing matches that.</p>';
  };
  modal(`<div class="field"><input id="sr-q" type="search" placeholder="Search photos, repairs, units, videos" autocomplete="off"></div><div id="sr-out" class="srout">${run('')}</div>
    <div class="bar"><span class="grow"></span><button data-x>Close</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if (!b.dataset.sr) return;
    const [k, id] = b.dataset.sr.split(':'); closeModal();
    if (k === 'shot' && S.shots[id]) editor.openPhoto(S.shots[id]);
    if (k === 'rep') editRepair(ui, id);
    if (k === 'vid' && S.videos[id]) editor.openVideo(S.videos[id]);
    if (k === 'unit') { ui.showView('building'); selUnit = id; selDrop = null; if (building) { building.select(id); building.flyToUnit(id); } renderUnitCard(); }
  });
  const q = $('sr-q'); q.addEventListener('input', () => { $('sr-out').innerHTML = run(q.value); }); setTimeout(() => q.focus(), 50);
}
$('top-search').addEventListener('click', searchSheet);

// ---------- What's left: every unit, and which of its four steps are done ----------
const STACKS_ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17];
let leftShow = 'all';
function leftState(u) { const m = S.units[u] || {}; return { video: videosFor(u).length > 0, photos: shotsFor(u).length > 0, report: !!m.pdfAt, uploaded: !!m.pdfExported }; }
function leftSheet() {
  const units = []; for (let f = FLOORS; f >= 1; f--) STACKS_ALL.forEach(s => units.push(unitNum(f, s)));
  const st = Object.fromEntries(units.map(u => [u, leftState(u)])), miss = k => units.filter(u => !st[u][k]).length;
  const all4 = u => st[u].video && st[u].photos && st[u].report && st[u].uploaded;
  const F = [['all', 'All'], ['video', 'No video ' + miss('video')], ['photos', 'No photos ' + miss('photos')], ['report', 'No report ' + miss('report')], ['uploaded', 'Not uploaded ' + miss('uploaded')]];
  let g = '<span></span>' + STACKS_ALL.map(s => `<span class="lh">${s}</span>`).join('');
  for (let f = FLOORS; f >= 1; f--) {
    g += `<span class="lh">${f}</span>` + STACKS_ALL.map(s => { const u = unitNum(f, s), x = st[u], dim = leftShow !== 'all' && x[leftShow];
      return `<button class="lcell${all4(u) ? ' done' : ''}${dim ? ' dim' : ''}" data-lu="${u}" aria-label="Unit ${u}"><i class="${x.video ? 'on' : ''}"></i><i class="${x.photos ? 'on' : ''}"></i><i class="${x.report ? 'on' : ''}"></i><i class="${x.uploaded ? 'on' : ''}"></i></button>`; }).join('');
  }
  modal(`<h3>What's left</h3><p class="small muted">${units.length} units · ${units.filter(all4).length} with all four · ${units.length - miss('video')} have video · ${units.length - miss('report')} reports made</p>
    <div class="row wrap lflt">${F.map(([k, l]) => `<button class="chip${leftShow === k ? ' on' : ''}" data-lf="${k}">${l}</button>`).join('')}</div>
    <div class="lgrid">${g}</div>
    <p class="small muted lkey"><i class="on"></i>video <i class="on"></i>photos <i class="on"></i>report made <i class="on"></i>saved to your folder · four squares per unit, in that order · green outline = all four</p>
    <p class="small muted">Rows are floors ${FLOORS} to 1, columns are stacks. Tap a unit to open it.</p>
    <div class="bar"><span class="grow"></span><button data-x>Close</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.lf) { leftShow = b.dataset.lf; leftSheet(); return; }
    closeModal();
    if (b.dataset.lu) { ui.showView('building'); selUnit = b.dataset.lu; selDrop = null; if (building) { building.select(selUnit); building.flyToUnit(selUnit); } renderUnitCard(); }
  });
}
$('b-left').addEventListener('click', leftSheet);

async function aiPoll(loud) {
  if (!aiPending().length) { if (loud) ui.toast('Nothing waiting on Claude'); return; }
  let n = 0;
  try { n = await collect(applyAnswer); } catch (x) { noteDriveError(x.message); if (loud) ui.toast(x.message); return; }
  if (n) { ui.toast(`Claude answered ${n} request${n > 1 ? 's' : ''}`); ui.changed(); }
  else if (loud) ui.toast(`Still waiting: open the field app (with Tablet app sync on) so Claude can answer`);
  if (view === 'settings') renderSettings();
}
setInterval(() => aiPoll(false), 90e3);
onNative('resume', () => { prepPoll(); if (S.settings.sources.length) rescan(true); syncNow(false); aiPoll(false); fetchWind(); if (building) building.sunNow(); });
onNative('pause', () => save(true));
const nativeNotes = () => N.takeNativeLog().forEach(t => logEvent('app', t));
onNative('resume', nativeNotes);
setTimeout(nativeNotes, 2500);
if (isTablet && Date.now() - (S.settings.updAt || 0) > 6 * 3600e3) setTimeout(() => checkUpd(false), 8000);
stats();
ui.showView('building');
uploadPill();
N.setWifiOnly(S.settings.wifiOnly);
if (S.settings.sources.length) setTimeout(() => rescan(true), 800);
setTimeout(() => { fetchWind(); syncNow(false); }, 1500);
