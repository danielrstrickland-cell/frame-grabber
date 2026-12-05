// As-built PDF, quantities sheet (CSV) and elevation drawings, built from the repairs.
import { S, save, esc, fmtDay, queueDrive, stagesList, stageIdx, repairColor, codeOf, sizeText, qtyFor, round2, unitNum, FLOORS, balconyFor, stackOf, floorOf } from './state.js';
import { N } from './native.js';
import { DROPS, dropWall, FLOOR_H } from './plan.js';

const SURF = { floor: 'Balcony floor', soffit: 'Soffit', edge: 'Slab edge', railing: 'Railing', sideL: 'Left side wall', sideR: 'Right side wall', wall: 'Wall', slider: 'Slider', window: 'Window' };
const live = () => Object.values(S.repairs).filter(r => !r.deleted);
const byNum = (a, b) => String(a.drop).localeCompare(String(b.drop), undefined, { numeric: true }) || (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0);
const dropsAll = () => Object.keys(DROPS).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

function totals(list) {
  const t = {};
  list.forEach(r => {
    const c = codeOf(r.item), k = c ? c.id : 'other:' + (r.type || 'Other');
    const e = t[k] = t[k] || { type: c ? c.name : (r.type || 'Other'), unit: c ? c.unit : '', qty: 0, count: 0 };
    e.count++; e.qty += +(qtyFor(r) || r.fieldQty || 0);
  });
  return Object.values(t).map(e => ({ ...e, qty: round2(e.qty) })).sort((a, b) => a.type.localeCompare(b.type));
}

async function deliver(rel, name, mime, folders, ui) {
  if (S.settings.output) { try { await N.exportFile(S.settings.output.tree, folders, name, rel, mime); } catch (e) { ui.toast('Saved in the app, not your folder: ' + e.message); } }
  try { await queueDrive(rel, name, mime, folders); } catch (e) {}
}

/** scope: {drop} | {unit} | {} for the whole building */
export async function asBuilt(ui, scope = {}) {
  let list = live();
  if (scope.drop) list = list.filter(r => String(r.drop) === String(scope.drop));
  if (scope.unit) list = list.filter(r => r.unit === scope.unit);
  if (!list.length) { ui.toast('No repairs there yet'); return; }
  list.sort(byNum);
  const ST = stagesList();
  const title = scope.unit ? 'Unit ' + scope.unit : scope.drop ? 'Drop ' + scope.drop : 'All drops';
  const data = {
    title, scope: title, company: S.settings.company, address: S.settings.address, inspector: S.settings.inspector, date: fmtDay(Date.now()),
    stages: ST.map(s => s[1]), totals: totals(list),
    repairs: list.map(r => {
      const c = codeOf(r.item), i = stageIdx(r);
      return {
        no: '#' + (r.num || '?') + (r.sub || ''), code: c ? (c.code || c.id) : '', type: c ? c.name : (r.type || 'Repair'),
        where: [r.unit ? 'Unit ' + r.unit : '', r.drop ? 'Drop ' + r.drop : '', r.pos ? SURF[r.pos.s] || r.pos.s : '', r.where].filter(Boolean).join(' · '),
        stage: i < 0 ? 'Not started' : ST[i][1], color: repairColor(r),
        dates: ST.filter(([k]) => r.st && r.st[k]).map(([k, n]) => [n, r.st[k].date || '']),
        size: [sizeText(r), qtyFor(r) ? round2(qtyFor(r)) + ' ' + (c ? c.unit : '') : r.fieldQty ? r.fieldQty + ' ' + (c ? c.unit : '') : ''].filter(Boolean).join(' · '),
        notes: [r.prev ? "Previous contractor's repair." : '', r.notes].filter(Boolean).join(' '), photos: r.photos || {},
      };
    }),
  };
  const rel = await N.asBuiltPdf(data);
  const name = 'AsBuilt_' + title.replace(/\s+/g, '') + '.pdf';
  await deliver(rel, name, 'application/pdf', ['As-builts'], ui);
  ui.toast('As-built ready: ' + title);
  N.openFile(rel, 'application/pdf');
}

export async function quantities(ui) {
  const list = live().sort(byNum);
  if (!list.length) { ui.toast('No repairs yet'); return; }
  const ST = stagesList();
  const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const rows = [['Drop', 'Repair', 'Unit', 'Code', 'Type', 'Where', 'Length ft', 'Width ft', 'Depth in', 'Count', 'Quantity', 'Unit of measure', 'Stage'].concat(ST.map(s => s[1] + ' date')).map(q).join(',')];
  list.forEach(r => {
    const c = codeOf(r.item), d = r.dims || {}, i = stageIdx(r);
    rows.push([r.drop, '#' + r.num + (r.sub || ''), r.unit, c ? (c.code || c.id) : '', c ? c.name : r.type, [r.pos ? SURF[r.pos.s] : '', r.where].filter(Boolean).join(' · '),
      d.L || '', d.W || '', d.D || '', d.count || '', qtyFor(r) ? round2(qtyFor(r)) : r.fieldQty || '', c ? c.unit : '', i < 0 ? 'Not started' : ST[i][1]]
      .concat(ST.map(([k]) => r.st && r.st[k] ? r.st[k].date || '' : '')).map(q).join(','));
  });
  rows.push('');
  rows.push(['Totals', '', '', '', 'Type', '', '', '', '', 'Count', 'Quantity', 'Unit of measure'].map(q).join(','));
  totals(list).forEach(t => rows.push(['', '', '', '', t.type, '', '', '', '', t.count, t.qty, t.unit].map(q).join(',')));
  const rel = await N.writeText('sheets/La Palma repair quantities.csv', rows.join('\r\n'));
  await deliver(rel, 'La Palma repair quantities.csv', 'text/csv', ['As-builts'], ui);
  ui.toast('Quantities sheet saved (opens in Sheets or Excel)');
  N.openFile(rel, 'text/csv');
}

