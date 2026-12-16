// Reciprocal space in 3D: the geometry behind the reciprocal-space inset (src/ui/recip-inset.js),
// pure functions of a frame, shared with the tests (window.reciprocal.recipScene).
//
// Frames. The lab frame is the frame of q after the beam rotation, where the shader evaluates the
// structures. Component k maps it into its own frame by q_l = T_kᵀ q, and a periodic component
// has Miller coordinates h = Aᵀ q_l (A: the cell matrix, columns a, b, c). So, in the lab frame,
//   direct basis      a, b, c    = columns of D = T·A
//   reciprocal basis  a*, b*, c* = columns of D^−T     (a*·a = 1, a*·b = 0, …)
// The image samples the surface q(u, v) = R_beam · project(u, v). scene() samples it over exactly
// the detector region the main view shows, asks each structure module for the lattice content
// near the origin (its `recip` hook) and finds what lies on the surface. Glow is the structure's
// own lattice intensity |cpuLattice|² at the nearest surface point, so the peak widths are those
// of the shaders.

import { mul, mulVec, transpose, inverse, rotX, rotY, rotZ, DEG, TAU, clamp } from '../util/math.js';
import { pixelToUV } from '../engine/frame.js';
import { formFactor } from './cpu.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a) => Math.sqrt(dot(a, a));
/** Columns of a row-major 3×3 matrix. */
export const columns = (M) => [[M[0], M[3], M[6]], [M[1], M[4], M[7]], [M[2], M[5], M[8]]];
const fromColumns = (a, b, c) => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];

/** Lab-frame bases of a component with transform T and cell A (null: Cartesian, A = I). */
export function reciprocalBasis(T, A) {
  const D = A ? mul(T, A) : T.slice();
  return { direct: D, recip: transpose(inverse(D)) };
}

/**
 * The beam direction (unit, lab frame) in the component's own coordinates: zone axis [u v w]
 * for a cell (beam ∥ u a + v b + w c), Cartesian otherwise; scaled so that the component of
 * largest magnitude is +1.
 */
export function zoneAxis(T, A, beam) {
  const v = mulVec(inverse(A ? mul(T, A) : T), beam);
  let k = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(v[i]) > Math.abs(v[k]) + 1e-12) k = i;
  const s = v[k] || 1;
  return v.map((x) => x / s);
}

/** "[0.5 −1 0.25]": two decimals, trailing zeros dropped. */
export function formatZone(v, open = '[', close = ']') {
  const f = (x) => { const r = Math.round(x * 100) / 100; return (r === 0 ? 0 : r).toString().replace('-', '−'); };
  return `${open}${v.map(f).join(' ')}${close}`;
}

// ---- orientation (Euler angles of the component transform: R = Rz(rotZ)·Rx(tiltX)·Ry(tiltY)) ----

export const orientationMatrix = ([rz, tx, ty]) => mul(mul(rotZ(rz * DEG), rotX(tx * DEG)), rotY(ty * DEG));

const wrap180 = (a) => a - 360 * Math.round(a / 360);
const angDist = (a, b) => Math.abs(wrap180(a - b));

/**
 * Euler angles [rotZ, tiltX, tiltY] (degrees, each in (−180, 180]) of a rotation matrix, chosen
 * continuous with `prev`: of the two solutions the one nearer prev; at gimbal lock (tiltX = ±90°,
 * where only rotZ ± tiltY is defined) rotZ keeps its previous value.
 *   R = [[ca cc − sa sb sc, −sa cb, ca sc + sa sb cc],
 *        [sa cc + ca sb sc,  ca cb, sa sc − ca sb cc],
 *        [−cb sc,            sb,    cb cc]]           (a = rotZ, b = tiltX, c = tiltY)
 */
