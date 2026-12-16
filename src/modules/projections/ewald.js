// Physical Ewald sphere seen on a flat detector.
//   k = 1/λ,  d = normalize(u − u0, v − v0, L),  q = k (d − ẑ)
// D is the camera constant λ·L (as in electron diffraction), so the physical
// detector distance is L = D/λ and the small-angle magnification is q ≈ (u, v)/D
// whatever λ is: changing λ changes the curvature of the sphere, not the scale.
// Chromatic dispersion changes the wavelength per channel at a fixed detector
// (L computed from the base λ), which is what a polychromatic beam does.

export default {
  kind: 'projection',
  id: 'ewald',
  label: 'Ewald sphere',
  params: [
    { key: 'lambda', label: 'Wavelength λ', min: 0.005, max: 1, step: 0.001, default: 0.1, limits: [1e-4, 1] },
    { key: 'D', label: 'Camera constant λL', min: 0.2, max: 4, step: 0.001, default: 1 },
    { key: 'u0', label: 'Beam centre u', min: -6, max: 6, step: 0.001, default: 0 },
    { key: 'v0', label: 'Beam centre v', min: -6, max: 6, step: 0.001, default: 0 },
  ],
  glsl: /* glsl */ `
vec4 project(vec2 uv, float m) {
  float lam = max($lambda, 1e-4);
  float k = 1.0 / (lam * m);
  float L = max($D, 1e-4) / lam;
  vec2 p = uv - vec2($u0, $v0);
  float r2 = dot(p, p);
  float n = sqrt(r2 + L * L);
  // q_z = k (L/n − 1) written without cancellation
  return vec4(k * p / n, -k * r2 / (n * (n + L)), 1.0);
}`,
  // Reciprocal-space inset hook: the incident wave vector k_in = k ẑ ends at the origin and the
  // sphere |q + k_in| = k is centred at −k_in (projection frame; the inset applies the beam rotation).
  recip(p) {
    const k = 1 / Math.max(p.lambda, 1e-4);
    return [
      { type: 'sphere', centre: [0, 0, -k], radius: k },
      { type: 'arrow', from: [0, 0, -k], to: [0, 0, 0], label: 'k₀' },
      { type: 'point', q: [0, 0, -k], label: 'centre' },
    ];
  },
  cpu(uv, m, p) {
    const lam = Math.max(p.lambda, 1e-4);
    const k = 1 / (lam * m);
    const L = Math.max(p.D, 1e-4) / lam;
    const px = uv[0] - p.u0, py = uv[1] - p.v0;
    const r2 = px * px + py * py;
    const n = Math.sqrt(r2 + L * L);
    return [(k * px) / n, (k * py) / n, (-k * r2) / (n * (n + L)), 1];
  },
};
