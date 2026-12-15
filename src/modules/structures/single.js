// Single particle: no lattice, so the image is the continuous molecular
// transform |Σ_j f_j e^{2πi q·r_j}|². Motif positions are Cartesian.

export default {
  kind: 'structure',
  id: 'single',
  label: 'Single particle',
  motif: 'cartesian',
  params: [],
  glsl: /* glsl */ `
vec2 lattice$$(vec3 ql) { return vec2(1.0, 0.0); }`,
  cpuLattice: () => [1, 0],
};
