// Curved section through reciprocal space (azimuthal-equidistant mapping).
// κ = 0 is exactly the plane q_z = 0; κ > 0 bends the surface towards −z like an
// Ewald sphere of radius 1/κ through the origin; κ < 0 bends the other way.
// The offset translates the surface, i.e. a detached / shifted Ewald sphere.

const sinc = (x) => (Math.abs(x) < 1e-3 ? 1 - (x * x) / 6 : Math.sin(x) / x);

export default {
  kind: 'projection',
  id: 'section',
  label: 'Curved section',
  params: [
    { key: 'kappa', label: 'Curvature κ', min: -1, max: 1, step: 0.001, default: 0 },
    { key: 'offX', label: 'Offset x', min: -4, max: 4, step: 0.001, default: 0 },
    { key: 'offY', label: 'Offset y', min: -4, max: 4, step: 0.001, default: 0 },
    { key: 'offZ', label: 'Offset z', min: -4, max: 4, step: 0.001, default: 0 },
  ],
  glsl: /* glsl */ `
vec4 project(vec2 uv, float m) {
  vec2 w = uv * m;                       // dispersion = magnification
  float s2 = dot(w, w);
  float x = $kappa * sqrt(s2);
  float sh = sinc(0.5 * x);
  // S/s = sin(κs)/(κs);  C = 2 sin²(κs/2)/κ = κ s²/2 · sinc²(κs/2)
  vec3 q = vec3(w * sinc(x), -0.5 * $kappa * s2 * sh * sh);
  return vec4(q + vec3($offX, $offY, $offZ), 1.0);
}`,
  cpu(uv, m, p) {
    const w = [uv[0] * m, uv[1] * m];
    const s2 = w[0] * w[0] + w[1] * w[1];
    const x = p.kappa * Math.sqrt(s2);
    const sh = sinc(0.5 * x), sx = sinc(x);
    return [w[0] * sx + p.offX, w[1] * sx + p.offY, -0.5 * p.kappa * s2 * sh * sh + p.offZ, 1];
  },
};
