// fg-48 realism: a bake worker. The page starts one per spare processor core (see rbaker.js) and hands each a share of the work.
import { buildModel } from './rmodel.js';
import { makeSky, skyRows } from './rsky.js';
import { occluders, bakeShare, bakeTiles, QUALITY } from './rbake.js';

let last = null; // the model and its search tree are kept between the quick and the full pass
self.onmessage = e => {
  const m = e.data;
  try {
    if (m.type === 'unit') {
      const key = JSON.stringify(m.opts);
      if (!last || last.key !== key) { const model = buildModel(m.opts); last = { key, model, ctx: occluders(model) }; }
      const r = bakeShare(last.model, last.ctx, makeSky(m.sky), QUALITY[m.quality] || QUALITY.full, m.part, m.of, f => self.postMessage({ id: m.id, type: 'tick', f }));
      r.tris = last.ctx.tris; r.bvhMs = last.ctx.bvhMs;
      self.postMessage({ id: m.id, type: 'done', r }, [...r.maps.flatMap(x => [x.ind.buffer, x.vis.buffer]), ...r.verts.map(x => x.data.buffer)]);
    } else if (m.type === 'sky') {
      const data = skyRows(makeSky(m.sky), m.w, m.h, m.y0, m.y1);
      self.postMessage({ id: m.id, type: 'done', r: { data, y0: m.y0 } }, [data.buffer]);
    } else if (m.type === 'tiles') {
      const skies = {};
      const out = bakeTiles(m.jobs, s => skies[s.elev + '_' + s.azim] = skies[s.elev + '_' + s.azim] || makeSky(s), f => self.postMessage({ id: m.id, type: 'tick', f }));
      self.postMessage({ id: m.id, type: 'done', r: { out } }, out.map(x => x.buffer));
    } else if (m.type === 'ping') self.postMessage({ id: m.id, type: 'done', r: {} });
  } catch (x) { self.postMessage({ id: m.id, type: 'fail', err: String(x && x.message || x) }); }
};
