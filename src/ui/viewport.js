// Canvas sizing (DPR-aware, square or fill) and pointer interaction:
// drag pans, wheel zooms about the cursor, shift-drag rotates the view.

import { clamp, DEG } from '../util/math.js';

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
      app.invalidate();
    }
    inset.resize();
  };
  new ResizeObserver(layout).observe(frame);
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
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    canvas.setPointerCapture(e.pointerId);
    const v = view();
    drag = { p0: norm(e), pan: [v.panX, v.panY], rot: v.rot, zoom: v.zoom, rotate: e.shiftKey };
    store.checkpoint(store.uniqueTag('view-drag'));
    app.setInteracting(true);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = norm(e);
    if (drag.rotate) {
      const a0 = Math.atan2(drag.p0[1], drag.p0[0]), a1 = Math.atan2(p[1], p[0]);
      let r = drag.rot - (a1 - a0) / DEG;
      r = ((r + 180) % 360 + 360) % 360 - 180;
      store.update((s) => { s.view.rot = r; }, { record: false, structural: false });
    } else {
      const s = 6 / drag.zoom;
      const dx = (p[0] - drag.p0[0]) * s, dy = (p[1] - drag.p0[1]) * s;
      const c = Math.cos(drag.rot * DEG), sn = Math.sin(drag.rot * DEG);
      store.update((st) => {
        st.view.panX = drag.pan[0] - (c * dx - sn * dy);
        st.view.panY = drag.pan[1] - (sn * dx + c * dy);
      }, { record: false, structural: false });
    }
  });
  const end = () => {
    if (!drag) return;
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
