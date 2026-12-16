// Boot: workspace (IndexedDB or in-memory) + draft, store, app, UI, keyboard,
// window.reciprocal. Boot order for the working document:
// hot-reload data > autosaved draft > last-open sketch > preset 1.
// If that document cannot be opened, boot never stops there: the document is
// set aside (a draft is kept under its own key, a sketch stays in the
// workspace), preset 1 is loaded and a notice says so.

import { Store, clone, normalizeState } from './state.js';
import { App } from './app.js';
import { presetState } from './presets/presets.js';
import { buildPanel } from './ui/panel.js';
import { buildTransport } from './ui/transport.js';
import { setupViewport } from './ui/viewport.js';
import { Inset } from './ui/inset.js';
import { RecipInset } from './ui/recip-inset.js';
import { h } from './ui/dom.js';
import { initDownloads, canvasBlob, blobBytes } from './ui/files.js';
import { initWorkspace, attachWorkspace, listenWorkspace, onStoreChange, startNewDoc, workspaceAPI, b64, unb64 } from './ui/workspace.js';
import { prefs } from './store/workspace.js';
import { pngWithState, renderMeta, reproductionSource } from './io/formats.js';
import { encodeLoop, hasWebCodecs } from './io/video.js';

function fatal(msg) {
  const err = document.getElementById('err');
  err.hidden = false;
  err.textContent = msg;
}

