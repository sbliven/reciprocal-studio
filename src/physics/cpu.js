// CPU reference implementation of the whole per-pixel pipeline (double precision).
// Mirrors the shader exactly: projection → beam rotation → per-component amplitude
// (motif sum × lattice amplitude × origin phase × gain) → combination → encode.
// Used by tests (GPU readback vs CPU) and exposed as window.reciprocal.cpuIntensity.

import { mulVec, TAU } from '../util/math.js';
import { pixelToUV } from '../engine/frame.js';

export { enumeratePeaks, selectPeaks, perpMultiplier } from './quasi.js';

/** Form factors, x = 2π|q|·size. shape: 0 point, 1 gauss, 2 sphere, 3 shell. */
export function formFactor(shape, size, qq) {
  if (shape === 0) return 1;
  const x = TAU * Math.sqrt(qq) * size;
  if (shape === 1) return Math.exp(-0.5 * x * x); // exp(−2π² size² |q|²)
  if (shape === 2) {
    if (x < 0.5) { const x2 = x * x; return 1 - x2 / 10 + (x2 * x2) / 280 - (x2 * x2 * x2) / 15120; }
    return (3 * (Math.sin(x) - x * Math.cos(x))) / (x * x * x);
  }
  if (x < 1e-2) return 1 - (x * x) / 6;
  return Math.sin(x) / x;
}

/** Complex amplitudes of one component at lab-frame q: {re:[3], im:[3]}. */
export function componentAmplitude(c, q) {
  const ql = mulVec(c.Tt, q);
  const qq = ql[0] * ql[0] + ql[1] * ql[1] + ql[2] * ql[2];
  const fr = [0, 0, 0], fi = [0, 0, 0];
  for (let j = 0; j < c.n; j++) {
    const P = c.motifP.subarray(j * 4, j * 4 + 4), W = c.motifW.subarray(j * 4, j * 4 + 4);
    const f = formFactor(Math.round(W[3]), P[3], qq);
    const ph = TAU * (ql[0] * P[0] + ql[1] * P[1] + ql[2] * P[2]);
    const cs = f * Math.cos(ph), sn = f * Math.sin(ph);
    for (let k = 0; k < 3; k++) { fr[k] += W[k] * cs; fi[k] += W[k] * sn; }
  }
  const L = c.mod.cpuLattice(ql, c.params, c.derived);
  const po = TAU * (q[0] * c.origin[0] + q[1] * c.origin[1] + q[2] * c.origin[2]);
  const o = [Math.cos(po), Math.sin(po)];
  const g = [c.gain * (L[0] * o[0] - L[1] * o[1]), c.gain * (L[0] * o[1] + L[1] * o[0])];
  return {
    re: fr.map((x, k) => x * g[0] - fi[k] * g[1]),
    im: fr.map((x, k) => x * g[1] + fi[k] * g[0]),
  };
}

/**
 * Encoded sample for per-channel q vectors (lab frame, after beam rotation).
 * Returns {encode:[4], A: per-component amplitudes, S: coherent sum}.
 */
export function sampleQ(frame, q0, q1 = q0, q2 = q0) {
  const enc = frame.colour.mod.cpuEncode;
  const disp = frame.dispersion !== 0;
  const S = [[0, 0], [0, 0], [0, 0]];
  const acc = [0, 0, 0, 0];
  const As = [];
  for (const c of frame.comps) {
    const a0 = componentAmplitude(c, q0);
    const A = [[a0.re[0], a0.im[0]], [a0.re[1], a0.im[1]], [a0.re[2], a0.im[2]]];
    if (disp) {
      const a1 = componentAmplitude(c, q1), a2 = componentAmplitude(c, q2);
      A[1] = [a1.re[1], a1.im[1]];
      A[2] = [a2.re[2], a2.im[2]];
    }
    As.push(A);
    if (frame.coherent) for (let k = 0; k < 3; k++) { S[k][0] += A[k][0]; S[k][1] += A[k][1]; }
    else enc(A).forEach((x, i) => (acc[i] += x));
  }
  return { encode: frame.coherent ? enc(S) : acc, A: As, S };
}

/** Per-channel q (after projection and beam rotation) and mask for detector coords. */
export function projectUV(frame, uv) {
  const { mod, params } = frame.projection;
  const d = frame.dispersion;
  const ms = d !== 0 ? [1 - d, 1, 1 + d] : [1, 1, 1];
  const out = ms.map((m) => {
    const p = mod.cpu(uv, m, params);
    return { q: mulVec(frame.beam, [p[0], p[1], p[2]]), mask: p[3] };
  });
  return { q: out.map((o) => o.q), mask: out[1].mask };
}

const smoothstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

/** Encoded value at a pixel position (pixel centres at i + 0.5, y up), as the GPU computes it. */
export function cpuPixel(frame, px, py, W, H) {
  const uv = pixelToUV(frame, px, py, W, H);
  const { q, mask } = projectUV(frame, uv);
  const r = sampleQ(frame, q[0], q[1], q[2]);
  let f = mask;
  if (frame.beamStop > 0) {
    const qm = Math.hypot(q[1][0], q[1][1], q[1][2]);
    f *= smoothstep(0.5 * frame.beamStop, frame.beamStop, qm);
  }
  return r.encode.map((x) => x * f);
}

/**
 * CPU reference at a lab-frame q (all channels share q).
 * Returns per-channel intensities I (combination rule applied), the coherent
 * amplitude sum S, and the encoded vector for the current colour mode.
 */
export function cpuIntensity(frame, q) {
  const r = sampleQ({ ...frame, dispersion: 0 }, q);
  const I = [0, 0, 0];
  if (frame.coherent) for (let k = 0; k < 3; k++) I[k] = r.S[k][0] ** 2 + r.S[k][1] ** 2;
  else for (const A of r.A) for (let k = 0; k < 3; k++) I[k] += A[k][0] ** 2 + A[k][1] ** 2;
  return { I, encode: r.encode, S: r.S, A: r.A };
}
