// Narrow-layout checks on emulated phones, a tablet and a ~700 px desktop pane (Playwright,
// Chromium): the image pane stays pinned while only the panel scrolls, the grip resizes the pane
// (and the size persists), the section chips reach every section, pinch / twist work on the
// canvas, landscape phones go side by side, and the desktop layout is unchanged.
//   tests/run.mjs runs these as the section "layout".
//   node tests/layout.mjs [--shots=DIR]   on their own (against dist/); with --shots, screenshots
//                                          of every device at rest and with the panel scrolled (2×).

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { launch } from './browser.mjs';

const require = createRequire(import.meta.url);
const { devices } = require('playwright');

const DEVICES = [
  ['iphone-13', devices['iPhone 13']],
  ['pixel-7', devices['Pixel 7']],
  ['pane-700x900', { viewport: { width: 700, height: 900 }, deviceScaleFactor: 1 }],
  ['ipad-portrait', devices['iPad (gen 7)']],
  ['iphone-13-landscape', devices['iPhone 13 landscape']],
];

/** Geometry of the page: rectangles, scroll sizes, the pane's separator. */
const measure = (page) => page.evaluate(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, b: b.bottom, r: b.right }; };
  const $ = (s) => document.querySelector(s);
  const se = document.scrollingElement;
  const panel = $('#panel'), grip = $('#grip'), nav = $('#panel .jump');
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
  return {
    vw: innerWidth, vh: innerHeight, docH: se.scrollHeight, docW: se.scrollWidth, pageScroll: se.scrollTop,
    canvas: r($('#view')), stage: r($('#stage')), panel: r(panel), play: r($('#transport .play')),
    inset: shown($('#inset')) && !$('#inset').hidden ? r($('#inset')) : null,
    panelScroll: { top: panel.scrollTop, height: panel.scrollHeight, client: panel.clientHeight },
    grip: shown(grip) ? { ...r(grip), now: +grip.getAttribute('aria-valuenow'), role: grip.getAttribute('role') } : null,
    nav: shown(nav) ? r(nav) : null,
    touchAction: { view: getComputedStyle($('#view')).touchAction, panel: getComputedStyle(panel).touchAction, body: getComputedStyle(document.body).touchAction },
    backing: [$('#view').width, $('#view').height], dpr: Math.min(devicePixelRatio, 2),
    samples: window.reciprocal.info().samples,
  };
});

const until = async (page, fn, arg, ms = 20000) => page.waitForFunction(fn, arg, { timeout: ms, polling: 50 });

// No check waits a fixed time: a slow runner (RECIPROCAL_THROTTLE, tests/browser.mjs) only makes them slower.

/** One rendered frame: input sent before it has been dispatched, and the page has drawn. */
const FRAME = 'new Promise((r) => requestAnimationFrame(() => r(0)))';
const frame = (page) => page.evaluate(FRAME);
/** Two frames: the first after a change runs its resize observers (the canvas follows the pane there) after its rAF callbacks. */
const rendered = async (page) => { await frame(page); await frame(page); };

/** Wait until the panel has stopped scrolling: its position unchanged over several rendered frames
 * (a smooth scroll or a fling moves it every frame). */
