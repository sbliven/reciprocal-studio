// Headless verification of dist/index.html (Playwright, Chromium, SwiftShader WebGL2).
//   node tests/run.mjs            all checks + screenshots into shots/
//   node tests/run.mjs --no-shots  skip screenshots
//   node tests/run.mjs --only=amendment,physics   run selected sections
//     (sweep, physics, loops, amendment, security, layout, timings, shots)
// Run it against either build: npm run build (default) or npm run build:pages (with CSP).
// RECIPROCAL_THROTTLE=4 node tests/run.mjs --no-shots   the same with every page's CPU slowed 4×
//   (a slow CI runner; see tests/browser.mjs).
// Writes tests/results.json. Exit code 1 if any check fails.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { amendmentChecks } from './amendment.mjs';
import { securityChecks } from './security.mjs';
import { layoutChecks } from './layout.mjs';
import { launch, THROTTLE } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distFile = path.join(root, 'dist/index.html');
const shotsDir = path.join(root, 'shots');
const args = process.argv.slice(2);
const doShots = !args.includes('--no-shots');
const only = args.find((a) => a.startsWith('--only='))?.slice(7); // e.g. --only=amendment,physics
const run = (name) => !only || only.split(',').includes(name);

const results = { checks: [], sweep: [], physics: {}, timings: {}, shots: [] };
let failed = 0;
function check(name, ok, detail = {}) {
  results.checks.push({ name, ok, ...detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${Object.keys(detail).length ? '  ' + JSON.stringify(detail) : ''}`);
}

// ---- 1. build output ---------------------------------------------------------
{
  const html = readFileSync(distFile, 'utf8');
  const extScripts = [...html.matchAll(/<script[^>]*\bsrc\s*=/gi)].length;
  const moduleScripts = [...html.matchAll(/<script[^>]*type\s*=\s*["']module/gi)].length;
  const extLinks = [...html.matchAll(/<link[^>]*href\s*=\s*["'](https?:)?\/\/(?!fonts\.googleapis\.com)/gi)].length;
  const titleThenMeta = /<title>Reciprocal studio<\/title>\s*<meta name="claude:search"/.test(html);
  check('dist/index.html is self-contained (no external scripts or module imports)', extScripts === 0 && moduleScripts === 0 && extLinks === 0,
    { bytes: html.length, extScripts, moduleScripts, extLinks });
  check('title followed by claude:search meta, viewport meta present', titleThenMeta && /name="viewport" content="width=device-width/.test(html));
}

if (THROTTLE > 1) console.log(`CPU throttled ${THROTTLE}× on every page (RECIPROCAL_THROTTLE)`);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 400)); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 400)));
await page.addInitScript(() => {
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
});
await page.goto(pathToFileURL(distFile).href);
await page.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0, null, { timeout: 60000 });

// in-page helpers
await page.evaluate(() => {
  window.__stats = async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let s = 0, s2 = 0, mn = 255, mx = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      s += l; s2 += l * l; mn = Math.min(mn, l); mx = Math.max(mx, l);
    }
    const mean = s / n;
    return { mean: +mean.toFixed(2), std: +Math.sqrt(Math.max(s2 / n - mean * mean, 0)).toFixed(2), min: +mn.toFixed(1), max: +mx.toFixed(1) };
  };
});

const presets = await page.evaluate(() => window.reciprocal.presets());
const mods = await page.evaluate(() => window.reciprocal.listModules());
check('boot: preset 1 loaded and rendering', (await page.evaluate(() => window.reciprocal.getState().name)) === presets[0].name);
{
  // The favicon is an inline SVG data: URI (the Pages CSP allows img-src data: only), so it needs no file of its own.
  const head = readFileSync(distFile, 'utf8').split('</head>')[0];
  const href = head.match(/<link rel="icon" type="image\/svg\+xml" href="(data:image\/svg\+xml,[^"]+)">/)?.[1];
  const icon = href ? await page.evaluate(async (href) => {
    const doc = new DOMParser().parseFromString(decodeURIComponent(href.slice(href.indexOf(',') + 1)), 'image/svg+xml');
    const img = new Image();
    img.src = href;
    const loaded = await img.decode().then(() => img.naturalWidth > 0, () => false);
    return { root: doc.documentElement.localName, ns: doc.documentElement.namespaceURI, parseErrors: doc.getElementsByTagName('parsererror').length, loaded,
      linked: document.querySelector('head link[rel="icon"]')?.href === href };
  }, href) : null;
  check('favicon: dist/index.html head has an inline data:image/svg+xml icon link that parses as SVG and loads', !!icon && icon.root === 'svg'
    && icon.ns === 'http://www.w3.org/2000/svg' && icon.parseErrors === 0 && icon.loaded && icon.linked, { bytes: href?.length, ...icon });
}

// ---- 2. sweep: every preset × colour mode × projection ------------------------------
if (run('sweep')) {
  const t0 = Date.now();
  for (const p of presets) {
    for (const col of mods.colour) {
      for (const proj of mods.projections) {
        const r = await page.evaluate(async ({ id, col, proj }) => {
          const R = window.reciprocal;
          const s = R.presetState(id);
          s.colour.mode = col;
          s.projection.type = proj;
          R.setState(s, { record: false });
          const url = await R.renderStill({ width: 96, height: 96, samples: 2, time: 0 });
          const info = R.info();
          return { ...(await window.__stats(url)), error: info.error };
        }, { id: p.id, col: col.id, proj: proj.id });
        const ok = !r.error && r.std > 1.0 && r.max - r.min > 12;
        results.sweep.push({ preset: p.id, colour: col.id, projection: proj.id, ok, ...r });
        if (!ok) console.log('  blank or error:', p.id, col.id, proj.id, JSON.stringify(r));
      }
    }
  }
  const bad = results.sweep.filter((x) => !x.ok);
  const stds = results.sweep.map((x) => x.std);
  check(`sweep: ${results.sweep.length} combinations (presets × colour modes × projections) compile and render non-blank`, bad.length === 0,
    { failures: bad.length, minStd: Math.min(...stds), medianStd: stds.sort((a, b) => a - b)[stds.length >> 1], seconds: (Date.now() - t0) / 1000 });
}

// ---- 3. physics -----------------------------------------------------------------------
if (run('physics')) {
const physics = await page.evaluate(() => {
  const R = window.reciprocal;
  R.pause();
  const out = {};
  const base = (motif, extra = {}) => {
    const s = R.presetState(0);
    s.lfo = {};
    s.morph = { active: false, t: 0, A: null, B: null };
    s.view = { ...s.view, zoom: 1, panX: 0, panY: 0, rot: 0, yaw: 0, pitch: 0, dispersion: 0, beamStop: 0 };
    s.projection.type = 'section';
    s.projection.params.section = { kappa: 0, offX: 0, offY: 0, offZ: 0 };
    s.combine = 'incoherent';
    s.colour.mode = 'channels';
    s.components = [{ type: 'periodic', params: { periodic: { a: 1, b: 1, c: 1, alpha: 90, beta: 90, gamma: 90, Na: 12, Nb: 12, Nc: 1, peak: 'laue' } }, motif, ...extra }];
    return s;
  };
  const pt = (x, y, z, color, w = 1) => ({ x, y, z, w, color, shape: 'point', size: 0 });
  const hk = [];
  for (let h = -5; h <= 5; h++) for (let k = -5; k <= 5; k++) hk.push([h, k]);
  const probe = (qs) => { const g = R.gpuProbe(qs); return qs.map((_, i) => g.slice(i * 4, i * 4 + 4)); };

  // (a) one atom per square cell, point shape: peaks at integer (h,k), equal intensity
  R.setState(base([pt(0, 0, 0, [1, 1, 1])]), { record: false });
  {
    const g = probe(hk.map(([h, k]) => [h, k, 0]));
    const mid = probe(hk.map(([h, k]) => [h + 0.5, k, 0]));
    const off = probe(hk.map(([h, k]) => [h + 0.31, k + 0.17, 0]));
    const cpu = hk.map(([h, k]) => R.cpuIntensity([h, k, 0]).I[0]);
    out.oneAtom = {
      peaks: hk.length,
      gpuMinI: Math.min(...g.map((x) => x[0])), gpuMaxI: Math.max(...g.map((x) => x[0])),
      cpuMaxDevFrom1: Math.max(...cpu.map((x) => Math.abs(x - 1))),
      halfIntegerMaxI: Math.max(...mid.map((x) => x[0])),
      genericOffPeakMaxI: Math.max(...off.map((x) => x[0])),
    };
  }
  // (b) two identical atoms at (0,0,0) and (½,½,0): (h+k) odd vanish
  R.setState(base([pt(0, 0, 0, [1, 1, 1]), pt(0.5, 0.5, 0, [1, 1, 1])]), { record: false });
  {
    const g = probe(hk.map(([h, k]) => [h, k, 0]));
    const odd = [], even = [];
    hk.forEach(([h, k], i) => ((h + k) % 2 ? odd : even).push(g[i][0]));
    out.twoAtoms = { oddMaxI: Math.max(...odd), evenMinI: Math.min(...even), evenMaxI: Math.max(...even), expectedEven: 4 };
  }
  // (c) channel independence: R atom at origin, B atom at (½,½,0)
  {
    const s = base([pt(0, 0, 0, [1, 0, 0]), pt(0.5, 0.5, 0, [0, 0, 1])]);
    R.setState(s, { record: false });
    const ch = probe(hk.map(([h, k]) => [h, k, 0]));
    s.colour.mode = 'interference';
    R.setState(s, { record: false });
    const it = probe(hk.map(([h, k]) => [h, k, 0]));
    let devR = 0, devB = 0, devG = 0, devRB = 0, devRG = 0;
    hk.forEach(([h, k], i) => {
      devR = Math.max(devR, Math.abs(ch[i][0] - 1));
      devB = Math.max(devB, Math.abs(ch[i][2] - 1));
      devG = Math.max(devG, Math.abs(ch[i][1]));
      devRB = Math.max(devRB, Math.abs(it[i][3] - ((h + k) % 2 ? -1 : 1)));
      devRG = Math.max(devRG, Math.abs(it[i][1]));
    });
    out.channels = { maxDevIRfrom1: devR, maxDevIBfrom1: devB, maxIG: devG, maxDevReARABstar_vs_signHK: devRB, maxReARAG: devRG };
  }
  // (d) section with κ = 0 equals the plane q_z = 0 (3D crystal so q_z matters)
  const W = 48, H = 48;
  const crystal3D = () => {
    const s = base([pt(0, 0, 0, [1, 0.6, 0.3]), { x: 0.3, y: 0.1, z: 0.25, w: 0.8, color: [0.2, 0.5, 1], shape: 'gauss', size: 0.05 }]);
    s.components[0].params.periodic.Nc = 4;
    s.components[0].transform = { rotZ: 13, tiltX: 21, tiltY: -9, scaleX: 1, scaleY: 1, shear: 0 };
    return s;
  };
  const rel = (a, b) => {
    let num = 0, den = 0, mx = 0;
    for (let i = 0; i < a.length; i++) {
      if (i % 4 === 3) continue;
      num += Math.abs(a[i] - b[i]); den += Math.abs(b[i]); mx = Math.max(mx, Math.abs(a[i] - b[i]));
    }
    return { relL1: num / Math.max(den, 1e-30), maxAbs: mx };
  };
  {
    R.setState(crystal3D(), { record: false });
    const g = R.renderRaw({ width: W, height: H, samples: 1, time: 0 });
    const ref = [];
    let projDev = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const uv = R.pixelToUV(x + 0.5, y + 0.5, W, H);
      const q = R.cpuProject(uv).q[1];
      projDev = Math.max(projDev, Math.abs(q[0] - uv[0]), Math.abs(q[1] - uv[1]), Math.abs(q[2]));
      ref.push(...R.cpuIntensity([uv[0], uv[1], 0]).encode);
    }
    out.sectionKappa0 = { maxProjectionDeviationFromPlane: projDev, ...rel(g, ref) };
  }
  // (e) ewald with λ → small approaches the plane
  {
    const plane = (() => { R.setState(crystal3D(), { record: false }); return R.renderRaw({ width: W, height: H, samples: 1, time: 0 }); })();
    out.ewaldToPlane = [];
    for (const lambda of [0.2, 0.05, 0.01, 0.002, 0.0004, 0.0001]) {
      const s = crystal3D();
      s.projection.type = 'ewald';
      s.projection.params.ewald = { lambda, D: 1, u0: 0, v0: 0 };
      R.setState(s, { record: false });
      let qdev = 0;
      for (const [u, v] of [[6, 6], [-6, 3], [2, -5], [0.5, 0.5]]) {
        const q = R.cpuProject([u, v]).q[1];
        qdev = Math.max(qdev, Math.hypot(q[0] - u, q[1] - v, q[2]));
      }
      // sagitta of the Ewald sphere (radius 1/λ) at |q|² = 72: q_z ≈ −λ|q|²/2
      const qc = R.cpuProject([6, 6]).q[1];
      const g = R.renderRaw({ width: W, height: H, samples: 1, time: 0 });
      out.ewaldToPlane.push({ lambda, maxQDeviation: qdev, qzAt66: qc[2], sagittaRatio: qc[2] / (-lambda * 72 / 2), imageVsPlane: rel(g, plane) });
    }
  }
  // (f) GPU vs CPU per pixel, every projection (+ dispersion, + coherent two components)
  {
    out.gpuVsCpu = [];
    const cases = [
      ['section κ=0.3, offset', (s) => { s.projection.params.section = { kappa: 0.3, offX: 0.2, offY: -0.1, offZ: 0.15 }; }],
      ['ewald λ=0.15', (s) => { s.projection.type = 'ewald'; s.projection.params.ewald = { lambda: 0.15, D: 1, u0: 0.3, v0: 0 }; }],
      ['shell R=2.3', (s) => { s.projection.type = 'shell'; s.projection.params.shell = { R: 2.3, scale: 4 }; }],
      ['polar linear', (s) => { s.projection.type = 'polar'; }],
      ['polar log', (s) => { s.projection.type = 'polar'; s.projection.params.polar.log = 'log'; }],
      ['section + dispersion 0.1 + beam yaw/pitch', (s) => { s.view.dispersion = 0.1; s.view.yaw = 12; s.view.pitch = -7; }],
      ['coherent 2 components, gauss peaks', (s) => {
        s.combine = 'coherent';
        s.components.push({ type: 'periodic', originZ: 0.3, originX: 0.1, transform: { rotZ: 7, tiltX: 0, tiltY: 0, scaleX: 1.1, scaleY: 0.9, shear: 0.2 }, params: { periodic: { peak: 'gauss', sigma: 0.06, Na: 10, Nb: 10, Nc: 1 } }, motif: [pt(0, 0, 0, [0.3, 1, 0.5])] });
      }],
      ['quasicrystal n=10', (s) => { s.components[0] = { type: 'quasi', motif: [pt(0.1, 0, 0, [1, 0.5, 0]), pt(-0.1, 0.05, 0, [0, 0.5, 1])] }; }],
      ['single particle, sphere and shell form factors', (s) => { s.components[0] = { type: 'single', motif: [{ x: 0.5, y: 0, z: 0.2, w: 1, color: [1, 0.5, 0.2], shape: 'sphere', size: 0.2 }, { x: -0.4, y: 0.3, z: 0, w: 0.7, color: [0.2, 0.6, 1], shape: 'shell', size: 0.15 }] }; }],
      ['phase colour mode', (s) => { s.colour.mode = 'phase'; }],
      ['interference colour mode', (s) => { s.colour.mode = 'interference'; }],
    ];
    for (const [name, mod] of cases) {
      const s = crystal3D();
      mod(s);
      R.setState(s, { record: false });
      const g = R.renderRaw({ width: W, height: H, samples: 1, time: 0 });
      const ref = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ref.push(...R.cpuPixel(x + 0.5, y + 0.5, W, H, { time: 0 }));
      out.gpuVsCpu.push({ name, ...rel(g, ref) });
    }
  }
  // (g) quasicrystal 10-fold symmetry (single point motif, CPU and GPU)
  {
    const s = base([pt(0, 0, 0, [1, 1, 1])]);
    s.components[0] = { type: 'quasi', params: { quasi: { n: 10, M: 4, w: 1, scale: 0.7, sigma: 0.05, K: 512 } }, motif: [pt(0, 0, 0, [1, 1, 1])] };
    R.setState(s, { record: false });
    const qs = [];
    for (let i = 0; i < 40; i++) qs.push([Math.cos(i * 1.7) * (1 + (i % 5)), Math.sin(i * 1.7) * (1 + (i % 5)), 0]);
    const rot = (q, a) => [Math.cos(a) * q[0] - Math.sin(a) * q[1], Math.sin(a) * q[0] + Math.cos(a) * q[1], 0];
    const a = probe(qs), b = probe(qs.map((q) => rot(q, Math.PI / 5)));
    let dev = 0, ref = 0;
    qs.forEach((q, i) => { dev = Math.max(dev, Math.abs(a[i][0] - b[i][0])); ref = Math.max(ref, a[i][0]); });
    let cdev = 0;
    qs.forEach((q) => { cdev = Math.max(cdev, Math.abs(R.cpuIntensity(q).I[0] - R.cpuIntensity(rot(q, Math.PI / 5)).I[0])); });
    out.quasi10fold = { gpuMaxDevUnder36degRotation: dev, cpuMaxDevUnder36degRotation: cdev, maxI: ref };
  }
  return out;
});
results.physics = physics;
{
  const a = physics.oneAtom;
  check('physics: one atom per square cell — equal-intensity peaks at every integer (h,k)', a.gpuMinI > 0.999 && a.gpuMaxI < 1.001 && a.cpuMaxDevFrom1 < 1e-9 && a.halfIntegerMaxI < 1e-4, a);
  const b = physics.twoAtoms;
  check('physics: atoms at (0,0,0)+(½,½,0) — (h+k) odd reflections vanish, even = 4', b.oddMaxI < 1e-4 && Math.abs(b.evenMinI - 4) < 0.005 && Math.abs(b.evenMaxI - 4) < 0.005, b);
  const c = physics.channels;
  check('physics: channel independence — |F_R|² = |F_B|² = 1 at all (h,k); Re(A_R A_B*) = (−1)^(h+k)', c.maxDevIRfrom1 < 1e-3 && c.maxDevIBfrom1 < 1e-3 && c.maxDevReARABstar_vs_signHK < 2e-3 && c.maxIG < 1e-6, c);
  const d = physics.sectionKappa0;
  check('physics: section κ = 0 equals the plane q_z = 0', d.maxProjectionDeviationFromPlane === 0 && d.relL1 < 2e-3, d);
  const e = physics.ewaldToPlane;
  const mono = e.every((x, i) => i === 0 || x.imageVsPlane.relL1 <= e[i - 1].imageVsPlane.relL1 + 1e-6);
  const sag = e.filter((x) => x.lambda <= 0.01).every((x) => Math.abs(x.sagittaRatio - 1) < 0.05);
  const [p2, p1] = e.slice(-2).map((x) => x.imageVsPlane.relL1 / x.lambda); // first-order convergence: error ∝ λ
  check('physics: ewald with λ → 0 approaches the plane: q_z = −λ|q|²/2 (sphere sagitta), image error falls monotonically and ∝ λ (first order)',
    mono && sag && Math.abs(p1 / p2 - 1) < 0.05 && e[e.length - 1].imageVsPlane.relL1 < 0.02,
    { 'λ, image relL1, max |Δq|, q_z/(−λq²/2)': e.map((x) => [x.lambda, +x.imageVsPlane.relL1.toPrecision(3), +x.maxQDeviation.toPrecision(3), +x.sagittaRatio.toFixed(4)]) });
  for (const g of physics.gpuVsCpu) check(`physics: GPU = CPU reference per pixel — ${g.name}`, g.relL1 < 3e-3, { relL1: +g.relL1.toPrecision(3), maxAbs: +g.maxAbs.toPrecision(3) });
  const q = physics.quasi10fold;
  check('physics: quasicrystal n=10 is 10-fold symmetric', q.gpuMaxDevUnder36degRotation < 2e-3 * Math.max(1, q.maxI) && q.cpuMaxDevUnder36degRotation < 1e-6, q);
}
}

// ---- 4. seamless loops and API ------------------------------------------------------
if (run('loops')) {
  const loops = await page.evaluate(() => {
    const R = window.reciprocal;
    return R.presets().map((p) => {
      R.loadPreset(p.id, { play: false });
      const L = R.getState().motion.loop;
      const a = R.renderRaw({ width: 24, height: 24, time: 0 });
      const b = R.renderRaw({ width: 24, height: 24, time: L });
      const m = R.renderRaw({ width: 24, height: 24, time: L / 2 });
      let d = 0, dm = 0, ref = 0;
      for (let i = 0; i < a.length; i++) { d += Math.abs(a[i] - b[i]); dm += Math.abs(a[i] - m[i]); ref += Math.abs(a[i]); }
      return { id: p.id, loopRelDiff: d / ref, halfLoopRelDiff: dm / ref };
    });
  });
  results.loops = loops;
  check('every preset loops seamlessly (t = 0 vs t = L identical) and actually moves (t = L/2 differs)',
    loops.every((l) => l.loopRelDiff < 1e-5 && l.halfLoopRelDiff > 1e-3), { loops: loops.map((l) => [l.id, +l.loopRelDiff.toExponential(1), +l.halfLoopRelDiff.toFixed(3)]) });
  const api = await page.evaluate(async () => {
    const R = window.reciprocal;
    const keys = ['getState', 'setState', 'setTime', 'play', 'pause', 'renderStill', 'listModules', 'cpuIntensity'];
    R.loadPreset(0, { play: false });
    R.setTime(3.5);
    const t = R.getTime();
    R.play(); const p1 = R.isPlaying(); R.pause(); const p2 = R.isPlaying();
    const s = R.getState(); s.view.zoom = 2.5; R.setState(s); const z = R.getState().view.zoom;
    const url = await R.renderStill({ width: 64, height: 48, samples: 4, time: 1 });
    return { missing: keys.filter((k) => typeof R[k] !== 'function'), t, p1, p2, z, png: url.slice(0, 22), version: R.getState().version };
  });
  check('public API window.reciprocal works (getState/setState/setTime/play/pause/renderStill/listModules/cpuIntensity)',
    api.missing.length === 0 && Math.abs(api.t - 3.5) < 1e-9 && api.p1 && !api.p2 && api.z === 2.5 && api.png === 'data:image/png;base64,' && api.version === 2, api);
}

// ---- 5. Amendment A: migrations, statelessness, IO formats, workspace, video, offline renderer
if (run('amendment')) await amendmentChecks({ browser, page, check, results, root, distFile });

// ---- 5b. security review regressions (imports, sanitiser, boot fallback, zips, CSP) ------------
if (run('security')) await securityChecks({ browser, check, results, root, distFile });
if (run('layout')) await layoutChecks({ browser, check, results, distFile }); // phones, tablet, narrow pane

// ---- 6. timings (software rendering!) -----------------------------------------------
if (run('timings')) {
  const t = await page.evaluate(() => {
    const R = window.reciprocal;
    const out = {};
    for (const p of R.presets()) {
      R.loadPreset(p.id, { play: false });
      out[p.id] = {
        ms256: +R.benchmark({ width: 256, height: 256, passes: 4 }).toFixed(1),
        ms512: +R.benchmark({ width: 512, height: 512, passes: 3 }).toFixed(1),
      };
    }
    return { perSamplePass: out, info: R.info() };
  });
  results.timings = t;
  console.log('timings (ms per single-sample pass, SwiftShader software WebGL, 4 cores):', JSON.stringify(t.perSamplePass));
}

// ---- 7. screenshots ---------------------------------------------------------------------
if (doShots && run('shots')) {
  mkdirSync(shotsDir, { recursive: true });
  const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  for (const [i, p] of presets.entries()) {
    for (const [tag, frac] of [['t0', 0], ['tHalf', 0.5]]) {
      await page.evaluate(({ id, frac }) => {
        const R = window.reciprocal;
        R.loadPreset(id, { play: false });
        R.setTime(frac * R.getState().motion.loop);
      }, { id: p.id, frac });
      await page.waitForFunction(() => window.reciprocal.info().samples >= 32, null, { timeout: 120000 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // that image on screen
      const file = path.join(shotsDir, `${i + 1}-${p.id}-${tag}.png`);
      await page.screenshot({ path: file });
      results.shots.push(path.relative(root, file));
      const still = await page.evaluate(({ frac }) => window.reciprocal.renderStill({ width: 768, height: 768, samples: 32, time: frac * window.reciprocal.getState().motion.loop }), { frac });
      const sfile = path.join(shotsDir, `still-${i + 1}-${p.id}-${tag}.png`);
      writeFileSync(sfile, Buffer.from(still.split(',')[1], 'base64'));
      results.shots.push(path.relative(root, sfile));
    }
  }
  // responsive layouts
  for (const [w, h] of [[400, 860], [700, 900]]) {
    const pg = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await pg.goto(pathToFileURL(distFile).href);
    await pg.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0);
    await pg.evaluate(() => window.reciprocal.pause());
    await pg.waitForFunction(() => window.reciprocal.info().samples >= 32, null, { timeout: 120000 });
    const file = path.join(shotsDir, `layout-${w}px.png`);
    await pg.screenshot({ path: file, fullPage: false });
    results.shots.push(path.relative(root, file));
    await pg.close();
  }
  console.log(`screenshots: ${results.shots.length} files in shots/ (reduced motion: ${reduced})`);
}

const csp = await page.evaluate(() => window.__csp);
check('no console errors (and no CSP violations) during the whole run', consoleErrors.length === 0 && csp.length === 0, { errors: consoleErrors.slice(0, 5), cspViolations: csp.slice(0, 5) });
await browser.close();
writeFileSync(path.join(root, only ? 'tests/results-partial.json' : 'tests/results.json'), JSON.stringify(results, null, 1));
console.log(`\n${results.checks.length - failed}/${results.checks.length} checks passed`);
process.exit(failed ? 1 : 0);
