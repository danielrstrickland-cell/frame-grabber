// "Prepare all videos" (PrepService.java) and single playback copies from the editor (Bridge.makeProxy).
// On the PC only videos this computer's player can't show get a copy. Copies go to proxy/<id>_<mode>.part.mp4
// and are renamed when whole, so a copy cut short is never mistaken for a good one.
'use strict';
const fs = require('fs');
const path = require('path');
const ff = require('./ff');

const safe = s => String(s == null ? 'x' : s).replace(/[^A-Za-z0-9_.-]/g, '_');
const MIN_FREE = 1.5e9;

class Prep {
  constructor(ctx) {
    this.ctx = ctx; // { filesDir, event(name, data), webCaps(), freeBytes() }
    this.queue = []; this.running = false; this.stopAsked = false;
    this.total = 0; this.made = 0; this.skipped = 0; this.failed = 0;
    this.nowName = ''; this.nowSid = ''; this.pct = 0; this.endNote = '';
    this.results = {};
    this.waiting = new Map(); // sid -> [callbacks] for copies asked for by the editor
    this.handle = null;
    this.learned = {};
    try { this.learned = JSON.parse(fs.readFileSync(path.join(ctx.filesDir, 'speeds.json'), 'utf8')); } catch (e) {}
  }
  dir() { return path.join(this.ctx.filesDir, 'proxy'); }

  async status() {
    let used = 0; const files = [], sizes = {};
    try {
      for (const n of fs.readdirSync(this.dir())) {
        const s = fs.statSync(path.join(this.dir(), n)).size; used += s;
        if (s > 20000 && !n.includes('.part.')) { files.push(n); sizes[n] = s; }
      }
    } catch (e) {}
    return {
      running: this.running, total: this.total, made: this.made, skipped: this.skipped, failed: this.failed, left: this.queue.length,
      name: this.nowName, pct: this.pct, note: this.endNote, results: JSON.parse(JSON.stringify(this.results)),
      used, free: await this.ctx.freeBytes(), files, sizes, notif: true, alive: true, learned: this.learned,
    };
  }
  tell() { this.status().then(s => this.ctx.event('prep', s)).catch(() => {}); }

  remember(p, mode, ms) {
    if (!p || !p.duration || !ms) return;
    const short = Math.min(p.width || 0, p.height || 0);
    const kind = `PC ${short >= 2000 ? '4K' : short >= 1000 ? '1080p' : 'small'} ${p.fps >= 50 ? '60fps' : '30fps'} to ${mode === '720' ? '720p' : '1080p'}${mode === '1080' ? '' : ' 30fps'}`;
    const speed = (ms / p.duration).toFixed(1);
    this.learned[kind] = { way: ff.last, test: `${ff.last}: ${speed}x the length of the video`, speed };
    try { fs.writeFileSync(path.join(this.ctx.filesDir, 'speeds.json'), JSON.stringify(this.learned)); } catch (e) {}
    this.ctx.log && this.ctx.log(`copy ${kind}: ${speed}x the length with ${ff.last}`);
  }
  forget() { this.learned = {}; try { fs.unlinkSync(path.join(this.ctx.filesDir, 'speeds.json')); } catch (e) {} }

  /** One copy; resolves the rel path. Shared by the queue and the editor. */
  async makeOne(uri, sid, mode, onPct, handle) {
    const out = path.join(this.dir(), sid + '.mp4'), work = path.join(this.dir(), sid + '.part.mp4');
    fs.mkdirSync(this.dir(), { recursive: true });
    try { fs.unlinkSync(work); } catch (e) {}
    const t0 = Date.now();
    let p = null; try { p = await ff.probe(uri); } catch (e) {}
    try {
      await ff.copy(uri, work, mode === 'm3' ? '1080' : mode, onPct, handle);
      if (!fs.existsSync(work) || fs.statSync(work).size <= 20000) throw new Error('the copy came out empty');
      try { fs.rmSync(out, { force: true }); } catch (e) {}
      fs.renameSync(work, out);
      this.remember(p, mode, Date.now() - t0);
      return 'proxy/' + sid + '.mp4';
    } catch (e) { try { fs.unlinkSync(work); } catch (x) {} throw e; }
  }