const settle = (page) => page.evaluate(() => new Promise((done) => {
  const el = document.getElementById('panel');
  let last = el.scrollTop, still = 0, n = 0;
  const f = () => {
    const t = el.scrollTop;
    still = t === last ? still + 1 : 0;
    last = t;
    if (still >= 6 || ++n > 1200) done(); else requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}));

/** Touch input through CDP (as a phone sends it); points are [x, y] in CSS pixels. Each event carries
 * its own time stamp (16 ms apart, a 60 Hz touchscreen), so a slow runner delivering them late
 * changes no velocity and no double-tap timing. */
function touch(cdp) {
  const pts = (ps) => ps.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 }));
  const send = (type, ps, timestamp) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: ps ? pts(ps) : [], timestamp });
  const nextFrame = () => cdp.send('Runtime.evaluate', { expression: FRAME, awaitPromise: true });
  return {
    async gesture(from, to, steps = 8) {
      const t0 = Date.now() / 1000;
      await send('touchStart', from, t0);
      for (let i = 1; i <= steps; i++) {
        const f = i / steps;
        await send('touchMove', from.map((p, k) => [p[0] + (to[k][0] - p[0]) * f, p[1] + (to[k][1] - p[1]) * f]), t0 + 0.016 * i);
        await nextFrame(); // one move per frame, as a finger moves
      }
      await send('touchEnd', null, t0 + 0.016 * (steps + 1));
      await nextFrame();
    },
    /** Two taps whose pointerup time stamps are 150 ms apart, however long the runner takes to send them. */
    async doubleTap(x, y) {
      const t0 = Date.now() / 1000;
      for (const [type, dt] of [['touchStart', 0], ['touchEnd', 0.05], ['touchStart', 0.15], ['touchEnd', 0.2]]) await send(type, type === 'touchStart' ? [[x, y]] : null, t0 + dt);
      await nextFrame();
    },
  };
}

async function boot(context, distFile, errors) {
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 300)));
  await page.goto(pathToFileURL(distFile).href);
  await ready(page);
  return page;
}
async function ready(page) {
  await until(page, () => window.reciprocal && window.reciprocal.info().samples > 0, null, 60000);
  await page.evaluate(() => { window.reciprocal.pause(); return document.fonts.ready.then(() => 0); });
}

