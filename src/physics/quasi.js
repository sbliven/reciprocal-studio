// Cut-and-project peak lists for n-fold quasicrystals, plus a uniform-grid
// acceleration structure for the shader.
//
// Star vectors e_k = (cos 2πk/n, sin 2πk/n), k < m (m = n if n odd, n/2 if even).
// Perpendicular star e⊥_k = e_{s·k} with s chosen so that k ↦ s·k is a Galois
// automorphism of Q(ζ_n) other than complex conjugation (s coprime to n,
// s ≠ n − 1). This makes coincident k∥ always share the same k⊥.
//   n = 5 → 2, 8 → 3, 10 → 3, 12 → 5; otherwise smallest valid s > 1.
// (docs/SPEC.md suggests s = 2 for n = 10, but 2 is not coprime to 10: coincident
// peaks then get different weights and the pattern loses its 10-fold symmetry.)

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export function perpMultiplier(n) {
  const table = { 5: 2, 8: 3, 10: 3, 12: 5 };
  if (table[n]) return table[n];
  for (let s = 2; s < n; s++) if (gcd(s, n) === 1 && s !== n - 1) return s;
  return 1;
}

// Work bound: at most MAX_COMBOS index combinations, whatever the caller passes.
const MAX_COMBOS = 2e6;
const binom = (m, j) => { let c = 1; for (let i = 1; i <= j; i++) c = (c * (m - j + i)) / i; return c; };

/** All distinct k∥ (scale 1) with their |k⊥|², for given n and M. Pure (callers may memoise). */
export function enumeratePeaks(n, M) {
  n = Number.isFinite(n) ? Math.min(18, Math.max(3, Math.round(n))) : 10;
  M = Number.isFinite(M) ? Math.min(8, Math.max(1, Math.round(M))) : 1;
  const m = n % 2 ? n : n / 2;
  // bound the loop count: (2M+1)^m ≤ MAX_COMBOS
  while (M > 1 && Math.pow(2 * M + 1, m) > MAX_COMBOS) M--;
  const s = perpMultiplier(n);
  const ex = [], ey = [], px = [], py = [];
  for (let k = 0; k < m; k++) {
    ex.push(Math.cos((2 * Math.PI * k) / n));
    ey.push(Math.sin((2 * Math.PI * k) / n));
    px.push(Math.cos((2 * Math.PI * s * k) / n));
    py.push(Math.sin((2 * Math.PI * s * k) / n));
  }
  const map = new Map();
  const KPERP2 = 64, KPAR2 = 24 * 24;
  const add = (kx, ky, qx, qy) => {
    const kp2 = qx * qx + qy * qy;
    if (kp2 <= KPERP2 && kx * kx + ky * ky <= KPAR2) {
      const key2 = (Math.round(kx * 1e4) + 500000) * 1e6 + (Math.round(ky * 1e4) + 500000);
      const prev = map.get(key2);
      if (prev === undefined || kp2 < prev[2]) map.set(key2, [kx, ky, kp2]);
    }
  };
  let maxNonZero = m;
  if (Math.pow(2 * M + 1, m) <= MAX_COMBOS) {
    const digits = new Array(m).fill(-M);
    let kx = 0, ky = 0, qx = 0, qy = 0;
    for (let k = 0; k < m; k++) {
      kx -= M * ex[k]; ky -= M * ey[k]; qx -= M * px[k]; qy -= M * py[k];
    }
    for (;;) {
      add(kx, ky, qx, qy);
      // odometer increment
      let k = 0;
      for (; k < m; k++) {
        if (digits[k] < M) {
          digits[k]++;
          kx += ex[k]; ky += ey[k]; qx += px[k]; qy += py[k];
          break;
        }
        // reset digit k from +M to −M
        digits[k] = -M;
        kx -= 2 * M * ex[k]; ky -= 2 * M * ey[k]; qx -= 2 * M * px[k]; qy -= 2 * M * py[k];
      }
      if (k === m) break;
    }
  } else {
    // Odd n ≥ 15: even M = 1 gives 3^n combinations. Keep those with at most r
    // non-zero indices (r as large as the budget allows). That set is unchanged
    // by k → k+1 (a rotation by 2π/n), so the pattern keeps its n-fold symmetry.
    let count = 1;
    maxNonZero = 0;
    while (maxNonZero < m && count + binom(m, maxNonZero + 1) * 2 ** (maxNonZero + 1) <= MAX_COMBOS) {
      maxNonZero++;
      count += binom(m, maxNonZero) * 2 ** maxNonZero;
    }
    const walk = (k, left, kx, ky, qx, qy) => {
      if (k === m) { add(kx, ky, qx, qy); return; }
      walk(k + 1, left, kx, ky, qx, qy);
      if (!left) return;
      walk(k + 1, left - 1, kx + ex[k], ky + ey[k], qx + px[k], qy + py[k]);
      walk(k + 1, left - 1, kx - ex[k], ky - ey[k], qx - px[k], qy - py[k]);
    };
    walk(0, maxNonZero, 0, 0, 0, 0);
  }
  const list = [...map.values()];
  const out = { n, M, s, m, maxNonZero, kx: new Float64Array(list.length), ky: new Float64Array(list.length), kperp2: new Float64Array(list.length) };
  list.forEach((p, i) => { out.kx[i] = p[0]; out.ky[i] = p[1]; out.kperp2[i] = p[2]; });
  return out;
}

