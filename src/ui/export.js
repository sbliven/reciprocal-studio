// Export section. Stills: offscreen, tiled, full accumulation, with the state
// embedded in a PNG iTXt chunk. Loops: frame-exact WebCodecs video (frame i at
// t = i·L/F), falling back to real-time MediaRecorder capture (labelled as not
// frame-exact) only where WebCodecs is missing. Every render is attached to its
// sketch in the workspace with its exact state snapshot and render settings.
// Settings live in state.output so they travel with the sketch.

import { h } from './dom.js';
import { openOverlay } from './dialog.js';
import { saveButton, slug, canvasBlob, blobBytes } from './files.js';
import { prepareRender, addRender, bundleBlob, thumbFrom, describeRender } from './workspace.js';
import { pngWithState, renderMeta } from '../io/formats.js';
import { encodeLoop, hasWebCodecs, loopFrames, CODECS } from '../io/video.js';
import { clone, OUTPUT_OPTIONS } from '../state.js';

export { initDownloads, saveBlob } from './files.js';

/** Output pixel size for a long side, following the view's aspect. */
export function outputSize(ctx, long, even = false) {
  const c = ctx.app.canvas;
  let w = long, hh = long;
  if (ctx.store.state.view.aspect === 'fill' && c.width && c.height) {
    if (c.width >= c.height) hh = Math.round((long * c.height) / c.width);
    else w = Math.round((long * c.width) / c.height);
  }
  if (even) { w -= w % 2; hh -= hh % 2; }
  return [Math.max(2, w), Math.max(2, hh)];
}

/** Select for an export setting. A stored value outside the list is shown as it is, not as the first option. */
function outSelect(ctx, label, path, fmtL = (x) => x) {
  const id = 'x-' + path.replace(/\./g, '-');
  const [, sec, key] = path.split('.');
  const cur = ctx.store.state.output[sec][key];
  const options = OUTPUT_OPTIONS[sec][key].includes(cur) ? OUTPUT_OPTIONS[sec][key] : [cur, ...OUTPUT_OPTIONS[sec][key]];
  const s = h('select', {
    id, 'data-path': path,
    onchange: (e) => {
      const raw = e.target.value;
      const v = typeof OUTPUT_OPTIONS[sec][key][0] === 'number' ? +raw : raw;
      ctx.store.set(path, v, { record: false });
      ctx.rebuild();
    },
  }, options.map((v) => h('option', { value: String(v), selected: v === cur }, String(fmtL(v)))));
  return h('div', { class: 'ctl ctl-select' }, h('label', { for: id }, label), s);
}

export function exportSection(ctx) {
  const st = ctx.store.state;
  const o = st.output;
  const L = Math.max(st.motion.loop, 1e-3);
  const F = loopFrames(o.video.fps, L);
  const [vw, vh] = outputSize(ctx, o.video.size, true);
  const webcodecs = hasWebCodecs();
  // These elements persist across panel rebuilds (a render may outlive the panel it started from).
  if (!ctx.exportEls) {
    const status = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' }, '');
    const pngBtn = h('button', { type: 'button', class: 'primary', onclick: () => exportPNG(ctx, status, pngBtn) }, 'Render PNG');
    const vidBtn = h('button', { type: 'button', class: 'primary', onclick: () => (webcodecs ? exportVideo(ctx, status, vidBtn) : recordRealtime(ctx, status, vidBtn)) },
      webcodecs ? 'Render loop (WebM)' : 'Record loop in real time');
    ctx.exportEls = { status, pngBtn, vidBtn };
  }
  const { status, pngBtn, vidBtn } = ctx.exportEls;
  return [
    h('div', { class: 'grp' }, h('h3', {}, 'Still image (PNG)'),
      h('div', { class: 'row' },
        outSelect(ctx, 'Size (long side)', 'output.still.size', (x) => `${x} px`),
        outSelect(ctx, 'Samples per pixel', 'output.still.samples')),
      h('p', { class: 'hint' }, `At t = current time. The PNG carries its full state, so dropping it back here restores the sketch.`),
      pngBtn),
    h('div', { class: 'grp' }, h('h3', {}, 'Loop video'),
      h('div', { class: 'row' },
        outSelect(ctx, 'Size (long side)', 'output.video.size', (x) => `${x} px`),
        outSelect(ctx, 'Frame rate', 'output.video.fps', (x) => `${x} fps`)),
      h('div', { class: 'row' },
        outSelect(ctx, 'Samples per frame', 'output.video.samples'),
        outSelect(ctx, 'Bit rate', 'output.video.mbps', (x) => `${x} Mbit/s`)),
      webcodecs ? outSelect(ctx, 'Codec', 'output.video.codec', (x) => CODECS[x]?.label ?? x) : null,
      webcodecs
        ? h('p', { class: 'hint' }, `Frame-exact: ${F} frames of ${vw}×${vh} at t = i·${L.toFixed(2)}/${F} s, so the file loops seamlessly. Rendered offscreen; the view pauses meanwhile. (Speed affects live playback only.)`)
        : h('p', { class: 'note warn' }, 'This browser has no WebCodecs, so the loop can only be captured from the screen in real time. That output is not frame-exact: frames may be dropped or repeated and the loop seam may show. Use tools/render.mjs for an exact file.'),
      vidBtn),
    status,
  ];
}

