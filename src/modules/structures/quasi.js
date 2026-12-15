// n-fold quasicrystal by cut-and-project (approximation, see README):
// lattice amplitude = sqrt(Σ_p w_p exp(−|q_l,xy − k_p|² / 2σ²)) × Laue_z(q_z c, N_c).
// The peak list is built on the CPU (src/physics/quasi.js) and binned into a
// grid texture so the shader scans only the peaks near each pixel.
// Amplitudes have zero phase (only intensities are modelled). Motif is Cartesian.

import { enumeratePeaks, selectPeaks, buildGrid } from '../../physics/quasi.js';
import { laue1 } from './periodic.js';

export default {
  kind: 'structure',
  id: 'quasi',
  label: 'Quasicrystal',
  motif: 'cartesian',
  params: [
    { key: 'n', label: 'Symmetry n', min: 5, max: 18, step: 1, default: 10, animatable: false, integer: true },
    { key: 'M', label: 'Index range M', min: 1, max: 4, step: 1, default: 4, animatable: false, integer: true },
    { key: 'w', label: 'Perp. weight w', min: 0.1, max: 3, step: 0.001, default: 0.7 },
    { key: 'scale', label: 'Scale', min: 0.2, max: 4, step: 0.001, default: 0.6 },
    { key: 'qmax', label: 'Max |q|', min: 1, max: 14, step: 0.01, default: 9, animatable: false },
    { key: 'K', label: 'Peaks kept K', min: 8, max: 512, step: 1, default: 400, animatable: false, integer: true },
    { key: 'sigma', label: 'Spot width σ', min: 0.005, max: 0.4, step: 0.001, default: 0.035 },
    { key: 'c', label: 'Period along z', min: 0.3, max: 4, step: 0.001, default: 1 },
    { key: 'Nc', label: 'Layers N_c', min: 1, max: 64, step: 1, default: 1 },
  ],
  // memo(key, make) is a cache supplied by the caller; results depend only on p.
  derive(p, memo) {
    const ek = `quasi-enum|${Math.round(p.n)}|${Math.round(p.M)}`;
    const pk = `quasi-peaks|${ek}|${p.w}|${p.scale}|${p.qmax}|${Math.round(p.K)}`;
    const gk = `quasi-grid|${pk}|${p.sigma}`;
    const peaks = memo(pk, () => selectPeaks(p, memo(ek, () => enumeratePeaks(p.n, p.M))));
    const g = memo(gk, () => buildGrid(peaks, p.sigma, p.qmax));
    const s = Math.max(p.sigma, 1e-4);
    return {
      cells: { type: 'sampler2D', value: { key: gk, width: g.G, height: g.G, data: g.cells } },
      peaks: { type: 'sampler2D', value: { key: gk, width: g.W, height: g.H, data: g.entries } },
      grid: { type: 'vec4', value: [g.Q, g.G, 1 / (2 * s * s), 0] },
      list: { type: 'cpu', value: peaks },
    };
  },
  glsl: /* glsl */ `
vec2 lattice$$(vec3 ql) {
  vec2 Lz = laue1(ql.z * $c, $Nc, 1.0);
  vec2 g = (ql.xy + $grid.x) / (2.0 * $grid.x) * $grid.y;
  if (g.x < 0.0 || g.y < 0.0 || g.x >= $grid.y || g.y >= $grid.y) return vec2(0.0);
  vec4 cell = texelFetch($cells, ivec2(g), 0);
  int start = int(cell.x + 0.5);
  int cnt = int(cell.y + 0.5);
  float sum = 0.0;
  for (int i = 0; i < 256; i++) {
    if (i >= cnt) break;
    int idx = start + i;
    vec4 pk = texelFetch($peaks, ivec2(idx % 1024, idx / 1024), 0);
    vec2 d = ql.xy - pk.xy;
    sum += pk.z * exp(-dot(d, d) * $grid.z);
  }
  return sqrt(sum) * Lz;
}`,
  cpuLattice(ql, p, d) {
    const list = d.list.value;
    const inv = d.grid.value[2];
    let sum = 0;
    for (let i = 0; i < list.length; i += 3) {
      const dx = ql[0] - list[i], dy = ql[1] - list[i + 1];
      sum += list[i + 2] * Math.exp(-(dx * dx + dy * dy) * inv);
    }
    const Lz = laue1(ql[2] * p.c, p.Nc, 1);
    const a = Math.sqrt(sum);
    return [a * Lz[0], a * Lz[1]];
  },
};
