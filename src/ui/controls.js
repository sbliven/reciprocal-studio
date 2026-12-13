// Controls generated from parameter schemas and bound to state paths.
// Sliders show the value, accept typed input, reset on double-click, and carry
// an optional oscillator (LFO) editor.

import { h, nextId, fmt } from './dom.js';
import { getPath, paramMeta, WAVES } from '../state.js';
import { clamp, hexToRgb, rgbToHex } from '../util/math.js';

/** Generic slider + number field, not bound to the store. Returns {el, refresh, row}. */
export function rangeField({ label, meta, get, set, onDrag, extraButtons = [], path }) {
  const id = nextId('r');
  const isLog = meta.scale === 'log';
  const L0 = isLog ? Math.log(meta.min) : 0, L1 = isLog ? Math.log(meta.max) : 0;
  const toS = (v) => (isLog ? (1000 * (Math.log(Math.max(v, meta.min)) - L0)) / (L1 - L0) : v);
  const fromS = (x) => (isLog ? Math.exp(L0 + ((L1 - L0) * x) / 1000) : x);
  const step = meta.step ?? 0.01;
  const range = h('input', {
    type: 'range', id, min: isLog ? 0 : meta.min, max: isLog ? 1000 : meta.max, step: isLog ? 'any' : step,
    dataset: { path: path || '' },
  });
  const num = h('input', {
    type: 'number', class: 'num', step: 'any', inputmode: 'decimal', 'aria-label': `${label} value`,
    dataset: { path: path ? path + '#num' : '' },
  });
  let dragging = false;
  const commit = (v) => {
    if (!isFinite(v)) return;
    v = clamp(v, meta.min, meta.max);
    set(meta.integer ? Math.round(v) : v);
  };
  range.addEventListener('input', () => commit(fromS(+range.value)));
  range.addEventListener('pointerdown', () => {
    dragging = true;
    onDrag?.(true);
    const up = () => { dragging = false; onDrag?.(false); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  num.addEventListener('change', () => commit(parseFloat(num.value)));
  num.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(parseFloat(num.value)); });
  const reset = () => meta.default !== undefined && commit(meta.default);
  range.addEventListener('dblclick', reset);
  const lab = h('label', { for: id, title: 'Double-click to reset', ondblclick: reset }, label, meta.unit ? h('span', { class: 'unit' }, ` ${meta.unit}`) : null);
  const row = h('div', { class: 'ctl-head' }, lab, num, extraButtons);
  const el = h('div', { class: 'ctl' }, row, range);
  const refresh = () => {
    const v = get();
    if (typeof v !== 'number') return;
    if (document.activeElement !== num) num.value = fmt(v, step);
    if (!dragging) range.value = toS(v);
  };
  refresh();
  return { el, refresh, row };
}

/** Numeric parameter bound to a state path, with optional LFO. */
export function numberControl(ctx, path, meta, { label } = {}) {
  meta = meta || paramMeta(path);
  if (!meta) throw new Error(`no schema for ${path}`);
  const { store, app, ui } = ctx;
  const animatable = meta.animatable !== false;
  const lfoBtn = animatable
    ? h('button', {
      class: 'lfo-btn', type: 'button', title: 'Oscillator (LFO)', 'aria-label': `Oscillator for ${label || meta.label}`,
      dataset: { path: path + '#lfo' },
    }, h('span', { 'aria-hidden': 'true' }, '∿'))
    : null;
  const f = rangeField({
    label: label || meta.label, meta, path,
    get: () => getPath(store.state, path),
    set: (v) => store.set(path, v, { tag: path }),
    onDrag: (d) => app.setInteracting(d),
    extraButtons: lfoBtn ? [lfoBtn] : [],
  });
  let ed = null;
  const showEditor = (open) => {
    if (open && !ed) { ed = lfoEditor(ctx, path, meta); f.el.append(ed.el); }
    if (!open && ed) { ed.el.remove(); ed = null; }
    if (open) ui.lfoOpen.add(path); else ui.lfoOpen.delete(path);
  };
  if (lfoBtn) {
    lfoBtn.addEventListener('click', () => {
      const has = !!store.state.lfo[path];
      if (!has) {
        const span = meta.max - meta.min;
        store.update((s) => { s.lfo[path] = { amp: +(span * 0.1).toPrecision(3), cycles: 1, phase: 0, wave: 'sine' }; }, { tag: 'lfo+' + path, structural: true });
        ui.lfoOpen.add(path);
        return;
      }
      showEditor(!ed);
    });
    if (ui.lfoOpen.has(path) && store.state.lfo[path]) showEditor(true);
  }
  const refresh = () => {
    f.refresh();
    if (lfoBtn) {
      const on = !!store.state.lfo[path];
      lfoBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      lfoBtn.classList.toggle('on', on);
      if (!on && ed) showEditor(false);
      ed?.refresh();
    }
  };
  refresh();
  ctx.refreshers.add(refresh);
  return f.el;
}

function lfoEditor(ctx, path, meta) {
  const { store } = ctx;
  const get = () => store.state.lfo[path];
  const upd = (k, v) => store.update((s) => { if (s.lfo[path]) s.lfo[path][k] = v; }, { tag: `lfo:${path}:${k}`, structural: false });
  const span = meta.max - meta.min;
  const amp = rangeField({
    label: 'Amplitude', meta: { min: -span / 2, max: span / 2, step: meta.step, default: span * 0.1 },
    get: () => get()?.amp, set: (v) => upd('amp', v),
  });
  const cyc = rangeField({
    label: 'Cycles per loop', meta: { min: 0, max: 16, step: 1, default: 1, integer: true },
    get: () => get()?.cycles, set: (v) => upd('cycles', v),
  });
  const ph = rangeField({
    label: 'Phase', meta: { min: 0, max: 360, step: 1, default: 0, unit: '°' },
    get: () => ((get()?.phase ?? 0) * 180) / Math.PI, set: (v) => upd('phase', (v * Math.PI) / 180),
  });
  const wsel = h('select', { 'aria-label': 'Wave shape', onchange: (e) => upd('wave', e.target.value) },
    WAVES.map(([v, l]) => h('option', { value: v }, l)));
  const rm = h('button', {
    type: 'button', class: 'small',
    onclick: () => store.update((s) => { delete s.lfo[path]; }, { tag: 'lfo-' + path, structural: true }),
  }, 'Remove oscillator');
  const el = h('div', { class: 'lfo-ed', role: 'group', 'aria-label': `Oscillator for ${meta.label}` },
    amp.el, cyc.el, ph.el, h('div', { class: 'row' }, h('label', { class: 'inline' }, 'Wave ', wsel), rm));
  const refresh = () => {
    amp.refresh(); cyc.refresh(); ph.refresh();
    const l = get();
    if (l && document.activeElement !== wsel) wsel.value = WAVES.some((w) => w[0] === l.wave) ? l.wave : 'sine';
  };
  refresh();
  return { el, refresh };
}

export function selectControl(ctx, path, meta, { structural = true, label } = {}) {
  const id = nextId('s');
  const sel = h('select', {
    id, dataset: { path },
    onchange: (e) => ctx.store.set(path, e.target.value, { structural }),
  }, meta.options.map(([v, l]) => h('option', { value: v }, l)));
  const refresh = () => { const v = getPath(ctx.store.state, path); if (sel.value !== v) sel.value = v; };
  refresh();
  ctx.refreshers.add(refresh);
  return h('div', { class: 'ctl ctl-select' }, h('label', { for: id }, label || meta.label), sel);
}

export function colorControl(ctx, path, meta, { label } = {}) {
  const id = nextId('k');
  const inp = h('input', {
    type: 'color', id, dataset: { path },
    oninput: (e) => ctx.store.set(path, hexToRgb(e.target.value), { tag: path }),
  });
  const refresh = () => {
    const v = getPath(ctx.store.state, path);
    if (Array.isArray(v) && document.activeElement !== inp) inp.value = rgbToHex(v);
  };
  refresh();
  ctx.refreshers.add(refresh);
  return h('div', { class: 'ctl ctl-color' }, h('label', { for: id }, label || meta.label), inp);
}

export function toggleControl(ctx, path, label, { structural = false } = {}) {
  const id = nextId('t');
  const inp = h('input', {
    type: 'checkbox', id, role: 'switch', dataset: { path },
    onchange: (e) => ctx.store.set(path, e.target.checked, { structural }),
  });
  const refresh = () => { inp.checked = !!getPath(ctx.store.state, path); };
  refresh();
  ctx.refreshers.add(refresh);
  return h('div', { class: 'ctl ctl-toggle' }, inp, h('label', { for: id }, label));
}

/** Control for any module/schema param (dispatch on type). */
export function paramControl(ctx, path, meta, opts) {
  if (meta.type === 'select') return selectControl(ctx, path, meta, opts);
  if (meta.type === 'color') return colorControl(ctx, path, meta, opts);
  if (meta.type === 'bool') return toggleControl(ctx, path, meta.label, opts);
  return numberControl(ctx, path, meta, opts);
}

export function button(label, onclick, attrs = {}) {
  return h('button', { type: 'button', onclick, ...attrs }, label);
}
