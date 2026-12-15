// Amendment A checks: schema migrations, stateless rendering, PNG iTXt, sketch /
// render-bundle / workspace formats, the IndexedDB workspace (save, search,
// duplicate, delete + undo toast, draft autosave, import merge rules, drag-and-
// drop, in-memory fallback), frame-exact WebCodecs video, the MediaRecorder
// fallback label, and tools/render.mjs reproducing .json / .zip / .png exports.

import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { readText, chunks } from '../src/io/png.js';

const b64buf = (s) => Buffer.from(s, 'base64');

function ffprobe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,width,height,nb_read_frames,pix_fmt,r_frame_rate:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) return { error: r.stderr || String(r.error) };
  const j = JSON.parse(r.stdout);
  const s = j.streams?.[0] || {};
  return { codec: s.codec_name, width: s.width, height: s.height, frames: Number(s.nb_read_frames), pix_fmt: s.pix_fmt, rate: s.r_frame_rate, duration: Number(j.format?.duration) };
}

/** Decode an image file to raw RGBA via ffmpeg. */
function rgba(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout : null;
}
function rgbaFromDataURL(url, dir, name) {
  const f = path.join(dir, name);
  writeFileSync(f, b64buf(url.split(',')[1]));
  return rgba(f);
}
const maxDiff = (a, b) => {
  if (!a || !b || a.length !== b.length) return Infinity;
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

function pngCRCsValid(buf) {
  // independent CRC (zlib.crc32) over every chunk: type + data
  let off = 8, ok = true;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const crc = buf.readUInt32BE(off + 8 + len);
    if ((zlib.crc32(buf.subarray(off + 4, off + 8 + len)) >>> 0) !== crc) ok = false;
    off += 12 + len;
  }
  return ok;
}

async function boot(browser, distFile, { init, errors, viewport = { width: 1280, height: 800 } } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 300)));
  await page.goto(pathToFileURL(distFile).href);
  await page.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0, null, { timeout: 60000 });
  await page.evaluate(() => window.reciprocal.pause());
  return { context, page };
}

/** Open a panel section as a user does (a click on its summary), then wait until its body shows. */
async function openSection(page, title) {
  const summary = page.locator('#panel > details.sec > summary', { hasText: title });
  const sec = summary.locator('xpath=..');
  if (!(await sec.evaluate((d) => d.open))) await summary.click();
  await sec.locator('.sec-body').waitFor({ state: 'visible' });
}

