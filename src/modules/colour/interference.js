// Channel interference: colour shows the relative phase between channel pairs.
// Encode (ΣI, Re A_R A_G*, Re A_G A_B*, Re A_B A_R*). Display normalises each
// correlation to ρ ∈ [−1, 1] (ρ = 2 Re(a b*) / ΣI) and gives the positive and
// negative sign of each pair its own colour; brightness comes from ΣI.

const re = (a, b) => a[0] * b[0] + a[1] * b[1];

export default {
  kind: 'colour',
  id: 'interference',
  label: 'Channel interference',
  params: [
    { key: 'rgPos', label: 'R·G in phase', type: 'color', default: [1.0, 0.8, 0.32] },
    { key: 'rgNeg', label: 'R·G opposed', type: 'color', default: [0.32, 0.42, 1.0] },
    { key: 'gbPos', label: 'G·B in phase', type: 'color', default: [0.3, 1.0, 0.82] },
    { key: 'gbNeg', label: 'G·B opposed', type: 'color', default: [1.0, 0.3, 0.42] },
    { key: 'brPos', label: 'B·R in phase', type: 'color', default: [0.86, 0.5, 1.0] },
    { key: 'brNeg', label: 'B·R opposed', type: 'color', default: [0.5, 1.0, 0.36] },
    { key: 'neutral', label: 'Uncorrelated', type: 'color', default: [0.86, 0.86, 0.9] },
  ],
  encode: /* glsl */ `
vec4 encode(vec2 A[3]) {
  float I = dot(A[0], A[0]) + dot(A[1], A[1]) + dot(A[2], A[2]);
  return vec4(I, dot(A[0], A[1]), dot(A[1], A[2]), dot(A[2], A[0]));
}`,
  display: /* glsl */ `
vec3 display(vec4 s) {
  float I = max(s.x, 0.0);
  vec3 rho = clamp(2.0 * s.yzw / max(I, 1e-30), -1.0, 1.0);
  vec3 pos = max(rho, 0.0), neg = max(-rho, 0.0);
  vec3 col = pos.x * $rgPos + neg.x * $rgNeg + pos.y * $gbPos + neg.y * $gbNeg
           + pos.z * $brPos + neg.z * $brNeg;
  float wsum = pos.x + pos.y + pos.z + neg.x + neg.y + neg.z;
  vec3 chroma = wsum > 1e-6 ? col / wsum : $neutral;
  return uBg + tone(I) * mix($neutral, chroma, clamp(wsum, 0.0, 1.0));
}`,
  cpuEncode: (A) => [re(A[0], A[0]) + re(A[1], A[1]) + re(A[2], A[2]), re(A[0], A[1]), re(A[1], A[2]), re(A[2], A[0])],
};
