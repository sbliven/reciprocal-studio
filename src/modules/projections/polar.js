// Polar unwrap of the in-plane section: x → azimuth φ, y → |q| (or log|q|).
// The horizontal band ±span maps to φ ∈ [−π, π); vertically −span…+span maps
// to rMin…rMax. Rotating the crystal becomes a horizontal translation; in log
// mode, scaling it becomes a vertical translation.

export default {
  kind: 'projection',
  id: 'polar',
  label: 'Polar unwrap',
  params: [
    { key: 'rMin', label: 'Inner |q|', min: 0, max: 6, step: 0.001, default: 0.25 },
    { key: 'rMax', label: 'Outer |q|', min: 0.5, max: 16, step: 0.001, default: 6 },
    { key: 'span', label: 'Span', min: 1, max: 12, step: 0.01, default: 6, animatable: false },
    { key: 'qz', label: 'Section height q_z', min: -4, max: 4, step: 0.001, default: 0 },
    {
      key: 'log', label: 'Radial axis', type: 'select', glsl: 'int', default: 'linear',
      options: [['linear', 'Linear |q|'], ['log', 'Log |q| (log-polar)']],
    },
  ],
  glsl: /* glsl */ `
vec4 project(vec2 uv, float m) {
  float span = max($span, 1e-3);
  float phi = PI * uv.x / span;
  float t = 0.5 * (uv.y / span + 1.0);
  float r;
  float mask = 1.0;
  if ($log == 1) {
    float r0 = max($rMin, 1e-3);
    r = r0 * pow(max($rMax, r0 * 1.001) / r0, t);
  } else {
    r = mix($rMin, $rMax, t);
    mask = step(0.0, r);
  }
  r *= m;                                 // dispersion = magnification
  return vec4(r * cosA(phi), r * sinA(phi), $qz, mask);
}`,
  cpu(uv, m, p) {
    const span = Math.max(p.span, 1e-3);
    const phi = (Math.PI * uv[0]) / span;
    const t = 0.5 * (uv[1] / span + 1);
    let r, mask = 1;
    if (p.log === 'log') {
      const r0 = Math.max(p.rMin, 1e-3);
      r = r0 * Math.pow(Math.max(p.rMax, r0 * 1.001) / r0, t);
    } else {
      r = p.rMin + (p.rMax - p.rMin) * t;
      mask = r >= 0 ? 1 : 0;
    }
    r *= m;
    return [r * Math.cos(phi), r * Math.sin(phi), p.qz, mask];
  },
};
