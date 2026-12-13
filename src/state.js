// State: one JSON object (schema documented in README.md), defaults, get/set
// by path, LFO + A/B morph evaluation at time t, and an undoable store.

import { listModules, getModule, hasModule, moduleDefaults } from './modules/index.js';
import { clamp } from './util/math.js';

export const STATE_VERSION = 2;

// ---- schemas for the non-module parameters -------------------------------

export const VIEW_PARAMS = [
  { key: 'zoom', label: 'Zoom', min: 0.1, max: 40, step: 0.001, default: 1, scale: 'log' },
  { key: 'panX', label: 'Pan x', min: -20, max: 20, step: 0.001, default: 0 },
  { key: 'panY', label: 'Pan y', min: -20, max: 20, step: 0.001, default: 0 },
  { key: 'rot', label: 'View rotation', min: -180, max: 180, step: 0.01, default: 0, unit: '°', wrap: 360 },
  { key: 'yaw', label: 'Beam yaw', min: -90, max: 90, step: 0.01, default: 0, unit: '°' },
  { key: 'pitch', label: 'Beam pitch', min: -90, max: 90, step: 0.01, default: 0, unit: '°' },
  { key: 'dispersion', label: 'Chromatic dispersion δ', min: -0.3, max: 0.3, step: 0.0001, default: 0 },
  { key: 'beamStop', label: 'Beam stop radius', min: 0, max: 3, step: 0.001, default: 0 },
];

export const COMPONENT_PARAMS = [
  { key: 'gain', label: 'Amplitude gain', min: 0, max: 3, step: 0.001, default: 1 },
  { key: 'originX', label: 'Origin x', min: -2, max: 2, step: 0.0001, default: 0 },
  { key: 'originY', label: 'Origin y', min: -2, max: 2, step: 0.0001, default: 0 },
  { key: 'originZ', label: 'Origin z', min: -2, max: 2, step: 0.0001, default: 0 },
];

export const TRANSFORM_PARAMS = [
  { key: 'rotZ', label: 'Rotation (in plane)', min: -180, max: 180, step: 0.01, default: 0, unit: '°', wrap: 360 },
  { key: 'tiltX', label: 'Tilt about x', min: -180, max: 180, step: 0.01, default: 0, unit: '°', wrap: 360 },
  { key: 'tiltY', label: 'Tilt about y', min: -180, max: 180, step: 0.01, default: 0, unit: '°', wrap: 360 },
  { key: 'scaleX', label: 'Scale x', min: 0.2, max: 4, step: 0.001, default: 1 },
  { key: 'scaleY', label: 'Scale y', min: 0.2, max: 4, step: 0.001, default: 1 },
  { key: 'shear', label: 'Shear', min: -1.5, max: 1.5, step: 0.001, default: 0 },
];

export const MOTIF_PARAMS = [
  { key: 'x', label: 'x', min: -3, max: 3, step: 0.0001, default: 0 },
  { key: 'y', label: 'y', min: -3, max: 3, step: 0.0001, default: 0 },
  { key: 'z', label: 'z', min: -3, max: 3, step: 0.0001, default: 0 },
  { key: 'w', label: 'Weight', min: -2, max: 4, step: 0.001, default: 1 },
  { key: 'size', label: 'Size', min: 0, max: 1, step: 0.0001, default: 0.06 },
];
export const SHAPES = [['point', 'Point'], ['gauss', 'Gaussian'], ['sphere', 'Solid sphere'], ['shell', 'Thin shell']];
export const MAX_MOTIF = 16;
export const MAX_COMPONENTS = 3;

export const TONE_PARAMS = [
  { key: 'curve', label: 'Tone curve', type: 'select', default: 'log', options: [['log', 'Log'], ['gamma', 'Gamma']] },
  { key: 'exposure', label: 'Exposure', min: 0.001, max: 100, step: 0.0001, default: 1, scale: 'log' },
  { key: 'gain', label: 'Log gain g', min: 1, max: 1e5, step: 0.01, default: 60, scale: 'log' },
  { key: 'gamma', label: 'Gamma', min: 0.05, max: 2, step: 0.001, default: 0.45 },
  { key: 'black', label: 'Black level', min: 0, max: 0.9, step: 0.001, default: 0 },
  { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.001, default: 1 },
  { key: 'bg', label: 'Background', type: 'color', default: [0.016, 0.016, 0.022] },
];