export function orientationAngles(R, prev = [0, 0, 0]) {
  const sb = Math.max(-1, Math.min(1, R[7]));
  const cb = Math.hypot(R[1], R[4]);
  let sols;
  if (cb < 1e-7) {
    const a = prev[0];
    const b = sb > 0 ? 90 : -90;
    // sb = +1: R00 = cos(a + c), R10 = sin(a + c); sb = −1: R00 = cos(a − c), R10 = sin(a − c)
    const s = Math.atan2(R[3], R[0]) / DEG;
    sols = [[a, b, sb > 0 ? s - a : a - s]];
  } else {
    const b = Math.atan2(R[7], cb) / DEG;
    const a = Math.atan2(-R[1], R[4]) / DEG;
    const c = Math.atan2(-R[6], R[8]) / DEG;
    sols = [[a, b, c], [a + 180, 180 - b, c + 180]];
  }
  let best = null, bd = Infinity;
  for (const s of sols) {
    const w = s.map(wrap180);
    const d = angDist(w[0], prev[0]) + angDist(w[1], prev[1]) + angDist(w[2], prev[2]);
    if (d < bd - 1e-9) { bd = d; best = w; }
  }
  return best.map((x) => (x <= -180 ? x + 360 : x));
}

/** Rotation by `angle` (rad) about the unit axis n (Rodrigues). */
export function axisAngle(n, angle) {
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  const [x, y, z] = n;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

// ---- the projection surface ---------------------------------------------------------------

/** Dispersion factors of the channels drawn: [m] or [m_R, m_G, m_B]. */
export const channelFactors = (frame) => (frame.dispersion !== 0 ? [1 - frame.dispersion, 1, 1 + frame.dispersion] : [1]);

/** q on the surface of dispersion factor m at grid position (s, t) ∈ [0, 1]² of a W×H view (projectUV's arithmetic). */
export function surfacePoint(frame, m, s, t, W, H) {
  const uv = pixelToUV(frame, s * W, t * H, W, H);
  const p = frame.projection.mod.cpu(uv, m, frame.projection.params);
  return { uv, q: mulVec(frame.beam, [p[0], p[1], p[2]]), mask: p[3] };
}

/**
 * The surface patch the main view shows: a G×G grid over the whole W×H view (corners included),
 * one patch per channel. q[3k..3k+2] and mask[k] belong to grid point k = j·G + i, at
 * (s, t) = (i, j)/(G − 1) and detector coordinates uv[k].
 */
export function surfacePatch(frame, W, H, G = 17) {
  const ms = channelFactors(frame);
  const patches = ms.map((m, c) => ({ m, channel: ms.length > 1 ? c : null, G, q: new Float64Array(3 * G * G), mask: new Uint8Array(G * G), uv: [] }));
  let extent = 0;
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const k = j * G + i;
    for (const P of patches) {
      const r = surfacePoint(frame, P.m, i / (G - 1), j / (G - 1), W, H);
      P.q[3 * k] = r.q[0]; P.q[3 * k + 1] = r.q[1]; P.q[3 * k + 2] = r.q[2];
      P.mask[k] = r.mask > 0 && Number.isFinite(r.q[0] + r.q[1] + r.q[2]) ? 1 : 0;
      P.uv[k] = r.uv;
      if (P.mask[k]) extent = Math.max(extent, len(r.q));
    }
  }
  // the largest half-diagonal of a grid cell (bounds the distance from the surface to the grid)
  for (const P of patches) {
    let c = 0;
    for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) {
      const a = j * G + i, b = a + G + 1, e = a + 1, f = a + G;
      const dd = (u, v) => Math.hypot(P.q[3 * u] - P.q[3 * v], P.q[3 * u + 1] - P.q[3 * v + 1], P.q[3 * u + 2] - P.q[3 * v + 2]);
      if (P.mask[a] && P.mask[b]) c = Math.max(c, dd(a, b));
      if (P.mask[e] && P.mask[f]) c = Math.max(c, dd(e, f));
    }
    P.cell = 0.75 * c;
  }
  return { patches, extent };
}

/** Largest |q| on the edge of the visible patch (cheap: the edges only). */
export function patchExtent(frame, W, H, n = 9) {
  let e = 0;
  for (const m of channelFactors(frame)) {
    for (let k = 0; k < n; k++) {
      const f = k / (n - 1);
      for (const [s, t] of [[f, 0], [f, 1], [0, f], [1, f], [0.5, 0.5]]) {
        const r = surfacePoint(frame, m, s, t, W, H);
        if (r.mask > 0) e = Math.max(e, len(r.q));
      }
    }
  }
  return Number.isFinite(e) ? e : 0;
}