/** Elevation of each drop's wall: units, balconies, and repairs numbered to a key. */
export function elevationData(drops) {
  return drops.map(drop => {
    const w = dropWall(drop); if (!w) return null;
    const map = S.stackMap[drop], stacks = map && map.stacks && map.stacks.length ? map.stacks : [];
    const n = Math.max(1, stacks.length), units = [], reps = [], key = [];
    let no = 0;
    // seen from outside, does the plan's a→b run left to right? If not, mirror it.
    const flip = (w.ux * w.nz - w.uz * w.nx) < 0;
    stacks.forEach((st, k) => {
      let x0 = w.len * k / n, x1 = w.len * (k + 1) / n;
      if (flip) { const t = x0; x0 = w.len - x1; x1 = w.len - t; }
      for (let f = 1; f <= FLOORS; f++) {
        const u = unitNum(f, st), b = balconyFor(u, drop);
        const bw = b ? Math.min(+b.width || 14, x1 - x0) : x1 - x0, bx0 = (x0 + x1) / 2 - bw / 2;
        units.push({ floor: f, unit: u, x0: bx0, x1: bx0 + bw, balcony: b ? { depth: +b.depth || 6, rail: +b.rail || 42, slab: +b.slab || 8, sides: b.sides || 'both', sideThick: +b.sideThick || 6, sliders: +b.sliders || 2 } : null });
        live().filter(r => r.unit === u && String(r.drop || drop) === String(drop)).sort((a, b2) => (parseInt(a.num, 10) || 0) - (parseInt(b2.num, 10) || 0)).forEach(r => {
          no++;
          const p = r.pos && r.pos.p, s = r.pos && r.pos.s, base = (f - 1) * FLOOR_H, slab = (b ? +b.slab || 8 : 8) / 12;
          let x = bx0 + bw / 2, y = base + 4, hidden = false;
          if (p) {
            x = bx0 + Math.max(0, Math.min(bw, s === 'sideL' ? 0 : s === 'sideR' ? bw : p[0]));
            y = s === 'soffit' ? base + FLOOR_H - slab : s === 'floor' ? base : base + p[1];
            hidden = s === 'soffit' || s === 'floor';
          }
          const d = r.dims || {}, L = +d.L || 0, W = +d.W || 0;
          const c = codeOf(r.item), i = stageIdx(r), ST = stagesList();
          reps.push({ n: no, x, y, w: L || 1, h: hidden ? .4 : (W || (L ? .3 : 1)), kind: L && !W ? 'line' : p || L ? 'area' : 'point', hidden, color: repairColor(r) });
          key.push({ n: no, color: repairColor(r), text: `#${r.num}${r.sub || ''} Unit ${u} · ${c ? c.name : r.type || 'Repair'} · ${[sizeText(r), i < 0 ? 'Not started' : ST[i][1], r.pos ? SURF[s] : ''].filter(Boolean).join(' · ')}` });
        });
      }
    });
    return { drop, widthFt: Math.round(w.len * 10) / 10, floors: FLOORS, floorH: FLOOR_H, units, repairs: reps, key };
  }).filter(Boolean);
}

export async function elevations(ui, drops, mode) {
  const ds = drops && drops.length ? drops : dropsAll().filter(d => S.stackMap[d]);
  const go = async m => {
    const data = { company: S.settings.company, address: S.settings.address, date: fmtDay(Date.now()), mode: m, drops: elevationData(ds) };
    const rel = await N.elevationPdf(data);
    const name = (ds.length === 1 ? 'Elevation_Drop' + ds[0] : 'Elevations') + (m === 'fit' ? '_letter' : '_11x17') + '.pdf';
    await deliver(rel, name, 'application/pdf', ['As-builts', 'Elevations'], ui);
    return rel;
  };
  const m = mode || S.settings.elevMode || 'both';
  if (m === 'both') {
    ui.modal(`<h3>Elevation format</h3><p>To scale on 11x17 (1/8" = 1'), or fit to letter with a scale bar.</p>
      <div class="bar"><span class="grow"></span><button data-f="fit">Letter, fit</button><button class="go" data-f="scale">11x17 to scale</button></div>`, async e => {
      const b = e.target.closest('[data-f]'); if (!b) return; ui.closeModal();
      try { const rel = await go(b.dataset.f); ui.toast('Elevations ready'); N.openFile(rel, 'application/pdf'); } catch (x) { ui.toast('Could not draw them: ' + x.message); }
    });
    return;
  }
  try { const rel = await go(m); ui.toast('Elevations ready'); N.openFile(rel, 'application/pdf'); } catch (x) { ui.toast('Could not draw them: ' + x.message); }
}