  /** The editor's copy of one video (Bridge.makeProxy): reuses a finished copy, joins one being made. */
  makeProxy(uri, id, mode) {
    mode = mode || '1080';
    const sid = safe(id) + '_' + safe(mode), out = path.join(this.dir(), sid + '.mp4');
    return new Promise((resolve, reject) => {
      const cb = { resolve, reject };
      if (!this.waiting.has(sid) && fs.existsSync(out) && fs.statSync(out).size > 20000) return resolve({ rel: 'proxy/' + sid + '.mp4' });
      if (this.waiting.has(sid)) { this.waiting.get(sid).push(cb); return; }
      // the queue is on this very video: hear from it
      if (this.running && this.nowSid === sid) { this.waiting.set(sid, [cb]); this.joinNow = sid; return; }
      // in the queue but not started: take it out, the editor makes it now
      this.queue = this.queue.filter(j => !(safe(j.id) + '_' + safe(j.mode || 's1080') === sid));
      this.waiting.set(sid, [cb]);
      this.makeOne(uri, sid, mode, pct => this.ctx.event('proxy', { id: sid, pct }))
        .then(rel => { const ws = this.waiting.get(sid) || []; this.waiting.delete(sid); ws.forEach(w => w.resolve({ rel, how: ff.last })); })
        .catch(e => { const ws = this.waiting.get(sid) || []; this.waiting.delete(sid); ws.forEach(w => w.reject(e)); });
    });
  }

  async start(jobs) {
    if (this.running) {
      const have = new Set(this.queue.map(j => j.id));
      jobs.forEach(j => { if (!have.has(j.id)) { this.queue.push(j); this.total++; } });
      return this.status();
    }
    Object.assign(this, { queue: jobs.slice(), running: true, stopAsked: false, total: jobs.length, made: 0, skipped: 0, failed: 0, endNote: '', results: {} });
    this.loop();
    return this.status();
  }
  async stop() {
    this.stopAsked = true; this.queue = [];
    if (this.handle && this.handle.kill) this.handle.kill();
    this.endNote = 'Stopped';
    return this.status();
  }

  async loop() {
    const caps = this.ctx.webCaps();
    while (!this.stopAsked && this.queue.length) {
      const j = this.queue.shift();
      const id = j.id, mode = j.mode || 's1080', name = j.name || '';
      const sid = safe(id) + '_' + safe(mode), rel = 'proxy/' + sid + '.mp4', out = path.join(this.ctx.filesDir, rel);
      this.nowName = name; this.nowSid = sid; this.pct = 0; this.tell();
      const res = { mode };
      try {
        if (fs.existsSync(out) && fs.statSync(out).size > 20000) { res.rel = rel; }
        else if (this.waiting.has(sid)) res.skip = 'already being made';
        else {
          const p = await ff.probe(j.uri, caps);
          res.probe = p;
          if (!j.force && !p.needsCopy) res.skip = 'plays as it is';
          else if (await this.ctx.freeBytes() < MIN_FREE) { this.endNote = 'Stopped: this computer is nearly out of space'; this.stopAsked = true; this.queue = []; res.err = 'storage is nearly full'; }
          else {
            this.handle = {};
            let lastNote = 0;
            res.rel = await this.makeOne(j.uri, sid, mode, pct => {
              this.pct = pct;
              if (Date.now() - lastNote < 1500) return; lastNote = Date.now();
              this.ctx.event('proxy', { id: sid, pct }); this.tell();
            }, this.handle);
            res.how = ff.last;
          }
        }
      } catch (e) {
        if (!(this.stopAsked && e.message === 'STOPPED')) res.err = String(e.message || e);
      }
      this.handle = null;
      if (res.rel) this.made++; else if (res.skip) this.skipped++; else if (res.err) this.failed++;
      if (res.rel || res.skip || res.err) this.results[id] = res;
      const ws = this.waiting.get(sid);
      if (ws && this.joinNow === sid) {
        this.waiting.delete(sid); this.joinNow = null;
        ws.forEach(w => res.rel ? w.resolve({ rel: res.rel, how: res.how }) : w.reject(new Error(res.err || res.skip || 'stopped')));
      }
      this.pct = 0; this.tell();
    }
    this.running = false; this.nowName = ''; this.nowSid = '';
    if (!this.endNote) this.endNote = `Videos are ready · ${this.made} copied, ${this.skipped} didn't need one${this.failed ? ', ' + this.failed + ' failed' : ''}`;
    this.tell();
  }

  /** Deletes copies of these videos; a copy being written is left alone. */
  del(ids) {
    let freed = 0;
    let fsn = []; try { fsn = fs.readdirSync(this.dir()); } catch (e) {}
    ids.forEach(id => {
      const pre = safe(id) + '_';
      fsn.forEach(n => {
        if (!n.startsWith(pre) || n.includes('.part.')) return;
        const f = path.join(this.dir(), n);
        try { const s = fs.statSync(f).size; fs.unlinkSync(f); freed += s; } catch (e) {}
      });
    });
    return freed;
  }
  clear() {
    let freed = 0;
    try { for (const n of fs.readdirSync(this.dir())) { if (n.includes('.part.') && this.running) continue; const f = path.join(this.dir(), n); try { const s = fs.statSync(f).size; fs.unlinkSync(f); freed += s; } catch (e) {} } } catch (e) {}
    return freed;
  }
}

module.exports = { Prep, safe };
