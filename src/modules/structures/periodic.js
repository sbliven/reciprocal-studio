// Periodic crystal: lattice (a, b, c, α, β, γ) in the standard setting, finite
// N_a × N_b × N_c crystal. Continuous Miller coordinates h = Aᵀ q_l.
//   laue:  per axis L(h) = (1/N) Σ_{n<N} e^{2πi n h}
//                       = e^{iπ(N−1)ε} sin(πNε) / (N sin(πε)),  ε = h − round(h)
//          (exactly the closed form, written in ε for float precision; N = 1 → rod)
//   gauss: real amplitude exp(−|B (h − round h)|² / 4σ²) over axes with N > 1.
// Non-integer N interpolates smoothly (the sum is only defined for integer N).

import { latticeMatrix, inverse, transpose, mulVec } from '../../util/math.js';

export const laue1 = (h, N, corner) => {
  N = Math.max(N, 1);
  const e = h - Math.floor(h + 0.5);
  const r = Math.abs(e) < 1e-4
    ? 1 - (Math.PI * Math.PI * (N * N - 1) * e * e) / 6
    : Math.sin(Math.PI * N * e) / (N * Math.sin(Math.PI * e));
  const ph = corner * Math.PI * (N - 1) * e;
  return [r * Math.cos(ph), r * Math.sin(ph)];
};

const cmul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];

export default {
  kind: 'structure',
  id: 'periodic',
  label: 'Periodic crystal',
  motif: 'fractional',
  params: [
    { key: 'a', label: 'a', min: 0.3, max: 4, step: 0.001, default: 1 },
    { key: 'b', label: 'b', min: 0.3, max: 4, step: 0.001, default: 1 },
    { key: 'c', label: 'c', min: 0.3, max: 4, step: 0.001, default: 1 },
    { key: 'alpha', label: 'α', min: 30, max: 150, step: 0.01, default: 90, unit: '°' },
    { key: 'beta', label: 'β', min: 30, max: 150, step: 0.01, default: 90, unit: '°' },
    { key: 'gamma', label: 'γ', min: 30, max: 150, step: 0.01, default: 90, unit: '°' },
    { key: 'Na', label: 'Cells N_a', min: 1, max: 64, step: 1, default: 12 },
    { key: 'Nb', label: 'Cells N_b', min: 1, max: 64, step: 1, default: 12 },
    { key: 'Nc', label: 'Cells N_c', min: 1, max: 64, step: 1, default: 1 },
    {
      key: 'peak', label: 'Peak shape', type: 'select', glsl: 'int', default: 'laue',
      options: [['laue', 'Laue (finite crystal, fringes)'], ['gauss', 'Gaussian spots']],
    },
    { key: 'sigma', label: 'Spot width σ', min: 0.005, max: 0.5, step: 0.001, default: 0.05 },
    {
      key: 'origin', label: 'Crystal origin', type: 'select', glsl: 'int', default: 'corner',
      options: [['corner', 'Corner (Σ n = 0…N−1)'], ['centre', 'Centred (real amplitude)']],
    },
  ],
  cell: (p) => latticeMatrix(p.a, p.b, p.c, p.alpha, p.beta, p.gamma),
  derive(p) {
    const A = this.cell(p);
    return {
      At: { type: 'mat3', value: transpose(A) },
      B: { type: 'mat3', value: transpose(inverse(A)) }, // columns = a*, b*, c*
    };
  },
  glsl: /* glsl */ `
vec2 lattice$$(vec3 ql) {
  vec3 h = $At * ql;
  if ($peak == 1) {
    vec3 dh = h - floor(h + 0.5);
    dh *= clamp(vec3($Na, $Nb, $Nc) - 1.0, 0.0, 1.0);
    vec3 dq = $B * dh;
    float s = max($sigma, 1e-4);
    return vec2(exp(-dot(dq, dq) / (4.0 * s * s)), 0.0);
  }
  float corner = $origin == 0 ? 1.0 : 0.0;
  vec2 L = laue1(h.x, $Na, corner);
  L = cmul(L, laue1(h.y, $Nb, corner));
  return cmul(L, laue1(h.z, $Nc, corner));
}`,
  cpuLattice(ql, p, d) {
    const h = mulVec(d.At.value, ql);
    if (p.peak === 'gauss') {
      const N = [p.Na, p.Nb, p.Nc];
      const dh = h.map((x, i) => (x - Math.floor(x + 0.5)) * Math.min(Math.max(N[i] - 1, 0), 1));
      const dq = mulVec(d.B.value, dh);
      const s = Math.max(p.sigma, 1e-4);
      return [Math.exp(-(dq[0] ** 2 + dq[1] ** 2 + dq[2] ** 2) / (4 * s * s)), 0];
    }
    const corner = p.origin === 'corner' ? 1 : 0;
    return cmul(cmul(laue1(h[0], p.Na, corner), laue1(h[1], p.Nb, corner)), laue1(h[2], p.Nc, corner));
  },
};
