// Narrow layouts. In portrait up to 860 px wide (phones, tablets, a pane beside a chat) the
// image pane (canvas + transport) is pinned at the top of a full-height grid and only the panel
// scrolls beneath it; a grip (role="separator") between them resizes the pane between 25 % and
// 75 % of the height. The size is a preference (a fraction of the height) in localStorage. On
// landscape phones the pane and the panel sit side by side (CSS only). Both narrow layouts show
// a sticky row of section shortcuts at the top of the panel.

import { prefs } from '../store/workspace.js';
import { clamp } from '../util/math.js';
import { h } from './dom.js';

/** The stacked layout (keep in step with the media query in style.css). */
export const STACKED = '(max-width: 860px) and (orientation: portrait), (max-width: 640px) and (min-height: 501px)';
const MIN = 0.25, MAX = 0.75, STEP = 0.05;
const DOUBLE_TAP_MS = 400; // between two taps' pointerup time stamps (Android's double-tap timeout is 300 ms)
const PREF = 'paneSize';

/** The resizable split between the image pane and the panel (stacked layout only). */
export function setupPane(ctx) {
  const app = document.getElementById('app');
  const stage = document.getElementById('stage');
  const transport = document.getElementById('transport');
  const grip = document.getElementById('grip');
  if (!app || !stage || !grip) return;
  const mq = window.matchMedia(STACKED);
  const stored = Number(prefs.get(PREF));
  let frac = stored >= MIN && stored <= MAX ? stored : null; // null: the default size
  let px = 0;

  const height = () => app.clientHeight || window.innerHeight;
  const metrics = () => {
    const cs = getComputedStyle(stage);
    const n = (k) => parseFloat(cs[k]) || 0;
    return {
      padX: n('paddingLeft') + n('paddingRight'),
      chrome: n('paddingTop') + n('paddingBottom') + n('rowGap') + (transport?.offsetHeight || 0),
    };
  };
  const bounds = () => [MIN * height(), MAX * height()];
  // The default: a square canvas of about min(100vw, 45 % of the height), plus the transport.
  const defaultSize = () => { const m = metrics(); return Math.min(stage.clientWidth - m.padX, 0.45 * height()) + m.chrome; };
  // "Large": the square canvas across the full width (or the maximum when the image fills the pane).
  const largeSize = () => {
    const m = metrics();
    return ctx.store.state.view.aspect === 'fill' ? bounds()[1] : stage.clientWidth - m.padX + m.chrome;
  };

  const apply = (v, { save = false } = {}) => {
    const [lo, hi] = bounds();
    px = Math.round(clamp(v, lo, hi));
    app.style.setProperty('--pane', `${px}px`);
    const pct = Math.round((100 * px) / height());
    grip.setAttribute('aria-valuenow', String(pct));
    grip.setAttribute('aria-valuetext', `Image pane ${pct} % of the height`);
    if (save) {
      frac = px / height();
      prefs.set(PREF, +frac.toFixed(4));
    }
  };
  const refresh = () => { if (mq.matches) apply(frac != null ? frac * height() : defaultSize()); };
  const toggle = () => {
    const [lo, hi] = bounds();
    const large = clamp(largeSize(), lo, hi);
    apply(px > (lo + large) / 2 ? lo : large, { save: true });
  };

  // Drag: one size change per frame; the canvas renders at the drag scale meanwhile.
  let drag = null, raf = 0, lastTap = 0, lastType = '';
  const flush = () => { raf = 0; if (drag?.moved) apply(drag.px0 + drag.y - drag.y0); };
  grip.addEventListener('pointerdown', (e) => {
    lastType = e.pointerType;
    if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    try { grip.setPointerCapture(e.pointerId); } catch (err) { /* not an active pointer */ }
    drag = { id: e.pointerId, y0: e.clientY, y: e.clientY, px0: px, moved: false };
    grip.classList.add('dragging');
    ctx.app.setInteracting(true);
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.y = e.clientY;
    if (Math.abs(drag.y - drag.y0) > 4) drag.moved = true;
    if (drag.moved && !raf) raf = requestAnimationFrame(flush);
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    grip.classList.remove('dragging');
    if (d.moved) apply(d.px0 + d.y - d.y0, { save: true });
    ctx.app.setInteracting(false);
    if (d.moved || e.type !== 'pointerup' || e.pointerType === 'mouse') { lastTap = 0; return; }
    // a double tap (touch, pen) toggles between compact and large; timed by the input's own time
    // stamps, so a busy main thread does not stretch the gap
    const now = e.timeStamp;
    if (lastTap && now - lastTap < DOUBLE_TAP_MS) { lastTap = 0; toggle(); } else lastTap = now;
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  // a double click does the same, as the platform counts clicks (its double-click speed); Chromium
  // also sends dblclick after a double tap, which the taps above have handled already
  grip.addEventListener('dblclick', (e) => { if (lastType === 'mouse') { e.preventDefault(); toggle(); } });
  grip.addEventListener('keydown', (e) => {
    const H = height(), [lo, hi] = bounds();
    const step = { ArrowUp: -STEP, ArrowLeft: -STEP, ArrowDown: STEP, ArrowRight: STEP, PageUp: -2 * STEP, PageDown: 2 * STEP }[e.key];
    if (step) apply(px + step * H, { save: true });
    else if (e.key === 'Home') apply(lo, { save: true });
    else if (e.key === 'End') apply(hi, { save: true });
    else if (e.key === 'Enter') toggle();
    else return;
    e.preventDefault();
  });

  new ResizeObserver(refresh).observe(app);
  mq.addEventListener?.('change', refresh);
  refresh();
}

// ---- section shortcuts --------------------------------------------------------------------

const spying = new WeakSet();
let lock = null; // after a jump, its chip stays current until the user scrolls the panel

/** A sticky row of chips, one per panel section: tapping one opens that section and scrolls to it. */
export function sectionNav(ctx, panel, sections) {
  const row = h('div', { class: 'jump-row' }, sections.map(({ id, label, el }) => h('button', {
    type: 'button', class: 'jump-chip', dataset: { sec: id }, 'aria-controls': el.id,
    onclick: () => jump(ctx, panel, nav, id, el),
  }, label)));
  const nav = h('nav', { class: 'jump', 'aria-label': 'Panel sections' }, row);
  row.addEventListener('scroll', () => fade(row), { passive: true });
  if (!spying.has(panel)) {
    spying.add(panel);
    let pending = false;
    panel.addEventListener('scroll', () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; spy(ctx, panel); });
    }, { passive: true });
    const release = () => { lock = null; };
    for (const ev of ['wheel', 'touchstart', 'keydown']) panel.addEventListener(ev, release, { passive: true });
    new ResizeObserver(() => { const r = panel.querySelector('.jump-row'); if (r) fade(r); }).observe(panel);
  }
  requestAnimationFrame(() => { fade(row); spy(ctx, panel); });
  return nav;
}