const baseName = (ids, rest) => `${slug(ids.sketchName)}-${rest}`;

function resultOverlay(ctx, { title, media, rec, note }) {
  const url = URL.createObjectURL(rec.blob);
  const st = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' },
    note || (ctx.canSave ? '' : rec.kind === 'video' ? 'Saving files is not available here; the video is kept in the workspace.' : 'Right-click (or long-press) the image to save it.'));
  openOverlay({
    title,
    body: [
      media === 'video'
        ? h('video', { class: 'preview', src: url, controls: true, loop: true, autoplay: true, muted: true, playsInline: true, 'aria-label': describeRender(rec) })
        : h('img', { class: 'preview', src: url, alt: describeRender(rec) }),
      h('p', { class: 'hint' }, describeRender(rec)),
      st,
    ],
    actions: [
      saveButton(ctx, media === 'video' ? 'Save video' : 'Save PNG', rec.blob, rec.file, st, { class: 'primary' }),
      saveButton(ctx, 'Save bundle .zip', () => bundleBlob(rec), rec.file.replace(/\.[a-z0-9]+$/i, '') + '.zip', st),
    ],
    onClose: () => URL.revokeObjectURL(url),
    wide: true,
  });
}

async function keep(ctx, rec) {
  try { await addRender(ctx, rec); return null; } catch (e) { return `Not kept in the workspace: ${e.message}`; }
}