/** Everything for one emulated device; returns the per-check details. */
async function device(browser, distFile, name, desc, { shots } = {}) {
  const errors = [];
  const { defaultBrowserType, ...opts } = desc;
  const context = await browser.newContext({ ...opts, deviceScaleFactor: shots ? 2 : 1 });
  const page = await boot(context, distFile, errors);
  const cdp = desc.hasTouch ? await context.newCDPSession(page) : null;
  const t = cdp && touch(cdp);
  const out = { name, viewport: desc.viewport };
  let g = await measure(page);
  const stacked = !!g.grip;
  out.mode = stacked ? 'stacked' : g.panel.x >= g.stage.r - 1 ? 'side by side' : 'other';

  if (shots) {
    await until(page, () => window.reciprocal.info().samples >= 16, null, 120000);
    await page.screenshot({ path: path.join(shots, `${name}-rest.png`) });
  }

  // ---- pinned pane: the page never scrolls, the panel does, the canvas stays in view
  {
    const p = g.panel;
    const before = g.panelScroll.top;
    if (t) await t.gesture([[p.x + p.w / 2, p.y + p.h * 0.8]], [[p.x + p.w / 2, p.y + p.h * 0.2]], 10);
    else { await page.mouse.move(p.x + p.w / 2, p.y + p.h / 2); await page.mouse.wheel(0, 500); }
    await settle(page);
    const swiped = await measure(page);
    await page.evaluate(() => { const el = document.getElementById('panel'); el.scrollTop = el.scrollHeight; });
    await frame(page);
    const bottom = await measure(page);
    const c = bottom.canvas;
    out.pinned = {
      docH: bottom.docH, vh: bottom.vh, docW: bottom.docW, vw: bottom.vw,
      panelScrollHeight: g.panelScroll.height, panelClient: g.panelScroll.client,
      swipedBy: swiped.panelScroll.top - before, pageScrollAfterSwipe: swiped.pageScroll,
      canvasAtBottom: [Math.round(c.x), Math.round(c.y), Math.round(c.r), Math.round(c.b)],
      canvasMoved: Math.abs(c.y - g.canvas.y) + Math.abs(c.x - g.canvas.x),
      square: Math.abs(c.w - c.h), centred: Math.abs(c.x + c.w / 2 - (g.stage.x + g.stage.w / 2)),
      touchAction: bottom.touchAction,
    };
    const q = out.pinned;
    out.pinned.ok = q.docH <= q.vh + 1 && q.docW <= q.vw + 1 && q.panelScrollHeight > q.panelClient + 100 && q.swipedBy > 50
      && q.pageScrollAfterSwipe === 0 && bottom.pageScroll === 0 && c.x >= -0.5 && c.y >= -0.5 && c.r <= q.vw + 0.5 && c.b <= q.vh + 0.5
      && q.canvasMoved < 0.5 && q.square < 1 && q.centred < 1.5 && bottom.play.b <= q.vh
      && q.touchAction.view === 'none' && q.touchAction.panel !== 'none' && q.touchAction.body !== 'none';
    await page.evaluate(() => { document.getElementById('panel').scrollTop = 0; });
  }

  // ---- landscape: side by side at full height, no grip
  if (!stacked) {
    out.side = {
      stage: [Math.round(g.stage.x), Math.round(g.stage.w), Math.round(g.stage.h)], panel: [Math.round(g.panel.x), Math.round(g.panel.w), Math.round(g.panel.h)],
      canvas: Math.round(g.canvas.w), grip: !!g.grip, nav: !!g.nav,
    };
    out.side.ok = !g.grip && !!g.nav && g.panel.x >= g.stage.r - 1 && Math.abs(g.stage.h - g.vh) < 1 && Math.abs(g.panel.h - g.vh) < 1
      && g.canvas.w > 0.7 * g.vh && g.panel.w >= 300;
  }

  // ---- the real-space inset scales with the canvas and can be switched off and on
  {
    const c = g.canvas, i = g.inset;
    const toggled = [];
    await page.click('#panel .jump-chip[data-sec="projection"]');
    await settle(page);
    const box = page.locator('#panel [data-path="view.inset"]');
    for (let k = 0; k < 2; k++) {
      await box.click();
      // the switch hides or shows the inset when the panel and the inset have caught up
      await until(page, (on) => window.reciprocal.getState().view.inset === on && document.getElementById('inset').hidden === !on, k === 1).catch(() => {});
      toggled.push(await page.evaluate(() => ({ state: window.reciprocal.getState().view.inset, hidden: document.getElementById('inset').hidden })));
    }
    out.inset = { canvas: Math.round(c.w), inset: i && Math.round(i.w), toggled };
    out.inset.ok = !!i && i.w >= Math.min(72, 0.34 * c.w) - 1 && i.w <= Math.max(0.27 * c.w, Math.min(72, 0.34 * c.w)) + 1
      && i.x >= c.x && i.b <= c.b && toggled[0].state === false && toggled[0].hidden && toggled[1].state === true && !toggled[1].hidden;
  }

  // ---- section chips: each one opens its section (if closed) and scrolls it into view
  {
    const ids = await page.$$eval('#panel .jump-chip', (b) => b.map((x) => x.dataset.sec));
    const res = [];
    for (const id of ids) {
      await page.evaluate((id) => { document.getElementById(`sec-${id}`).open = false; }, id);
      await page.click(`#panel .jump-chip[data-sec="${id}"]`);
      await settle(page);
      res.push(await page.evaluate((id) => {
        const sec = document.getElementById(`sec-${id}`), s = sec.querySelector('summary').getBoundingClientRect();
        const nav = document.querySelector('#panel .jump').getBoundingClientRect(), p = document.getElementById('panel').getBoundingClientRect();
        const chip = document.querySelector(`#panel .jump-chip[data-sec="${id}"]`);
        return { id, open: sec.open, inView: s.top >= nav.bottom - 1 && s.bottom <= p.bottom + 1, current: chip.getAttribute('aria-current') === 'true', pageScroll: document.scrollingElement.scrollTop };
      }, id));
    }
    out.chips = { sections: res.map((r) => `${r.id}${r.open && r.inView && r.current ? '' : ' (FAIL)'}`) };
    out.chips.ok = ids.length === 7 && res.every((r) => r.open && r.inView && r.current && r.pageScroll === 0);
  }

  if (shots) {
    await page.click('#panel .jump-chip[data-sec="colour"]');
    await settle(page);
    await until(page, () => window.reciprocal.info().samples >= 16, null, 120000);
    await page.screenshot({ path: path.join(shots, `${name}-scrolled.png`) });
  }

  // ---- pinch and twist on the canvas (touch devices)
  if (t) {
    await page.evaluate(() => {
      const R = window.reciprocal, s = R.getState();
      s.lfo = {}; s.morph = { active: false, t: 0, A: null, B: null };
      Object.assign(s.view, { zoom: 1, rot: 0, panX: 0.4, panY: -0.3 });
      R.setState(s);
    });
    await frame(page);
    g = await measure(page);
    const c = g.canvas, cx = c.x + c.w / 2, cy = c.y + c.h / 2, d = c.w * 0.12;
    const m = [cx + c.w * 0.12, cy - c.h * 0.08]; // an off-centre midpoint
    const view = () => page.evaluate(() => window.reciprocal.getState().view);
    // the detector point under the midpoint, from the engine's own pixel mapping
    const uvAt = (x, y) => page.evaluate(({ x, y, c }) => {
      const cv = document.getElementById('view');
      const k = cv.width / c.w;
      return window.reciprocal.pixelToUV((x - c.x) * k, (c.b - y) * k, cv.width, cv.height);
    }, { x, y, c });
    const v0 = await view(), uv0 = await uvAt(...m);
    await t.gesture([[m[0] - d, m[1]], [m[0] + d, m[1]]], [[m[0] - 2 * d, m[1]], [m[0] + 2 * d, m[1]]]);
    const v1 = await view(), uv1 = await uvAt(...m);
    await page.keyboard.press('z');
    const v2 = await view();
    const rot = (a) => [m[0] + d * Math.cos(a), m[1] - d * Math.sin(a)], opp = (a) => rot(a + Math.PI);
    const tw = 40 * Math.PI / 180;
    await t.gesture([rot(0), opp(0)], [rot(tw), opp(tw)]);
    const v3 = await view(), uv3 = await uvAt(...m);
    await page.keyboard.press('z');
    const v4 = await view();
    await t.gesture([[cx, cy]], [[cx - c.w * 0.2, cy]]);
    const v5 = await view();
    await page.keyboard.press('z');
    const v6 = await view();
    const near = (a, b, e) => Math.abs(a - b) < e;
    out.gestures = {
      pinch: { zoom: [v0.zoom, +v1.zoom.toFixed(4)], rot: v1.rot, midpointDrift: +Math.hypot(uv1[0] - uv0[0], uv1[1] - uv0[1]).toExponential(2), undoneZoom: v2.zoom },
      twist: { rot: +v3.rot.toFixed(2), zoom: +v3.zoom.toFixed(4), midpointDrift: +Math.hypot(uv3[0] - uv0[0], uv3[1] - uv0[1]).toExponential(2), undoneRot: v4.rot },
      pan: { panX: [v0.panX, +v5.panX.toFixed(3)], undonePanX: v6.panX },
    };
    out.gestures.ok = near(v1.zoom, 2, 0.08) && near(v1.rot, 0, 1e-9) && Math.hypot(uv1[0] - uv0[0], uv1[1] - uv0[1]) < 0.02 && near(v2.zoom, 1, 1e-9)
      && Math.abs(v3.rot) > 15 && near(v3.zoom, 1, 0.03) && Math.hypot(uv3[0] - uv0[0], uv3[1] - uv0[1]) < 0.02 && near(v4.rot, 0, 1e-9)
      && v5.panX > v0.panX + 0.5 && near(v6.panX, v0.panX, 1e-9);
  }

  // ---- the grip: drag, keys, double-tap; re-render at the new size; persists across a reload
  if (stacked) {
    await page.evaluate(() => { document.getElementById('panel').scrollTop = 0; });
    g = await measure(page);
    const gp = g.grip, x = gp.x + gp.w / 2, y = gp.y + gp.h / 2;
    const expected = Math.min(g.vw - 16, 0.45 * g.vh);
    const start = { pane: Math.round(g.stage.h), canvas: Math.round(g.canvas.w), now: gp.now, role: gp.role };
    const dy = 110;
    // while the grip moves, the canvas is resized every frame: after each resize it must hold an image
    // again by the time the frame is painted (this observer runs after the app's, just before paint)
    await page.evaluate(() => {
      const cv = document.getElementById('view'), probe = document.createElement('canvas');
      probe.width = probe.height = 16;
      const g = probe.getContext('2d', { willReadFrequently: true });
      let size = `${cv.width}x${cv.height}`;
      window.__lit = [];
      window.__probe = new ResizeObserver(() => {
        if (`${cv.width}x${cv.height}` === size) return; // no resize: the canvas keeps the image it showed
        size = `${cv.width}x${cv.height}`;
        g.clearRect(0, 0, 16, 16); g.drawImage(cv, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data;
        let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
        window.__lit.push(s);
      });
      window.__probe.observe(document.getElementById('frame'));
    });
    if (t) await t.gesture([[x, y]], [[x, y + dy]], 6);
    else { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 6; i++) await page.mouse.move(x, y + (dy * i) / 6); await page.mouse.up(); }
    // the release ends the drag scale: wait until the canvas renders at the pane's new size
    await rendered(page);
    await until(page, () => {
      const R = window.reciprocal.info(), w = document.getElementById('view').getBoundingClientRect().width;
      return R.samples > 0 && R.canvas[0] === Math.round(w * Math.min(devicePixelRatio, 2));
    }).catch(() => {});
    const a = await measure(page);
    const lit = await page.evaluate(() => { window.__probe.disconnect(); return window.__lit; });
    const dragged = { pane: Math.round(a.stage.h), canvas: Math.round(a.canvas.w), backing: a.backing, now: a.grip.now, framesDrawnWhileResizing: `${lit.filter((v) => v > 0).length}/${lit.length}` };
    const chrome = start.pane - start.canvas;
    const rerendered = a.backing[0] === Math.round(a.canvas.w * a.dpr) && Math.abs(a.canvas.w - Math.min(g.vw - 16, a.stage.h - chrome)) <= 1 && a.canvas.w > g.canvas.w;
    await page.reload();
    await ready(page);
    const b = await measure(page);
    const reloaded = { pane: Math.round(b.stage.h), stored: await page.evaluate(() => localStorage.getItem('reciprocal-studio/paneSize')) };
    await page.focus('#grip');
    await page.keyboard.press('ArrowUp');
    const k1 = (await measure(page)).grip.now;
    await page.keyboard.press('ArrowDown');
    const k2 = (await measure(page)).grip.now;
    const tap2 = async () => {
      const r = (await measure(page)).grip, x = r.x + r.w / 2, y = r.y + r.h / 2;
      if (t) await t.doubleTap(x, y); else await page.mouse.dblclick(x, y);
      // a double tap moves the pane at once (a missed one fails the check below, on these measurements)
      await until(page, (n) => document.getElementById('grip').getAttribute('aria-valuenow') !== n, String(r.now), 10000).catch(() => {});
      await rendered(page);
      return measure(page);
    };
    const d1 = await tap2();
    const d2 = await tap2();
    out.grip = {
      start, expectedCanvas: Math.round(expected), dragged, rerendered, reloaded, keys: [b.grip.now, k1, k2],
      doubleTap: [Math.round(d1.stage.h), Math.round(d2.stage.h)], bounds: [Math.round(0.25 * g.vh), Math.round(0.75 * g.vh)],
    };
    out.grip.ok = start.role === 'separator' && gp.h + 20 >= 44 && Math.abs(start.canvas - expected) <= 3 && Math.abs(dragged.pane - (start.pane + dy)) <= 3
      && rerendered && lit.length >= 1 && lit.every((v) => v > 0) && Math.abs(reloaded.pane - dragged.pane) <= 2 && reloaded.stored != null
      && Math.abs(k1 - (b.grip.now - 5)) <= 1 && Math.abs(k2 - b.grip.now) <= 1
      && Math.abs(d1.stage.h - 0.25 * g.vh) <= 1 && d2.stage.h > 0.5 * g.vh && d2.stage.h <= 0.75 * g.vh + 1
      && Math.abs(d2.canvas.w - Math.min(g.vw - 16, 0.75 * g.vh - chrome)) <= 3;
  }

  out.errors = errors;
  await context.close();
  return out;
}