export async function amendmentChecks({ browser, page, check, results, root, distFile }) {
  const out = (results.amendment = {});
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'reciprocal-test-'));
  out.tmp = tmp;
  const errors = [];

  // ---- schema migrations: a v1 fixture still loads and renders identically --------------
  {
    const fx = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/state-v1.json'), 'utf8'));
    const m = await page.evaluate(({ state, ref }) => {
      const R = window.reciprocal;
      const opts = { width: ref.width, height: ref.height, samples: ref.samples, time: ref.time };
      R.setState(state, { record: false }); // goes through migrate() + normalise
      const s = R.getState();
      const raw = R.renderRaw(opts);
      // the same sketch written by hand in v2 form must render bit-identically
      R.setState({ ...state, version: 2, seed: 0, output: s.output }, { record: false });
      const hand = R.renderRaw(opts);
      let num = 0, den = 0, same = true;
      for (let i = 0; i < raw.length; i++) { num += Math.abs(raw[i] - ref.raw[i]); den += Math.abs(ref.raw[i]); if (raw[i] !== hand[i]) same = false; }
      return { fromVersion: 1, version: s.version, seed: s.seed, output: s.output, lfos: Object.keys(s.lfo).length, morph: s.morph.active, sameAsHandUpgraded: same, relL1VsV1EngineRender: num / den };
    }, { state: fx.state, ref: fx.reference });
    out.migration = m;
    // The stored reference was rendered by the v1 engine (SwiftShader). The engine has since switched geometry
    // trig to accurate polynomials, which moves this sharp-peaked render by ~0.2 % (L1); 1 % is the bound.
    check('schema: v1 state fixture loads through migrations (→ v2, seed 0, output settings added), renders like a hand-upgraded v2 state and within 1 % of the v1 engine',
      fx.state.version === 1 && m.version === 2 && m.seed === 0 && m.output?.video?.fps === 30 && m.lfos === Object.keys(fx.state.lfo).length &&
      m.sameAsHandUpgraded && m.relL1VsV1EngineRender < 0.01,
      { ...m, output: undefined });
  }

  // ---- statelessness: a frame is a pure function of (state, t, settings) ------------------------
  {
    const r = await page.evaluate(() => {
      const R = window.reciprocal;
      const a = R.presetState('twisted-bilayer'), b = R.presetState('decagonal');
      const img = (s, t, seed = 0, n = 3) => { R.setState({ ...s, seed }, { record: false }); return R.renderRaw({ width: 32, height: 32, samples: n, time: t }); };
      const rel = (x, y) => { let d = 0, ref = 0; for (let i = 0; i < x.length; i++) { d += Math.abs(x[i] - y[i]); ref += Math.abs(x[i]); } return d / ref; };
      const x1 = img(a, 4.2);
      img(b, 1.1); img(a, 9.9); // unrelated renders in between (caches, memo, GL state)
      const x2 = img(a, 4.2);
      let same = true;
      for (let i = 0; i < x1.length; i++) if (x1[i] !== x2[i]) same = false;
      // the seed (stored in the state) only picks the sub-pixel jitter sequence: images converge as samples grow
      const s4 = rel(img(a, 4.2, 0, 4), img(a, 4.2, 7, 4)), s64 = rel(img(a, 4.2, 0, 64), img(a, 4.2, 7, 64));
      return { bitIdentical: same, seedRelDiff4spp: +s4.toFixed(4), seedRelDiff64spp: +s64.toFixed(4) };
    });
    out.stateless = r;
    check('stateless: same (state, t, settings) renders bit-identically after unrelated renders; the seed (in the state) only changes the jitter, which averages out',
      r.bitIdentical && r.seedRelDiff4spp > 0 && r.seedRelDiff64spp < 0.25 * r.seedRelDiff4spp, r);
  }

  // ---- PNG stills carry their state (iTXt "reciprocal-state") --------------------------------------
  let stillPNG = null;
  {
    const r = await page.evaluate(async () => {
      const R = window.reciprocal;
      R.loadPreset('ring-tumble', { play: false });
      const url = await R.renderPNG({ width: 96, height: 64, samples: 4, time: 2.5 });
      return { url, state: R.getState(), art: R.readArtefact('x.png', url.split(',')[1]) };
    });
    const buf = b64buf(r.url.split(',')[1]);
    stillPNG = buf;
    const txt = readText(new Uint8Array(buf), 'reciprocal-state');
    const p = txt ? JSON.parse(txt) : {};
    const types = chunks(new Uint8Array(buf)).map((c) => c.type);
    const ok = !!txt && JSON.stringify(p.state) === JSON.stringify(r.state) && p.render?.width === 96 && p.render?.height === 64 && p.render?.samples === 4 &&
      p.render?.time === 2.5 && p.schemaVersion === 2 && !!p.engine?.version && pngCRCsValid(buf) && types.indexOf('iTXt') < types.indexOf('IEND') &&
      r.art.kind === 'png' && JSON.stringify(r.art.state) === JSON.stringify(r.state);
    const dec = rgba(path.join(tmp, 'x.png')) || (writeFileSync(path.join(tmp, 'x.png'), buf), rgba(path.join(tmp, 'x.png')));
    out.png = { bytes: buf.length, chunkTypes: types, stateBytes: txt?.length, decodes: dec?.length === 96 * 64 * 4 };
    check('PNG still embeds the full state + render settings + engine stamp in an iTXt chunk (valid CRCs, decodes, round-trips)', ok && out.png.decodes, out.png);
  }

  // ---- workspace (fresh browser context = empty IndexedDB) -----------------------------------------
  const A = await boot(browser, distFile, { errors });
  const pa = A.page;
  let sketchJSON, videoBundle, stillBundle, wsZip, savedId, stillRender, videoRender;
  {
    const st0 = await pa.evaluate(() => window.reciprocal.workspace.status());
    await pa.evaluate(async () => {
      const R = window.reciprocal, W = R.workspace;
      R.loadPreset('honeycomb-drift', { play: false });
      const s = await W.save({ name: 'Test A' });
      await W.update(s.id, { tags: ['hex', 'test'], notes: 'workspace test' });
    });
    savedId = (await pa.evaluate(() => window.reciprocal.workspace.list()))[0].id;
    await openSection(pa, 'Workspace');
    const count = () => pa.evaluate(() => document.querySelectorAll('.cards .card').length);
    await pa.fill('input[type=search]', 'hex');
    const byTag = await count();
    await pa.fill('input[type=search]', 'zzz');
    const none = await count();
    await pa.fill('input[type=search]', 'test a');
    const byName = await count();
    await pa.fill('input[type=search]', '');
    check('workspace: IndexedDB in use, a fresh boot is clean, save + tags + search by name/tag work',
      st0.persistent && st0.doc.dirty === false && byTag === 1 && none === 0 && byName === 1, { persistent: st0.persistent, byTag, none, byName });

    // still and frame-exact video through the UI; both attach to the sketch
    await openSection(pa, 'Export');
    await pa.selectOption('[data-path="output.still.size"]', '1024');
    await pa.selectOption('[data-path="output.still.samples"]', '8');
    let t0 = Date.now();
    await pa.click('text=Render PNG');
    await pa.waitForSelector('#overlay:not([hidden]) img.preview', { timeout: 180000 });
    out.uiStillSeconds = (Date.now() - t0) / 1000;
    await pa.keyboard.press('Escape');
    await pa.evaluate(() => { const R = window.reciprocal; const s = R.getState(); s.motion.loop = 1; R.setState(s, { record: false }); });
    await openSection(pa, 'Export');
    await pa.selectOption('[data-path="output.video.size"]', '480');
    await pa.selectOption('[data-path="output.video.samples"]', '1');
    await pa.selectOption('[data-path="output.video.fps"]', '30');
    t0 = Date.now();
    await pa.click('text=Render loop (WebM)');
    await pa.waitForSelector('#overlay:not([hidden]) video.preview', { timeout: 600000 });
    out.uiVideoSeconds = (Date.now() - t0) / 1000;
    await pa.keyboard.press('Escape');
    const renders = await pa.evaluate((id) => window.reciprocal.workspace.renders(id), savedId);
    stillRender = renders.find((r) => r.kind === 'still');
    videoRender = renders.find((r) => r.kind === 'video');
    check('workspace: rendered still and video are attached to their sketch with state snapshot, settings and engine stamp',
      renders.length === 2 && stillRender?.render.sketchId === savedId && videoRender?.render.frames === 30 && videoRender?.render.frameExact === true &&
      videoRender?.render.method === 'webcodecs' && videoRender?.state.motion.loop === 1 && !!videoRender?.render.engine?.version && stillRender?.render.width === 1024,
      { renders: renders.map((r) => [r.kind, r.file, r.bytes]), uiStillSeconds: out.uiStillSeconds, uiVideoSeconds: out.uiVideoSeconds });

    // exports: render bundles, sketch json, workspace zip
    const vb = await pa.evaluate((id) => window.reciprocal.workspace.exportRender(id), videoRender.id);
    const sb = await pa.evaluate((id) => window.reciprocal.workspace.exportRender(id), stillRender.id);
    videoBundle = path.join(tmp, 'video-bundle.zip'); writeFileSync(videoBundle, b64buf(vb.bundle));
    stillBundle = path.join(tmp, 'still-bundle.zip'); writeFileSync(stillBundle, b64buf(sb.bundle));
    writeFileSync(path.join(tmp, 'still.png'), b64buf(sb.media));
    const vz = unzipSync(new Uint8Array(b64buf(vb.bundle)));
    const vr = JSON.parse(strFromU8(vz['render.json']));
    const webm = path.join(tmp, vr.file);
    writeFileSync(webm, vz[vr.file]);
    const probe = ffprobe(webm);
    out.videoBundle = { files: Object.keys(vz), render: { frames: vr.frames, fps: vr.fps, loop: vr.loop, frameExact: vr.frameExact, codec: vr.codec, engine: vr.engine }, ffprobe: probe };
    check('render bundle .zip = media + state.json + render.json + thumb.png; the WebM decodes to exactly fps·L frames (VP9)',
      ['state.json', 'render.json', 'thumb.png', vr.file].every((f) => vz[f]) && probe.codec === 'vp9' && probe.frames === 30 && probe.width === 480 &&
      Math.abs(probe.duration - 1) < 0.05 && vr.timing && JSON.parse(strFromU8(vz['state.json'])).motion.loop === 1, out.videoBundle);

    sketchJSON = path.join(tmp, 'sketch.json');
    writeFileSync(sketchJSON, b64buf(await pa.evaluate((id) => window.reciprocal.workspace.exportSketch(id), savedId)));
    const sj = JSON.parse(readFileSync(sketchJSON, 'utf8'));
    check('sketch .json export carries metadata, schema version and engine stamp',
      sj.format === 'reciprocal-sketch' && sj.schemaVersion === 2 && sj.sketch.id === savedId && sj.sketch.tags.join() === 'hex,test' && !!sj.engine?.date && sj.state.version === 2,
      { format: sj.format, schemaVersion: sj.schemaVersion, engine: sj.engine, sketch: sj.sketch });

    wsZip = path.join(tmp, 'workspace.zip');
    writeFileSync(wsZip, b64buf(await pa.evaluate(() => window.reciprocal.workspace.exportWorkspace({ includeRenders: true }))));
    const wz = unzipSync(new Uint8Array(readFileSync(wsZip)));
    const wj = JSON.parse(strFromU8(wz['workspace.json']));
    out.workspaceZip = { files: Object.keys(wz).length, sketches: wj.sketches.length, renders: wj.sketches.reduce((n, s) => n + s.renders.length, 0) };
    check('workspace .zip export (with renders)', wj.format === 'reciprocal-workspace' && wj.sketches.length === 1 && out.workspaceZip.renders === 2, out.workspaceZip);

    // import merge rules within the same workspace: duplicate ids → new id + "(copy)"
    const imp = await pa.evaluate((b) => window.reciprocal.workspace.import('sketch.json', b), readFileSync(sketchJSON).toString('base64'));
    const dup = await pa.evaluate((id) => window.reciprocal.workspace.duplicate(id), savedId);
    const names = (await pa.evaluate(() => window.reciprocal.workspace.list())).map((s) => s.name).sort();
    check('import never overwrites: an existing id is imported as a new id named "(copy)"; duplicate works',
      imp.sketches === 1 && imp.lastId !== savedId && names.join('|') === 'Test A|Test A (copy)|Test A (copy)' && dup.id !== savedId, { names });

    // delete with the in-page undo toast (no confirm())
    await openSection(pa, 'Workspace');
    const before = await count();
    await pa.click(`.cards .card[data-id="${savedId}"]`);
    await pa.waitForSelector('#overlay:not([hidden]) .dialog');
    await pa.click('#overlay .dialog > .row button.danger');
    await pa.waitForFunction((n) => document.querySelectorAll('.cards .card').length === n - 1, before);
    const after = await count();
    const rendersGone = (await pa.evaluate((id) => window.reciprocal.workspace.renders(id), savedId)).length;
    await pa.click('#toast .toast-btn');
    await pa.waitForFunction((n) => document.querySelectorAll('.cards .card').length === n, before);
    const restored = (await pa.evaluate((id) => window.reciprocal.workspace.renders(id), savedId)).length;
    check('delete shows an in-page Undo toast that restores the sketch and its renders', after === before - 1 && rendersGone === 0 && restored === 2,
      { before, after, rendersAfterDelete: rendersGone, rendersAfterUndo: restored });

    // draft autosave survives a reload, including the link to the open sketch. No sleeps: a transaction the test
    // creates runs after every write the page has already started (IndexedDB keeps their order), so each read
    // below sees exactly the writes made before it.
    const writes = await pa.evaluate(async (id) => {
      const R = window.reciprocal;
      const db = await new Promise((res, rej) => { const r = indexedDB.open('reciprocal-studio'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const read = () => new Promise((res, rej) => {
        const q = db.transaction('drafts').objectStore('drafts').get('draft');
        q.onsuccess = () => res({ id: q.result?.doc?.id, zoom: q.result?.state?.view?.zoom, size: q.result?.state?.output?.still?.size });
        q.onerror = () => rej(q.error);
      });
      await R.workspace.open(id);
      const s = R.getState(); s.view.zoom = 2.345; R.setState(s);
      await Promise.resolve(); // the page writes after the current script, so that one write covers a replace and its doc change
      const replaced = await read();
      const el = document.querySelector('[data-path="output.still.size"]');
      const want = el.value === '4096' ? 1024 : 4096;
      el.value = String(want); el.dispatchEvent(new Event('change'));
      const edited = await read(); // created in the same task as the edit, so before any debounced write
      await R.workspace.flushDraft();
      const flushed = await read();
      db.close();
      return { replaced, edited, flushed, want };
    }, savedId);
    check('draft writes: replacing the document (open, setState) writes the draft at once; a control edit is debounced, and workspace.flushDraft() writes it now',
      writes.replaced.id === savedId && writes.replaced.zoom === 2.345 && writes.edited.size !== writes.want && writes.flushed.size === writes.want && writes.flushed.zoom === 2.345, writes);
    await pa.reload();
    await pa.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0, null, { timeout: 60000 });
    const after2 = await pa.evaluate(() => ({ zoom: window.reciprocal.getState().view.zoom, size: window.reciprocal.getState().output.still.size, doc: window.reciprocal.workspace.status().doc }));
    check('the working document autosaves as a draft: a reload restores the edit and its sketch link',
      after2.zoom === 2.345 && after2.size === writes.want && after2.doc.id === savedId && after2.doc.dirty === true, after2);
  }

  // ---- import into another browser profile: workspace zip, PNG, drag-and-drop ------------------------
  {
    const B = await boot(browser, distFile, { errors });
    const pb = B.page;
    const W = (fn, arg) => pb.evaluate(fn, arg);
    const r1 = await W((b) => window.reciprocal.workspace.import('workspace.zip', b), readFileSync(wsZip).toString('base64'));
    const l1 = await W(() => window.reciprocal.workspace.list());
    const rr = await W((id) => window.reciprocal.workspace.renders(id), savedId);
    const r2 = await W((b) => window.reciprocal.workspace.import('workspace.zip', b), readFileSync(wsZip).toString('base64'));
    const l2 = await W(() => window.reciprocal.workspace.list());
    const r3 = await W((b) => window.reciprocal.workspace.import('still.png', b), readFileSync(path.join(tmp, 'still.png')).toString('base64'));
    const rr3 = await W((id) => window.reciprocal.workspace.renders(id), savedId);
    const l3 = await W(() => window.reciprocal.workspace.list());
    // drag-and-drop a sketch .json onto the page
    const n0 = (await W(() => window.reciprocal.workspace.list())).length, doc0 = await W(() => window.reciprocal.workspace.status().doc.id);
    await W((text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'dropped.json', { type: 'application/json' }));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true, bubbles: true }));
    }, readFileSync(sketchJSON, 'utf8').replace(savedId, 's_dropped0001'));
    // the drop is handled asynchronously and ends by opening the imported sketch: wait for that (a failed drop fails the check below)
    await pb.waitForFunction((id) => window.reciprocal.workspace.status().doc.id !== id, doc0, { timeout: 60000 }).catch(() => {});
    const dropped = await W(async (n) => ({ n0: n, n1: (await window.reciprocal.workspace.list()).length, opened: window.reciprocal.workspace.status().doc.name }), n0);
    const vb = await W((b) => window.reciprocal.workspace.import('video-bundle.zip', b), readFileSync(videoBundle).toString('base64'));
    out.imports = { workspaceZip: [r1.sketches, r1.renders], ids: l1.map((s) => s.id), again: l2.map((s) => s.name), png: [r3.sketches, r3.renders], dropped, videoBundle: [vb.sketches, vb.renders] };
    check('import into a fresh workspace: workspace .zip keeps ids and names; importing it again adds "(copy)"; a PNG attaches to its existing sketch; drag-and-drop works',
      r1.sketches === 1 && r1.renders === 2 && l1[0].id === savedId && l1[0].name === 'Test A' && rr.length === 2 &&
      l2.length === 2 && l2.some((s) => s.name === 'Test A (copy)') && r3.sketches === 0 && r3.renders === 1 && rr3.length === 3 && l3.length === 2 &&
      dropped.n1 === dropped.n0 + 1 && dropped.opened === 'Test A' && vb.renders === 1 && vb.sketches === 0, out.imports);
    await B.context.close();
  }

  // ---- storage unavailable → in-memory with a visible note -----------------------------------------
  {
    const C = await boot(browser, distFile, {
      errors: [],
      init: () => { Object.defineProperty(window, 'indexedDB', { get() { throw new Error('blocked by test'); } }); },
    });
    const pc = C.page;
    await pc.evaluate(() => window.reciprocal.workspace.save({ name: 'In memory' }));
    const r = await pc.evaluate(async () => ({
      status: window.reciprocal.workspace.status(),
      note: [...document.querySelectorAll('.note.warn')].map((n) => n.textContent).find((t) => t.startsWith('Saving is off')) || null,
      list: (await window.reciprocal.workspace.list()).length,
    }));
    out.memoryFallback = { persistent: r.status.persistent, reason: r.status.reason, note: r.note?.slice(0, 80), list: r.list };
    check('if IndexedDB throws, the workspace runs in memory and shows "Saving is off"', !r.status.persistent && !!r.note && r.list === 1, out.memoryFallback);
    await C.context.close();
  }

  // ---- no WebCodecs → labelled real-time fallback ------------------------------------------------------
  {
    const D = await boot(browser, distFile, { errors: [], init: () => { delete window.VideoEncoder; delete window.VideoFrame; } });
    await openSection(D.page, 'Export');
    const r = await D.page.evaluate(() => ({
      button: [...document.querySelectorAll('button')].map((b) => b.textContent).find((t) => /loop/i.test(t)),
      note: [...document.querySelectorAll('.note.warn')].map((n) => n.textContent).find((t) => /not frame-exact/.test(t)) || null,
    }));
    out.webcodecsFallback = { button: r.button, note: r.note?.slice(0, 90) };
    check('without WebCodecs the loop export falls back to real-time capture and is labelled "not frame-exact"', r.button === 'Record loop in real time' && !!r.note, out.webcodecsFallback);
    await D.context.close();
  }

  // ---- WebCodecs encode timing (API) ---------------------------------------------------------------------
  {
    const r = await pa.evaluate(async () => {
      const R = window.reciprocal;
      const s = R.presetState('two-species');
      s.motion.loop = 1;
      const v = await R.encodeLoop({ width: 256, height: 256, fps: 30, samples: 1, state: s });
      return { frames: v.frames, ms: v.ms, bytes: v.base64.length * 0.75, base64: v.base64 };
    });
    const f = path.join(tmp, 'api.webm');
    writeFileSync(f, b64buf(r.base64));
    const probe = ffprobe(f);
    out.encodeTiming = { frames: r.frames, msPerFrame: +(r.ms / r.frames).toFixed(1), size: '256×256', samples: 1, ffprobe: probe };
    check('WebCodecs encode via API: 30 frames at 256², decodes to 30 VP9 frames', r.frames === 30 && probe.frames === 30 && probe.codec === 'vp9', out.encodeTiming);
  }

  // ---- tools/render.mjs reproduces .json, .zip and .png exports ------------------------------------------------
  {
    const tool = path.join(root, 'tools/render.mjs');
    const runTool = (args) => {
      const t0 = Date.now();
      const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', timeout: 600000 });
      return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), seconds: (Date.now() - t0) / 1000 };
    };
    // (1) sketch .json → loop: frames, mp4, sidecars
    const o1 = path.join(tmp, 'r-json');
    const r1 = runTool([sketchJSON, '--size', '96', '--frames', '6', '--samples', '2', '--out', o1]);
    const p1 = existsSync(path.join(o1, 'test-a.mp4')) ? ffprobe(path.join(o1, 'test-a.mp4')) : {};
    const rj1 = existsSync(path.join(o1, 'render.json')) ? JSON.parse(readFileSync(path.join(o1, 'render.json'), 'utf8')) : {};
    const sj = JSON.parse(readFileSync(sketchJSON, 'utf8'));
    const same1 = existsSync(path.join(o1, 'state.json')) && readFileSync(path.join(o1, 'state.json'), 'utf8') === JSON.stringify(sj.state, null, 2);
    // (2) video bundle .zip → same loop (fps and frame count from the bundle) at higher quality; frames are exact
    const o2 = path.join(tmp, 'r-zip');
    const r2 = runTool([videoBundle, '--size', '96', '--out', o2]);
    const rj2 = existsSync(path.join(o2, 'render.json')) ? JSON.parse(readFileSync(path.join(o2, 'render.json'), 'utf8')) : {};
    const frames2 = existsSync(path.join(o2, 'frames')) ? readdirSync(path.join(o2, 'frames')).length : 0;
    const vstate = JSON.parse(readFileSync(path.join(o2, 'state.json'), 'utf8'));
    const ref = await page.evaluate(async ({ state, n, F, samples }) => {
      const R = window.reciprocal;
      const L = state.motion.loop;
      return Promise.all(n.map((i) => R.renderStill({ width: 96, height: 96, samples, time: (i * L) / F, state })));
    }, { state: vstate, n: [0, 7, 29], F: rj2.frames, samples: rj2.samples });
    const exact = [0, 7, 29].map((i, k) => maxDiff(rgba(path.join(o2, 'frames', `frame_${String(i).padStart(5, '0')}.png`)), rgbaFromDataURL(ref[k], tmp, `ref${i}.png`)));
    const p2 = existsSync(path.join(o2, 'test-a.mp4')) ? ffprobe(path.join(o2, 'test-a.mp4')) : {};
    // (3) PNG still → the same still at the stored time; pixel-identical to the page at equal settings
    const o3 = path.join(tmp, 'r-png');
    const r3 = runTool([path.join(tmp, 'still.png'), '--size', '128', '--samples', '8', '--out', o3]);
    const rj3 = existsSync(path.join(o3, 'render.json')) ? JSON.parse(readFileSync(path.join(o3, 'render.json'), 'utf8')) : {};
    const outPng = rj3.file ? path.join(o3, rj3.file) : null;
    const s3 = JSON.parse(readFileSync(path.join(o3, 'state.json'), 'utf8'));
    const ref3 = await page.evaluate(({ state, time }) => window.reciprocal.renderStill({ width: 128, height: 128, samples: 8, time, state }), { state: s3, time: rj3.time });
    const d3 = outPng ? maxDiff(rgba(outPng), rgbaFromDataURL(ref3, tmp, 'ref-still.png')) : Infinity;
    const embedded = outPng ? !!readText(new Uint8Array(readFileSync(outPng)), 'reciprocal-state') : false;
    out.renderTool = {
      json: { status: r1.status, seconds: r1.seconds, mp4: p1, stateMatches: same1, render: { frames: rj1.frames, fps: rj1.fps, engine: rj1.engine?.version, timing: rj1.timing } },
      zip: { status: r2.status, seconds: r2.seconds, frames: frames2, fps: rj2.fps, samples: rj2.samples, source: rj2.source?.kind, maxPixelDiffVsPage: exact, mp4: p2 },
      png: { status: r3.status, seconds: r3.seconds, time: rj3.time, source: rj3.source?.kind, maxPixelDiffVsPage: d3, stateEmbedded: embedded },
    };
    if (r1.status || r2.status || r3.status) out.renderTool.logs = [r1.out, r2.out, r3.out].map((x) => x.slice(-600));
    check('tools/render.mjs reproduces a sketch .json: PNG frames + MP4 (h264, yuv420p) + state.json/render.json sidecars',
      r1.status === 0 && p1.codec === 'h264' && p1.pix_fmt === 'yuv420p' && p1.frames === 6 && same1 && !!rj1.engine?.version, out.renderTool.json);
    check('tools/render.mjs reproduces a video bundle .zip frame-exactly (frame i = page render at t = i·L/F, pixel-identical) at higher sample count',
      r2.status === 0 && frames2 === 30 && rj2.fps === 30 && rj2.samples >= 32 && rj2.source?.kind === 'bundle' && exact.every((d) => d === 0) && p2.frames === 30, out.renderTool.zip);
    check('tools/render.mjs reproduces a PNG still from its embedded state (pixel-identical to the page; output PNG embeds state again)',
      r3.status === 0 && rj3.source?.kind === 'png' && rj3.time === stillRender.render.time && d3 === 0 && embedded, out.renderTool.png);
  }

  await A.context.close();
  check('no console errors in the workspace/import/export contexts', errors.length === 0, { errors: errors.slice(0, 5) });
}
