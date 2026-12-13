// Subtractive "ink on paper": each channel's tone-mapped intensity is the
// density of its own ink; inks multiply (absorb) on the paper colour.
// Default inks: R → cyan, G → magenta, B → yellow, so coincident peaks print black.

const sq = (a) => a[0] * a[0] + a[1] * a[1];

export default {
  kind: 'colour',
  id: 'ink',
  label: 'Ink on paper (subtractive)',
  params: [
    { key: 'paper', label: 'Paper', type: 'color', default: [0.95, 0.93, 0.88] },
    { key: 'inkR', label: 'Ink for R', type: 'color', default: [0.0, 0.62, 0.86] },
    { key: 'inkG', label: 'Ink for G', type: 'color', default: [0.88, 0.1, 0.5] },
    { key: 'inkB', label: 'Ink for B', type: 'color', default: [1.0, 0.86, 0.0] },
    { key: 'density', label: 'Ink density', min: 0, max: 2, step: 0.001, default: 1 },
  ],
  encode: /* glsl */ `
vec4 encode(vec2 A[3]) {
  return vec4(dot(A[0], A[0]), dot(A[1], A[1]), dot(A[2], A[2]), 0.0);
}`,
  display: /* glsl */ `
vec3 display(vec4 s) {
  vec3 t = clamp($density * vec3(tone(s.r), tone(s.g), tone(s.b)), 0.0, 1.0);
  vec3 c = $paper;
  c *= mix(vec3(1.0), $inkR, t.r);
  c *= mix(vec3(1.0), $inkG, t.g);
  c *= mix(vec3(1.0), $inkB, t.b);
  return c;
}`,
  cpuEncode: (A) => [sq(A[0]), sq(A[1]), sq(A[2]), 0],
};