function jump(ctx, panel, nav, id, el) {
  if (!el.open) el.open = true;
  const top = panel.scrollTop + el.getBoundingClientRect().top - panel.getBoundingClientRect().top - nav.offsetHeight;
  panel.scrollTo({ top: Math.max(0, top), behavior: ctx.reducedMotion || reducedMotion() ? 'auto' : 'smooth' });
  lock = id;
  setCurrent(ctx, nav, id);
  el.querySelector('summary')?.focus({ preventScroll: true });
}

const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Mark the chip of the section at the top of the panel. */
function spy(ctx, panel) {
  const nav = panel.querySelector('.jump');
  if (!nav || !nav.offsetHeight) return;
  if (lock) { setCurrent(ctx, nav, lock); return; }
  const line = panel.getBoundingClientRect().top + nav.offsetHeight + 8;
  let cur = null;
  for (const d of panel.querySelectorAll('details.sec[data-sec]')) {
    if (d.getBoundingClientRect().top <= line) cur = d.dataset.sec; else break;
  }
  setCurrent(ctx, nav, cur);
}

function setCurrent(ctx, nav, id) {
  const row = nav.querySelector('.jump-row');
  for (const c of row.children) {
    const on = c.dataset.sec === id;
    if (on) c.setAttribute('aria-current', 'true'); else c.removeAttribute('aria-current');
    // keep the current chip clear of the faded edges (centred when it has to move)
    if (on && (c.offsetLeft < row.scrollLeft + 36 || c.offsetLeft + c.offsetWidth > row.scrollLeft + row.clientWidth - 36)) {
      row.scrollTo({ left: c.offsetLeft - (row.clientWidth - c.offsetWidth) / 2, behavior: ctx.reducedMotion || reducedMotion() ? 'auto' : 'smooth' });
    }
  }
}

/** Fade the row's edges where more chips are hidden. */
function fade(row) {
  row.classList.toggle('more-l', row.scrollLeft > 2);
  row.classList.toggle('more-r', row.scrollLeft + row.clientWidth < row.scrollWidth - 2);
}