// Nearest point of a patch to x: the nearest grid point, then Gauss–Newton on (s, t), clamped to
// the visible region. Returns {s, t, q, uv, dist}.
function nearestOnPatch(frame, P, x, W, H, reach = Infinity) {
  const { G, q, mask } = P;
  let best = -1, bd = Infinity;
  for (let k = 0; k < G * G; k++) {
    if (!mask[k]) continue;
    const dx = q[3 * k] - x[0], dy = q[3 * k + 1] - x[1], dz = q[3 * k + 2] - x[2];
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = k; }
  }
  if (best < 0) return null;
  // no surface point is farther than P.cell from its nearest grid point: beyond reach + cell, skip
  if (Math.sqrt(bd) > reach + P.cell) return null;
  let s = (best % G) / (G - 1), t = Math.floor(best / G) / (G - 1);
  let r = surfacePoint(frame, P.m, s, t, W, H);
  const h = 1e-5;
  for (let it = 0; it < 6; it++) {
    const rs = surfacePoint(frame, P.m, Math.min(s + h, 1), t, W, H), rt = surfacePoint(frame, P.m, s, Math.min(t + h, 1), W, H);
    const hs = Math.min(s + h, 1) - s || -h, ht = Math.min(t + h, 1) - t || -h;
    const Js = sub(rs.q, r.q).map((v) => v / hs), Jt = sub(rt.q, r.q).map((v) => v / ht);
    const e = sub(x, r.q);
    const a = dot(Js, Js), b = dot(Js, Jt), c = dot(Jt, Jt), g1 = dot(Js, e), g2 = dot(Jt, e);
    const det = a * c - b * b;
    if (!(Math.abs(det) > 1e-30)) break;
    const ds = (c * g1 - b * g2) / det, dt = (a * g2 - b * g1) / det;
    const s1 = Math.min(1, Math.max(0, s + ds)), t1 = Math.min(1, Math.max(0, t + dt));
    const r1 = surfacePoint(frame, P.m, s1, t1, W, H);
    if (!(r1.mask > 0) || len(sub(r1.q, x)) > len(sub(r.q, x)) + 1e-12) break;
    const step = Math.abs(s1 - s) + Math.abs(t1 - t);
    s = s1; t = t1; r = r1;
    if (step < 1e-10) break;
  }
  return { s, t, q: r.q, uv: r.uv, dist: len(sub(r.q, x)) };
}

// Points where the line x0 + λ·dir crosses a patch: candidate quads from the patch projected along
// dir, then Newton on (s, t, λ). Returns [{s, t, q, uv}].
function lineHits(frame, P, x0, dir, W, H, proj) {
  const { G } = P;
  const d = dir.map((v) => v / (len(dir) || 1));
  const { e1, e2, xy } = proj; // grid points projected on the plane ⟂ d
  const px = dot(x0, e1), py = dot(x0, e2);
  const out = [];
  const tri = (a, b, c) => { // barycentric point-in-triangle test in the projected plane
    const ax = xy[2 * a], ay = xy[2 * a + 1];
    const v0x = xy[2 * b] - ax, v0y = xy[2 * b + 1] - ay, v1x = xy[2 * c] - ax, v1y = xy[2 * c + 1] - ay, v2x = px - ax, v2y = py - ay;
    const den = v0x * v1y - v1x * v0y;
    if (Math.abs(den) < 1e-14) return null;
    const u = (v2x * v1y - v1x * v2y) / den, v = (v0x * v2y - v2x * v0y) / den;
    const eps = 1e-6;
    return u >= -eps && v >= -eps && u + v <= 1 + eps ? [u, v] : null;
  };
  const { box } = proj;
  for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) {
    const bq = 4 * (j * (G - 1) + i);
    if (!(px >= box[bq] - 1e-9 && px <= box[bq + 1] + 1e-9 && py >= box[bq + 2] - 1e-9 && py <= box[bq + 3] + 1e-9)) continue; // NaN: masked
    const k00 = j * G + i, k10 = k00 + 1, k01 = k00 + G, k11 = k01 + 1;
    let st = null;
    const b1 = tri(k00, k10, k11);
    if (b1) st = [(i + b1[0] + b1[1]) / (G - 1), (j + b1[1]) / (G - 1)];
    else { const b2 = tri(k00, k11, k01); if (b2) st = [(i + b2[0]) / (G - 1), (j + b2[0] + b2[1]) / (G - 1)]; }
    if (!st) continue;
    // Newton: F(s, t, λ) = P(s, t) − x0 − λ d = 0
    let [s, t] = st;
    let r = surfacePoint(frame, P.m, s, t, W, H), lam = dot(sub(r.q, x0), d);
    const h = 1e-5;
    const resid = () => len(sub(sub(r.q, x0), d.map((v) => v * lam)));
    let ok = false;
    for (let it = 0; it < 10; it++) {
      const F = sub(sub(r.q, x0), d.map((v) => v * lam));
      if (len(F) < 1e-10) { ok = true; break; }
      const hs = s + h <= 1 ? h : -h, ht = t + h <= 1 ? h : -h;
      const Js = sub(surfacePoint(frame, P.m, s + hs, t, W, H).q, r.q).map((v) => v / hs);
      const Jt = sub(surfacePoint(frame, P.m, s, t + ht, W, H).q, r.q).map((v) => v / ht);
      const step = mulVec(inverse(fromColumns(Js, Jt, d.map((v) => -v))), F);
      s -= step[0]; t -= step[1]; lam -= step[2];
      if (!(s >= -1e-6 && s <= 1 + 1e-6 && t >= -1e-6 && t <= 1 + 1e-6)) break; // crosses outside the view
      s = Math.min(1, Math.max(0, s)); t = Math.min(1, Math.max(0, t));
      r = surfacePoint(frame, P.m, s, t, W, H);
      if (!(r.mask > 0)) break;
    }
    if (!ok && !(r.mask > 0 && s >= 0 && s <= 1 && t >= 0 && t <= 1 && resid() < 1e-7)) continue;
    if (out.some((o) => Math.abs(o.s - s) < 1e-4 && Math.abs(o.t - t) < 1e-4)) continue;
    out.push({ s, t, q: r.q, uv: r.uv, lam });
  }
  return out;
}

