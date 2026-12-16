// Spherical shell |q| = R centred on the origin, unrolled onto the detector by
// inverse stereographic projection. The detector centre looks along −z; the
// circle |uv| = scale maps to the equator, infinity to the +z pole.
// Animating R sweeps the shell outward through a 3D reciprocal lattice.

export default {
  kind: 'projection',
  id: 'shell',
  label: 'Shell (stereographic)',
  params: [
    { key: 'R', label: 'Shell radius R', min: 0.05, max: 10, step: 0.001, default: 2.5 },
    { key: 'scale', label: 'Stereo scale', min: 0.3, max: 12, step: 0.001, default: 4 },
  ],
  glsl: /* glsl */ `
vec4 project(vec2 uv, float m) {
  vec2 w = uv * m / max($scale, 1e-4);   // dispersion = magnification
  float r2 = dot(w, w);
  vec3 n = vec3(2.0 * w, r2 - 1.0) / (1.0 + r2);
  return vec4($R * n, 1.0);
}`,
  // Reciprocal-space inset hook: the whole sphere, faintly.
  recip: (p) => [{ type: 'sphere', centre: [0, 0, 0], radius: p.R }],
  cpu(uv, m, p) {
    const s = Math.max(p.scale, 1e-4);
    const w = [(uv[0] * m) / s, (uv[1] * m) / s];
    const r2 = w[0] * w[0] + w[1] * w[1];
    const d = 1 + r2;
    return [(p.R * 2 * w[0]) / d, (p.R * 2 * w[1]) / d, (p.R * (r2 - 1)) / d, 1];
  },
};
