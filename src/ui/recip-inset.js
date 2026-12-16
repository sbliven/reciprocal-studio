// Reciprocal-space inset (bottom right of the image): the reciprocal axes a*, b*, c* of every
// component (the selected one bold), the lattice nearby (nodes, or rods along an axis with N = 1),
// the surface the image samples (exactly the visible region; one patch per channel when there is
// chromatic dispersion) and the lattice elements on it, glowing. Canvas2D with its own
// orthographic camera; the geometry is src/physics/recip.js.
//   drag                orbits the inset camera (no state change)
//   shift-drag, or drag in "Rotate crystal" mode: turns the selected component like a trackball,
//                       writing its orientation angles (one undo step per drag)
//   tap / click         larger view; tap again or Escape to return
//   keys (focused)      B beam view, S side, I iso, R rotate mode, arrows orbit, Enter larger, Escape back
// Whether it is shown is a preference (localStorage), not part of the sketch. Exports render
// offscreen from the state alone, so no inset ever appears in them.

import { buildScene, patchExtent, orientationMatrix, orientationAngles, axisAngle } from '../physics/recip.js';
import { buildFrame } from '../engine/frame.js';
import { evaluate, isAnimated, morphActive, normalizeState } from '../state.js';
import { prefs } from '../store/workspace.js';
import { mul, mulVec, transpose, rotX, rotY, DEG, clamp } from '../util/math.js';
import { h } from './dom.js';

const PREF = 'recipInset';
const AXIS = ['#ff7a2f', '#7ef0c0', '#4a8cff']; // a*, b*, c*: away from the R/G/B channel hues
const CHAN = ['255,96,80', '96,232,120', '96,140,255']; // channel tints (dispersion)
const BONE = '236,230,220';
const CAMERAS = { beam: [0, 0], side: [90, 0], iso: [-38, 24] }; // [azimuth, elevation] about the image frame
const FONT = '"Instrument Sans", system-ui, sans-serif';

const wrap180 = (a) => a - 360 * Math.round(a / 360);
const r4 = (v) => Math.round(v * 1e4) / 1e4;