function projectAlong(P, dir) {
  const d = dir.map((v) => v / (len(dir) || 1));
  const a = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = sub(a, d.map((v) => v * dot(a, d)));
  const n1 = len(e1);
  e1[0] /= n1; e1[1] /= n1; e1[2] /= n1;
  const e2 = [d[1] * e1[2] - d[2] * e1[1], d[2] * e1[0] - d[0] * e1[2], d[0] * e1[1] - d[1] * e1[0]];
  const G = P.G, n = G * G, xy = new Float64Array(2 * n), box = new Float64Array(4 * (G - 1) * (G - 1));
  for (let k = 0; k < n; k++) {
    const x = [P.q[3 * k], P.q[3 * k + 1], P.q[3 * k + 2]];
    xy[2 * k] = dot(x, e1); xy[2 * k + 1] = dot(x, e2);
  }
  // per quad: its bounding box in the projected plane (NaN when a corner is masked)
  for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) {
    const ks = [j * G + i, j * G + i + 1, (j + 1) * G + i, (j + 1) * G + i + 1], b = 4 * (j * (G - 1) + i);
    if (!ks.every((k) => P.mask[k])) { box.fill(NaN, b, b + 4); continue; }
    box[b] = Math.min(...ks.map((k) => xy[2 * k])); box[b + 1] = Math.max(...ks.map((k) => xy[2 * k]));
    box[b + 2] = Math.min(...ks.map((k) => xy[2 * k + 1])); box[b + 3] = Math.max(...ks.map((k) => xy[2 * k + 1]));
  }
  return { e1, e2, xy, box };
}

// ---- lattice content and the scene ----------------------------------------------------------

/** Σ_c |F_c|² of a component's motif at lab-frame q (form factors, positions, channel weights; gain²). */
function motifIntensity(c, q) {
  const ql = mulVec(c.Tt, q);
  const qq = dot(ql, ql);
  const fr = [0, 0, 0], fi = [0, 0, 0];
  for (let j = 0; j < c.n; j++) {
    const P = c.motifP.subarray(j * 4, j * 4 + 4), Wt = c.motifW.subarray(j * 4, j * 4 + 4);
    const f = formFactor(Math.round(Wt[3]), P[3], qq);
    const ph = TAU * (ql[0] * P[0] + ql[1] * P[1] + ql[2] * P[2]);
    for (let k = 0; k < 3; k++) { fr[k] += Wt[k] * f * Math.cos(ph); fi[k] += Wt[k] * f * Math.sin(ph); }
  }
  let s = 0;
  for (let k = 0; k < 3; k++) s += fr[k] * fr[k] + fi[k] * fi[k];
  return s * c.gain * c.gain;
}

