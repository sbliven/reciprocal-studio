// Classic phase → hue. Total amplitude A = Σ_c A_c. Encoded as
// (|A|², |A|² cos φ, |A|² sin φ, 0) so that averaging samples is meaningful:
// where the phase varies inside a pixel the chroma fades.

export default {
  kind: 'colour',
  id: 'phase',
  label: 'Phase → hue',
  params: [
    { key: 'hueShift', label: 'Hue rotation', min: 0, max: 1, step: 0.001, default: 0, wrap: 1 },
    { key: 'chroma', label: 'Chroma', min: 0, max: 1, step: 0.001, default: 0.9 },
  ],
  encode: /* glsl */ `
vec4 encode(vec2 A[3]) {
  vec2 a = A[0] + A[1] + A[2];
  float I = dot(a, a);
  float m = sqrt(I);
  return vec4(I, m * a.x, m * a.y, 0.0);
}`,
  display: /* glsl */ `
vec3 display(vec4 s) {
  float I = max(s.x, 0.0);
  float h = atan(s.z, s.y) / TAU + $hueShift;
  float coh = clamp(length(s.yz) / max(I, 1e-30), 0.0, 1.0);
  vec3 hue = 0.5 + 0.5 * cos(TAU * (h + vec3(0.0, 0.6667, 0.3333)));
  hue = mix(vec3(dot(hue, vec3(0.299, 0.587, 0.114))), hue, 1.25);
  return uBg + tone(I) * mix(vec3(1.0), clamp(hue, 0.0, 1.0), coh * $chroma);
}`,
  cpuEncode(A) {
    const a = [A[0][0] + A[1][0] + A[2][0], A[0][1] + A[1][1] + A[2][1]];
    const I = a[0] * a[0] + a[1] * a[1];
    const m = Math.sqrt(I);
    return [I, m * a[0], m * a[1], 0];
  },
};