export const MOTION_PARAMS = [
  { key: 'loop', label: 'Loop length L', min: 1, max: 240, step: 0.1, default: 20, unit: 's', animatable: false },
  { key: 'speed', label: 'Speed', min: 0, max: 4, step: 0.01, default: 1, animatable: false },
];
export const MORPH_PARAMS = [{ key: 't', label: 'Morph A → B', min: 0, max: 1, step: 0.0001, default: 0 }];
export const RENDER_PARAMS = [
  { key: 'cap', label: 'Samples when still', min: 1, max: 256, step: 1, default: 32, animatable: false },
  { key: 'dragScale', label: 'Render scale while dragging', min: 0.25, max: 1, step: 0.05, default: 0.5, animatable: false },
  { key: 'playScale', label: 'Render scale while playing', min: 0.25, max: 1, step: 0.05, default: 1, animatable: false },
  { key: 'playSamples', label: 'Samples per frame while playing', min: 1, max: 8, step: 1, default: 1, animatable: false },
];

/** Render settings for exported artefacts (stored in the document so they travel with it). */
export function defaultOutput() {
  return {
    still: { size: 2048, samples: 32 },
    video: { size: 1080, fps: 30, samples: 8, mbps: 16, codec: 'vp9' },
  };
}

// ---- schema migrations ---------------------------------------------------------
// Each entry upgrades a state of version v to v + 1. Old saves keep loading:
// a state without a version is treated as v1. tests/fixtures/state-v1.json is
// a real v1 save checked by the test suite.
export const MIGRATIONS = {
  // v1 → v2: explicit `seed` (offsets the sample-jitter sequence; the only
  // pseudo-random input) and `output` (export render settings).
  1: (s) => ({ ...s, seed: 0, output: defaultOutput(), version: 2 }),
};

export function migrate(obj) {
  let s = clone(obj) || {};
  let v = Number.isInteger(s.version) ? s.version : 1;
  if (v > STATE_VERSION) return s; // newer than this build: best effort
  while (v < STATE_VERSION) {
    s = MIGRATIONS[v](s);
    v = s.version;
  }
  return s;
}

// ---- defaults --------------------------------------------------------------

const defaultsOf = (schema) => Object.fromEntries(schema.map((p) => [p.key, Array.isArray(p.default) ? p.default.slice() : p.default]));

export function defaultElement(over = {}) {
  return { x: 0, y: 0, z: 0, w: 1, size: 0.06, shape: 'gauss', color: [1, 1, 1], ...over };
}

export function defaultComponent(type = 'periodic') {
  const params = {};
  for (const m of listModules('structure')) params[m.id] = moduleDefaults(m);
  return {
    enabled: true,
    type,
    ...defaultsOf(COMPONENT_PARAMS),
    transform: defaultsOf(TRANSFORM_PARAMS),
    params,
    motif: [defaultElement()],
  };
}

export function defaultState() {
  const proj = {}, col = {};
  for (const m of listModules('projection')) proj[m.id] = moduleDefaults(m);
  for (const m of listModules('colour')) col[m.id] = moduleDefaults(m);
  return {
    version: STATE_VERSION,
    name: 'Untitled',
    seed: 0,
    view: { ...defaultsOf(VIEW_PARAMS), aspect: 'square', inset: true },
    projection: { type: 'section', params: proj },
    combine: 'incoherent',
    components: [defaultComponent()],
    colour: { mode: 'channels', tone: defaultsOf(TONE_PARAMS), params: col },
    motion: { ...defaultsOf(MOTION_PARAMS), playing: true },
    lfo: {},
    morph: { active: false, t: 0, A: null, B: null },
    render: defaultsOf(RENDER_PARAMS),
    output: defaultOutput(),
  };
}

// ---- deep helpers ------------------------------------------------------------