// Without a hook profile: the lattice intensity at the surface point relative to the element's
// own (a periodic lattice should give its own, see periodic.js: its factor repeats every cell).
const defaultProfile = (c) => (dql, item) => {
  const L = c.mod.cpuLattice([item.q[0] + dql[0], item.q[1] + dql[1], item.q[2] + dql[2]], c.params, c.derived);
  if (item.L0 === undefined) { const L0 = c.mod.cpuLattice(item.q, c.params, c.derived); item.L0 = L0[0] * L0[0] + L0[1] * L0[1]; }
  return item.L0 > 1e-12 ? Math.min(1, (L[0] * L[0] + L[1] * L[1]) / item.L0) : 0;
};

/** The default view radius is at most this many reciprocal-basis lengths. */
export const VIEW_CELLS = 4;

/** The lattice intensity counts as "on the surface" from this fraction of its peak value. */
export const ON_SURFACE = 0.5;

/**
 * Everything the inset draws, in the lab frame (plain arrays, JSON-safe).
 * opts: width, height (the main view's canvas), selected (state index of the selected
 * component), state (the evaluated state, for the orientation readout), extent (the patch extent to
 * frame, if larger than the current one), cells (cap of the default radius, in basis lengths),
 * radius (view radius; default from the patch and the bases), grid (G), budget {nodes, rods} for the selected component.
 */
