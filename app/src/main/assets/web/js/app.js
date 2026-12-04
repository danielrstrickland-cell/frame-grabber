import { S, loadState, save, uid, knownUnits, unitMeta, unitStatus, shotsFor, videosFor, calloutsFor, regroup, fmtDate, fmtDay, fmtClock, fmtTime, esc, stackOf, floorOf } from './state.js';
import { N, onNative, fileUrl, isTablet, nativeInfo } from './native.js';
import { createEditor } from './editor.js';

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
  },
  changed() { stats(); if (building) building.refresh(); if (view === 'videos') renderVideos(); if (view === 'building') renderUnitCard(); },
  pickUnit, confirm: confirmBox,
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
  if (view === 'editor' && editor.back()) return true;
  if (view !== 'building') { ui.showView(view === 'editor' ? 'videos' : 'building'); return true; }
  return false;
};

function stats() {
  const units = knownUnits();
  const done = units.filter(u => unitStatus(u.unit) === 'done').length;
  $('top-stats').textContent = `${done} of ${units.length} known units done`;
  const untagged = Object.values(S.videos).filter(v => !v.unit).length;
  $('badge-untagged').hidden = !untagged; $('badge-untagged').textContent = untagged;
}

// ---------- building ----------
async function ensureBuilding() {
  if (building) { building.refresh(); renderUnitCard(); return; }
  try {
    const { createBuilding } = await import('./building.js');
    building = createBuilding($('b3d'), {
      onPick: u => { selUnit = u; building.select(u); renderUnitCard(); },
      onDrop: (drop) => editDrop(drop),
    });
  } catch (e) {
    $('b3d').innerHTML = '<p class="hint" style="padding:16px">3D view could not start on this device: ' + esc(e.message) + '</p>';
  }
  renderUnitCard();
}

function editDrop(drop) {
  const cur = S.stackMap[drop];
  modal(`<h3>Drop ${esc(drop)}</h3><p>Which stack or stacks does this drop cover? Use a slash for two, like 8/9. Every floor in that column gets the unit numbers.</p>
    <div class="bar"><input id="dr-st" type="text" inputmode="numeric" value="${esc(cur ? cur.stacks.join('/') : '')}" placeholder="8/9" class="grow"></div>
    ${cur && cur.seeded ? '<p class="small">Filled in from your La Palma field app. Change it if it is off.</p>' : ''}
    <div class="bar"><span class="grow"></span>${cur ? '<button data-clear class="danger">Clear</button>' : ''}<button data-x>Cancel</button><button class="go" data-ok>Save</button></div>`, e => {
    const b = e.target.closest('button'); if (!b) return;
    if ('x' in b.dataset) { closeModal(); return; }
    if ('clear' in b.dataset) delete S.stackMap[drop];
    if ('ok' in b.dataset) {
      const st = $('dr-st').value.split(/[\/,\s]+/).map(s => s.replace(/\D/g, '')).filter(Boolean).map(s => String(+s));
      if (st.length) S.stackMap[drop] = { stacks: st }; else delete S.stackMap[drop];
    }
    closeModal(); save(); ui.changed();
  });
  setTimeout(() => $('dr-st') && $('dr-st').focus(), 50);
}

$('b-setup').addEventListener('click', () => {
  setupMode = !setupMode;
  $('b-setup').classList.toggle('on', setupMode);
  $('b-hint').textContent = setupMode ? 'Setup: tap any column of balconies to set which stack it is. Drop numbers show over the roof.' : 'Tap a balcony to open that unit. Drag to turn the building, pinch to zoom.';
  if (building) building.setup(setupMode);
});
$('b-qr').addEventListener('click', async () => {
  const units = knownUnits();
  if (!units.length) { ui.toast('Set at least one stack first'); return; }
  try { await N.qrSheet(units, true); } catch (e) { ui.toast('Could not make the cards: ' + e.message); }
});