export const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

/** Merge `src` into `dst` (mutates dst). Arrays replace, objects recurse. */
export function deepMerge(dst, src) {
  if (!isObj(src)) return dst;
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (isObj(v) && isObj(dst[k])) deepMerge(dst[k], v);
    else dst[k] = clone(v);
  }
  return dst;
}

/** Fill a partial / older state object with defaults so every field exists. */
export function normalizeState(partial = {}) {
  const s = defaultState();
  const p = migrate(partial);
  const comps = p.components;
  delete p.components;
  deepMerge(s, p);
  if (Array.isArray(comps) && comps.length) {
    s.components = comps.slice(0, MAX_COMPONENTS).map((c) => {
      const base = defaultComponent(c.type || 'periodic');
      const motif = c.motif;
      const cc = { ...c };
      delete cc.motif;
      deepMerge(base, cc);
      if (Array.isArray(motif)) base.motif = motif.slice(0, MAX_MOTIF).map((e) => defaultElement(e));
      if (!hasModule('structure', base.type)) base.type = 'periodic';
      return base;
    });
  }
  if (!hasModule('projection', s.projection.type)) s.projection.type = 'section';
  if (!hasModule('colour', s.colour.mode)) s.colour.mode = 'channels';
  s.version = STATE_VERSION;
  s.seed = Math.max(0, Math.floor(Number(s.seed) || 0));
  return s;
}

export function getPath(obj, path) {
  let o = obj;
  for (const k of path.split('.')) {
    if (o == null) return undefined;
    o = o[k];
  }
  return o;
}

export function setPath(obj, path, value) {
  const ks = path.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) {
    if (o[ks[i]] == null) return false;
    o = o[ks[i]];
  }
  o[ks[ks.length - 1]] = value;
  return true;
}

/** Schema entry for a state path (or undefined). */
export function paramMeta(path) {
  const k = path.split('.');
  const find = (schema, key) => schema.find((p) => p.key === key);
  try {
    switch (k[0]) {
      case 'view': return find(VIEW_PARAMS, k[1]);
      case 'projection': return find(getModule('projection', k[2]).params, k[3]);
      case 'colour':
        if (k[1] === 'tone') return find(TONE_PARAMS, k[2]);
        return find(getModule('colour', k[2]).params, k[3]);
      case 'components':
        if (k[2] === 'transform') return find(TRANSFORM_PARAMS, k[3]);
        if (k[2] === 'params') return find(getModule('structure', k[3]).params, k[4]);
        if (k[2] === 'motif') return find(MOTIF_PARAMS, k[4]);
        return find(COMPONENT_PARAMS, k[2]);
      case 'motion': return find(MOTION_PARAMS, k[1]);
      case 'morph': return find(MORPH_PARAMS, k[1]);
      case 'render': return find(RENDER_PARAMS, k[1]);
    }
  } catch (e) { /* unknown module */ }
  return undefined;
}

// ---- motion: LFOs and A/B morph ----------------------------------------------

/** LFO waves of period 2π in [−1, 1]. 'saw' ramps −1 → 1 then jumps: use it for
 *  rotations by a full symmetry period (e.g. ±45° on a square lattice). */
export const WAVES = [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Ramp (for symmetric jumps)']];
export function wave(kind, x) {
  if (kind === 'triangle') return (2 / Math.PI) * Math.asin(Math.sin(x));
  if (kind === 'saw') { const f = x / (2 * Math.PI) + 0.5; return 2 * (f - Math.floor(f)) - 1; }
  return Math.sin(x);
}

/** value(t) = base + amp · wave(2π·cycles·t/L + phase) */
export function lfoValue(lfo, base, t, L) {
  return base + lfo.amp * wave(lfo.wave, (2 * Math.PI * lfo.cycles * t) / L + lfo.phase);
}

const MORPHED = ['view', 'projection', 'combine', 'components', 'colour'];

function lerpTree(a, b, t, path) {
  if (typeof a === 'number' && typeof b === 'number') {
    const meta = paramMeta(path);
    if (meta && meta.wrap) {
      let d = (b - a) % meta.wrap;
      if (d > meta.wrap / 2) d -= meta.wrap;
      if (d < -meta.wrap / 2) d += meta.wrap;
      return a + d * t;
    }
    if (meta && meta.scale === 'log' && a > 0 && b > 0) return a * Math.pow(b / a, t);
    return a + (b - a) * t;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.map((x, i) => lerpTree(x, b[i], t, `${path}.${i}`));
  }
  if (isObj(a) && isObj(b)) {
    const o = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) o[k] = clone(a[k]);
      else if (!(k in a)) o[k] = clone(b[k]);
      else o[k] = lerpTree(a[k], b[k], t, path ? `${path}.${k}` : k);
    }
    return o;
  }
  return clone(t < 0.5 ? a : b);
}

