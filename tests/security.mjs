// Security regression checks (review of v1):
//   1. imported media: the Blob type comes from the bytes (PNG / WebM / MP4), never from the file
//   2. malformed states are sanitised on every entry path; boot never bricks, also with odd stored sketch records
//   3. __proto__ payloads do not pollute Object.prototype
//   4. zips: only expected entries, size limits checked before anything is unpacked; PNGs over 16384 px refused from the header
//   5. quasicrystal enumeration is bounded whatever n and M are
//   6. tools/render.mjs rejects or clamps bad numbers
//   7. the CSP build (npm run build:pages): hash matches, no violations
// The page is served over http (a real origin, as on GitHub Pages) so blob URLs can be opened in a new tab.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { zipSync, unzipSync, strToU8, zlibSync } from 'fflate';
import { addITXt, crc32 } from '../src/io/png.js';
import { parseImport, renderBundle } from '../src/io/formats.js';
import { presetState } from '../src/presets/presets.js';
import { enumeratePeaks } from '../src/physics/quasi.js';

const b64 = (u8) => Buffer.from(u8).toString('base64');
const json = (o) => strToU8(JSON.stringify(o));
const clone = (o) => JSON.parse(JSON.stringify(o));
const timeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer within ${ms} ms`)), ms))]);
const WEBM = [0x1a, 0x45, 0xdf, 0xa3]; // EBML magic
const MEDIA_TYPES = ['image/png', 'video/webm', 'video/mp4'];

/** A 1×1 PNG whose header declares width × height (the pixel data stays one pixel). */
function tinyPNG(width, height) {
  const chunk = (type, data) => {
    const c = Buffer.alloc(12 + data.length);
    c.writeUInt32BE(data.length, 0); c.write(type, 4, 'latin1'); Buffer.from(data).copy(c, 8);
    c.writeUInt32BE(crc32(c, 4, 8 + data.length), 8 + data.length);
    return c;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(new Uint8Array([0, 200, 100, 50, 255]))), chunk('IEND', [])]));
}

/** Declare every entry of a stored zip as deflated to `size` bytes (central directory only; data untouched). */
function declareSize(zip, size) {
  const b = Buffer.from(zip);
  for (let i = 0; i + 46 <= b.length; i++) {
    if (b.readUInt32LE(i) === 0x02014b50) { b.writeUInt16LE(8, i + 10); b.writeUInt32LE(size, i + 24); }
  }
  return new Uint8Array(b);
}

export async function securityChecks({ browser, check, results, root, distFile }) {
  const out = (results.security = {});
  const errors = [];
  const html = readFileSync(distFile);
  const server = createServer((req, res) => {
    if (req.url !== '/') { res.writeHead(204); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const ready = (page, ms = 60000) => page.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0, null, { timeout: ms });
  const contexts = [];
  const violations = [];
  const close = async (c) => {
    for (const p of c.pages()) violations.push(...(await p.evaluate(() => window.__csp || []).catch(() => [])));
    await c.close();
  };
  async function open({ init, collect = errors } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    contexts.push(context);
    await context.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    if (init) await context.addInitScript(init);
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') collect.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => collect.push('pageerror: ' + String(e).slice(0, 300)));
    await page.goto(url);
    await ready(page);
    await page.evaluate(() => window.reciprocal.pause());
    return { context, page };
  }
  // Is the page responsive and what does it hold?
  const probe = (page) => timeout(page.evaluate(() => {
    const R = window.reciprocal;
    const err = document.getElementById('err');
    const problem = [...document.querySelectorAll('#panel .note.warn[role=alert]')].map((n) => n.textContent).find(Boolean) || null;
    return { info: R.info(), err: err.hidden ? null : err.textContent, panel: document.querySelectorAll('#panel details.sec').length, problem, state: R.getState(), polluted: ({}).polluted ?? null };
  }), 15000, 'page');
  const idbPut = (page, store, rec) => page.evaluate(([store, rec]) => new Promise((res, rej) => {
    const r = indexedDB.open('reciprocal-studio');
    r.onsuccess = () => {
      const tx = r.result.transaction(store, 'readwrite');
      // a Blob cannot cross from Node: {blobText, blobType} becomes one here
      if (rec.blobText !== undefined) { rec.blob = new Blob([rec.blobText], { type: rec.blobType }); delete rec.blobText; delete rec.blobType; }
      if (rec.bigint) { rec.state.view.zoom = 10n; delete rec.bigint; } // structured clone keeps it; JSON cannot
      tx.objectStore(store).put(rec);
      tx.oncomplete = () => { r.result.close(); res(true); };
      tx.onerror = () => rej(tx.error);
    };
    r.onerror = () => rej(r.error);
  }), [store, rec]);
  // The page autosaves its draft. Never sleep for it (on a busy runner a write can take seconds): wait for the
  // page's own pending write to commit (workspace.flushDraft), and read back what storage holds.
  const flushed = (page, what) => timeout(page.evaluate(() => window.reciprocal.workspace.flushDraft()), 20000, `${what}: the page's draft write`);
  const draftIsState = (page) => page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('reciprocal-studio');
    r.onsuccess = () => {
      const q = r.result.transaction('drafts').objectStore('drafts').get('draft');
      q.onsuccess = () => { r.result.close(); res(JSON.stringify(q.result?.state) === JSON.stringify(window.reciprocal.getState())); };
      q.onerror = () => rej(q.error);
    };
    r.onerror = () => rej(r.error);
  }));
  const base = presetState(0);

  try {
    // ---- 1. imported media types --------------------------------------------------------------------------------
    {
      const { context, page } = await open();
      const W = (fn, arg) => page.evaluate(fn, arg);
      const plain = Buffer.from((await W(() => window.reciprocal.renderStill({ width: 32, samples: 1 }))).split(',')[1], 'base64');
      // the reviewer's proof of concept: a PNG whose embedded render settings claim text/html, with a script in a text chunk
      let png = addITXt(new Uint8Array(plain), 'Comment', '<script>document.title="PWNED"</script>');
      png = addITXt(png, 'reciprocal-state', JSON.stringify({ format: 'reciprocal-png', schemaVersion: 2, render: { kind: 'video', file: '../pretty.html', mime: 'text/html', width: 32, height: 32 }, state: base }));
      const imp = await W((b) => window.reciprocal.workspace.import('pretty.png', b), b64(png));
      const sid = (await W(() => window.reciprocal.workspace.list()))[0].id;
      // as a user would: open the sketch, View the render, open the image in a new tab
      const viewTab = async (alt) => {
        await page.click(`.cards .card[data-id="${sid}"]`);
        await page.locator('ul.renders li', { hasText: alt }).locator('button', { hasText: 'View' }).click();
        const src = await page.locator(`.viewer img[alt^="${alt}"]`).getAttribute('src');
        const tab = await context.newPage();
        await tab.goto(src);
        await tab.waitForTimeout(300);
        const r = { src: src.slice(0, 5), title: await tab.title(), contentType: await tab.evaluate(() => document.contentType) };
        await tab.close();
        await page.keyboard.press('Escape');
        return r;
      };
      const pngTab = await viewTab('PNG 32');
      const r1 = await W((id) => window.reciprocal.workspace.renders(id), sid);

      // render bundles: a .png that is really HTML; a video declared text/html; a media entry named .html
      const bundle = (render, media, name = render.file) => b64(zipSync({ [name]: [media, { level: 0 }], 'state.json': json(base), 'render.json': json({ format: 'reciprocal-render', ...render }) }));
      const html = strToU8('<!doctype html><script>document.title="PWNED"</script>');
      const b1 = await W((b) => window.reciprocal.workspace.import('fake-png.zip', b), bundle({ kind: 'still', file: 'x.png', mime: 'text/html' }, html));
      const b2 = await W((b) => window.reciprocal.workspace.import('video.zip', b), bundle({ kind: 'video', file: 'clip.webm', mime: 'text/html', sketchId: sid }, new Uint8Array([...WEBM, ...html])));
      const b3 = await W((b) => window.reciprocal.workspace.import('html.zip', b), bundle({ kind: 'still', file: 'evil.html', mime: 'text/html' }, html));
      const all = await W(() => window.reciprocal.workspace.renders());

      // a render stored by an older build, which kept the file's type and name
      await idbPut(page, 'renders', {
        id: 'r_legacy', sketchId: sid, created: '2999-01-01T00:00:00.000Z', kind: 'still', mime: 'text/html', file: '../legacy.html',
        blobText: '<script>document.title="PWNED"</script>', blobType: 'text/html', thumb: null, state: base, render: { kind: 'still', file: '../legacy.html', mime: 'text/html', width: 33, height: 33, samples: 1, time: 0 },
      });
      const legacyTab = await viewTab('PNG 33');
      const legacyZip = Object.keys(unzipSync(new Uint8Array(Buffer.from((await W(() => window.reciprocal.workspace.exportRender('r_legacy'))).bundle, 'base64'))));
      out.mime = {
        png: { imported: [imp.sketches, imp.renders], stored: r1.map((r) => [r.kind, r.mime, r.file]), newTab: pngTab },
        fakePng: b1.errors, video: [b2.renders, all.find((r) => r.file === 'clip.webm')?.mime], htmlEntry: [b3.sketches, b3.renders],
        storedTypes: [...new Set(all.map((r) => r.mime))], legacy: { newTab: legacyTab, bundleEntries: legacyZip },
      };
      check('security 1: imported render media are typed from their bytes — a PNG declaring text/html and a script chunk is stored and served as image/png; HTML posing as a still is rejected; .html entries are ignored; stored types are image/png or video/*',
        imp.renders === 1 && r1.length === 1 && r1[0].mime === 'image/png' && r1[0].kind === 'still' && r1[0].file === 'pretty.png' &&
        pngTab.contentType === 'image/png' && pngTab.title !== 'PWNED' && b1.errors.length === 1 && /not a PNG still/.test(b1.errors[0]) &&
        b2.renders === 1 && out.mime.video[1] === 'video/webm' && b3.renders === 0 && b3.sketches === 1 &&
        all.every((r) => MEDIA_TYPES.includes(r.mime)), out.mime);
      check('security 1: a render stored by an older build with type text/html is still shown as image/png, and exported under a safe name',
        legacyTab.contentType === 'image/png' && legacyTab.title !== 'PWNED' && legacyZip.includes('legacy.png') && legacyZip.every((n) => !n.includes('/') && !n.endsWith('.html')), out.mime.legacy);
      await close(context);
    }

    // ---- 2. malformed states: every entry path, reload, boot fallback ------------------------------------------------
    {
      const cases = [
        ['oscillator amp "x"', (s) => { s.lfo = { 'view.zoom': { amp: 'x', cycles: 1.5, phase: 'y', wave: 'zigzag' }, 'view.nope': { amp: 1 }, 'motion.loop': { amp: 1 } }; },
          (s) => JSON.stringify(s.lfo) === '{"view.zoom":{"amp":0,"cycles":2,"phase":0,"wave":"sine"}}'],
        ['motif colour "red"', (s) => { s.components[0].motif[0].color = 'red'; s.components[0].motif[1].color = [1, 'x', 0]; },
          (s) => s.components[0].motif[0].color.join() === '1,1,1' && s.components[0].motif[1].color.join() === '1,1,1'],
        ['quasicrystal n: 27', (s) => { s.components[0].type = 'quasi'; s.components[0].params.quasi = { ...s.components[0].params.quasi, n: 27, M: 1 }; },
          (s) => s.components[0].params.quasi.n === 18 && s.components[0].params.quasi.M === 1],
        ['huge render.playSamples', (s) => { s.render.playSamples = 1e9; s.render.cap = 'lots'; },
          (s) => s.render.playSamples === 8 && s.render.cap === 32],
        ['export settings outside the lists', (s) => { s.output = { still: { size: 1e9, samples: 'x' }, video: { size: -1, fps: 1e6, samples: 0, mbps: Infinity, codec: '<b>' } }; },
          (s) => JSON.stringify(s.output) === '{"still":{"size":4096,"samples":32},"video":{"size":480,"fps":60,"samples":1,"mbps":16,"codec":"vp9"}}'],
        ['arrays, strings and types', (s) => {
          s.components = Array.from({ length: 9 }, () => ({ ...clone(s.components[0]), motif: Array.from({ length: 99 }, () => ({ x: '0.5', y: null, z: [], w: -1e9, size: NaN, shape: 'cube' })) }));
          s.name = 'n'.repeat(100000); s.view.zoom = '2.5'; s.view.panX = 'Infinity'; s.combine = { a: 1 }; s.projection.type = 'toString'; s.seed = -4;
        }, (s) => s.components.length === 3 && s.components[2].motif.length === 16 && s.components[0].motif[0].x === 0.5 && s.components[0].motif[0].w === -2 &&
          s.components[0].motif[0].size === 0.06 && s.components[0].motif[0].shape === 'gauss' && s.name.length === 120 && s.view.zoom === 2.5 && s.view.panX === 0 &&
          s.combine === 'incoherent' && s.projection.type === 'section' && s.seed === 0],
      ];
      const { page } = await open();
      const W = (fn, arg) => page.evaluate(fn, arg);
      out.badStates = [];
      for (const [name, mod, ok] of cases) {
        const s = clone(base);
        mod(s);
        const t0 = Date.now();
        const imp = await timeout(W((b) => window.reciprocal.workspace.import('bad.json', b), b64(json({ format: 'reciprocal-sketch', sketch: { name }, state: s }))), 30000, name);
        const ms = Date.now() - t0;
        const a = await probe(page);
        await flushed(page, name);
        const saved = await draftIsState(page);
        await page.reload();
        await ready(page, 30000);
        const b = await probe(page);
        out.badStates.push({ name, imported: imp.sketches, ms, loaded: ok(a.state), saved, afterReload: ok(b.state), panel: [a.panel, b.panel], err: a.err || b.err });
      }
      // the same values through the other entry paths: setState, paste dialog, a raw draft or workspace record from an older build
      const bad = clone(base);
      for (const [, mod] of cases) mod(bad);
      const viaSetState = await W((s) => { window.reciprocal.setState(s); return window.reciprocal.getState(); }, bad);
      await page.click('button:has-text("Paste state")');
      await page.fill('#overlay textarea', JSON.stringify(bad));
      await page.click('#overlay button:has-text("Load")');
      const viaPaste = (await probe(page)).state;
      await idbPut(page, 'sketches', { id: 's_rawrecord1', name: 'raw', notes: '', tags: 'not-an-array', created: null, modified: '2999-01-01', state: bad, thumb: null });
      const viaRecord = await W(async () => { await window.reciprocal.workspace.open('s_rawrecord1'); return window.reciprocal.getState(); });
      await flushed(page, 'open a raw record'); // the page's own draft write lands first
      await idbPut(page, 'drafts', { id: 'draft', time: 'x', doc: { id: null, name: { toString: 1 } }, state: bad });
      await page.reload();
      await ready(page, 30000);
      const viaDraft = await probe(page);
      const all = (s) => cases.every(([, , ok]) => ok(s));
      out.entryPaths = { setState: all(viaSetState), paste: all(viaPaste), record: all(viaRecord), draft: all(viaDraft.state), draftProblem: viaDraft.problem };
      check('security 2: each malformed state (amp "x", colour "red", n: 27, huge playSamples, export settings, arrays/strings/types) imports without crashing, is sanitised, and survives a reload',
        out.badStates.every((c) => c.imported === 1 && c.loaded && c.saved && c.afterReload && c.panel.every((n) => n === 7) && !c.err && c.ms < 20000), out.badStates);
      check('security 2: the same values are sanitised through setState, the paste dialog, a raw workspace record and a raw draft',
        out.entryPaths.setState && out.entryPaths.paste && out.entryPaths.record && out.entryPaths.draft && !viaDraft.problem && viaDraft.panel === 7, out.entryPaths);
      // export UI shows the real (sanitised) value, not the first option
      const sel = await W(() => document.querySelector('[data-path="output.still.size"]').value);

      // boot fallback: a draft this build cannot read at all (a BigInt does not survive JSON) → preset 1, notice, draft kept aside
      await flushed(page, 'boot fallback'); // nothing the page writes may land after the broken draft
      await idbPut(page, 'drafts', { id: 'draft', time: 0, doc: { id: null, name: 'broken' }, state: clone(base), bigint: true });
      await page.reload();
      await ready(page, 30000);
      const fb = await probe(page);
      const drafts = await W(() => new Promise((res) => {
        const r = indexedDB.open('reciprocal-studio');
        r.onsuccess = () => { const q = r.result.transaction('drafts').objectStore('drafts').getAll(); q.onsuccess = () => { r.result.close(); res(q.result.map((d) => [d.id, typeof d.state?.view?.zoom])); }; };
      }));
      await page.reload();
      await ready(page, 30000);
      const again = await probe(page);
      out.bootFallback = { name: fb.state.name, problem: fb.problem, drafts, nextBoot: { name: again.state.name, problem: again.problem }, exportSelect: sel };
      check('security 2: boot never bricks — a draft that cannot be opened is set aside (kept under its own key), preset 1 loads with a notice, the next boot is normal',
        fb.state.name === presetState(0).name && /could not be opened/.test(fb.problem || '') && drafts.some(([id, z]) => id.startsWith('aside-') && z === 'bigint') &&
        !drafts.some(([id]) => id === 'draft') && !again.problem && again.panel === 7 && sel === '4096', out.bootFallback);

      // a sketch record in browser storage whose metadata is not text (an older build, or edited by hand) used to make
      // every boot fail ("Cannot convert object to primitive value") while drawing the workspace grid
      const odd = { toString: 1 };
      await idbPut(page, 'sketches', {
        id: 's_oddmeta001', name: odd, notes: odd, tags: [odd, 'ok'], created: odd, modified: odd, schemaVersion: odd, engine: { version: odd }, state: clone(base), thumb: 'not a blob',
      });
      await idbPut(page, 'renders', {
        id: 'r_oddmeta001', sketchId: 's_oddmeta001', created: odd, kind: 'still', mime: 'image/png', file: odd, blobText: 'x', blobType: 'image/png', thumb: 'no', bytes: odd, state: clone(base), render: { width: odd, engine: { version: odd } },
      });
      const W2 = (fn, arg) => page.evaluate(fn, arg);
      await W2(() => localStorage.setItem('reciprocal-studio/lastSketch', '"s_oddmeta001"'));
      await page.reload();
      await ready(page, 30000);
      const oddBoot = await probe(page);
      const cardText = await W2(() => document.querySelector('.cards [data-id="s_oddmeta001"]')?.textContent ?? null);
      let detail = null;
      if (cardText !== null) {
        await page.click('.cards [data-id="s_oddmeta001"]');
        await page.waitForSelector('#overlay h2', { timeout: 5000 }).catch(() => {});
        detail = await W2(() => ({ title: document.querySelector('#overlay h2')?.textContent, renders: [...document.querySelectorAll('#overlay ul.renders li')].map((li) => li.textContent.slice(0, 60)) }));
        await page.click('#overlay .row.end button.danger:has-text("Delete")', { timeout: 5000 }).catch(() => {});
        // the card goes once the delete has committed (the check below reads storage itself)
        await page.waitForSelector('.cards [data-id="s_oddmeta001"]', { state: 'detached', timeout: 20000 }).catch(() => {});
      }
      const listed = (await W2(() => window.reciprocal.workspace.list())).map((r) => r.id);
      const leftRenders = (await W2(() => window.reciprocal.workspace.renders())).filter((r) => r.sketchId === 's_oddmeta001').length;
      out.oddRecord = { boot: { name: oddBoot.state.name, problem: oddBoot.problem, err: oddBoot.err, panel: oddBoot.panel }, cardText, detail, deleted: !listed.includes('s_oddmeta001'), leftRenders };
      check('security 2: a stored sketch whose name, tags and dates are not text does not break boot; its card and detail show sanitised text, and it can be deleted',
        !oddBoot.err && oddBoot.panel === 7 && typeof cardText === 'string' && /Untitled/.test(cardText) && detail?.title === 'Untitled' && detail.renders.length === 1 &&
        out.oddRecord.deleted && leftRenders === 0, out.oddRecord);
    }
    // hot-reload data from a host: sanitised; unreadable → preset 1 with a notice
    {
      const bad = clone(base);
      bad.lfo = { 'view.zoom': { amp: 'x' } }; bad.components[0].motif[0].color = 'red';
      const hot = await open({ init: `window.claude = { hot: { data: ${JSON.stringify(bad)} } };` });
      const h1 = await probe(hot.page);
      const brokenHot = await open({ init: `window.claude = { hot: { data: Object.assign(${JSON.stringify(base)}, { seed: 10n }) } };` });
      const h2 = await probe(brokenHot.page);
      out.hot = { sanitised: [h1.state.lfo['view.zoom']?.amp, h1.state.components[0].motif[0].color], fallback: { name: h2.state.name, problem: h2.problem } };
      check('security 2: hot-reload data is sanitised; hot data that cannot be read falls back to preset 1 with a notice',
        h1.state.lfo['view.zoom'].amp === 0 && h1.state.components[0].motif[0].color.join() === '1,1,1' && h2.state.name === presetState(0).name && /host could not be opened/.test(h2.problem || ''), out.hot);
    }

    // ---- 3. prototype pollution ---------------------------------------------------------------------------------------
    {
      // JSON.parse makes "__proto__" an own key, as in a file; it must never reach a prototype
      const evil = '{"format":"reciprocal-sketch","sketch":{"name":"pp","__proto__":{"polluted":"sketch"}},"state":{"version":2,"__proto__":{"polluted":"state","innerHTML":"<img src=x onerror=alert(1)>"},' +
        '"view":{"__proto__":{"polluted":"view"}},"components":[{"type":"periodic","__proto__":{"polluted":"comp"},"motif":[{"__proto__":{"polluted":"el"}}]}],' +
        '"lfo":{"__proto__.polluted":{"amp":1},"constructor.prototype.polluted":{"amp":1},"__proto__":{"amp":1}},"morph":{"A":{"__proto__":{"polluted":"A"},"view":{}}}}}';
      // Node: the shared parser
      parseImport('a.json', strToU8(evil));
      parseImport('b.json', strToU8('{"projection":{"type":"section"},"__proto__":{"polluted":"v1"}}'));
      let zipOK = false;
      try { zipOK = Object.keys(unzipSync(renderBundle({ media: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]), file: 'x.png', state: {}, render: { kind: 'still' } }))).length === 3; } catch (e) { zipOK = false; }
      const node = { polluted: ({}).polluted ?? null, innerHTML: Object.prototype.innerHTML ?? null, zipOK };
      // Browser: import (sketch .json and a workspace .zip carrying the same), then export the workspace
      const { page } = await open();
      const W = (fn, arg) => page.evaluate(fn, arg);
      const wsZip = zipSync({ 'workspace.json': strToU8(`{"format":"reciprocal-workspace","__proto__":{"polluted":"ws"},"sketches":[{"sketch":{"id":"s_pp000001","name":"w","__proto__":{"polluted":"meta"}},"state":${evil.slice(evil.indexOf('"state":') + 8, -1)},"renders":[]}]}`) });
      const i1 = await W((b) => window.reciprocal.workspace.import('pp.json', b), b64(strToU8(evil)));
      const i2 = await W((b) => window.reciprocal.workspace.import('pp.zip', b), b64(wsZip));
      const p1 = await probe(page);
      const exported = Object.keys(unzipSync(new Uint8Array(Buffer.from(await W(() => window.reciprocal.workspace.exportWorkspace({ includeRenders: true })), 'base64'))));
      out.pollution = { node, imports: [i1.sketches, i2.sketches, ...i1.errors, ...i2.errors], pagePolluted: p1.polluted, lfo: Object.keys(p1.state.lfo), exported };
      check('security 3: __proto__ / constructor payloads (state, components, motif, lfo paths, morph, sketch meta, workspace.json) do not pollute Object.prototype; zip export still works',
        node.polluted === null && node.innerHTML === null && zipOK && i1.sketches === 1 && i2.sketches === 1 && p1.polluted === null &&
        Object.keys(p1.state.lfo).length === 0 && exported.includes('workspace.json') && exported.filter((n) => n.startsWith('thumbs/')).length === 2, out.pollution);

      // ---- 4. zip limits ------------------------------------------------------------------------------------------------
      const bomb = zipSync({ 'state.json': new Uint8Array(64 << 20), 'render.json': json({ kind: 'still', file: 'x.png' }) }, { level: 9 }); // 64 MB of zeros → ~64 kB
      const wide = declareSize(zipSync({ 'a.webm': new Uint8Array(320 << 10), 'b.webm': new Uint8Array(320 << 10), 'c.webm': new Uint8Array(320 << 10) }, { level: 0 }), 300 << 20);
      const timed = (name, bytes) => W(async ([n, b]) => { const t0 = performance.now(); const r = await window.reciprocal.workspace.import(n, b); return { ms: performance.now() - t0, errors: r.errors, sketches: r.sketches }; }, [name, b64(bytes)]);
      const z1 = await timed('bomb.zip', bomb);
      const z2 = await timed('wide.zip', wide);
      let nodeMs = Date.now(), nodeErr = null;
      try { parseImport('bomb.zip', bomb); } catch (e) { nodeErr = e.message; }
      nodeMs = Date.now() - nodeMs;
      out.zip = { bombBytes: bomb.length, bomb: z1, wideBytes: wide.length, wide: z2, node: { ms: nodeMs, error: nodeErr } };
      check('security 4: oversized zips are rejected quickly with a clear message (64 MB state.json from a 64 kB zip; 3 × 300 MB declared entries)',
        z1.sketches === 0 && /state\.json unpacks to 64 MB; the limit is 16 MB/.test(z1.errors[0] || '') && z1.ms < 2000 &&
        z2.sketches === 0 && /unpacks to more than 768 MB/.test(z2.errors[0] || '') && z2.ms < 2000 && /limit/.test(nodeErr || '') && nodeMs < 2000, out.zip);

      // PNG dimensions: a few-hundred-byte PNG that declares 100000 × 100000 px is refused from its header, before any decode
      const stamp = JSON.stringify({ format: 'reciprocal-png', schemaVersion: 2, render: { kind: 'still' }, state: base });
      const huge = addITXt(tinyPNG(100000, 100000), 'reciprocal-state', stamp);
      const fine = addITXt(tinyPNG(16384, 1), 'reciprocal-state', stamp);
      const hugeBundle = zipSync({ 'x.png': huge, 'state.json': json(base), 'render.json': json({ kind: 'still', file: 'x.png' }) });
      const hugeThumb = zipSync({ 'x.png': tinyPNG(1, 1), 'thumb.png': tinyPNG(1, 100000), 'state.json': json(base), 'render.json': json({ kind: 'still', file: 'x.png' }) });
      const g1 = await timed('huge.png', huge);
      const g2 = await timed('huge.zip', hugeBundle);
      let nodePng = null; try { parseImport('huge.png', huge); } catch (e) { nodePng = e.message; }
      const fineOK = parseImport('fine.png', fine).items.length === 1;
      const thumbDropped = parseImport('thumb.zip', hugeThumb).items[0].renders[0].thumb === null;
      out.pngSize = { bytes: huge.length, png: g1, bundle: g2, node: nodePng, fineAt16384: fineOK, oversizedThumbDropped: thumbDropped };
      const said = (m) => /100000 × 100000 px; the limit is 16384 px on each side/.test(m || '');
      check('security 4: a PNG declaring 100000 × 100000 px (as a .png import or a render in a .zip) is refused from its header with a clear message; an oversized thumbnail is dropped',
        g1.sketches === 0 && said(g1.errors[0]) && g1.ms < 2000 && g2.sketches === 0 && said(g2.errors[0]) && said(nodePng) && fineOK && thumbDropped, out.pngSize);
    }

    // ---- 5. quasicrystal enumeration bound -------------------------------------------------------------------------------
    {
      const t = (n, M) => { const t0 = Date.now(); const e = enumeratePeaks(n, M); return { n: e.n, M: e.M, peaks: e.kx.length, ms: Date.now() - t0, e }; };
      const a = t(27, 1), b = t(1e9, 1e15), c = t(NaN, NaN), d = t(17, 4);
      // n = 17 used to throw "Map maximum size exceeded"; it is now bounded and still 17-fold symmetric
      const key = (x, y) => `${Math.round(x * 1e3)},${Math.round(y * 1e3)}`;
      const set = new Set(); for (let i = 0; i < d.e.kx.length; i++) set.add(key(d.e.kx[i], d.e.ky[i]));
      const co = Math.cos((2 * Math.PI) / 17), si = Math.sin((2 * Math.PI) / 17);
      let miss = 0;
      for (let i = 0; i < d.e.kx.length; i += 7) if (!set.has(key(co * d.e.kx[i] - si * d.e.ky[i], si * d.e.kx[i] + co * d.e.ky[i]))) miss++;
      out.quasi = [a, b, c, d].map(({ e, ...r }) => r);
      out.quasi.push({ n17RotationMisses: miss });
      check('security 5: quasicrystal enumeration clamps n ≤ 18 and M, and bounds the work (n: 27 → 18; n = 17 finishes and stays 17-fold symmetric)',
        a.n === 18 && a.ms < 1000 && b.n === 18 && b.ms < 3000 && c.n === 10 && d.n === 17 && d.ms < 5000 && d.peaks > 0 && miss === 0, out.quasi);
    }

    // ---- 6. tools/render.mjs ----------------------------------------------------------------------------------------------
    {
      const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'reciprocal-sec-'));
      const tool = (args) => spawnSync(process.execPath, [path.join(root, 'tools/render.mjs'), ...args], { encoding: 'utf8', timeout: 120000 });
      const evilState = clone(base);
      evilState.output.video.fps = 1e6; evilState.motion.loop = 1e6; evilState.render.playSamples = 1e9;
      const zip = path.join(tmp, 'evil.zip');
      writeFileSync(zip, zipSync({
        'clip.webm': [new Uint8Array([...WEBM, 0, 0, 0, 0]), { level: 0 }], 'state.json': json(evilState),
        'render.json': json({ kind: 'video', file: 'clip.webm', width: 1e9, height: 'x', samples: -5, fps: 1e9, frames: 1e12 }),
      }));
      const r1 = tool(['--preset', '0', '--size', 'abc']);
      const r2 = tool([zip, '--dry-run']);
      const r3 = tool(['--preset', '0', '--fps', '1e6', '--frames', '1e12', '--size', '-3', '--samples', '0', '--dry-run']);
      const j2 = r2.status === 0 ? JSON.parse(r2.stdout.trim().split('\n').pop()) : {};
      const j3 = r3.status === 0 ? JSON.parse(r3.stdout.trim().split('\n').pop()) : {};
      const pick = (j) => ({ width: j.width, height: j.height, fps: j.fps, frames: j.frames, samples: j.samples, loop: j.loop, playSamples: j.state?.render?.playSamples });
      out.renderTool = { badFlag: [r1.status, r1.stderr.trim()], fromFile: pick(j2), fromFlags: pick(j3) };
      const fine = (j) => [j.width, j.height].every((x) => Number.isInteger(x) && x >= 2 && x <= 8192) && j.fps >= 1 && j.fps <= 120 && j.frames >= 1 && j.frames <= 100000 && j.samples >= 1;
      check('security 6: tools/render.mjs rejects non-numeric flags and clamps sizes, fps, frames and samples from flags and files; the state is sanitised first',
        r1.status === 1 && /--size must be a number/.test(r1.stderr) && r2.status === 0 && fine(j2) && j2.fps === 120 && j2.loop === 240 && j2.state.render.playSamples === 8 &&
        r3.status === 0 && fine(j3) && j3.fps === 120 && j3.frames === 100000 && j3.width === 2 && j3.samples === 1, out.renderTool);
    }

    // ---- 7. CSP build ---------------------------------------------------------------------------------------------------------
    {
      const text = html.toString('utf8');
      const meta = text.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
      const scripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      const hashes = scripts.map((s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`);
      for (const c of contexts.splice(0)) await close(c).catch(() => {});
      out.csp = { present: !!meta, policy: meta?.[1] || null, inlineScripts: scripts.length, violations };
      check(meta ? 'security 7: CSP build — the policy allows exactly the inline script (sha256 matches), loads nothing from the network, and no violations occurred'
        : 'security 7: default build (no CSP meta: the claude.ai host may inject scripts) — no CSP violations',
      violations.length === 0 && (!meta || (scripts.length === 1 && meta[1].includes(`script-src ${hashes[0]};`) && /default-src 'none'/.test(meta[1]) && !/https?:/.test(meta[1]))), out.csp);
    }
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    server.close();
  }
  check('no console errors in the security contexts', errors.length === 0, { errors: errors.slice(0, 5) });
}