/**
 * Panel sections across rebuilds. In one task a section is opened or closed (by a script, its summary or
 * its chip) and a value change then rebuilds the panel, before the section's toggle event (queued for a
 * later task) has run; once that late event has come, the panel is rebuilt again. The section must keep
 * its new state throughout, and a rebuild must keep the view still.
 */
async function sectionState(page) {
  const flip = (how, id, want) => page.evaluate(async ({ how, id, want }) => {
    const R = window.reciprocal;
    const sec = () => document.getElementById(`sec-${id}`);
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(true)));
    const before = sec();
    if (before.open === want) return { how, id, want, error: 'already in that state' };
    const late = new Promise((r) => before.addEventListener('toggle', () => r(true), { once: true }));
    if (how === 'script') before.open = want;
    else if (how === 'summary') before.querySelector('summary').click();
    else document.querySelector(`#panel .jump-chip[data-sec="${id}"]`).click();
    // in the same task, a value change that rebuilds the panel (the export size: as in the test that failed on CI)
    const size = document.querySelector('[data-path="output.still.size"]');
    size.value = size.value === '1024' ? '2048' : '1024';
    size.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve(); // the rebuild (a microtask) has run
    const rebuilt = sec() !== before, afterRebuild = sec().open;
    let n = 0;
    const lateToggle = await Promise.race([late, (async () => { while (n++ < 600) await frame(); return false; })()]);
    R.setState(R.getState()); // another rebuild, after the replaced section's toggle event
    await frame();
    return { how, id, want, rebuilt, afterRebuild, lateToggle, afterLateToggle: sec().open };
  }, { how, id, want });
  const cases = [];
  for (const [how, id, want] of [['script', 'export', true], ['script', 'export', false], ['summary', 'colour', true], ['summary', 'colour', false], ['chip', 'motion', true]]) {
    cases.push(await flip(how, id, want));
  }
  // the chip's scroll carries on through both rebuilds
  await settle(page);
  const chipInView = await page.evaluate(() => {
    const s = document.querySelector('#sec-motion > summary').getBoundingClientRect();
    const nav = document.querySelector('#panel .jump').getBoundingClientRect(), p = document.getElementById('panel').getBoundingClientRect();
    return s.top >= nav.bottom - 1 && s.bottom <= p.bottom + 1;
  });
  // a section above the view changes height (another projection type): the section at the top stays put
  const view = await page.evaluate(async () => {
    const R = window.reciprocal, panel = document.getElementById('panel');
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const proj = () => document.getElementById('sec-projection');
    if (!proj().open) proj().querySelector('summary').click();
    const top = () => document.getElementById('sec-colour').getBoundingClientRect().top - panel.getBoundingClientRect().top;
    panel.scrollTop += top() - panel.querySelector('.jump').offsetHeight;
    await frame();
    const y0 = top(), h0 = proj().offsetHeight;
    const s = R.getState();
    s.projection.type = s.projection.type === 'shell' ? 'polar' : 'shell';
    R.setState(s);
    await frame();
    const y1 = top(), h1 = proj().offsetHeight, s1 = panel.scrollTop;
    R.setState(R.getState()); // nothing changes height: nothing scrolls
    await frame();
    return { projectionHeight: [h0, h1], colourTop: [Math.round(y0), Math.round(y1)], scrollAcrossSameRebuild: [s1, panel.scrollTop], projectionOpen: proj().open };
  });
  const ok = cases.length === 5 && cases.every((c) => !c.error && c.rebuilt && c.afterRebuild === c.want && c.lateToggle && c.afterLateToggle === c.want)
    && chipInView && view.projectionOpen && view.projectionHeight[0] !== view.projectionHeight[1]
    && Math.abs(view.colourTop[1] - view.colourTop[0]) <= 1 && view.scrollAcrossSameRebuild[0] === view.scrollAcrossSameRebuild[1];
  return { cases: cases.map((c) => c.error ? `${c.how} ${c.id}: ${c.error}` : `${c.how} ${c.want ? 'opens' : 'closes'} ${c.id}: ${c.afterRebuild ? 'open' : 'closed'} after the rebuild, ${c.afterLateToggle ? 'open' : 'closed'} after its late toggle${c.lateToggle ? '' : ' (no toggle event)'}`), chipInView, view, ok };
}

