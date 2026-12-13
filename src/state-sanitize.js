// State sanitiser. Every state that enters the app (imports, pasted JSON,
// drafts, hot-reload data, workspace records, setState, morph snapshots) is
// rebuilt here from the schemas, so it cannot crash or stall the app:
//
//   - only known keys are copied; unknown keys (including __proto__) are dropped;
//   - numbers are coerced, non-finite values fall back to the default, then they
//     are clamped to the parameter's range (`limits` if the schema widens it) and
//     rounded when the schema says `integer`;
//   - selects must be one of their options, colours 3 numbers in [0, 1],
//     booleans booleans, strings are length-limited, arrays are length-limited;
//   - oscillators must target an existing animatable number and have a finite
//     amplitude and phase, whole cycles in range and a known wave;
//   - export settings must be one of the options the Export panel offers.
//
// Module parameters are checked against the module's own schema, so a new
// module is validated without any change here.

import { listModules, hasModule } from './modules/index.js';
import {
  STATE_VERSION, VIEW_PARAMS, COMPONENT_PARAMS, TRANSFORM_PARAMS, MOTIF_PARAMS, TONE_PARAMS, MOTION_PARAMS,
  MORPH_PARAMS, RENDER_PARAMS, OUTPUT_OPTIONS, SHAPES, WAVES, MAX_MOTIF, MAX_COMPONENTS, defaultOutput, paramMeta, getPath,
} from './state.js';

export const MAX_NAME = 120;
const MAX_LFO_PATH = 200;
const LFO_CYCLES = { min: 0, max: 16, integer: true, default: 1 };

const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
/** Own property of a plain object, else undefined (never reads the prototype chain). */
const field = (o, k) => (isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
export const text = (v, d, max) => (typeof v === 'string' ? v.slice(0, max) : d);

/** Number from a number or a numeric string; NaN otherwise. */
export function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

/** A value for numeric schema entry p: finite (else p.default), clamped, rounded if p.integer. */
export function sanitizeNumber(v, p) {
  let x = toNumber(v);
  if (!Number.isFinite(x)) return p.default;
  const [lo, hi] = p.limits || [p.min ?? -Infinity, p.max ?? Infinity];
  x = Math.min(hi, Math.max(lo, x));
  return p.integer ? Math.round(x) : x;
}

function colour(v, d) {
  const c = Array.isArray(v) && v.length === 3 ? v.map(toNumber) : [];
  return c.length === 3 && c.every(Number.isFinite) ? c.map((x) => Math.min(1, Math.max(0, x))) : d.slice();
}

function value(p, v) {
  if (p.type === 'select') return p.options.some((o) => o[0] === v) ? v : p.default;
  if (p.type === 'color') return colour(v, p.default);
  if (p.type === 'bool') return bool(v, p.default);
  return sanitizeNumber(v, p);
}

/** {key: value} for every entry of a parameter schema, read from obj. */
export function sanitizeParams(schema, obj) {
  const out = {};
  for (const p of schema) out[p.key] = value(p, field(obj, p.key));
  return out;
}

/** {moduleId: params} for every registered module of a kind. */
const moduleParams = (kind, obj) => Object.fromEntries(listModules(kind).map((m) => [m.id, sanitizeParams(m.params, field(obj, m.id))]));
const moduleId = (kind, id, d) => (typeof id === 'string' && hasModule(kind, id) ? id : d);

function element(e) {
  return {
    ...sanitizeParams(MOTIF_PARAMS, e),
    shape: oneOf(field(e, 'shape'), SHAPES.map((s) => s[0]), 'gauss'),
    color: colour(field(e, 'color'), [1, 1, 1]),
  };
}

function component(c) {
  const motif = field(c, 'motif');
  return {
    enabled: bool(field(c, 'enabled'), true),
    type: moduleId('structure', field(c, 'type'), 'periodic'),
    ...sanitizeParams(COMPONENT_PARAMS, c),
    transform: sanitizeParams(TRANSFORM_PARAMS, field(c, 'transform')),
    params: moduleParams('structure', field(c, 'params')),
    motif: Array.isArray(motif) && motif.length ? motif.slice(0, MAX_MOTIF).map(element) : [element({})],
  };
}

/** The sections an A/B morph snapshot holds (see snapshotForMorph). */
function sections(p) {
  const view = field(p, 'view'), proj = field(p, 'projection'), col = field(p, 'colour'), comps = field(p, 'components');
  return {
    view: { ...sanitizeParams(VIEW_PARAMS, view), aspect: oneOf(field(view, 'aspect'), ['square', 'fill'], 'square'), inset: bool(field(view, 'inset'), true) },
    projection: { type: moduleId('projection', field(proj, 'type'), 'section'), params: moduleParams('projection', field(proj, 'params')) },
    combine: oneOf(field(p, 'combine'), ['incoherent', 'coherent'], 'incoherent'),
    components: Array.isArray(comps) && comps.length ? comps.slice(0, MAX_COMPONENTS).map(component) : [component({})],
    colour: {
      mode: moduleId('colour', field(col, 'mode'), 'channels'),
      tone: sanitizeParams(TONE_PARAMS, field(col, 'tone')),
      params: moduleParams('colour', field(col, 'params')),
    },
  };
}

const snapshot = (x) => (isObj(x) ? sections(x) : null);

/** Oscillators whose path names an animatable number of state s. */
function oscillators(raw, s) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [path, l] of Object.entries(raw)) {
    if (path.length > MAX_LFO_PATH || !isObj(l)) continue;
    const meta = paramMeta(path);
    if (!meta || meta.type || meta.animatable === false || typeof getPath(s, path) !== 'number') continue;
    const span = meta.max - meta.min;
    const phase = toNumber(field(l, 'phase'));
    const o = {
      amp: sanitizeNumber(field(l, 'amp'), { min: -span, max: span, default: 0 }),
      cycles: sanitizeNumber(field(l, 'cycles'), LFO_CYCLES),
      phase: Number.isFinite(phase) ? phase : 0,
      wave: oneOf(field(l, 'wave'), WAVES.map((w) => w[0]), 'sine'),
    };
    if (typeof field(l, 'off') === 'boolean') o.off = l.off;
    out[path] = o;
  }
  return out;
}

