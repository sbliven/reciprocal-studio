// Canvas sizing (DPR-aware, square or fill) and pointer interaction:
// drag pans, wheel zooms about the cursor, shift-drag rotates the view;
// on touch screens two fingers pinch-zoom and twist. Also sets up the
// resizable image pane of the narrow layout (layout.js).

import { clamp, DEG } from '../util/math.js';
import { setupPane } from './layout.js';

export function setupViewport(ctx, inset) {
  const { app, store } = ctx;
  const canvas = app.canvas;
  const frame = document.getElementById('frame');
  let lastAspect = null;

  const layout = () => {
    const r = frame.getBoundingClientRect();
    let w = r.width, h = r.height;
    if (store.state.view.aspect !== 'fill') { const s = Math.min(w, h); w = h = s; }
    w = Math.max(1, Math.floor(w)); h = Math.max(1, Math.floor(h));
    const wrap = document.getElementById('wrap');
    wrap.style.width = `${w}px`;
    wrap.style.height = `${h}px`;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W; canvas.height = H;
      // redraw before this frame is painted (dragging the pane's grip resizes it every frame)
      if (app.frame) app.drawNow(); else app.invalidate();
    }
    inset.resize();
  };
  new ResizeObserver(layout).observe(frame);
  setupPane(ctx);
  store.subscribe(() => {
    if (store.state.view.aspect !== lastAspect) { lastAspect = store.state.view.aspect; layout(); }
  });
  layout();

  const view = () => store.state.view;
  const norm = (e) => {
    const r = canvas.getBoundingClientRect();
    const half = 0.5 * Math.min(r.width, r.height);
    return [(e.clientX - r.left - r.width / 2) / half, -(e.clientY - r.top - r.height / 2) / half];
  };
  const wrap180 = (r) => ((r + 180) % 360 + 360) % 360 - 180;
  // detector point under normalised canvas point p: u = R(rot)·p·(6/zoom) + pan
  const turn = (deg, p, s) => {
    const c = Math.cos(deg * DEG), sn = Math.sin(deg * DEG);
    return [(c * p[0] - sn * p[1]) * s, (sn * p[0] + c * p[1]) * s];
  };
  // One gesture (first pointer down to last pointer up) is one undo step. One pointer pans
  // (shift-drag rotates); two pointers pinch-zoom about their midpoint and, past a small
  // threshold, twist the view. Lifting or adding a finger re-anchors the gesture.
  const pointers = new Map();
  let drag = null;
  const TWIST = 8 * DEG;
  const anchor = (rotate) => {
    const v = view();
    drag = { ps: [...pointers.values()].slice(0, 2), pan: [v.panX, v.panY], rot: v.rot, zoom: v.zoom, rotate, twist: 0 };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    canvas.setPointerCapture(e.pointerId);
    const first = !pointers.size;
    pointers.set(e.pointerId, norm(e));
    if (first) {
      store.checkpoint(store.uniqueTag('view-drag'));
      app.setInteracting(true);
      canvas.classList.add('dragging');
    }
    anchor(first ? e.shiftKey : false);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || !pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, norm(e));
    const ps = [...pointers.values()];
    if (drag.ps.length > 1 && ps.length > 1) {
      const [a0, b0] = drag.ps, [a, b] = ps;
      const d0 = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]), d1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d0 < 1e-3) return;
      const zoom = clamp(drag.zoom * (d1 / d0), 0.1, 40);
      let da = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(b0[1] - a0[1], b0[0] - a0[0]);
      da = Math.atan2(Math.sin(da), Math.cos(da));
      if (!drag.twist && Math.abs(da) > TWIST) drag.twist = Math.sign(da) * TWIST; // a pinch alone does not rotate
      const rot = wrap180(drag.rot - (drag.twist ? da - drag.twist : 0) / DEG);
      // the detector point under the starting midpoint follows the current midpoint
      const m0 = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2], m1 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const u = turn(drag.rot, m0, 6 / drag.zoom), w = turn(rot, m1, 6 / zoom);
      store.update((st) => {
        st.view.zoom = zoom;
        st.view.rot = rot;
        st.view.panX = drag.pan[0] + u[0] - w[0];
        st.view.panY = drag.pan[1] + u[1] - w[1];
      }, { record: false, structural: false });
      return;
    }
    const p0 = drag.ps[0], p = ps[0];
    if (drag.rotate) {
      const a0 = Math.atan2(p0[1], p0[0]), a1 = Math.atan2(p[1], p[0]);
      const r = wrap180(drag.rot - (a1 - a0) / DEG);
      store.update((s) => { s.view.rot = r; }, { record: false, structural: false });
    } else {
      const [dx, dy] = turn(drag.rot, [p[0] - p0[0], p[1] - p0[1]], 6 / drag.zoom);
      store.update((st) => {
        st.view.panX = drag.pan[0] - dx;
        st.view.panY = drag.pan[1] - dy;
      }, { record: false, structural: false });
    }
  });
  const end = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size) { anchor(false); return; }
    drag = null;
    app.setInteracting(false);
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  let wheelTimer = 0;
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    const v = view();
    const z1 = clamp(v.zoom * Math.exp(-dy * 0.0015), 0.1, 40);
    const p = norm(e);
    const c = Math.cos(v.rot * DEG), sn = Math.sin(v.rot * DEG);
    const s0 = 6 / v.zoom, s1 = 6 / z1;
    // keep the point under the cursor fixed
    const ux = c * p[0] - sn * p[1], uy = sn * p[0] + c * p[1];
    store.checkpoint('wheel');
    store.update((st) => {
      st.view.zoom = z1;
      st.view.panX = v.panX + ux * (s0 - s1);
      st.view.panY = v.panY + uy * (s0 - s1);
    }, { record: false, structural: false });
    app.setInteracting(true);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => app.setInteracting(false), 180);
  }, { passive: false });

  return { layout };
}