/**
 * Peak list in q units: k∥/scale, weight = exp(−w²|k⊥|²), |q| < qmax, top K by weight.
 * Returns Float32Array of (qx, qy, weight) triples.
 */
export function selectPeaks({ n, M, w, scale, qmax, K }, e = enumeratePeaks(n, M)) {
  const sc = Math.max(scale, 1e-3);
  const q2max = qmax * qmax;
  const cand = [];
  for (let i = 0; i < e.kx.length; i++) {
    const x = e.kx[i] / sc, y = e.ky[i] / sc;
    if (x * x + y * y >= q2max) continue;
    const wt = Math.exp(-w * w * e.kperp2[i]);
    if (wt < 1e-5) continue;
    cand.push([x, y, wt]);
  }
  cand.sort((a, b) => b[2] - a[2]);
  const k = Math.min(cand.length, Math.max(1, Math.round(K)), 512);
  const out = new Float32Array(k * 3);
  for (let i = 0; i < k; i++) {
    out[i * 3] = cand[i][0]; out[i * 3 + 1] = cand[i][1]; out[i * 3 + 2] = cand[i][2];
  }
  return out;
}

/**
 * Bin peaks into a G×G grid over [−Q, Q]², inserting each peak into every cell
 * its 4σ disc overlaps, so the shader only scans one cell per pixel.
 * cells: RGBA32F G×G (start, count, 0, 0); entries: RGBA32F 1024×H (qx, qy, w, 0).
 */
export function buildGrid(peaks, sigma, qmax) {
  const rho = 4 * Math.max(sigma, 1e-4);
  const Q = qmax + rho;
  const G = Math.max(8, Math.min(128, Math.floor((2 * Q) / Math.max(rho, (2 * Q) / 128))));
  const h = (2 * Q) / G;
  const bins = Array.from({ length: G * G }, () => []);
  const np = peaks.length / 3;
  for (let i = 0; i < np; i++) {
    const x = peaks[i * 3], y = peaks[i * 3 + 1];
    const i0 = Math.max(0, Math.floor((x - rho + Q) / h)), i1 = Math.min(G - 1, Math.floor((x + rho + Q) / h));
    const j0 = Math.max(0, Math.floor((y - rho + Q) / h)), j1 = Math.min(G - 1, Math.floor((y + rho + Q) / h));
    for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) bins[j * G + ii].push(i);
  }
  const CAP = 256;
  let total = 0;
  for (const b of bins) total += Math.min(b.length, CAP);
  const W = 1024, H = Math.max(1, Math.ceil(total / W));
  const entries = new Float32Array(W * H * 4);
  const cells = new Float32Array(G * G * 4);
  let at = 0, maxCount = 0;
  bins.forEach((b, ci) => {
    // peaks are sorted by weight already, so truncation drops the faintest
    const cnt = Math.min(b.length, CAP);
    cells[ci * 4] = at; cells[ci * 4 + 1] = cnt;
    maxCount = Math.max(maxCount, cnt);
    for (let k = 0; k < cnt; k++) {
      const p = b[k];
      entries[at * 4] = peaks[p * 3]; entries[at * 4 + 1] = peaks[p * 3 + 1]; entries[at * 4 + 2] = peaks[p * 3 + 2];
      at++;
    }
  });
  return { G, Q, cells, entries, W, H, maxCount, total };
}
