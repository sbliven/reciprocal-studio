// Real-space inset: the selected component's cell (in-plane transform only,
// projected along z) with its motif drawn as coloured discs. Elements can be
// dragged; positions are written back as fractional (periodic) or Cartesian
// coordinates. For quasicrystals and single particles only the motif is drawn.

import { getModule } from '../modules/index.js';
import { DEG } from '../util/math.js';

function inPlane(tr) {
  const c = Math.cos(tr.rotZ * DEG), s = Math.sin(tr.rotZ * DEG);
  // Rz · Aff, 2×2 part (tilts are 3D and ignored here)
  return [c * tr.scaleX, c * tr.shear - s * tr.scaleY, s * tr.scaleX, s * tr.shear + c * tr.scaleY];
}
const m2 = (M, v) => [M[0] * v[0] + M[1] * v[1], M[2] * v[0] + M[3] * v[1]];
const inv2 = (M) => { const d = M[0] * M[3] - M[1] * M[2] || 1e-9; return [M[3] / d, -M[1] / d, -M[2] / d, M[0] / d]; };

export class Inset {
  constructor(ctx, canvas) {
    this.ctx = ctx;
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.geom = null;
    this.drag = null;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
    this.draw();
  }

  /** Geometry of the selected component in the evaluated state. */
  compute(s) {
    const i = Math.min(this.ctx.ui.tab, s.components.length - 1);
    const comp = s.components[i];
    const mod = getModule('structure', comp.type);
    const M = inPlane(comp.transform);
    let a2 = null, b2 = null, c2 = null, cellM = null;
    if (mod.motif === 'fractional') {
      const A = mod.cell(comp.params[comp.type]);
      a2 = m2(M, [A[0], A[3]]); b2 = m2(M, [A[1], A[4]]); c2 = m2(M, [A[2], A[5]]);
      cellM = [a2[0], b2[0], a2[1], b2[1]];
    }
    const pos = comp.motif.map((e) => (cellM ? [e.x * a2[0] + e.y * b2[0] + e.z * c2[0], e.x * a2[1] + e.y * b2[1] + e.z * c2[1]] : m2(M, [e.x, e.y])));
    // bounds
    const pts = [];
    if (cellM) {
      for (const n of [-1, 2]) for (const m of [-1, 2]) pts.push([n * a2[0] + m * b2[0], n * a2[1] + m * b2[1]]);
    } else {
      pos.forEach((p) => pts.push(p));
      pts.push([0, 0]);
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const pad = cellM ? 0.04 : 0.35;
    const span = Math.max(x1 - x0, y1 - y0, 0.5) * (1 + 2 * pad);
    const W = this.canvas.width, H = this.canvas.height;
    const sc = Math.min(W, H) / span;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const toPx = (p) => [W / 2 + (p[0] - cx) * sc, H / 2 - (p[1] - cy) * sc];
    const fromPx = (q) => [cx + (q[0] - W / 2) / sc, cy - (q[1] - H / 2) / sc];
    return { i, comp, mod, M, a2, b2, c2, cellM, pos, sc, toPx, fromPx };
  }

  draw() {
    const app = this.ctx.app;
    const s = app.evaluated;
    const vis = !!(s && s.view.inset);
    this.canvas.hidden = !vis;
    if (!vis || !this.canvas.width) return;
    const g = this.g, W = this.canvas.width, H = this.canvas.height, d = this.dpr || 1;
    const geo = (this.geom = this.compute(s));
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(14,14,16,0.78)';
    g.beginPath();
    g.roundRect ? g.roundRect(0, 0, W, H, 10 * d) : g.rect(0, 0, W, H);
    g.fill();
    g.save();
    g.beginPath(); g.rect(0, 0, W, H); g.clip();
    const { toPx, a2, b2, cellM, pos, comp, sc } = geo;
    if (cellM) {
      g.lineWidth = 1 * d;
      for (let n = -1; n <= 2; n++) for (let m = -1; m <= 2; m++) {
        const o = [n * a2[0] + m * b2[0], n * a2[1] + m * b2[1]];
        const p0 = toPx(o), pa = toPx([o[0] + a2[0], o[1] + a2[1]]), pb = toPx([o[0] + b2[0], o[1] + b2[1]]);
        g.strokeStyle = 'rgba(236,230,220,0.16)';
        g.beginPath(); g.moveTo(...p0); g.lineTo(...pa); g.moveTo(...p0); g.lineTo(...pb); g.stroke();
      }
      // the reference cell, lattice vectors a and b
      const o = toPx([0, 0]), pa = toPx(a2), pb = toPx(b2), pab = toPx([a2[0] + b2[0], a2[1] + b2[1]]);
      g.strokeStyle = 'rgba(236,230,220,0.55)';
      g.beginPath(); g.moveTo(...o); g.lineTo(...pa); g.lineTo(...pab); g.lineTo(...pb); g.closePath(); g.stroke();
      g.strokeStyle = '#f0a35e'; g.lineWidth = 2 * d;
      g.beginPath(); g.moveTo(...o); g.lineTo(...pa); g.moveTo(...o); g.lineTo(...pb); g.stroke();
      g.fillStyle = '#f0a35e'; g.font = `${12 * d}px "Instrument Sans", system-ui, sans-serif`;
      g.fillText('a', pa[0] + 4 * d, pa[1] + 4 * d); g.fillText('b', pb[0] + 4 * d, pb[1] - 4 * d);
    } else {
      const o = toPx([0, 0]);
      g.strokeStyle = 'rgba(236,230,220,0.3)'; g.lineWidth = 1 * d;
      g.beginPath(); g.moveTo(o[0] - 6 * d, o[1]); g.lineTo(o[0] + 6 * d, o[1]); g.moveTo(o[0], o[1] - 6 * d); g.lineTo(o[0], o[1] + 6 * d); g.stroke();
    }
    const radius = (e) => Math.min(Math.max((e.shape === 'point' ? 0.03 : e.size * 1.6) * sc, 3.5 * d), 22 * d);
    const colour = (e, a) => {
      const c = e.color.map((x) => Math.round(Math.min(1, x) * 255));
      const lum = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
      const k = lum < 60 ? 80 - lum : 0; // keep dark colours visible
      return `rgba(${c[0] + k},${c[1] + k},${c[2] + k},${a})`;
    };
    const copies = cellM ? [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]] : [];
    comp.motif.forEach((e, j) => {
      for (const [n, m] of copies) {
        const p = toPx([pos[j][0] + n * a2[0] + m * b2[0], pos[j][1] + n * a2[1] + m * b2[1]]);
        g.fillStyle = colour(e, 0.3);
        g.beginPath(); g.arc(p[0], p[1], radius(e), 0, Math.PI * 2); g.fill();
      }
    });
    comp.motif.forEach((e, j) => {
      const p = toPx(pos[j]);
      const r = radius(e);
      g.beginPath(); g.arc(p[0], p[1], r, 0, Math.PI * 2);
      if (e.w < 0) { g.strokeStyle = colour(e, 1); g.lineWidth = 2 * d; g.stroke(); } else { g.fillStyle = colour(e, 0.95); g.fill(); }
      if (j === this.ctx.ui.motifSel) {
        g.strokeStyle = '#ece6dc'; g.lineWidth = 1.5 * d;
        g.beginPath(); g.arc(p[0], p[1], r + 3 * d, 0, Math.PI * 2); g.stroke();
      }
    });
    g.restore();
  }