function renderUnitCard() {
  const box = $('b-unit');
  if (!selUnit) { box.innerHTML = ''; return; }
  const u = selUnit, st = unitStatus(u), shots = shotsFor(u), vids = videosFor(u);
  const clips = vids.reduce((n, v) => n + (v.clips || []).length, 0), calls = calloutsFor(u).length;
  const meta = S.units[u] || {};
  box.innerHTML = `<div class="unit-card">
    <h2>Unit ${esc(u)}</h2>
    <div class="muted">Stack ${esc(stackOf(u))} · Floor ${esc(floorOf(u))}</div>
    <span class="st ${st}">${st === 'done' ? 'Done' : st === 'progress' ? 'In progress' : 'Not started'}</span>
    ${meta.doneNote ? `<div class="small muted">${esc(meta.doneNote)}</div>` : ''}
    <div class="stats"><div><b>${vids.length}</b>videos</div><div><b>${shots.length}</b>photos</div><div><b>${clips}</b>clips</div><div><b>${calls}</b>callouts</div></div>
    ${shots.length ? `<div class="thumbs">${shots.map(s => `<div class="t${s.saved ? '' : ' unsaved'}" data-shot="${esc(s.id)}"><img loading="lazy" src="${esc(fileUrl(s.final || s.raw, s.finalAt || 1))}" alt=""><span>${s.seq}</span></div>`).join('')}</div>` : ''}
    <div class="actions">
      <button data-a="videos">${vids.length ? 'Open its videos' : 'Find its videos'}</button>
      <button data-a="pdf" class="go">Make PDF report</button>
      ${meta.pdf ? `<button data-a="openpdf">Open last PDF</button>` : ''}
      <button data-a="done">${st === 'done' ? 'Mark not done' : 'Mark unit done'}</button>
    </div>
    ${meta.pdfAt ? `<p class="small muted">Last PDF ${esc(fmtDate(meta.pdfAt))}${meta.pdfExported ? ', saved to your folder' : ''}</p>` : ''}
  </div>`;
}
$('b-unit').addEventListener('click', async e => {
  const t = e.target.closest('[data-shot]');
  if (t) { const s = S.shots[t.dataset.shot]; if (s) editor.openPhoto(s); return; }
  const b = e.target.closest('[data-a]'); if (!b || !selUnit) return;
  const u = selUnit, a = b.dataset.a;
  if (a === 'videos') { filterUnit = u; ui.showView('videos'); }
  if (a === 'done') { const m = unitMeta(u); m.done = !m.done; if (!m.done) delete m.doneNote; save(); ui.changed(); }
  if (a === 'openpdf') N.openFile(S.units[u].pdf, 'application/pdf');
  if (a === 'pdf') makePdf(u, b);
});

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
      photos: shots.map(s => ({ file: s.final, title: 'Photo ' + s.seq, sub: `${fmtTime(s.t)} into ${(S.videos[s.videoId] || {}).name || 'video'}`, note: s.note || '' })),
      callouts: calloutsFor(u),
      clips: vids.flatMap(v => (v.clips || []).map((c, i) => ({ name: `Unit${u}_clip${i + 1}`, range: `${fmtTime(c.t0)} – ${fmtTime(c.t1)} of ${v.name}`, note: c.note || '' }))),
    };
    const rel = await N.unitPdf(data);
    const m = unitMeta(u);
    m.pdf = rel; m.pdfAt = Date.now(); m.pdfExported = false;
    if (S.settings.output) {
      try { await N.exportFile(S.settings.output.tree, ['Stack ' + stackOf(u), 'Unit ' + u], `Unit${u}_PreExisting.pdf`, rel, 'application/pdf'); m.pdfExported = true; }
      catch (e) { ui.toast('PDF made, but not saved to your folder: ' + e.message); }
    }
    save(); ui.changed();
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
    for (const src of S.settings.sources) {
      let list = [];
      try { list = await N.listVideos(src.tree); } catch (e) { ui.toast(`Can't read ${src.name}: ${e.message}`); continue; }
      list.forEach(f => {
        const id = 'v' + hash(f.uri);
        if (!S.videos[id]) { S.videos[id] = { id, uri: f.uri, name: f.name, folder: f.folder, size: f.size, modified: f.modified, start: f.modified, duration: 0, unit: '', tagSrc: '', anns: [], clips: [], probed: false, qr: false }; fresh.push(S.videos[id]); }
      });
    }
    renderVideos();
    for (const v of Object.values(S.videos).filter(v => !v.probed)) {
      try {
        const p = await N.probe(v.uri);
        v.duration = p.duration || 0; v.w = p.width; v.h = p.height; v.location = p.location || '';
        v.start = p.recorded ? p.recorded : (v.modified - v.duration);
        v.probed = true;
      } catch (e) { v.probed = true; }
    }
    regroup(); save(); renderVideos();
    const toRead = Object.values(S.videos).filter(v => !v.qr && v.tagSrc !== 'you');
    if (toRead.length) await readQr(toRead, true);
    if (!quiet || fresh.length) ui.toast(fresh.length ? `${fresh.length} new video${fresh.length > 1 ? 's' : ''}` : 'No new videos');
  } finally {
    scanning = false; $('src-scan').textContent = 'Rescan'; ui.changed();
  }
}
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