export function snapshotForMorph(state) {
  const o = {};
  for (const k of MORPHED) o[k] = clone(state[k]);
  return o;
}

export function morphActive(state) {
  return !!(state.morph && state.morph.active && state.morph.A && state.morph.B);
}

/** Evaluated state at time t: morph applied, then LFOs. Returns a new object. */
export function evaluate(state, t) {
  const L = Math.max(state.motion.loop, 1e-3);
  const out = clone(state);
  const lfo = state.lfo || {};
  const apply = (path) => {
    const l = lfo[path];
    if (!l || l.off) return;
    const base = getPath(out, path);
    if (typeof base !== 'number') return;
    let v = lfoValue(l, base, t, L);
    const meta = paramMeta(path);
    if (meta && meta.min !== undefined && !meta.wrap) v = clamp(v, meta.min, meta.max);
    setPath(out, path, v);
  };
  if (morphActive(state)) {
    apply('morph.t');
    const mt = clamp(out.morph.t, 0, 1);
    const m = lerpTree(state.morph.A, state.morph.B, mt, '');
    for (const k of MORPHED) if (m[k] !== undefined) out[k] = m[k];
  }
  for (const path of Object.keys(lfo)) if (path !== 'morph.t') apply(path);
  return out;
}

/** True if anything in the state changes with time (so playback must redraw). */
export function isAnimated(state) {
  if (Object.values(state.lfo || {}).some((l) => !l.off && l.amp !== 0)) return true;
  return false;
}

// ---- store with undo/redo -------------------------------------------------------

export class Store {
  constructor(state) {
    this.state = normalizeState(state);
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    this.lastTag = null;
    this.lastTime = 0;
    this.serial = 0;
  }
  /** A fresh undo tag (never coalesces with anything else). */
  uniqueTag(prefix = 'edit') { return `${prefix}#${++this.serial}`; }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(info) { for (const fn of this.listeners) fn(info); }

  /** Record an undo point. Consecutive edits with the same tag within 800 ms coalesce. */
  checkpoint(tag) {
    const now = performance.now();
    if (tag && tag === this.lastTag && now - this.lastTime < 800) { this.lastTime = now; return; }
    this.undoStack.push(JSON.stringify(this.state));
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack.length = 0;
    this.lastTag = tag; this.lastTime = now;
  }

  set(path, value, { record = true, structural = false, tag } = {}) {
    if (record) this.checkpoint(tag || path);
    setPath(this.state, path, value);
    this.emit({ path, structural });
  }

  /** Arbitrary mutation: fn(state). */
  update(fn, { record = true, structural = true, tag } = {}) {
    if (record) this.checkpoint(tag || 'update');
    fn(this.state);
    this.emit({ structural });
  }

  replace(next, { record = true } = {}) {
    if (record) this.checkpoint(this.uniqueTag('replace'));
    this.state = normalizeState(next);
    this.emit({ structural: true, replaced: true });
  }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(JSON.stringify(this.state));
    this.state = JSON.parse(this.undoStack.pop());
    this.lastTag = null;
    this.emit({ structural: true, replaced: true });
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(JSON.stringify(this.state));
    this.state = JSON.parse(this.redoStack.pop());
    this.lastTag = null;
    this.emit({ structural: true, replaced: true });
    return true;
  }
}