export class RecipInset {
  constructor(ctx, box) {
    this.ctx = ctx;
    this.box = box;
    this.canvas = box.querySelector('canvas');
    this.g = this.canvas.getContext('2d');
    this.cam = { azim: CAMERAS.iso[0], elev: CAMERAS.iso[1], zoom: 1, preset: 'iso' };
    this.rotate = false; // "Rotate crystal" mode
    this.big = false;
    this.visible = prefs.get(PREF, true) !== false;
    this.stats = { draws: 0, builds: 0 };
    this.scene = null;
    this.sceneKey = '';
    this.drawKey = '';
    this.extentKey = '';
    this.extent = 0;
    this.drag = null;
    this.tween = 0;
    this.buildBar();
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.down(e));
    c.addEventListener('pointermove', (e) => this.move(e));
    c.addEventListener('pointerup', (e) => this.up(e));
    c.addEventListener('pointercancel', (e) => this.up(e, true));
    c.addEventListener('keydown', (e) => this.key(e));
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.cam.zoom = clamp(this.cam.zoom * Math.exp(-e.deltaY * (e.deltaMode ? 16 : 1) * 0.0015), 0.4, 8);
      this.draw();
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.big && document.getElementById('overlay')?.hidden !== false) { this.setBig(false); }
    });
    new ResizeObserver(() => this.resize()).observe(box);
    this.box.hidden = !this.visible;
  }

  buildBar() {
    const cam = (id, label, title) => h('button', {
      type: 'button', class: 'rb', dataset: { cam: id }, title, 'aria-pressed': 'false',
      onclick: () => this.setCamera(id),
    }, label);
    this.rotBtn = h('button', {
      type: 'button', class: 'rb rot', 'aria-pressed': 'false', title: 'Drag turns the selected crystal (or shift-drag) (R)',
      onclick: () => this.setRotate(!this.rotate),
    }, 'Rotate', h('span', { class: 'long' }, ' crystal'));
    this.bar = h('div', { class: 'recip-bar', role: 'toolbar', 'aria-label': 'Reciprocal-space view' },
      cam('beam', 'Beam', 'Look along the beam, as the image does (B)'),
      cam('side', 'Side', 'Beam from left to right (S)'),
      cam('iso', 'Iso', 'Oblique view (I)'),
      this.rotBtn,
      h('button', { type: 'button', class: 'rb close', 'aria-label': 'Back to the small view', title: 'Back (Escape)', onclick: () => this.setBig(false) }, '×'),
    );
    this.box.append(this.bar);
    this.syncBar();
  }

  syncBar() {
    for (const b of this.bar.querySelectorAll('[data-cam]')) b.setAttribute('aria-pressed', String(b.dataset.cam === this.cam.preset));
    this.rotBtn.setAttribute('aria-pressed', String(this.rotate));
    this.box.classList.toggle('big', this.big);
    this.box.classList.toggle('rotating', this.rotate);
  }

  // ---- state of the inset (not of the sketch) ----------------------------------------------

  setVisible(v) {
    this.visible = !!v;
    prefs.set(PREF, this.visible);
    this.box.hidden = !this.visible;
    if (!this.visible) this.setBig(false);
    this.resize();
  }

  setBig(v) {
    if (this.big === !!v) return;
    this.big = !!v;
    this.syncBar();
    this.resize();
  }

  setRotate(v) { this.rotate = !!v; this.syncBar(); this.draw(); }

  /** Camera preset, eased (instant with reduced motion). */
  setCamera(id) {
    const to = CAMERAS[id];
    if (!to) return;
    this.cam.preset = id;
    this.syncBar();
    cancelAnimationFrame(this.tween);
    const from = [this.cam.azim, this.cam.elev];
    const da = wrap180(to[0] - from[0]), de = to[1] - from[1];
    const reduced = this.ctx.reducedMotion || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || (Math.abs(da) < 0.01 && Math.abs(de) < 0.01)) { this.cam.azim = to[0]; this.cam.elev = to[1]; this.draw(); return; }
    const t0 = performance.now(), T = 260;
    const step = (now) => {
      const f = Math.min(1, (now - t0) / T), e = f * f * (3 - 2 * f);
      this.cam.azim = from[0] + da * e; this.cam.elev = from[1] + de * e;
      this.draw();
      if (f < 1) this.tween = requestAnimationFrame(step);
    };
    this.tween = requestAnimationFrame(step);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    this.dpr = dpr;
    this.css = r.width;
    this.draw();
  }

  // ---- scene ------------------------------------------------------------------------------

  /** Largest patch extent over the loop, so the inset's scale holds still while parameters move. */
  stableExtent(W, H) {
    const st = this.ctx.store.state;
    const key = JSON.stringify([st.view, st.projection, st.lfo, st.morph.active ? st.morph : 0, st.motion.loop, W, H]);
    if (key === this.extentKey) return this.extent;
    this.extentKey = key;
    const L = Math.max(st.motion.loop, 1e-3);
    const moving = isAnimated(st) || morphActive(st);
    let e = 0;
    for (let i = 0; i < (moving ? 12 : 1); i++) {
      const s = evaluate(st, (i * L) / 12);
      e = Math.max(e, patchExtent(buildFrame({ ...s, components: [] }), W, H));
    }
    return (this.extent = e);
  }

  /** The scene for the current frame (rebuilt only when what it shows changed). */
  currentScene() {
    const { app, ui } = this.ctx;
    const ev = app.evaluated, frame = app.frame;
    if (!ev || !frame) return null;
    const W = app.canvas.width, H = app.canvas.height;
    const extent = this.stableExtent(W, H);
    const cells = (this.css || 200) < 96 ? 2.5 : 4; // a tiny inset shows fewer cells, larger
    const key = JSON.stringify([ev.view, ev.projection.type, ev.projection.params[ev.projection.type], ev.components, W, H, ui.tab, extent, cells]);
    if (key !== this.sceneKey || !this.scene) {
      this.scene = buildScene(frame, { width: W, height: H, selected: ui.tab, state: ev, extent, cells });
      this.sceneKey = key;
      this.stats.builds++;
    }
    return this.scene;
  }

  /** A scene as plain data (window.reciprocal.recipScene): the same builder at any time or state. */
  sceneData({ width, height, time, state, selected } = {}) {
    const { app, ui } = this.ctx;
    const st = state ? normalizeState(state) : this.ctx.store.state;
    const t = time ?? app.time;
    return buildScene(app.frameAt(t, st), {
      width: width || app.canvas.width, height: height || app.canvas.height,
      selected: selected ?? ui.tab, state: evaluate(st, t),
    });
  }

  info() {
    return {
      visible: this.visible, big: this.big, rotate: this.rotate, camera: { ...this.cam }, stats: { ...this.stats },
      size: [this.canvas.width, this.canvas.height],
    };
  }

  // ---- camera -----------------------------------------------------------------------------

  /** World (lab) → camera: rows are the screen's right, up and toward the viewer. */
  viewMatrix(sc) {
    return mul(mul(rotX(this.cam.elev * DEG), rotY(this.cam.azim * DEG)), transpose(sc.image));
  }

  // ---- drawing ----------------------------------------------------------------------------

  draw() {
    if (!this.visible) return;
    const W = this.canvas.width, H = this.canvas.height;
    if (W < 4 || !this.ctx.app.frame) return;
    // while the loop plays, rebuild at most ~30 times a second (a trailing draw catches up)
    const now = performance.now();
    if (this.ctx.app.playing && !this.drag && now - (this.lastDraw || 0) < 30) {
      if (!this.pending) this.pending = setTimeout(() => { this.pending = 0; this.draw(); }, 32);
      return;
    }
    this.lastDraw = now;
    let sc;
    try {
      sc = this.currentScene();
    } catch (e) {
      if (!this.warned) { this.warned = true; console.warn('Reciprocal-space inset:', e); }
      return;
    }
    if (!sc) return;
    const key = `${this.sceneKey}|${W}x${H}|${this.cam.azim}|${this.cam.elev}|${this.cam.zoom}|${this.rotate}|${this.big}`;
    if (key === this.drawKey) return;
    this.drawKey = key;
    this.stats.draws++;
    try {
      this.render(sc, W, H);
    } catch (e) {
      if (!this.warned) { this.warned = true; console.warn('Reciprocal-space inset:', e); }
    }
  }

  render(sc, W, H) {
    const g = this.g, d = this.dpr || 1;
    const css = W / d; // size in CSS px
    const small = css < 150, tiny = css < 96;
    const k = clamp(css / 210, 0.75, 1.6); // marks grow with the inset
    const M = this.viewMatrix(sc);
    const R = sc.radius;
    const pad = (tiny ? 6 : small ? 10 : 16) * d;
    const S = ((Math.min(W, H) / 2 - pad) / R) * this.cam.zoom;
    const cx = W / 2, cy = H / 2 + (small ? 0 : 4 * d);
    const P = (p) => {
      const x = M[0] * p[0] + M[1] * p[1] + M[2] * p[2], y = M[3] * p[0] + M[4] * p[1] + M[5] * p[2], z = M[6] * p[0] + M[7] * p[1] + M[8] * p[2];
      return [cx + S * x, cy - S * y, z];
    };
    const cue = (z) => 0.3 + 0.7 * clamp((z / R + 1) / 2, 0, 1); // far → dim
    const font = (px, w = 600) => `${w} ${px * d}px ${FONT}`;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(12,12,15,0.86)';
    g.beginPath();
    g.roundRect ? g.roundRect(0, 0, W, H, (this.big ? 12 : 10) * d) : g.rect(0, 0, W, H);
    g.fill();
    g.save();
    g.clip();
    g.lineCap = 'round';
    g.lineJoin = 'round';

    // decorations: spheres (silhouette circles)
    for (const dc of sc.deco) {
      if (dc.type !== 'sphere') continue;
      const c = P(dc.centre);
      g.strokeStyle = `rgba(${BONE},0.16)`;
      g.lineWidth = 1 * d;
      g.setLineDash([3 * d, 4 * d]);
      g.beginPath(); g.arc(c[0], c[1], dc.radius * S, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
    }

    // the surface: faint fill, wireframe (depth-bucketed), brighter outline. Beyond the view
    // radius it fades out (a radial gradient about the origin), so a large patch ends softly.
    const disp = sc.patches.length > 1;
    const o0 = P([0, 0, 0]);
    const fade = (rgb, a) => {
      const gr = g.createRadialGradient(o0[0], o0[1], 0, o0[0], o0[1], S * R * 1.4);
      gr.addColorStop(0, `rgba(${rgb},${a})`);
      gr.addColorStop(0.7, `rgba(${rgb},${a})`);
      gr.addColorStop(1, `rgba(${rgb},0)`);
      return gr;
    };
    for (const pt of sc.patches) {
      const tint = pt.channel === null ? BONE : CHAN[pt.channel];
      const G = pt.G, n = G * G;
      const xy = new Float64Array(3 * n);
      for (let k = 0; k < n; k++) { const p = P([pt.q[3 * k], pt.q[3 * k + 1], pt.q[3 * k + 2]]); xy[3 * k] = p[0]; xy[3 * k + 1] = p[1]; xy[3 * k + 2] = p[2]; }
      const ok = (k) => pt.mask[k];
      g.fillStyle = fade(tint, disp ? 0.03 : 0.06);
      g.beginPath();
      for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) {
        const a = j * G + i, b = a + 1, c = a + G + 1, e = a + G;
        if (!(ok(a) && ok(b) && ok(c) && ok(e))) continue;
        g.moveTo(xy[3 * a], xy[3 * a + 1]); g.lineTo(xy[3 * b], xy[3 * b + 1]); g.lineTo(xy[3 * c], xy[3 * c + 1]); g.lineTo(xy[3 * e], xy[3 * e + 1]); g.closePath();
      }
      g.fill();
      const every = Math.max(1, Math.round(((tiny || disp ? 4 : 2) * 16) / (G - 1)));
      const buckets = [[], [], []];
      const seg = (a, b) => {
        if (!(ok(a) && ok(b))) return;
        const z = (xy[3 * a + 2] + xy[3 * b + 2]) / 2;
        buckets[clamp(Math.floor(((z / R + 1) / 2) * 3), 0, 2)].push(a, b);
      };
      for (let j = 0; j < G; j += every) for (let i = 0; i < G - 1; i++) seg(j * G + i, j * G + i + 1);
      for (let i = 0; i < G; i += every) for (let j = 0; j < G - 1; j++) seg(j * G + i, (j + 1) * G + i);
      g.lineWidth = 1 * d;
      buckets.forEach((bk, bi) => {
        if (!bk.length) return;
        g.strokeStyle = fade(tint, (disp ? 0.2 : 0.14) + bi * 0.09);
        g.beginPath();
        for (let k = 0; k < bk.length; k += 2) { g.moveTo(xy[3 * bk[k]], xy[3 * bk[k] + 1]); g.lineTo(xy[3 * bk[k + 1]], xy[3 * bk[k + 1] + 1]); }
        g.stroke();
      });
      // outline: the edge of the visible region
      g.strokeStyle = fade(tint, disp ? 0.5 : 0.55);
      g.lineWidth = 1.25 * d;
      g.beginPath();
      const edge = [];
      for (let i = 0; i < G; i++) edge.push(i);
      for (let j = 1; j < G; j++) edge.push(j * G + G - 1);
      for (let i = G - 2; i >= 0; i--) edge.push((G - 1) * G + i);
      for (let j = G - 2; j >= 0; j--) edge.push(j * G);
      let pen = false;
      for (const k of edge) {
        if (!ok(k)) { pen = false; continue; }
        if (pen) g.lineTo(xy[3 * k], xy[3 * k + 1]); else g.moveTo(xy[3 * k], xy[3 * k + 1]);
        pen = true;
      }
      g.stroke();
    }

    // the beam axis through the origin (dashed), named where it leaves the view
    {
      const b = sc.lab.beam;
      const p0 = P(b.map((v) => -v * R)), p1 = P(b.map((v) => v * R));
      g.strokeStyle = `rgba(${BONE},0.24)`;
      g.lineWidth = 1 * d;
      g.setLineDash([2 * d, 3 * d]);
      g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke();
      g.setLineDash([]);
      if (!tiny && Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 0.5 * S * R) {
        this.arrow(P(b.map((v) => v * R * 0.78)), P(b.map((v) => v * R * 0.92)), `rgba(${BONE},0.45)`, 1 * d, 5 * d);
        this.label('beam', P(b.map((v) => v * R * 0.78)), P(b.map((v) => v * R * 0.92)), `rgba(${BONE},0.6)`, font(small ? 10 : 11, 500), false);
      }
    }

    // lattice: rods and nodes, back to front
    const sel = (ci) => sc.comps[ci]?.selected;
    const items = [];
    for (const r of sc.rods) { const a = P(r.a), b = P(r.b); items.push({ z: (a[2] + b[2]) / 2, rod: true, a, b, s: sel(r.comp) }); }
    for (const n of sc.nodes) { const p = P(n.q); items.push({ z: p[2], p, s: sel(n.comp), f: n.f2 }); }
    items.sort((x, y) => x.z - y.z);
    for (const it of items) {
      const dc = cue(it.z);
      if (it.rod) {
        g.strokeStyle = `rgba(${BONE},${(it.s ? 0.2 : 0.1) * dc})`;
        g.lineWidth = 1 * d;
        g.beginPath(); g.moveTo(it.a[0], it.a[1]); g.lineTo(it.b[0], it.b[1]); g.stroke();
      } else {
        g.fillStyle = `rgba(${BONE},${(it.s ? 0.75 : 0.4) * dc * (0.35 + 0.65 * Math.sqrt(it.f))})`;
        g.beginPath(); g.arc(it.p[0], it.p[1], (it.s ? 1.6 : 1.2) * d * k, 0, Math.PI * 2); g.fill();
      }
    }

    // glow where the lattice meets the surface
    g.globalCompositeOperation = 'lighter';
    const glow = (p, rgb, a, s) => {
      const r0 = 2.2 * k * d, r1 = 5 * k * d;
      g.fillStyle = `rgba(${rgb},${0.16 * a * (s ? 1 : 0.7)})`;
      g.beginPath(); g.arc(p[0], p[1], r1, 0, Math.PI * 2); g.fill();
      g.fillStyle = `rgba(${rgb},${0.9 * a})`;
      g.beginPath(); g.arc(p[0], p[1], r0 * (s ? 1 : 0.8), 0, Math.PI * 2); g.fill();
    };
    const WARM = '255,226,170';
    for (const n of sc.nodes) {
      const m = Math.max(...n.glow);
      if (m < 0.04) continue;
      const amp = 0.3 + 0.7 * Math.sqrt(n.f2);
      const p = P(n.q);
      if (!disp) glow(p, WARM, Math.min(1, n.glow[0]) * amp * (n.on ? 1 : 0.6), sel(n.comp));
      else n.glow.forEach((gv, c) => { if (gv >= 0.04) glow(p, CHAN[c], Math.min(1, gv) * amp, sel(n.comp)); });
    }
    for (const r of sc.rods) {
      for (const ht of r.hits) {
        const amp = 0.3 + 0.7 * Math.sqrt(ht.f2);
        glow(P(ht.q), ht.channel === null ? WARM : CHAN[ht.channel], amp, sel(r.comp));
      }
    }
    g.globalCompositeOperation = 'source-over';

    // decorations: arrows (k₀ from the sphere centre to the origin) and points
    const clipToView = (a, b) => { // move a towards b until it is inside the view sphere
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], la = Math.hypot(...a);
      if (la <= R * 1.02) return a;
      const L = Math.hypot(...ab) || 1, u = ab.map((v) => v / L);
      const bb = a[0] * u[0] + a[1] * u[1] + a[2] * u[2], cc = la * la - R * R, disc = bb * bb - cc;
      if (disc <= 0) return null;
      const s = -bb - Math.sqrt(disc);
      return s > 0 && s < L ? a.map((v, i) => v + u[i] * s) : null;
    };
    for (const dc of sc.deco) {
      if (dc.type === 'arrow') {
        const from = clipToView(dc.from, dc.to);
        if (!from) continue;
        this.arrow(P(from), P(dc.to), `rgba(${BONE},0.62)`, 1.3 * d, 6 * d);
        if (!tiny) this.label(dc.label, P(from), P(dc.to), `rgba(${BONE},0.8)`, font(small ? 10 : 11, 500), true);
      } else if (dc.type === 'point' && Math.hypot(...dc.q) <= R) {
        const p = P(dc.q), s = 3.5 * d;
        g.strokeStyle = `rgba(${BONE},0.6)`; g.lineWidth = 1.2 * d;
        g.beginPath(); g.moveTo(p[0] - s, p[1]); g.lineTo(p[0] + s, p[1]); g.moveTo(p[0], p[1] - s); g.lineTo(p[0], p[1] + s); g.stroke();
      }
    }

    // reciprocal axes: faint for the other components, bold and labelled for the selected one
    const order = sc.comps.map((c, i) => i).sort((a, b) => (sc.comps[a].selected ? 1 : 0) - (sc.comps[b].selected ? 1 : 0));
    const o = P([0, 0, 0]);
    for (const ci of order) {
      const c = sc.comps[ci];
      c.recip.forEach((v, i) => {
        const tip = P(v);
        if (c.selected) {
          g.globalAlpha = 1;
          this.arrow(o, tip, AXIS[i], 2.2 * Math.max(k, 1) * d, 6.5 * Math.max(k, 1) * d, true);
        } else {
          g.globalAlpha = 0.5;
          this.arrow(o, tip, AXIS[i], 1.2 * d, 4.5 * d);
        }
      });
      g.globalAlpha = 1;
    }
    const selc = sc.comps.find((c) => c.selected);
    if (selc && !tiny) {
      const placed = [];
      selc.recip.forEach((v, i) => this.label(selc.labels[i], o, P(v), AXIS[i], font(this.big ? 14 : small ? 11 : 12.5, 600), false, placed));
    }
    // origin
    g.fillStyle = `rgba(${BONE},0.95)`;
    g.beginPath(); g.arc(o[0], o[1], 2 * d, 0, Math.PI * 2); g.fill();

    // readout: beam direction in crystal coordinates and the orientation angles
    if (sc.zone && !tiny) {
      const z = sc.zone;
      const fs = this.big ? 13 : small ? 10 : 11;
      const lines = [`beam ∥ ${z.text}`];
      if (z.angles && !small) lines.push(`rot ${fmtA(z.angles[0])}  tilt ${fmtA(z.angles[1])}, ${fmtA(z.angles[2])}`);
      g.font = font(fs, 500);
      g.textBaseline = 'alphabetic';
      let y = H - (this.big ? 12 : 7) * d - (lines.length - 1) * fs * 1.3 * d;
      // soft scrim so the wireframe never runs through the text
      const top = y - fs * 1.6 * d;
      const scrim = g.createLinearGradient(0, top, 0, H);
      scrim.addColorStop(0, 'rgba(12,12,15,0)');
      scrim.addColorStop(0.45, 'rgba(12,12,15,0.62)');
      scrim.addColorStop(1, 'rgba(12,12,15,0.78)');
      g.fillStyle = scrim;
      g.fillRect(0, top, W, H - top);
      g.lineJoin = 'round';
      for (const [li, t] of lines.entries()) {
        g.lineWidth = 3 * d; g.strokeStyle = 'rgba(12,12,15,0.9)';
        g.strokeText(t, (this.big ? 14 : 8) * d, y);
        g.fillStyle = li ? `rgba(${BONE},0.62)` : `rgba(${BONE},0.9)`;
        g.fillText(t, (this.big ? 14 : 8) * d, y);
        y += fs * 1.3 * d;
      }
    }
    // lab frame gizmo (bottom right): the detector's u and v
    if (!tiny) {
      const gz = (this.big ? 18 : 12) * d, gx = W - gz - (this.big ? 22 : 14) * d, gy = H - gz - (this.big ? 14 : 8) * d;
      for (const [v, l] of [[sc.lab.u, 'u'], [sc.lab.v, 'v']]) {
        const c = [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2]];
        const tip = [gx + gz * c[0], gy - gz * c[1]];
        this.arrow([gx, gy], tip, `rgba(${BONE},0.5)`, 1 * d, 3.5 * d);
        this.label(l, [gx, gy], tip, `rgba(${BONE},0.65)`, font(small ? 9.5 : 10.5, 500), false);
      }
    }

    if (this.rotate && !tiny) {
      g.font = font(this.big ? 12 : 10, 600);
      g.fillStyle = '#f0a35e';
      g.textBaseline = 'top';
      const t = this.big ? 'drag turns the crystal' : 'rotate';
      g.fillText(t, (this.big ? 14 : 8) * d, (this.big ? 52 : 7) * d);
    }
    g.restore();
    // frame
    g.strokeStyle = this.rotate ? 'rgba(240,163,94,0.85)' : `rgba(${BONE},0.1)`;
    g.lineWidth = (this.rotate ? 1.5 : 1) * d;
    g.beginPath();
    g.roundRect ? g.roundRect(0.5 * d, 0.5 * d, W - d, H - d, (this.big ? 12 : 10) * d) : g.rect(0, 0, W, H);
    g.stroke();
  }

  arrow(a, b, color, width, head, halo = false) {
    const g = this.g, d = this.dpr || 1;
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (halo) { // dark edge so a bold axis reads over the wireframe
      g.strokeStyle = 'rgba(12,12,15,0.55)';
      g.lineWidth = width + 2.5 * d;
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    }
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = width;
    if (L < 1.5 * d) { g.beginPath(); g.arc(a[0], a[1], width, 0, Math.PI * 2); g.fill(); return; }
    const hl = Math.min(head, L * 0.45), ux = dx / L, uy = dy / L;
    g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0] - ux * hl * 0.7, b[1] - uy * hl * 0.7); g.stroke();
    g.beginPath();
    g.moveTo(b[0], b[1]);
    g.lineTo(b[0] - ux * hl - uy * hl * 0.45, b[1] - uy * hl + ux * hl * 0.45);
    g.lineTo(b[0] - ux * hl + uy * hl * 0.45, b[1] - uy * hl - ux * hl * 0.45);
    g.closePath(); g.fill();
  }

  /** Label just beyond the tip b of a segment from a (or at its middle), nudged off earlier labels. */
  label(text, a, b, color, font, middle = false, placed = null) {
    const g = this.g, d = this.dpr || 1;
    g.font = font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    let ux = L > 2 * d ? dx / L : 0.7, uy = L > 2 * d ? dy / L : -0.7;
    const w = g.measureText(text).width, hgt = parseFloat(font.split(' ')[1]) || 12 * d;
    let x, y;
    if (middle) { x = a[0] + dx * 0.5 - uy * (hgt * 0.9); y = a[1] + dy * 0.5 + ux * (hgt * 0.9); }
    else { const off = 0.5 * Math.abs(ux) * w + 0.5 * Math.abs(uy) * hgt + 4 * d; x = b[0] + ux * off; y = b[1] + uy * off; }
    if (placed) {
      for (let k = 0; k < 6; k++) {
        const hit = placed.find((p) => Math.abs(p[0] - x) < (p[2] + w) / 2 + 2 * d && Math.abs(p[1] - y) < hgt + 1 * d);
        if (!hit) break;
        y += (y >= hit[1] ? 1 : -1) * (hgt * 0.6);
      }
      placed.push([x, y, w]);
    }
    const W = this.canvas.width, H = this.canvas.height;
    x = clamp(x, w / 2 + 3 * d, W - w / 2 - 3 * d);
    y = clamp(y, hgt / 2 + 3 * d, H - hgt / 2 - 3 * d);
    g.lineWidth = 3 * d;
    g.strokeStyle = 'rgba(12,12,15,0.85)';
    g.strokeText(text, x, y);
    g.fillStyle = color;
    g.fillText(text, x, y);
    g.textAlign = 'start';
  }

  // ---- interaction ------------------------------------------------------------------------

  local(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.drag) return;
    e.preventDefault();
    e.stopPropagation();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* not active */ }
    const p = this.local(e);
    this.drag = { id: e.pointerId, p0: p, last: p, moved: false, rotate: this.rotate || e.shiftKey, started: false };
  }

  move(e) {
    const dr = this.drag;
    if (!dr || e.pointerId !== dr.id) return;
    const p = this.local(e);
    if (!dr.moved && Math.hypot(p[0] - dr.p0[0], p[1] - dr.p0[1]) > 4) dr.moved = true;
    if (!dr.moved) return;
    const dx = p[0] - dr.last[0], dy = p[1] - dr.last[1];
    dr.last = p;
    if (dr.rotate) this.turnCrystal(dx, dy);
    else {
      cancelAnimationFrame(this.tween);
      const k = 180 / Math.max(this.css || 160, 80);
      this.cam.azim = wrap180(this.cam.azim + dx * k);
      this.cam.elev = clamp(this.cam.elev + dy * k, -90, 90);
      if (this.cam.preset) { this.cam.preset = null; this.syncBar(); }
      this.draw();
    }
  }

  up(e, cancel = false) {
    const dr = this.drag;
    if (!dr || e.pointerId !== dr.id) return;
    this.drag = null;
    if (dr.started) this.ctx.app.setInteracting(false);
    if (!dr.moved && !cancel) this.setBig(!this.big);
  }

  /** Trackball: a drag by (dx, dy) CSS px turns the selected component about the screen axis ⟂ to it. */
  turnCrystal(dx, dy) {
    const { store, app, ui } = this.ctx;
    const sc = this.scene;
    const i = Math.min(ui.tab, store.state.components.length - 1);
    const dr = this.drag;
    if (!sc || !dr) return;
    if (!dr.started) {
      const tr = store.state.components[i].transform, ev = app.evaluated?.components[i]?.transform || tr;
      const base = [tr.rotZ, tr.tiltX, tr.tiltY], cur = [ev.rotZ, ev.tiltX, ev.tiltY];
      dr.i = i;
      dr.off = cur.map((v, k) => wrap180(v - base[k])); // oscillator / morph offsets stay as they are
      dr.angles = cur;
      dr.R = orientationMatrix(cur);
      dr.M = this.viewMatrix(sc);
      dr.started = true;
      store.checkpoint(store.uniqueTag('recip-rotate'));
      app.setInteracting(true);
    }
    const L = Math.hypot(dx, dy);
    if (L < 1e-6) return;
    const ang = (L / Math.max(this.css || 160, 80)) * Math.PI;
    // camera axis (screen y down → up): (dy, dx, 0)/L; back to the lab frame with Mᵀ
    const axis = mulVec(transpose(dr.M), [dy / L, dx / L, 0]);
    dr.R = mul(axisAngle(axis, ang), dr.R);
    dr.angles = orientationAngles(dr.R, dr.angles);
    const base = dr.angles.map((v, k) => r4(wrap180(v - dr.off[k])));
    store.update((st) => {
      const tr = st.components[dr.i].transform;
      [tr.rotZ, tr.tiltX, tr.tiltY] = base.map((v) => (v <= -180 ? v + 360 : v));
    }, { record: false, structural: false });
  }

  key(e) {
    const k = e.key;
    let done = true;
    if (k === 'b' || k === 'B') this.setCamera('beam');
    else if (k === 's' || k === 'S') this.setCamera('side');
    else if (k === 'i' || k === 'I') this.setCamera('iso');
    else if (k === 'r' || k === 'R') this.setRotate(!this.rotate);
    else if (k === 'Enter') this.setBig(!this.big);
    else if (k === 'Escape' && this.big) this.setBig(false);
    else if (k.startsWith('Arrow')) {
      const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
      this.cam.azim = wrap180(this.cam.azim + dx * 10);
      this.cam.elev = clamp(this.cam.elev + dy * 10, -90, 90);
      if (this.cam.preset) { this.cam.preset = null; this.syncBar(); }
      this.draw();
    } else done = false;
    if (done) { e.preventDefault(); e.stopPropagation(); }
  }
}

const fmtA = (a) => `${(Math.round(a * 10) / 10).toFixed(Math.abs(a) >= 100 ? 0 : 1).replace('-', '−')}°`;