async function exportPNG(ctx, status, btn) {
  const { app } = ctx;
  const state = clone(ctx.store.state);
  const o = state.output.still;
  const time = app.time;
  const [width, height] = outputSize(ctx, o.size);
  btn.disabled = true;
  status.textContent = `Rendering ${width}×${height}, ${o.samples} samples…`;
  try {
    const t0 = performance.now();
    const canvas = await app.renderStillCanvas({
      width, height, samples: o.samples, time, state,
      onProgress: (f) => { status.textContent = `Rendering ${width}×${height}: ${Math.round(f * 100)}%`; },
    });
    const ids = await prepareRender(ctx).catch(() => ({ id: null, sketchId: ctx.doc.id, sketchName: ctx.doc.name }));
    const file = baseName(ids, `t${time.toFixed(2)}-${width}x${height}.png`);
    const render = renderMeta({ ...ids, kind: 'still', file, mime: 'image/png', width, height, samples: o.samples, loop: state.motion.loop, time });
    const png = pngWithState(await blobBytes(await canvasBlob(canvas)), state, render);
    const rec = { ...ids, kind: 'still', mime: 'image/png', file, blob: new Blob([png], { type: 'image/png' }), thumb: await thumbFrom(canvas), state, render };
    const problem = ids.id ? await keep(ctx, rec) : 'Not kept in the workspace.';
    status.textContent = `Rendered in ${((performance.now() - t0) / 1000).toFixed(1)} s${problem ? '' : ' and added to the sketch’s renders'}.`;
    resultOverlay(ctx, { title: `PNG ${width}×${height}`, media: 'image', rec, note: problem });
  } catch (e) {
    status.textContent = `Render failed: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

async function exportVideo(ctx, status, btn) {
  const { app } = ctx;
  if (ctx.exportJob) { ctx.exportJob.abort(); return; }
  const state = clone(ctx.store.state);
  const o = state.output.video;
  const loop = Math.max(state.motion.loop, 1e-3);
  const [width, height] = outputSize(ctx, o.size, true);
  const ac = new AbortController();
  ctx.exportJob = ac;
  btn.textContent = 'Cancel';
  app.suspend(true);
  const t0 = performance.now();
  try {
    const res = await encodeLoop({
      width, height, fps: o.fps, loop, mbps: o.mbps, codec: o.codec, signal: ac.signal,
      renderFrame: (t) => app.renderer.renderImage(app.frameAt(t, state), { width, height, samples: o.samples, signal: ac.signal }),
      onProgress: (i, F) => {
        const el = (performance.now() - t0) / 1000;
        status.textContent = `Frame ${i} / ${F} · ${el.toFixed(0)} s elapsed, about ${((el / i) * (F - i)).toFixed(0)} s left. Press Cancel to stop.`;
      },
    });
    const ids = await prepareRender(ctx).catch(() => ({ id: null, sketchId: ctx.doc.id, sketchName: ctx.doc.name }));
    const file = baseName(ids, `loop-${width}x${height}-${o.fps}fps.webm`);
    const render = renderMeta({
      ...ids, kind: 'video', file, mime: res.mime, width, height, samples: o.samples, loop,
      fps: o.fps, frames: res.frames, codec: o.codec, mbps: o.mbps, frameExact: true, method: 'webcodecs',
    });
    const rec = { ...ids, kind: 'video', mime: res.mime, file, blob: new Blob([res.bytes], { type: res.mime }), thumb: await thumbFrom(res.firstFrame), state, render };
    const problem = ids.id ? await keep(ctx, rec) : 'Not kept in the workspace.';
    status.textContent = `Encoded ${res.frames} frames in ${((performance.now() - t0) / 1000).toFixed(1)} s (${(res.bytes.length / 1e6).toFixed(1)} MB).`;
    resultOverlay(ctx, { title: `Loop ${width}×${height}, ${o.fps} fps (frame-exact)`, media: 'video', rec, note: problem });
  } catch (e) {
    status.textContent = e.message === 'Cancelled.' ? 'Video export cancelled.' : `Video export failed: ${e.message}`;
  } finally {
    ctx.exportJob = null;
    btn.textContent = 'Render loop (WebM)';
    app.suspend(false);
  }
}

/** Fallback only where WebCodecs is missing: real-time canvas capture (not frame-exact). */
function recordRealtime(ctx, status, btn) {
  const { app } = ctx;
  if (app.recording) { app.recording.stop(); return; }
  if (typeof MediaRecorder === 'undefined' || !app.canvas.captureStream) {
    status.textContent = 'This browser can neither encode video (no WebCodecs) nor record the canvas (no MediaRecorder). Use tools/render.mjs.';
    return;
  }
  const state = clone(ctx.store.state);
  const o = state.output.video;
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) { status.textContent = 'WebM recording is not supported in this browser.'; return; }
  const L = Math.max(state.motion.loop, 0.5);
  const stream = app.canvas.captureStream(o.fps);
  let rec;
  try { rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: o.mbps * 1e6 }); } catch (e) {
    status.textContent = `Cannot start recording: ${e.message}`; return;
  }
  const chunks = [];
  let drawn = 0;
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const wasPlaying = app.playing;
  let finished = false;
  const finish = () => { if (!finished) { finished = true; if (rec.state !== 'inactive') rec.stop(); } };
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    app.recording = null;
    btn.textContent = 'Record loop in real time';
    if (!wasPlaying) app.pause();
    const blob = new Blob(chunks, { type: 'video/webm' });
    const [width, height] = [app.canvas.width, app.canvas.height];
    const ids = await prepareRender(ctx).catch(() => ({ id: null, sketchId: ctx.doc.id, sketchName: ctx.doc.name }));
    const file = baseName(ids, `realtime-${width}x${height}.webm`);
    const render = renderMeta({
      ...ids, kind: 'video', file, mime: 'video/webm', width, height, samples: state.render.playSamples, loop: L,
      fps: o.fps, frames: drawn, codec: mime.includes('vp8') ? 'vp8' : 'vp9', mbps: o.mbps, frameExact: false, method: 'mediarecorder-realtime',
      extra: { note: 'Real-time screen capture: frame times follow the wall clock, frames may be dropped or repeated.' },
    });
    const r = { ...ids, kind: 'video', mime: 'video/webm', file, blob, thumb: null, state, render };
    const problem = ids.id ? await keep(ctx, r) : 'Not kept in the workspace.';
    status.textContent = `Recorded ${(blob.size / 1e6).toFixed(1)} MB (real-time capture, not frame-exact).`;
    resultOverlay(ctx, { title: 'Loop (real-time capture, not frame-exact)', media: 'video', rec: r, note: problem });
  };
  app.recording = {
    samples: state.render.playSamples,
    start: null,
    stop: finish,
    timeAt(now) {
      if (this.start === null) this.start = now;
      const t = (now - this.start) / 1000;
      status.textContent = `Recording ${t.toFixed(1)} / ${L.toFixed(1)} s (real time, not frame-exact)… press again to stop.`;
      if (t >= L) { finish(); return L - 1e-6; }
      return t;
    },
    frameDrawn() { drawn++; },
  };
  btn.textContent = 'Stop recording';
  app.setTime(0);
  rec.start(250);
  app.play();
}
