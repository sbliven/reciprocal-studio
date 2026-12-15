// Small linear-algebra helpers. Matrices are flat row-major arrays of 9 numbers:
// m[r*3 + c]. Vectors are plain arrays [x, y, z].

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const ident = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mul(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}

export const transpose = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

export function mulVec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function det(m) {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

export function inverse(m) {
  const d = det(m) || 1e-12;
  const i = 1 / d;
  return [
    (m[4] * m[8] - m[5] * m[7]) * i,
    (m[2] * m[7] - m[1] * m[8]) * i,
    (m[1] * m[5] - m[2] * m[4]) * i,
    (m[5] * m[6] - m[3] * m[8]) * i,
    (m[0] * m[8] - m[2] * m[6]) * i,
    (m[2] * m[3] - m[0] * m[5]) * i,
    (m[3] * m[7] - m[4] * m[6]) * i,
    (m[1] * m[6] - m[0] * m[7]) * i,
    (m[0] * m[4] - m[1] * m[3]) * i,
  ];
}

export function rotX(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
export function rotY(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
export function rotZ(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Column-major Float32Array for gl.uniformMatrix3fv(loc, false, ...). */
export const toGL = (m) => new Float32Array(transpose(m));

/**
 * Direct lattice matrix A (columns = a, b, c vectors) in the standard setting:
 * a ∥ x, b in the xy-plane. Angles in degrees.
 */
export function latticeMatrix(a, b, c, alpha, beta, gamma) {
  const ca = Math.cos(alpha * DEG), cb = Math.cos(beta * DEG);
  const cg = Math.cos(gamma * DEG), sg = Math.sin(gamma * DEG) || 1e-6;
  const cx = c * cb;
  const cy = (c * (ca - cb * cg)) / sg;
  const cz = Math.sqrt(Math.max(c * c - cx * cx - cy * cy, 1e-6 * c * c));
  // rows of the matrix; columns are lattice vectors
  return [a, b * cg, cx, 0, b * sg, cy, 0, 0, cz];
}

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Halton low-discrepancy value for index i (1-based) and base b. */
export function halton(i, b) {
  let f = 1, r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
}

/**
 * Jitter offset in pixels for sample n (box filter, |offset| ≤ 0.5). Seed 0 starts
 * at the pixel centre; other seeds shift along the Halton sequence. Deterministic.
 */
export function jitter(n, seed = 0) {
  if (n === 0 && !seed) return [0, 0];
  const i = n + seed * 7919;
  return [halton(i, 2) - 0.5, halton(i, 3) - 0.5];
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(c) {
  const t = (x) => Math.round(clamp(Number(x) || 0, 0, 1) * 255).toString(16).padStart(2, '0');
  return Array.isArray(c) ? '#' + t(c[0]) + t(c[1]) + t(c[2]) : '#000000';
}