async function readQr(list, quiet) {
  const btn = $('qr-read'); let found = 0;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    btn.textContent = `Reading ${i + 1} of ${list.length}…`;
    try {
      const u = await N.scanQr(v.uri, v.duration || 0);
      v.qr = true;
      if (u) { v.unit = String(u).replace(/\D/g, ''); v.tagSrc = 'qr'; found++; }
    } catch (e) { v.qr = true; }
    renderVideos();
  }
  btn.textContent = 'Read QR tags';
  regroup(); save(); ui.changed();
  if (!quiet || found) ui.toast(`Read ${found} unit tag${found === 1 ? '' : 's'} from QR cards`);
}
$('qr-read').addEventListener('click', () => {
  const list = Object.values(S.videos).filter(v => v.tagSrc !== 'you');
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

function renderVideos() {
  const chips = S.settings.sources.map((s, i) => `<button class="chip" data-rm="${i}" title="Remove">${esc(s.name)} ×</button>`).join('');
  $('src-chips').innerHTML = chips || '<span class="muted">No video folder yet. Tap Add folder and pick the camera or SD card folder.</span>';
  $('vid-filter').innerHTML = filterUnit ? `Showing Unit ${esc(filterUnit)} · <a href="#" id="clear-filter">show all</a>` : `${Object.keys(S.videos).length} videos`;
  const vids = Object.values(S.videos).filter(v => !filterUnit || v.unit === filterUnit).sort((a, b) => a.start - b.start);
  const groups = {};
  vids.forEach(v => (groups[v.unit || ''] = groups[v.unit || ''] || []).push(v));
  const order = Object.keys(groups).sort((a, b) => a === '' ? -1 : b === '' ? 1 : (+a) - (+b));
  $('vid-list').innerHTML = order.length ? order.map(u => {
    let lastG = null;
    return `<div class="vgroup">${u ? 'Unit ' + esc(u) : 'No unit yet'}<span class="muted">${groups[u].length} video${groups[u].length > 1 ? 's' : ''}</span></div>` +
      groups[u].map(v => {
        const sep = lastG !== null && v.group !== lastG ? '<div class="gsep"></div>' : ''; lastG = v.group;
        const tag = v.unit ? `${esc(v.unit)}<small>${v.tagSrc === 'qr' ? 'QR card' : v.tagSrc === 'group' ? 'same group' : 'set by you'}</small>` : 'Set unit';
        const n = (v.anns || []).length, c = (v.clips || []).length, p = Object.values(S.shots).filter(s => s.videoId === v.id).length;
        return `${sep}<div class="vrow" data-v="${esc(v.id)}"><span class="n">${esc(v.name)}</span><button class="chip${v.unit ? '' : ' none'}" data-unit="${esc(v.id)}">${tag}</button>
          <span class="m">${esc(fmtDate(v.start))} · ${fmtClock((v.duration || 0) / 1000)} · ${esc(v.folder || '')}${n || p || c ? ` · ${p} photo${p === 1 ? '' : 's'}, ${n} markup${n === 1 ? '' : 's'}, ${c} clip${c === 1 ? '' : 's'}` : ''}</span></div>`;
      }).join('');
  }).join('') : `<p class="hint">${S.settings.sources.length ? 'No videos found yet. Tap Rescan.' : ''}</p>`;
}
$('vid-filter').addEventListener('click', e => { if (e.target.id === 'clear-filter') { e.preventDefault(); filterUnit = null; renderVideos(); } });
$('src-chips').addEventListener('click', e => {
  const b = e.target.closest('[data-rm]'); if (!b) return;
  const s = S.settings.sources[+b.dataset.rm];
  confirmBox('Stop watching ' + s.name + '?', 'Videos already in the app stay, with their markups and photos.', 'Stop watching', () => { S.settings.sources.splice(+b.dataset.rm, 1); save(); renderVideos(); });
});
$('vid-list').addEventListener('click', e => {
  const c = e.target.closest('[data-unit]');
  if (c) { const v = S.videos[c.dataset.unit]; pickUnit(v.unit, u => { v.unit = u; v.tagSrc = u ? 'you' : ''; regroup(); save(); ui.changed(); }); return; }
  const r = e.target.closest('[data-v]');
  if (r) editor.openVideo(S.videos[r.dataset.v]);
});

// ---------- settings ----------
function renderSettings() {
  const st = S.settings, tog = (k, on) => `<button class="tog${on ? ' on' : ''}" data-stamp="${k}" aria-label="${k}"></button>`;
  const corners = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' };
  $('settings').innerHTML = `
  <div class="card"><h3>Report</h3>
    <div class="field"><label for="s-insp">Inspector name</label><input id="s-insp" placeholder="Your name, printed on each PDF" value="${esc(st.inspector)}"></div>
    <div class="field"><label for="s-co">Company</label><input id="s-co" value="${esc(st.company)}"></div>
    <div class="field"><label for="s-addr">Address line</label><input id="s-addr" value="${esc(st.address)}"></div>
  </div>
  <div class="card"><h3>Where photos and PDFs go on the tablet</h3>
    <p class="muted small">Saved as Stack N › Unit NNN inside this folder.</p>
    <div class="bar"><span class="grow">${st.output ? esc(st.output.name) : '<span class="muted">Not set. Photos stay inside the app until you pick one.</span>'}</span><button id="s-out">${st.output ? 'Change' : 'Pick folder'}</button></div>
  </div>
  <div class="card"><h3>Stamp on photos and clips</h3>
    <div class="sw"><span>Date and time</span>${tog('date', st.stamp.date)}</div>
    <div class="sw"><span>Unit number</span>${tog('unit', st.stamp.unit)}</div>
    <div class="sw"><span>Stack</span>${tog('stack', st.stamp.stack)}</div>
    <div class="sw"><span>GPS (when the video has it)</span>${tog('gps', st.stamp.gps)}</div>
    <div class="sw"><span>DR watermark</span>${tog('logo', st.stamp.logo)}</div>
    <p class="muted small">Watermark corner</p>
    <div class="corners">${Object.entries(corners).map(([k, l]) => `<button data-corner="${k}" class="${st.wmCorner === k ? 'on' : ''}">${l}</button>`).join('')}</div>
  </div>
  <div class="card"><h3>Grouping</h3>
    <div class="field"><label for="s-gap">Clips shot within this many minutes count as the same unit</label><input id="s-gap" type="number" min="1" max="120" value="${esc(st.groupGapMin)}"></div>
  </div>
  <div class="card"><h3>QR unit cards</h3>
    <p class="muted small">Hold one up to the camera for a second at the start of each video.</p>
    <button id="s-qr">Print QR cards for every known unit</button>
  </div>
  <div class="card"><h3>About</h3><p class="muted small">Frame Grabber ${esc(nativeInfo().version || '')}${isTablet ? '' : ' (browser preview)'}</p></div>`;
}
$('settings').addEventListener('change', e => {
  const id = e.target.id, v = e.target.value;
  if (id === 's-insp') S.settings.inspector = v.trim();
  if (id === 's-co') S.settings.company = v.trim();
  if (id === 's-addr') S.settings.address = v.trim();
  if (id === 's-gap') { S.settings.groupGapMin = Math.max(1, +v || 10); regroup(); }
  save();
});
$('settings').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.stamp) { S.settings.stamp[b.dataset.stamp] = !S.settings.stamp[b.dataset.stamp]; save(); renderSettings(); }
  if (b.dataset.corner) { S.settings.wmCorner = b.dataset.corner; save(); renderSettings(); }
  if (b.id === 's-qr') $('b-qr').click();
  if (b.id === 's-out') {
    try {
      const tree = await N.pickFolder('output'); if (!tree) return;
      let name = tree; try { name = await N.folderName(tree); } catch (x) {}
      S.settings.output = { tree, name }; save(); renderSettings();
    } catch (x) { ui.toast(x.message); }
  }
});

// ---------- start ----------
const editor = createEditor(ui);
onNative('resume', () => { if (S.settings.sources.length) rescan(true); });
onNative('pause', () => save(true));
stats();
ui.showView('building');
if (S.settings.sources.length) setTimeout(() => rescan(true), 800);