/** Export settings: each must be one of OUTPUT_OPTIONS (numbers snap to the nearest option). */
function output(o) {
  const d = defaultOutput();
  const out = {};
  for (const [sec, opts] of Object.entries(OUTPUT_OPTIONS)) {
    out[sec] = {};
    for (const [k, list] of Object.entries(opts)) {
      const v = field(field(o, sec), k);
      const x = toNumber(v);
      out[sec][k] = typeof list[0] !== 'number' ? oneOf(v, list, d[sec][k])
        : Number.isFinite(x) ? list.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a)) : d[sec][k];
    }
  }
  return out;
}

/** A complete, valid state built from any value (unknown keys dropped, defaults filled in). */
export function sanitizeState(p) {
  const morph = field(p, 'morph'), motion = field(p, 'motion');
  const seed = Math.floor(toNumber(field(p, 'seed')));
  const s = {
    version: STATE_VERSION,
    name: text(field(p, 'name'), 'Untitled', MAX_NAME),
    seed: Number.isFinite(seed) ? Math.min(2 ** 31 - 1, Math.max(0, seed)) : 0,
    ...sections(p),
    motion: { ...sanitizeParams(MOTION_PARAMS, motion), playing: bool(field(motion, 'playing'), true) },
    lfo: {},
    morph: {
      active: bool(field(morph, 'active'), false),
      t: sanitizeNumber(field(morph, 't'), MORPH_PARAMS[0]),
      A: snapshot(field(morph, 'A')),
      B: snapshot(field(morph, 'B')),
    },
    render: sanitizeParams(RENDER_PARAMS, field(p, 'render')),
    output: output(field(p, 'output')),
  };
  s.lfo = oscillators(field(p, 'lfo'), s);
  return s;
}
