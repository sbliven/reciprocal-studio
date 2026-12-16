// Reciprocal-space inset (src/physics/recip.js, src/ui/recip-inset.js):
//   - the lab-frame reciprocal basis (T·A)^−T is dual to the direct basis T·A and puts Bragg peaks
//     of cpuIntensity on its integer combinations
//   - what the inset marks as on the surface is what the image shows (section, κ = 0), and on the
//     Ewald sphere the highlighted nodes have small excitation errors
//   - the drawn patch is projectUV on the visible region, for every projection module
//   - the zone-axis readout; rotate-crystal drags (one undo step); orbit drags change nothing;
//     the visibility preference; insets never reach exported renders
//   tests/run.mjs runs these as the section "recip".

import { pathToFileURL } from 'node:url';
import { orientationMatrix, orientationAngles, axisAngle } from '../src/physics/recip.js';
import { mul } from '../src/util/math.js';

// No fixed sleeps: every wait is on a condition (Playwright's waitForFunction) or on the app's next
// animation frame. Input handlers of the inset run inside Playwright's awaited dispatch, so drags
// and key presses need no wait at all.

/** In-page: a clean single-component state (no oscillators, plain view) with overrides. */
const BASE = () => {
  // The app evaluates a changed state in the animation-frame callback it requests at the change
  // (callbacks run in the order they were requested), so once a frame requested after the change
  // has run, the app and both insets show the new state.
  window.__recipFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  window.__recipUntil = async (f, frames = 1200) => {
    for (let i = 0; i < frames && !f(); i++) await window.__recipFrame();
    return !!f();
  };
  window.__recipBase = (comp = {}, extra = {}) => {
    const R = window.reciprocal;
    const s = R.presetState(0);
    s.lfo = {};
    s.morph = { active: false, t: 0, A: null, B: null };
    s.view = { ...s.view, zoom: 1, panX: 0, panY: 0, rot: 0, yaw: 0, pitch: 0, dispersion: 0, beamStop: 0, ...(extra.view || {}) };
    s.projection.type = extra.projection || 'section';
    s.projection.params.section = { kappa: 0, offX: 0, offY: 0, offZ: 0 };
    Object.assign(s.projection.params[s.projection.type], extra.params || {});
    s.combine = 'incoherent';
    s.colour.mode = 'channels';
    s.components = [{
      type: 'periodic',
      motif: [{ x: 0, y: 0, z: 0, w: 1, size: 0, shape: 'point', color: [1, 1, 1] }],
      ...comp,
      params: { periodic: { a: 1, b: 1, c: 1, alpha: 90, beta: 90, gamma: 90, Na: 8, Nb: 8, Nc: 8, peak: 'laue', ...(comp.periodic || {}) } },
    }];
    R.setState(s, { record: false });
    return s;
  };
  // inverse of the view transform: detector (u, v) → pixel position (y up, as pixelToUV)
  window.__uvToPixel = (uv, W, H) => {
    const s = window.reciprocal.getState().view, half = 0.5 * Math.min(W, H), sc = 6 / s.zoom, r = (s.rot * Math.PI) / 180;
    const du = uv[0] - s.panX, dv = uv[1] - s.panY;
    const x = Math.cos(r) * du + Math.sin(r) * dv, y = -Math.sin(r) * du + Math.cos(r) * dv;
    return [(x / sc) * half + 0.5 * W, (y / sc) * half + 0.5 * H];
  };
};

