// Build a "frame": everything needed to evaluate the image at one instant,
// derived from an evaluated state. Shared by the GPU path (uniforms) and the
// CPU reference (src/physics/cpu.js), so both see identical numbers.

import { getModule } from '../modules/index.js';
import { mul, mulVec, transpose, rotX, rotY, rotZ, DEG } from '../util/math.js';
import { SHAPES, MAX_MOTIF } from '../state.js';

export const SHAPE_INDEX = Object.fromEntries(SHAPES.map((s, i) => [s[0], i]));

export function componentTransform(tr) {
  const R = mul(mul(rotZ(tr.rotZ * DEG), rotX(tr.tiltX * DEG)), rotY(tr.tiltY * DEG));
  const Aff = [tr.scaleX, tr.shear, 0, 0, tr.scaleY, 0, 0, 0, 1];
  return mul(R, Aff); // T: local → lab. q_l = Tᵀ q.
}

/**
 * A small keyed cache for expensive pure derivations (quasicrystal peak lists).
 * Owned by the caller, passed into modules: modules themselves hold no state.
 */
export function createMemo(limit = 24) {
  const map = new Map();
  return (key, make) => {
    if (map.has(key)) return map.get(key);
    const v = make();
    if (map.size >= limit) map.delete(map.keys().next().value);
    map.set(key, v);
    return v;
  };
}
const noMemo = (key, make) => make();

/** Pure: frame = f(evaluated state). `memo` only caches pure sub-results. */
export function buildFrame(s, memo = noMemo) {
  const proj = getModule('projection', s.projection.type);
  const col = getModule('colour', s.colour.mode);
  const comps = [];
  s.components.forEach((c, ci) => {
    if (!c.enabled) return;
    const mod = getModule('structure', c.type);
    const p = c.params[c.type] || {};
    const derived = mod.derive ? mod.derive(p, memo) : {};
    const A = mod.cell ? mod.cell(p) : null;
    const T = componentTransform(c.transform);
    const motifP = new Float32Array(MAX_MOTIF * 4);
    const motifW = new Float32Array(MAX_MOTIF * 4);
    const motif = c.motif.slice(0, MAX_MOTIF);
    motif.forEach((e, j) => {
      const r = A ? mulVec(A, [e.x, e.y, e.z]) : [e.x, e.y, e.z];
      motifP.set([r[0], r[1], r[2], Math.max(e.size, 0)], j * 4);
      motifW.set([e.w * e.color[0], e.w * e.color[1], e.w * e.color[2], SHAPE_INDEX[e.shape] ?? 1], j * 4);
    });
    comps.push({
      index: comps.length, source: ci, type: c.type, mod, params: p, derived,
      T, Tt: transpose(T), origin: [c.originX, c.originY, c.originZ], gain: c.gain,
      motifP, motifW, n: motif.length,
    });
  });
  const v = s.view;
  return {
    key: [proj.id, col.id, ...comps.map((c) => c.type)].join('|'),
    projection: { mod: proj, params: s.projection.params[proj.id] },
    colour: { mod: col, params: s.colour.params[col.id] },
    tone: s.colour.tone,
    comps,
    coherent: s.combine === 'coherent',
    view: { scale: 6 / Math.max(v.zoom, 1e-6), pan: [v.panX, v.panY], rot: v.rot * DEG },
    beam: mul(rotY(v.yaw * DEG), rotX(v.pitch * DEG)),
    dispersion: v.dispersion,
    beamStop: v.beamStop,
    seed: s.seed | 0,
  };
}

/** Detector coordinates (u, v) of a pixel position (pixel centres at i + 0.5, y up). */
export function pixelToUV(frame, px, py, W, H) {
  const half = 0.5 * Math.min(W, H);
  const x = ((px - 0.5 * W) / half) * frame.view.scale;
  const y = ((py - 0.5 * H) / half) * frame.view.scale;
  const c = Math.cos(frame.view.rot), s = Math.sin(frame.view.rot);
  return [frame.view.pan[0] + c * x - s * y, frame.view.pan[1] + s * x + c * y];
}