export async function layoutChecks({ browser, check, results, distFile, shots = null }) {
  if (shots) mkdirSync(shots, { recursive: true });
  const out = (results.layout = { devices: [] });
  for (const [name, desc] of DEVICES) out.devices.push(await device(browser, distFile, name, desc, { shots }));
  const D = out.devices;
  const det = (k) => Object.fromEntries(D.filter((d) => d[k]).map((d) => [d.name, d[k]]));
  check(`layout: on ${D.length} devices the page never scrolls; the panel scrolls beneath the image pane, which stays in view`, D.every((d) => d.pinned.ok), det('pinned'));
  const st = D.filter((d) => d.mode === 'stacked');
  check('layout: the grip resizes the pane (drag, arrow keys, double-tap); the canvas re-renders at the new size, also in every frame of the drag; the size persists across a reload',
    st.length === 4 && st.every((d) => d.grip?.ok), det('grip'));
  check('layout: each section chip opens its section and scrolls it into view', D.every((d) => d.chips.ok), det('chips'));
  const tch = D.filter((d) => d.gestures);
  check('layout: pinch zooms about the midpoint, twist rotates the view, one-finger drag pans; one undo step each (touch devices)',
    tch.length === 4 && tch.every((d) => d.gestures.ok), det('gestures'));
  check('layout: landscape phone — image pane left at full height, panel right, no grip', D.filter((d) => d.side).length === 1 && D.every((d) => !d.side || d.side.ok), det('side'));
  check('layout: the real-space inset scales with the canvas and can be switched off and on', D.every((d) => d.inset.ok), det('inset'));

  // the desktop layout is as it was: two columns, no grip, no section chips
  {
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await boot(context, distFile, errors);
    const g = await measure(page);
    const pad = await page.evaluate(() => getComputedStyle(document.getElementById('stage')).padding);
    await context.close();
    out.desktop = { stage: [g.stage.x, g.stage.w, g.stage.h], panel: [g.panel.x, g.panel.w], canvas: [g.canvas.w, g.canvas.h], pad, grip: !!g.grip, nav: !!g.nav };
    check('layout: desktop (1280×800) unchanged — two columns, no grip, no section chips',
      !g.grip && !g.nav && g.stage.w === 832 && g.panel.x === 832 && g.panel.w === 448 && g.stage.h === 800 && g.canvas.w === 718 && pad === '14px 14px 10px' && !errors.length,
      out.desktop);
    D.push({ name: 'desktop-1280x800', errors });
  }

  // panel sections keep their open state across rebuilds; the view stays still
  {
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 700, height: 900 }, deviceScaleFactor: 1 });
    const page = await boot(context, distFile, errors);
    out.sections = await sectionState(page);
    await context.close();
    check('layout: a section opened or closed just before a panel rebuild (by a script, its summary or its chip) stays so, also after its late toggle event; a rebuild keeps the view still',
      out.sections.ok, out.sections);
    D.push({ name: 'sections-700x900', errors });
  }
  const errs = D.flatMap((d) => d.errors.map((e) => `${d.name}: ${e}`));
  check('layout: no console errors on the emulated devices', errs.length === 0, { errors: errs.slice(0, 5) });
}

// ---- on its own: node tests/layout.mjs [--shots=DIR] -----------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const shots = process.argv.find((a) => a.startsWith('--shots='))?.slice(8) || null;
  const browser = await launch();
  let failed = 0, n = 0;
  const check = (name, ok, detail = {}) => {
    n++; if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  };
  await layoutChecks({ browser, check, results: {}, distFile: path.join(root, 'dist/index.html'), shots: shots && path.resolve(shots) });
  await browser.close();
  console.log(`\n${n - failed}/${n} layout checks passed`);
  process.exit(failed ? 1 : 0);
}