async function start(data = {}) {
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const hot = data && typeof data === 'object' && data.version ? data : null;
  const boot = await initWorkspace();
  const source = hot ? 'hot' : boot.draft ? 'draft' : boot.last ? 'last' : 'preset';
  const initial = hot || boot.draft?.state || boot.last?.state || presetState(0);

  let store, failure = null;
  try { store = new Store(initial); } catch (e) { failure = e; store = new Store(presetState(0)); }
  let app;
  try {
    app = new App({ canvas: document.getElementById('view'), store });
  } catch (e) {
    fatal(`${e.message} Reciprocal studio needs a browser with WebGL2.`);
    return;
  }
  if (!failure && !hot && boot.draft && Number.isFinite(boot.draft.time)) app.setTime(boot.draft.time);

  const toastEl = document.getElementById('toast');
  let toastTimer = 0;
  const hideToast = () => { toastEl.classList.remove('show', 'actionable'); };
  const ctx = {
    store, app,
    ui: { tab: 0, motifSel: 0, open: {}, lfoOpen: new Set() },
    refreshers: new Set(),
    reducedMotion: reduced,
    /** Short message; with {action: {label, fn}} it carries a button (e.g. Undo) and stays longer. */
    toast(msg, { action, ms } = {}) {
      toastEl.replaceChildren(h('span', {}, msg));
      if (action) toastEl.append(h('button', { type: 'button', class: 'toast-btn', onclick: () => { hideToast(); action.fn(); } }, action.label));
      toastEl.classList.add('show');
      toastEl.classList.toggle('actionable', !!action);
      clearTimeout(toastTimer);
      toastTimer = setTimeout(hideToast, ms ?? (action ? 8000 : 2600));
    },
  };
  ctx.loadState = (obj, label) => startNewDoc(ctx, obj, label);
  const panelEl = document.getElementById('panel');
  const inset = new Inset(ctx, document.getElementById('inset'));
  const recip = (ctx.recip = new RecipInset(ctx, document.getElementById('recip-box')));
  let rebuildPending = false;
  ctx.rebuild = () => {
    if (rebuildPending) return;
    rebuildPending = true;
    queueMicrotask(() => { rebuildPending = false; buildPanel(ctx, panelEl); inset.draw(); recip.draw(); });
  };

  // Open the document: workspace link, one frame on the CPU side, the panel. Any of these can
  // throw on a document this build cannot handle; then fall back to preset 1.
  const open = async (b) => {
    await attachWorkspace(ctx, b);
    app.frameAt(app.time);
    buildPanel(ctx, panelEl);
  };
  try {
    if (failure) throw failure;
    await open({ ...boot, hot });
  } catch (e) {
    if (source === 'preset') throw e;
    console.warn('Reciprocal studio: could not open the saved document; loading preset 1.', e);
    if (source === 'draft') await boot.ws.setAsideDraft(boot.draft).catch(() => {});
    if (source === 'last') prefs.set('lastSketch', null);
    store.replace(presetState(0), { record: false });
    app.setTime(0);
    await open({ ws: boot.ws });
    const what = { hot: 'The document sent by the host', draft: 'Your autosaved draft', last: 'The last open sketch' }[source];
    const kept = { hot: '', draft: ' The draft was kept in browser storage, not deleted.', last: ' It is still in the workspace.' }[source];
    ctx.wsView.problem = `${what} could not be opened (${e?.message || e}), so preset 1 was loaded instead.${kept}`;
    ctx.toast(`${what} could not be opened; preset 1 was loaded instead.`, { ms: 8000 });
    ctx.rebuild();
  }

  setupViewport(ctx, { resize: () => { inset.resize(); recip.resize(); } });
  initDownloads(ctx); // synchronous when not hosted; rebuilds the panel when the host answers
  buildTransport(ctx, document.getElementById('transport'));
  listenWorkspace(ctx);

  store.subscribe((info) => {
    if (info.structural) ctx.rebuild();
    else for (const r of ctx.refreshers) r();
    onStoreChange(ctx, info);
  });
  app.on('eval', () => { inset.draw(); recip.draw(); });
  app.on('error', (e) => {
    const err = document.getElementById('err');
    err.hidden = !e;
    err.textContent = e ? `Shader error — ${e.message.split('\n').slice(0, 3).join(' ')}` : '';
  });

  window.addEventListener('keydown', (e) => {
    const t = e.target;
    const tag = t.tagName;
    if (!document.getElementById('overlay').hidden) return;
    const textual = (tag === 'INPUT' && !['range', 'checkbox', 'color', 'button'].includes(t.type)) || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
    if (textual || e.altKey) return;
    if (e.code === 'Space' && tag !== 'BUTTON' && tag !== 'SUMMARY' && !(tag === 'INPUT' && t.type === 'checkbox')) {
      e.preventDefault();
      app.toggle();
    } else if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      if (e.shiftKey) store.redo(); else store.undo();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      store.redo();
    }
  });

  const api = app.api();
  Object.assign(api, {
    workspace: workspaceAPI(ctx),
    /** PNG data URL with the state and render settings embedded (iTXt "reciprocal-state"). */
    renderPNG: async ({ width = 1024, height = width, time = app.time, samples = 32, state } = {}) => {
      const st = normalizeState(state || clone(store.state));
      const c = await app.renderStillCanvas({ width, height, time, samples, state: st });
      const meta = renderMeta({ kind: 'still', file: 'frame.png', mime: 'image/png', width, height, samples, loop: st.motion.loop, time });
      return 'data:image/png;base64,' + b64(pngWithState(await blobBytes(await canvasBlob(c)), st, meta));
    },
    /** Frame-exact WebM of one loop (WebCodecs). Returns {base64, frames, mime, codec, ms}. */
    encodeLoop: async ({ width = 256, height = width, fps = 30, samples = 4, mbps = 8, codec = 'vp9', frames, state } = {}) => {
      const st = normalizeState(state || clone(store.state));
      const t0 = performance.now();
      const res = await encodeLoop({
        width, height, fps, loop: Math.max(st.motion.loop, 1e-3), frames, mbps, codec,
        renderFrame: (t) => app.renderer.renderImage(app.frameAt(t, st), { width, height, samples }),
      });
      return { base64: b64(res.bytes), frames: res.frames, mime: res.mime, codec: res.codec, ms: performance.now() - t0 };
    },
    hasWebCodecs,
    /** Load a preset as a new, unsaved sketch (same as clicking it). */
    loadPreset: (id, { play } = {}) => {
      startNewDoc(ctx, presetState(id), 'Loaded a preset', { quiet: true });
      app.setTime(0);
      if (play === true) app.play(); else if (play === false) app.pause();
    },
    /** Parse any exported .json / .png / .zip (base64) into {kind, state, render, name, count}. */
    readArtefact: (name, base64) => reproductionSource(name, unb64(base64)),
    /** What the reciprocal-space inset shows, as data (lab frame): {radius, lab, patches, comps, nodes, rods, deco, zone}. */
    recipScene: (opts) => recip.sceneData(opts),
    /** The reciprocal-space inset's own state: {visible, big, rotate, camera, stats, size}. */
    recipInset: () => recip.info(),
  });
  window.reciprocal = api;
  try { window.claude?.hot?.snapshot?.(() => store.state); } catch (e) { /* not hosted */ }
  if (reduced) app.pause(); else app.play();
  app.invalidate();
}

const boot = (data) => start(data).catch((e) => { console.error(e); fatal(`Could not start: ${e.message}`); });
if (window.claude?.hot?.ready) window.claude.hot.ready(boot);
else boot(window.claude?.hot?.data ?? {});
