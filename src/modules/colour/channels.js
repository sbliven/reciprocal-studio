// Independent RGB channels: each channel's intensity |A_c|² is tone-mapped and
// mixed through a 3×3 palette (channel → display colour), added over the
// background. Identity palette = plain RGB.

const sq = (a) => a[0] * a[0] + a[1] * a[1];

export default {
  kind: 'colour',
  id: 'channels',
  label: 'Channels (additive)',
  params: [
    { key: 'pR', label: 'Channel R colour', type: 'color', default: [1, 0, 0] },
    { key: 'pG', label: 'Channel G colour', type: 'color', default: [0, 1, 0] },
    { key: 'pB', label: 'Channel B colour', type: 'color', default: [0, 0, 1] },
  ],
  encode: /* glsl */ `
vec4 encode(vec2 A[3]) {
  return vec4(dot(A[0], A[0]), dot(A[1], A[1]), dot(A[2], A[2]), 0.0);
}`,
  display: /* glsl */ `
vec3 display(vec4 s) {
  return uBg + tone(s.r) * $pR + tone(s.g) * $pG + tone(s.b) * $pB;
}`,
  cpuEncode: (A) => [sq(A[0]), sq(A[1]), sq(A[2]), 0],
};