export function buildScene(frame, opts = {}) {
  const W = opts.width || 512, H = opts.height || W;
  const selected = opts.selected ?? 0;
  const budget = { nodes: 320, rods: 110, ...(opts.budget || {}) };

  // bases
  const comps = frame.comps.map((c) => {
    const A = c.mod.cell ? c.mod.cell(c.params) : null;
    const Tinvt = transpose(inverse(c.T));
    return { c, A, Tinvt, sel: c.source === selected, toLab: (ql) => mulVec(Tinvt, ql) };
  });
  // the view radius: the visible patch, and at least the selected component's basis
  const bmax = (k) => {
    const B = k.A ? transpose(inverse(k.A)) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    return Math.max(...columns(B).map((b) => len(mulVec(k.Tinvt, b))));
  };
  const selComp = comps.find((k) => k.sel) || comps[0];
  const scale = selComp ? bmax(selComp) : 1;
  // a patch much larger than the view gets a finer grid, so enough of it lies inside the view
  const ext0 = patchExtent(frame, W, H);
  const fit = Math.max(Math.max(ext0, opts.extent || 0) * 1.04, 1.35 * scale);
  const cells = opts.cells || VIEW_CELLS;
  const G = opts.grid || clamp(2 * Math.ceil((8 * ext0) / Math.min(fit, cells * scale) / 2) + 1, 17, 33);
  const { patches, extent } = surfacePatch(frame, W, H, G);
  // (at most a few cells: further out the patch fades, and the inset's own zoom shows the rest)
  const radius = opts.radius || Math.max(Math.min(Math.max(extent, opts.extent || 0) * 1.04, cells * scale), 1.35 * scale, 1e-3);

  const out = {
    width: W, height: H, grid: G, radius, extent,
    lab: { beam: columns(frame.beam)[2], u: columns(frame.beam)[0], v: columns(frame.beam)[1] },
    image: mul(frame.beam, rotZ(frame.view.rot)), // columns: the image's right, up and toward the viewer
    patches: patches.map((P) => ({ m: P.m, channel: P.channel, G: P.G, q: Array.from(P.q), mask: Array.from(P.mask), uv: P.uv })),
    comps: [], nodes: [], rods: [], deco: [], zone: null,
  };

  // projection decorations (projection frame → lab)
  const deco = frame.projection.mod.recip ? frame.projection.mod.recip(frame.projection.params) || [] : [];
  const lab = (x) => mulVec(frame.beam, x);
  for (const d of deco) {
    if (d.type === 'sphere') out.deco.push({ ...d, centre: lab(d.centre) });
    else if (d.type === 'arrow') out.deco.push({ ...d, from: lab(d.from), to: lab(d.to) });
    else if (d.type === 'point') out.deco.push({ ...d, q: lab(d.q) });
  }

  const projCache = [];
  comps.forEach((k, ci) => {
    const { c } = k;
    const share = k.sel ? 1 : 0.7;
    const view = {
      T: c.T, radius, toLab: k.toLab,
      nodes: Math.round(budget.nodes * share), rods: Math.round(budget.rods * share),
    };
    const content = c.mod.recip ? c.mod.recip(c.params, c.derived, view) || {} : {};
    const Bl = content.basis || (k.A ? transpose(inverse(k.A)) : [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const basis = reciprocalBasis(c.T, k.A);
    const recip = columns(Bl).map(k.toLab);
    out.comps.push({
      source: c.source, type: c.type, selected: k.sel,
      labels: content.labels || (k.A ? ['a*', 'b*', 'c*'] : ['qx', 'qy', 'qz']),
      recip, direct: columns(basis.direct),
    });
    const profile = content.profile || defaultProfile(c);
    // beyond this distance from the surface an element cannot glow (hook's `reach`, or ¾ of the
    // shortest reciprocal basis vector: a Laue peak with N ≥ 1.5 has fallen to ~0 by then)
    const reach = content.reach ?? 0.75 * Math.min(...recip.map(len));
    const F2 = [];
    for (const n of content.nodes || []) {
      const q = k.toLab(n.q);
      const ref = { q: n.q };
      if (len(q) > radius * 1.0001) continue;
      const item = { comp: ci, q, local: n.q, w: n.w ?? 1, hkl: n.hkl || null, f2: motifIntensity(c, q), glow: [0, 0, 0], on: false, hits: [] };
      F2.push(item.f2);
      for (const P of patches) {
        const near = nearestOnPatch(frame, P, q, W, H, reach);
        if (!near) continue;
        const g = profile(mulVec(c.Tt, sub(near.q, q)), ref);
        const ch = P.channel;
        if (ch === null) item.glow = [g, g, g]; else item.glow[ch] = g;
        item.hits.push({ channel: ch, q: near.q, uv: near.uv, dist: near.dist, glow: g });
      }
      item.on = Math.max(...item.glow) >= ON_SURFACE;
      out.nodes.push(item);
    }
    for (const r of content.rods || []) {
      const q0 = k.toLab(r.q), d = k.toLab(r.dir);
      const dl = len(d);
      if (!(dl > 0)) continue;
      const u = d.map((v) => v / dl);
      // chord of the view sphere
      const b = dot(q0, u), cc = dot(q0, q0) - radius * radius, disc = b * b - cc;
      if (disc <= 0) continue;
      const sq = Math.sqrt(disc);
      const foot = sub(q0, u.map((v) => v * b));
      const rod = { comp: ci, q0: foot, dir: u, a: foot.map((v, i) => v - u[i] * sq), b: foot.map((v, i) => v + u[i] * sq), w: r.w ?? 1, hkl: r.hkl || null, hits: [] };
      for (const P of patches) {
        // rods of one family share a direction: project the patch along it once
        let pr = projCache.find((e) => e.P === P && e.u[0] === u[0] && e.u[1] === u[1] && e.u[2] === u[2]);
        if (!pr) projCache.push((pr = { P, u, proj: projectAlong(P, u) }));
        for (const hit of lineHits(frame, P, foot, u, W, H, pr.proj)) {
          if (Math.abs(hit.lam) > sq) continue;
          const f2 = motifIntensity(c, hit.q);
          F2.push(f2);
          rod.hits.push({ channel: P.channel, q: hit.q, uv: hit.uv, glow: 1, f2 });
        }
      }
      F2.push(motifIntensity(c, foot));
      out.rods.push(rod);
    }
    const fmax = Math.max(1e-12, ...F2);
    for (const n of out.nodes) if (n.comp === ci) n.f2 = Math.min(1, n.f2 / fmax);
    for (const r of out.rods) if (r.comp === ci) for (const hh of r.hits) hh.f2 = Math.min(1, hh.f2 / fmax);
    if (k.sel) {
      const beam = out.lab.beam;
      const tr = opts.state?.components?.[c.source]?.transform;
      out.zone = {
        comp: c.source, lattice: !!k.A, uvw: zoneAxis(c.T, k.A, beam),
        angles: tr ? [tr.rotZ, tr.tiltX, tr.tiltY] : null,
      };
      out.zone.text = k.A ? formatZone(out.zone.uvw) : formatZone(out.zone.uvw, '(', ')');
    }
  });
  return out;
}