export async function recipChecks({ browser, page, check, results, distFile, consoleErrors = [] }) {
  const out = (results.recip = {});
  const errors0 = consoleErrors.length;
  /** Wait for a page condition; false (a failed check, not a thrown error) if it never holds. */
  const until = (pg, fn, arg, ms = 30000) => pg.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
  await page.evaluate(BASE);
  await page.evaluate(() => window.reciprocal.pause());

  // ---- 1. the reciprocal basis --------------------------------------------------------------
  out.basis = await page.evaluate(() => {
    const R = window.reciprocal;
    const cases = [
      { periodic: {}, transform: {} },
      { periodic: { a: 1.2, b: 0.9, c: 1.4, alpha: 80, beta: 105, gamma: 65 }, transform: { rotZ: 20, tiltX: 35, tiltY: -50 } },
      { periodic: { gamma: 120 }, transform: { rotZ: -70, tiltX: 12, scaleX: 1.3, scaleY: 0.8, shear: 0.4 } },
      { periodic: { a: 0.7, c: 2.2, beta: 118 }, transform: { tiltX: 90, tiltY: 45, shear: -0.9, scaleY: 1.7 } },
    ];
    let dual = 0, peak = 0, zero = 0, n = 0;
    for (const cs of cases) {
      const T = { rotZ: 0, tiltX: 0, tiltY: 0, scaleX: 1, scaleY: 1, shear: 0, ...cs.transform };
      window.__recipBase({ transform: T, periodic: { ...cs.periodic, Na: 5, Nb: 5, Nc: 5 } });
      const sc = R.recipScene({ time: 0 });
      const c = sc.comps[0];
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
        const d = c.recip[i][0] * c.direct[j][0] + c.recip[i][1] * c.direct[j][1] + c.recip[i][2] * c.direct[j][2];
        dual = Math.max(dual, Math.abs(d - (i === j ? 1 : 0)));
      }
      for (const hkl of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [2, -1, 1], [-1, 3, -2], [3, 2, 1]]) {
        const q = [0, 1, 2].map((r) => hkl[0] * c.recip[0][r] + hkl[1] * c.recip[1][r] + hkl[2] * c.recip[2][r]);
        peak = Math.max(peak, Math.abs(R.cpuIntensity(q).I[0] - 1));
        // one fifth of a reciprocal vector off the node: the first zero of a 5-cell Laue peak
        const qz = q.map((v, r) => v + c.recip[n % 3][r] / 5);
        zero = Math.max(zero, R.cpuIntensity(qz).I[0]);
        n++;
      }
    }
    return { cases: cases.length, nodes: n, maxDualityError: dual, maxPeakError: peak, maxOffPeak: zero };
  });
  check('recip: the lab-frame reciprocal basis (T·A)^−T is dual to T·A (a*·a = 1, a*·b = 0 …) and cpuIntensity peaks on its integer combinations (non-orthogonal cells, tilts, affine shear)',
    out.basis.maxDualityError < 1e-9 && out.basis.maxPeakError < 1e-9 && out.basis.maxOffPeak < 1e-12, out.basis);

  // ---- 2. section, κ = 0: what the inset marks is what the image shows -------------------------
  out.section = await page.evaluate(() => {
    const R = window.reciprocal;
    const [W, H] = [640, 512];
    const view = { zoom: 1.4, panX: 0.3, panY: -0.2, rot: 20 };
    const px = (uv) => window.__uvToPixel(uv, W, H);
    // (a) an untilted 2D crystal: rods along c*, each crossing the plane at an (h, k) peak
    window.__recipBase({ periodic: { Na: 12, Nb: 12, Nc: 1 } }, { view });
    let sc = R.recipScene({ width: W, height: H, time: 0 });
    const rods = sc.rods.length;
    const rodHits = sc.rods.flatMap((r) => r.hits);
    const rodI = rodHits.map((h) => { const p = px(h.uv); return R.cpuPixel(p[0], p[1], W, H)[0]; });
    // the visible (h, k) nodes within the inset's radius, all hit?
    let expected = 0;
    for (let h = -9; h <= 9; h++) for (let k = -9; k <= 9; k++) {
      if (Math.hypot(h, k) >= sc.radius) continue;
      const p = px([h, k]);
      if (p[0] > 0.5 && p[0] < W - 0.5 && p[1] > 0.5 && p[1] < H - 0.5) expected++;
    }
    // (b) a 3D crystal tilted by atan(1/3) about x: the nodes with l = −k/3 lie in the plane
    window.__recipBase({ periodic: { Na: 8, Nb: 8, Nc: 8 }, transform: { rotZ: 0, tiltX: (Math.atan(1 / 3) * 180) / Math.PI, tiltY: 0, scaleX: 1, scaleY: 1, shear: 0 } }, { view });
    sc = R.recipScene({ width: W, height: H, time: 0 });
    let maxDiff = 0, onMin = Infinity, offMax = 0, on = 0, off = 0, offHit = 0, offDark = 0;
    for (const n of sc.nodes) {
      const hit = n.hits[0];
      if (!hit) { off++; continue; } // too far from the surface to be refined: no glow
      const p = px(hit.uv);
      const I = R.cpuPixel(p[0], p[1], W, H)[0];
      if (n.on) { on++; onMin = Math.min(onMin, I); maxDiff = Math.max(maxDiff, Math.abs(I - hit.glow)); } // the glow is that pixel's value else { off++; offHit++; offMax = Math.max(offMax, I); if (I < 0.06) offDark++; }
    }
    return {
      rods, rodHits: rodHits.length, expectedHits: expected, rodPeakMin: Math.min(...rodI),
      nodes: sc.nodes.length, on, off, offHit, offDark, onMinIntensity: onMin, offMaxIntensity: offMax, maxGlowVsImage: maxDiff,
    };
  });
  const S = out.section;
  check('recip: section κ = 0 — rod crossings of an untilted 2D crystal and the on-surface nodes of a tilted 3D crystal map (inverse view transform) to Bragg peaks of cpuPixel; off-surface nodes are dark there',
    S.rodHits === S.expectedHits && S.rodHits > 0 && S.rodPeakMin > 0.999
      && S.on > 0 && S.off > 0 && S.onMinIntensity >= 0.5 && S.offMaxIntensity < 0.5 && S.offDark >= 0.9 * S.offHit && S.maxGlowVsImage < 1e-6, S);

  // ---- 3. Ewald sphere: excitation errors ---------------------------------------------------------
  out.ewald = await page.evaluate(() => {
    const R = window.reciprocal;
    const N = 8;
    window.__recipBase({ periodic: { Na: N, Nb: N, Nc: N }, transform: { rotZ: 10, tiltX: 18, tiltY: 27, scaleX: 1, scaleY: 1, shear: 0 } },
      { projection: 'ewald', params: { lambda: 0.12, D: 1, u0: 0, v0: 0 }, view: { yaw: 10, pitch: -5 } });
    const sc = R.recipScene({ width: 512, height: 512, time: 0 });
    const k = 1 / 0.12, b = sc.lab.beam;
    const exc = (q) => Math.hypot(q[0] + k * b[0], q[1] + k * b[1], q[2] + k * b[2]) - k;
    let maxOn = 0, missed = 0, on = 0, close = 0, distErr = 0;
    for (const n of sc.nodes) {
      const s = exc(n.q);
      if (n.on) { on++; maxOn = Math.max(maxOn, Math.abs(s)); }
      const h = n.hits[0];
      if (h && Math.abs(s) < 0.2 / N && Math.abs(h.dist - Math.abs(s)) < 1e-6) { close++; if (!n.on) missed++; }
      if (h && Math.abs(s) < 0.5) distErr = Math.max(distErr, h.dist - Math.abs(s)); // nearest point never beats the sphere
    }
    // small λ: the sphere is nearly the plane, and a node of the zero layer lies on it
    window.__recipBase({ periodic: { Na: N, Nb: N, Nc: N } }, { projection: 'ewald', params: { lambda: 0.001, D: 1, u0: 0, v0: 0 } });
    const sc2 = R.recipScene({ width: 512, height: 512, time: 0 });
    const node = (hkl) => sc2.nodes.find((n) => n.hkl && n.hkl.every((x, i) => x === hkl[i]));
    const n100 = node([1, 0, 0]), n001 = node([0, 0, 1]);
    return {
      nodes: sc.nodes.length, on, maxOnExcitation: maxOn, threshold: 0.77 / N, nearSphere: close, nearSphereMissed: missed, distVsExcitation: distErr,
      smallLambda: { on100: n100?.on, qz100: n100?.hits[0]?.q[2], on001: n001?.on },
    };
  });
  const E = out.ewald;
  check('recip: Ewald sphere — every highlighted node has excitation error below the Laue threshold, nodes within 0.2/N of the sphere are highlighted, and at λ = 0.001 node (100) lies on the near-flat sphere (q_z ≈ 0)',
    E.on > 0 && E.maxOnExcitation < E.threshold && E.nearSphere > 0 && E.nearSphereMissed === 0 && E.distVsExcitation > -1e-9
      && E.smallLambda.on100 === true && Math.abs(E.smallLambda.qz100) < 1e-3 && E.smallLambda.on001 === false, E);

  // ---- 4. the patch is projectUV on the visible region, for every projection module --------------
  out.patch = await page.evaluate(() => {
    const R = window.reciprocal;
    const res = [];
    for (const proj of R.listModules().projections) {
      window.__recipBase({}, { projection: proj.id, view: { zoom: 1.7, panX: 0.8, panY: -0.4, rot: 33, yaw: 14, pitch: -9, dispersion: 0.07 } });
      const [W, H] = [400, 300];
      const sc = R.recipScene({ width: W, height: H, time: 0 });
      let exact = true, points = 0;
      for (const p of sc.patches) {
        for (let k = 0; k < p.G * p.G; k++) {
          const pr = R.cpuProject(p.uv[k]);
          const q = pr.q[p.channel ?? 1];
          if (q[0] !== p.q[3 * k] || q[1] !== p.q[3 * k + 1] || q[2] !== p.q[3 * k + 2]) exact = false;
          points++;
        }
      }
      const G = sc.patches[0].G, uv = sc.patches[0].uv;
      const c0 = R.pixelToUV(0, 0, W, H), c1 = R.pixelToUV(W, H, W, H);
      const corners = uv[0][0] === c0[0] && uv[0][1] === c0[1] && uv[G * G - 1][0] === c1[0] && uv[G * G - 1][1] === c1[1];
      res.push({ id: proj.id, patches: sc.patches.length, points, exact, corners, deco: sc.deco.map((d) => d.type).join(',') || 'none' });
    }
    return res;
  });
  check('recip: the surface patch equals projectUV exactly at every grid point (three channels with dispersion), its grid spans exactly the visible region, for every projection module',
    out.patch.length >= 4 && out.patch.every((p) => p.exact && p.corners && p.patches === 3 && p.points > 0), { projections: out.patch });

  // ---- 5. zone axis readout --------------------------------------------------------------------
  out.zone = await page.evaluate(() => {
    const R = window.reciprocal;
    const T = (o) => ({ rotZ: 0, tiltX: 0, tiltY: 0, scaleX: 1, scaleY: 1, shear: 0, ...o });
    const z = (tr, extra, periodic) => { window.__recipBase({ transform: T(tr), periodic }, extra); return R.recipScene({ time: 0 }).zone.text; };
    return {
      untilted: z({}), hexagonal: z({}, {}, { gamma: 120 }), tiltX90: z({ tiltX: 90 }), tiltY90: z({ tiltY: 90 }), yaw90: z({}, { view: { yaw: 90 } }),
      rotZ45tiltX90: z({ rotZ: 45, tiltX: 90 }), oblique: z({ tiltX: 30, tiltY: 20 }),
    };
  });
  const Z = out.zone;
  check('recip: zone-axis readout — [0 0 1] untilted with the beam along z; [0 1 0] after a 90° tilt about x, [1 0 0] after 90° about y or a 90° beam yaw',
    Z.untilted === '[0 0 1]' && Z.hexagonal === '[0 0 1]' && Z.tiltX90 === '[0 1 0]' && Z.tiltY90 === '[1 0 0]' && Z.yaw90 === '[1 0 0]'
      && Z.rotZ45tiltX90 === '[0 1 0]' && Z.oblique !== '[0 0 1]', Z);

  // ---- 6a. Euler angles of the trackball (Node: the same module the page bundles) -----------------
  {
    const err = (A, B) => Math.max(...A.map((x, i) => Math.abs(x - B[i])));
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let roundTrip = 0, range = true;
    for (let i = 0; i < 500; i++) {
      const R = axisAngle((() => { const v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], n = Math.hypot(...v); return v.map((x) => x / n); })(), rnd() * 2 * Math.PI);
      const a = orientationAngles(R, [rnd() * 360 - 180, rnd() * 360 - 180, rnd() * 360 - 180]);
      roundTrip = Math.max(roundTrip, err(orientationMatrix(a), R));
      range = range && a.every((x) => x > -180 && x <= 180);
    }
    // through gimbal lock: turn about lab x from tiltX = 60° to 120° in 1° steps (rotZ 0, tiltY 20)
    let prev = [0, 60, 20], maxStep = 0, path = 0;
    for (let b = 61; b <= 120; b++) {
      const R = orientationMatrix([0, b, 20]);
      const a = orientationAngles(R, prev);
      maxStep = Math.max(maxStep, ...a.map((x, i) => Math.abs(x - prev[i])));
      path = Math.max(path, err(a, [0, b, 20]));
      prev = a;
    }
    // exactly at the lock rotZ keeps its previous value and rotZ + tiltY carries the rest
    const lock = orientationAngles(orientationMatrix([35, 90, -10]), [35, 88, -12]);
    // a trackball turn composed in the lab frame stays a rotation
    const turned = orientationMatrix(orientationAngles(mul(axisAngle([0, 0.6, 0.8], 0.3), orientationMatrix([10, 20, 30])), [10, 20, 30]));
    out.euler = { roundTrip, range, gimbalPathMaxStep: maxStep, gimbalPathError: path, lock, turnedError: err(turned, mul(axisAngle([0, 0.6, 0.8], 0.3), orientationMatrix([10, 20, 30]))) };
  }
  const U = out.euler;
  check('recip: Euler angles (rotZ, tiltX, tiltY) of a rotation round-trip for 500 random rotations, stay continuous through gimbal lock (tiltX = 90°) and keep rotZ there',
    U.roundTrip < 1e-12 && U.range && U.gimbalPathMaxStep <= 1 + 1e-9 && U.gimbalPathError < 1e-9 && Math.abs(U.lock[0] - 35) < 1e-9 && Math.abs(U.lock[1] - 90) < 1e-9
      && Math.abs(U.lock[2] + 10) < 1e-9 && U.turnedError < 1e-12, U);

  // ---- 6. interaction: orbit (no state change), rotate crystal (one undo step), tap / Escape, presets --
  {
    // a person drags what the inset already shows: let the app's frame for this state run first
    await page.evaluate(async () => {
      const R = window.reciprocal;
      R.loadPreset('rainbow-laue', { play: false });
      const s = R.getState();
      s.lfo = { 'components.0.transform.tiltY': { amp: 6, cycles: 1, phase: 0.4, wave: 'sine' } }; // an oscillator on an angle
      s.components[0].transform = { ...s.components[0].transform, rotZ: 170, tiltX: 18, tiltY: 27 };
      R.setState(s); // one recorded step before the drag
      R.setTime(3);
      await window.__recipFrame();
    });
    const box = await page.evaluate(() => { const b = document.getElementById('recip').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const state = () => page.evaluate(() => JSON.stringify(window.reciprocal.getState()));
    const info = () => page.evaluate(() => window.reciprocal.recipInset());
    // pointer and key handlers run synchronously inside each awaited dispatch (checked under 8× CPU
    // throttling), so the state and camera are final when these calls return
    const drag = async (dx, dy, shift) => {
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(cx + (dx * i) / 8, cy + (dy * i) / 8);
      await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
    };
    const s0 = await state();
    const cam0 = (await info()).camera;
    await drag(50, 20, false);
    const s0b = await state(), cam1 = (await info()).camera;
    await drag(42, -30, true);
    const s1 = await state();
    await page.keyboard.press('z');
    const s2 = await state();
    await page.keyboard.press('Shift+Z');
    const s3 = await state();
    const t = (s) => JSON.parse(s).components[0].transform;
    const strip = (s) => { const o = JSON.parse(s); delete o.components[0].transform; return JSON.stringify(o); };
    // the drag direction: dragging right turns the crystal about the screen's up axis
    const [a0, a1] = [t(s0), t(s1)];
    out.drag = {
      orbit: { stateUnchanged: s0b === s0, camera: [[+cam0.azim.toFixed(1), +cam0.elev.toFixed(1)], [+cam1.azim.toFixed(1), +cam1.elev.toFixed(1)]] },
      rotate: { before: [a0.rotZ, a0.tiltX, a0.tiltY], after: [a1.rotZ, a1.tiltX, a1.tiltY], onlyTransformChanged: strip(s0) === strip(s1) },
      undoRestoresExactly: s2 === s0, redoRestoresExactly: s3 === s1,
      lfoKept: JSON.parse(s1).lfo['components.0.transform.tiltY']?.amp === 6,
    };
    // tap: larger view; Escape: back; camera presets by key
    await page.mouse.click(cx, cy);
    const bigOn = await until(page, () => window.reciprocal.recipInset().big);
    const bigBox = await page.evaluate(() => document.getElementById('recip').getBoundingClientRect().width);
    await page.keyboard.press('Escape');
    const back = await until(page, () => !window.reciprocal.recipInset().big);
    await page.focus('#recip');
    // the presets ease into place: wait until the camera has arrived (within 0.01°)
    const preset = async (key, id, [az, el]) => {
      await page.keyboard.press(key);
      const arrived = await until(page, ({ id, az, el }) => {
        const c = window.reciprocal.recipInset().camera;
        return c.preset === id && Math.abs(c.azim - az) < 0.01 && Math.abs(c.elev - el) < 0.01;
      }, { id, az, el });
      const c = (await info()).camera;
      return { arrived, preset: c.preset, azim: +c.azim.toFixed(3), elev: +c.elev.toFixed(3) };
    };
    const beam = await preset('b', 'beam', [0, 0]);
    const side = await preset('s', 'side', [90, 0]);
    const iso = await preset('i', 'iso', [-38, 24]);
    out.drag.tap = { big: bigOn, bigWidth: Math.round(bigBox), smallWidth: Math.round(box.w), back };
    out.drag.cameras = { beam, side, iso };
    out.drag.unchangedByViewing = (await state()) === s3;
  }
  const D = out.drag;
  check('recip: dragging the inset orbits its camera without touching the state; shift-drag turns the crystal (orientation only, oscillators kept), one undo step restores it exactly, redo replays it',
    D.orbit.stateUnchanged && D.orbit.camera[0].join() !== D.orbit.camera[1].join() && D.rotate.onlyTransformChanged
      && D.rotate.before.join() !== D.rotate.after.join() && D.undoRestoresExactly && D.redoRestoresExactly && D.lfoKept, D);
  check('recip: tap enlarges the inset and Escape returns; B / S / I ease the camera to the beam, side and iso views; none of it changes the state',
    D.tap.big && D.tap.back && D.tap.bigWidth > D.tap.smallWidth
      && D.cameras.beam.arrived && D.cameras.side.arrived && D.cameras.iso.arrived
      && D.unchangedByViewing, { tap: D.tap, cameras: D.cameras, unchangedByViewing: D.unchangedByViewing });

  // ---- 7. exports never show an inset; its visibility is a preference ------------------------------
  out.exports = await page.evaluate(async () => {
    const R = window.reciprocal, $ = (id) => document.getElementById(id);
    R.loadPreset('ewald-bloom', { play: false });
    R.setTime(2);
    await window.__recipFrame();
    const insetShown = !$('recip-box').hidden && !$('inset').hidden;
    const a = await R.renderStill({ width: 160, height: 160, samples: 2, time: 2 });
    document.querySelector('#panel [data-pref="recipInset"]').click();
    const s = R.getState(); s.view.inset = false; R.setState(s, { record: false });
    // the real-space inset follows the evaluated state, so it hides once the app's frame has run
    const hidden = await window.__recipUntil(() => $('recip-box').hidden && $('inset').hidden);
    const b = await R.renderStill({ width: 160, height: 160, samples: 2, time: 2 });
    const stored = localStorage.getItem('reciprocal-studio/recipInset');
    document.querySelector('#panel [data-pref="recipInset"]').click();
    s.view.inset = true; R.setState(s, { record: false });
    const back = await window.__recipUntil(() => !$('recip-box').hidden && !$('inset').hidden);
    const inState = JSON.stringify(R.getState()).includes('recip');
    return { insetShown, identicalRenders: a === b, hidden, stored, back, prefNotInState: !inState };
  });
  const X = out.exports;
  check('recip: renderStill output is identical with both insets shown and hidden (no inset in exports); the visibility is a localStorage preference, not sketch state',
    X.insetShown && X.identicalRenders && X.hidden && X.stored === 'false' && X.back && X.prefNotInState, X);

  // ---- 8. the preference survives a reload; a fresh page has no errors -----------------------------
  {
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pg = await context.newPage();
    pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    pg.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 300)));
    await pg.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    await pg.goto(pathToFileURL(distFile).href);
    const ready = () => pg.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0, null, { timeout: 60000 });
    await ready();
    const first = await pg.evaluate(() => window.reciprocal.recipInset().visible);
    await pg.evaluate(() => { document.getElementById('sec-projection').open = true; });
    await pg.click('#panel .ctl-toggle:has([data-pref="recipInset"]) label');
    const switchedOff = await until(pg, () => !window.reciprocal.recipInset().visible && localStorage.getItem('reciprocal-studio/recipInset') === 'false');
    await pg.reload();
    await ready();
    const afterReload = await pg.evaluate(() => ({ visible: window.reciprocal.recipInset().visible, hidden: document.getElementById('recip-box').hidden }));
    await pg.evaluate(() => localStorage.removeItem('reciprocal-studio/recipInset'));
    const csp = await pg.evaluate(() => window.__csp);
    await context.close();
    out.prefs = { first, switchedOff, afterReload, errors, csp };
  }
  const P = out.prefs;
  const errs = consoleErrors.slice(errors0);
  check('recip: switched off, the inset stays off across a reload; no console errors or CSP violations',
    P.first === true && P.switchedOff && P.afterReload.visible === false && P.afterReload.hidden && P.errors.length === 0 && P.csp.length === 0 && errs.length === 0,
    { ...P, mainPageErrors: errs.slice(0, 5) });
}