  local(e) {
    const r = this.canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * this.canvas.width, ((e.clientY - r.top) / r.height) * this.canvas.height];
  }

  down(e) {
    if (!this.geom) return;
    e.preventDefault();
    e.stopPropagation();
    const q = this.local(e);
    const geo = this.geom;
    let best = -1, bd = Infinity;
    geo.pos.forEach((p, j) => {
      const pp = geo.toPx(p);
      const dd = Math.hypot(pp[0] - q[0], pp[1] - q[1]);
      if (dd < bd) { bd = dd; best = j; }
    });
    if (best < 0 || bd > 28 * (this.dpr || 1)) return;
    const { store, ui, app } = this.ctx;
    const base = store.state.components[geo.i].motif[best];
    const ev = geo.comp.motif[best];
    this.drag = { j: best, i: geo.i, dx: ev.x - base.x, dy: ev.y - base.y, changedSel: ui.motifSel !== best };
    ui.motifSel = best;
    this.canvas.setPointerCapture(e.pointerId);
    store.checkpoint(store.uniqueTag('inset-drag'));
    app.setInteracting(true);
  }

  move(e) {
    if (!this.drag) return;
    const geo = this.geom;
    const p = geo.fromPx(this.local(e));
    const { i, j, dx, dy } = this.drag;
    const el = this.ctx.store.state.components[i].motif[j];
    let x, y;
    if (geo.cellM) {
      // remove the z contribution, then invert the in-plane cell matrix
      const ez = this.ctx.app.evaluated.components[i].motif[j].z;
      const f = m2(inv2(geo.cellM), [p[0] - ez * geo.c2[0], p[1] - ez * geo.c2[1]]);
      [x, y] = f;
    } else {
      [x, y] = m2(inv2(geo.M), p);
    }
    const r4 = (v) => Math.round(v * 1e4) / 1e4;
    this.ctx.store.update(() => { el.x = r4(x - dx); el.y = r4(y - dy); }, { record: false, structural: false });
  }

  up() {
    if (!this.drag) return;
    const changed = this.drag.changedSel;
    this.drag = null;
    this.ctx.app.setInteracting(false);
    if (changed) this.ctx.rebuild();
  }
}

