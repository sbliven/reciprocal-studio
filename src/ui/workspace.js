// Workspace: the working document (ctx.doc + the store), its autosaved draft,
// and the browser-local library of sketches and their renders. Browse, search,
// open, save, save as new, duplicate, rename, annotate, delete (undo toast),
// export and import (picker or drag-and-drop).

import { h } from './dom.js';
import { openOverlay } from './dialog.js';
import { saveButton, slug, pickFiles, blobBytes, canvasBlob } from './files.js';
import { openWorkspace, newId, storageUsage, prefs } from '../store/workspace.js';
import { sketchDoc, sketchMeta, renderBundle, workspaceZip, parseImport, mediaFileName } from '../io/formats.js';
import { clone, normalizeState, STATE_VERSION } from '../state.js';
import { BUILD } from '../build-info.js';

const iso = () => new Date().toISOString();
const date = (s) => (typeof s === 'string' || typeof s === 'number' ? new Date(s) : new Date(NaN));
const when = (s) => {
  const d = date(s);
  return !s || isNaN(d) ? '—' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const short = (s) => {
  const d = date(s);
  return isNaN(d) ? '—' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(0, Math.round(n / 1e3))} kB`);
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '?');
const engineText = (e) => (e && typeof e === 'object' ? `${str(e.version)}${typeof e.git === 'string' && e.git ? '+' + e.git : ''}` : '?');

/**
 * A stored sketch record with its metadata rebuilt (sketchMeta) before anything displays it:
 * browser storage may hold records from older builds or edited by hand. The id is kept as
 * stored, so even an odd record can be opened or deleted.
 */
const readable = (rec) => rec && typeof rec === 'object' ? {
  ...rec, ...sketchMeta(rec), id: rec.id, thumb: rec.thumb instanceof Blob ? rec.thumb : null,
  schemaVersion: Number.isInteger(rec.schemaVersion) ? rec.schemaVersion : null,
} : null;
const getSketch = async (ws, id) => readable(await ws.getSketch(id));
const listSketches = async (ws) => (await ws.listSketches()).map(readable).filter(Boolean);
const ACCEPT = '.json,.png,.zip,application/json,image/png,application/zip';

// ---- boot ---------------------------------------------------------------------------

export async function initWorkspace() {
  const ws = await openWorkspace();
  let draft = null, last = null;
  try { draft = await ws.getDraft(); } catch (e) { draft = null; }
  if (!draft) {
    const id = prefs.get('lastSketch');
    if (id) { try { last = await getSketch(ws, id); } catch (e) { last = null; } }
  }
  return { ws, draft, last };
}

/** Attach workspace state to ctx after the store exists (no listeners: boot may call this twice). */
export async function attachWorkspace(ctx, { ws, draft, last, hot }) {
  ctx.ws = ws;
  ctx.wsView = { list: [], renderCount: new Map(), urls: new Map(), filter: '', usage: null, includeRenders: false, problem: null, loaded: false };
  // A fresh boot (preset) is clean; a restored draft without a sketch may hold edits.
  const fresh = !draft && !last && !hot;
  ctx.doc = { id: null, name: ctx.store.state.name || 'Untitled', notes: '', tags: [], created: null, savedJSON: fresh ? JSON.stringify(ctx.store.state) : null, dirty: !fresh };
  const meta = draft?.doc || (last ? last : null);
  if (meta?.id) {
    let rec = null;
    try { rec = await getSketch(ws, meta.id); } catch (e) { rec = null; }
    if (rec) {
      const m = sketchMeta(rec);
      ctx.doc = { id: rec.id, name: m.name, notes: m.notes, tags: m.tags, created: m.created, savedJSON: JSON.stringify(normalizeState(rec.state)), dirty: false };
      ctx.doc.dirty = JSON.stringify(ctx.store.state) !== ctx.doc.savedJSON;
    }
  } else if (draft?.doc && !hot) {
    ctx.doc.name = sketchMeta(draft.doc).name || ctx.doc.name;
  }
  await refreshList(ctx);
}

/** Page-wide workspace listeners: flush the draft when the page is hidden; drag-and-drop import. */
export function listenWorkspace(ctx) {
  // Best effort: the browser may tear the page down before this write commits, which is why
  // actions that replace the document do not wait for the debounce (writeDraftNow).
  const flush = () => { if (draftQueue(ctx).timer) writeDraft(ctx); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  setupDrop(ctx);
}

// ---- working document and draft ------------------------------------------------------
// The draft is the working document as stored in browser storage. Continuous edits (a slider
// drag, a wheel zoom) write it DRAFT_MS after the last change. An action that replaces the
// document or its sketch link (open, import, preset, paste, setState, undo/redo, save, rename,
// delete) writes it at once. ctx.draft holds the pending debounce timer, a write queued for the
// end of the current script (so a replace and the doc change that follows it make one write),
// and the latest write. IndexedDB runs readwrite transactions on one store in the order they
// were created, so once the latest write has committed, every earlier one has too.

const DRAFT_MS = 700;
const draftQueue = (ctx) => ctx.draft || (ctx.draft = { timer: 0, soon: null, last: null });

export function onStoreChange(ctx, info = {}) {
  if (!ctx.doc) return;
  ctx.doc.dirty = true;
  if (info.replaced) writeDraftNow(ctx); else scheduleDraft(ctx);
}

/** Debounced draft write, for continuous edits. */
export function scheduleDraft(ctx) {
  const q = draftQueue(ctx);
  clearTimeout(q.timer);
  q.timer = setTimeout(() => writeDraft(ctx), DRAFT_MS);
}

/** Write the draft now (after the current script, so the doc metadata set right after a replace is included). */
export function writeDraftNow(ctx) {
  const q = draftQueue(ctx);
  clearTimeout(q.timer);
  q.timer = 0;
  if (!q.soon) q.soon = Promise.resolve().then(() => { q.soon = null; return writeDraft(ctx); });
  return q.soon;
}

/**
 * Resolves once every change made so far is in the stored draft: a pending debounced write is
 * made now. Rejects if the latest write failed (the panel shows the same message).
 */
export async function flushDraft(ctx) {
  const q = draftQueue(ctx);
  if (q.timer) writeDraftNow(ctx);
  await q.soon;
  await q.last;
  if (ctx.wsView.draftError) throw new Error(`Draft not saved: ${ctx.wsView.draftError}`);
}

function writeDraft(ctx) {
  const q = draftQueue(ctx);
  clearTimeout(q.timer);
  q.timer = 0;
  q.last = putDraft(ctx);
  return q.last;
}

async function putDraft(ctx) {
  const d = ctx.doc;
  const json = JSON.stringify(ctx.store.state);
  d.dirty = json !== d.savedJSON;
  try {
    // the transaction is created before the first await, so writes reach storage in call order
    await ctx.ws.putDraft({
      saved: iso(), schemaVersion: STATE_VERSION, engine: BUILD, time: ctx.app.time,
      doc: { id: d.id, name: d.name, notes: d.notes, tags: d.tags, created: d.created }, state: JSON.parse(json),
    });
    ctx.wsView.draftError = null;
  } catch (e) {
    ctx.wsView.draftError = e.message;
  }
  updateStatus(ctx);
}

function docStatus(ctx) {
  const d = ctx.doc;
  if (ctx.wsView.draftError) return `Draft not saved: ${ctx.wsView.draftError}`;
  const draft = ctx.ws.persistent ? 'draft autosaved' : 'not stored';
  if (!d.id) return `New sketch, not saved to the workspace yet (${draft}).`;
  return d.dirty ? `Unsaved changes (${draft}).` : 'Saved in the workspace.';
}

function setDoc(ctx, rec) {
  const m = rec ? sketchMeta(rec) : null;
  ctx.doc = {
    id: rec?.id ?? null, name: m ? m.name : ctx.store.state.name || 'Untitled', notes: m?.notes ?? '', tags: m?.tags ?? [],
    created: m?.created ?? null, savedJSON: JSON.stringify(ctx.store.state), dirty: false,
  };
  if (rec) prefs.set('lastSketch', rec.id);
  writeDraftNow(ctx);
  ctx.rebuild();
}

/** Replace the working document with a new, unsaved sketch (presets, pasted state). Undo via toast. */
export function startNewDoc(ctx, state, label, { quiet = false } = {}) {
  const prev = { doc: { ...ctx.doc }, state: clone(ctx.store.state) };
  const risky = prev.doc.dirty && !quiet;
  ctx.store.replace(state);
  setDoc(ctx, null);
  if (risky) ctx.toast(`${label}. Your previous sketch had unsaved changes.`, { action: { label: 'Undo', fn: () => restoreDoc(ctx, prev) } });
}

function restoreDoc(ctx, prev) {
  ctx.store.replace(prev.state);
  ctx.doc = prev.doc;
  writeDraftNow(ctx);
  ctx.rebuild();
}

async function makeThumb(ctx, state, time = 0) {
  try {
    const c = await ctx.app.renderStillCanvas({ width: 192, height: 192, samples: 8, time, state });
    return await canvasBlob(c);
  } catch (e) { return null; }
}

/** Downscaled PNG thumbnail of an RGBA image or canvas. */
export async function thumbFrom(src, size = 192) {
  try {
    const w = src.width, hh = src.height, k = size / Math.max(w, hh);
    let from = src;
    if (!(src instanceof HTMLCanvasElement)) {
      from = document.createElement('canvas');
      from.width = w; from.height = hh;
      from.getContext('2d').putImageData(new ImageData(src.data, w, hh), 0, 0);
    }
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(hh * k));
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(from, 0, 0, c.width, c.height);
    return await canvasBlob(c);
  } catch (e) { return null; }
}

async function guard(ctx, fn) {
  try { return await fn(); } catch (e) {
    const msg = e?.message || String(e);
    ctx.wsView.problem = msg;
    ctx.toast(msg, { ms: 6000 });
    updateStatus(ctx);
    return undefined;
  }
}

export async function saveSketch(ctx, { asNew = false } = {}) {
  const { store, app, ws } = ctx;
  const d = ctx.doc;
  const state = clone(store.state);
  const now = iso();
  const old = !asNew && d.id ? await getSketch(ws, d.id) : null;
  const rec = {
    id: old ? old.id : newId('s'),
    name: (d.name || state.name || 'Untitled').trim() || 'Untitled',
    notes: old ? old.notes : d.notes || '', tags: old ? old.tags : d.tags || [],
    created: old ? old.created : now, modified: now,
    schemaVersion: STATE_VERSION, engine: BUILD, state, thumbTime: app.time,
    thumb: await makeThumb(ctx, state, app.time),
  };
  await ws.putSketch(rec);
  ctx.wsView.problem = null;
  setDoc(ctx, rec);
  await refreshList(ctx);
  return rec;
}

export async function openSketch(ctx, id, { quiet = false } = {}) {
  const rec = await getSketch(ctx.ws, id);
  if (!rec) throw new Error('That sketch no longer exists.');
  const prev = { doc: { ...ctx.doc }, state: clone(ctx.store.state) };
  const risky = prev.doc.dirty && prev.doc.id !== id;
  ctx.store.replace(rec.state);
  ctx.app.setTime(0);
  setDoc(ctx, rec);
  if (!quiet) ctx.toast(`Opened “${rec.name}”.`, risky ? { action: { label: 'Undo', fn: () => restoreDoc(ctx, prev) } } : {});
  return rec;
}

async function duplicateSketch(ctx, id) {
  const rec = await getSketch(ctx.ws, id);
  const now = iso();
  const copy = { ...rec, id: newId('s'), name: `${rec.name} (copy)`, created: now, modified: now };
  await ctx.ws.putSketch(copy);
  await refreshList(ctx);
  ctx.toast(`Duplicated as “${copy.name}”.`);
  return copy;
}

async function deleteSketch(ctx, id) {
  const removed = await ctx.ws.deleteSketch(id);
  const wasCurrent = ctx.doc.id === id;
  if (wasCurrent) { ctx.doc.id = null; ctx.doc.dirty = true; ctx.doc.savedJSON = null; writeDraftNow(ctx); }
  await refreshList(ctx);
  ctx.rebuild();
  const n = removed.renders.length;
  ctx.toast(`Deleted “${readable(removed.sketch)?.name ?? 'sketch'}”${n ? ` and ${n} render${n > 1 ? 's' : ''}` : ''}.`, {
    action: {
      label: 'Undo',
      fn: () => guard(ctx, async () => {
        await ctx.ws.restore(removed);
        if (wasCurrent && !ctx.doc.id) { ctx.doc.id = id; ctx.doc.savedJSON = JSON.stringify(normalizeState(removed.sketch.state)); writeDraftNow(ctx); }
        await refreshList(ctx);
        ctx.rebuild();
        ctx.toast('Restored.');
      }),
    },
  });
  return removed;
}

async function updateRecord(ctx, id, patch) {
  const rec = await ctx.ws.getSketch(id);
  if (!rec) return null;
  patch = patch !== null && typeof patch === 'object' ? patch : {};
  const m = sketchMeta(patch); // only name, notes and tags can be changed this way
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
  for (const k of ['name', 'notes', 'tags']) if (has(k)) rec[k] = m[k];
  rec.modified = iso();
  await ctx.ws.putSketch(rec);
  if (ctx.doc.id === id) {
    for (const k of ['name', 'notes', 'tags']) if (has(k)) ctx.doc[k] = rec[k];
    writeDraftNow(ctx);
  }
  await refreshList(ctx);
  return rec;
}

// ---- renders ----------------------------------------------------------------------------

/** Make sure the working document is a saved sketch; returns ids for a new render. */
export async function prepareRender(ctx) {
  let id = ctx.doc.id;
  if (!id || !(await getSketch(ctx.ws, id))) id = (await saveSketch(ctx)).id;
  return { id: newId('r'), sketchId: id, sketchName: ctx.doc.name };
}

export async function addRender(ctx, { id, sketchId, kind, mime, file, blob, thumb, state, render }) {
  const rec = { id, sketchId, created: render.created || iso(), kind, mime, file, blob, thumb, state, render, engine: BUILD, bytes: blob.size };
  await ctx.ws.putRender(rec);
  await refreshList(ctx);
  return rec;
}

export async function bundleBlob(rec) {
  const zip = renderBundle({ media: await blobBytes(rec.blob), file: rec.file, state: rec.state, render: { ...rec.render, kind: rec.kind }, thumb: await blobBytes(rec.thumb) });
  return new Blob([zip], { type: 'application/zip' });
}

/**
 * A stored render's media as a Blob typed from its kind, and a safe file name.
 * Stored types and names are never used as they are (older builds kept them from imported files).
 */
export function renderMedia(rec) {
  const file = mediaFileName({ ...rec.render, file: rec.file, mime: rec.mime }, rec.kind);
  const type = file.endsWith('.png') ? 'image/png' : file.endsWith('.mp4') ? 'video/mp4' : 'video/webm';
  return { blob: new Blob([rec.blob], { type }), file };
}

const bundleName = (rec) => renderMedia(rec).file.replace(/\.[a-z0-9]+$/i, '') + '.zip';
const tagsOf = (s) => (Array.isArray(s.tags) ? s.tags.map(String) : []);

export function describeRender(r) {
  const m = r.render || {};
  if (r.kind === 'video') {
    return `Video ${m.width}×${m.height} · ${m.fps} fps · ${m.frames} frames · ${m.samples} spp · ${String(m.codec || '').toUpperCase()} · ${m.frameExact ? 'frame-exact' : 'real-time capture, not frame-exact'}`;
  }
  return `PNG ${m.width}×${m.height} · ${m.samples} spp · t = ${Number(m.time ?? 0).toFixed(2)} s`;
}

// ---- list / cache ------------------------------------------------------------------------

export async function refreshList(ctx) {
  const v = ctx.wsView;
  try {
    v.list = await listSketches(ctx.ws);
    const renders = await ctx.ws.listRenders();
    v.renderCount = new Map();
    for (const r of renders) v.renderCount.set(r.sketchId, (v.renderCount.get(r.sketchId) || 0) + 1);
    v.loaded = true;
  } catch (e) {
    v.problem = e.message;
  }
  // Thumbnail URLs replaced or dropped here are revoked only once the grid has stopped showing them: a
  // card's <img loading="lazy"> starts loading at its first frame, which can fall in the await below, and
  // a revoked URL fails to load. The grid and later rebuilds read v.urls, which already holds the new ones.
  const stale = [];
  try {
    const keep = new Set();
    for (const s of v.list) {
      const key = `${s.id}|${s.modified}`;
      keep.add(s.id);
      const u = v.urls.get(s.id);
      if (u && u.key === key) continue;
      if (s.thumb) v.urls.set(s.id, { key, url: URL.createObjectURL(s.thumb) });
      else v.urls.delete(s.id);
      if (u) stale.push(u.url);
    }
    for (const [id, u] of v.urls) if (!keep.has(id)) { stale.push(u.url); v.urls.delete(id); }
    v.usage = await storageUsage().catch(() => null);
    v.mount?.grid && renderGrid(ctx, v.mount.grid);
    updateStatus(ctx);
  } finally {
    for (const url of stale) URL.revokeObjectURL(url);
  }
}

function updateStatus(ctx) {
  const m = ctx.wsView.mount;
  if (!m) return;
  m.doc.textContent = docStatus(ctx);
  const u = ctx.wsView.usage;
  const parts = [];
  if (ctx.ws.persistent) parts.push(`${ctx.wsView.list.length} sketch${ctx.wsView.list.length === 1 ? '' : 'es'}`);
  if (ctx.ws.persistent && u) parts.push(`storage used ${mb(u.usage)}${u.quota ? ` of ${mb(u.quota)}` : ''}`);
  m.usage.textContent = parts.join(' · ');
  m.problem.textContent = ctx.wsView.problem || '';
  m.problem.hidden = !ctx.wsView.problem;
}

function matches(s, q) {
  if (!q) return true;
  const hay = `${s.name} ${tagsOf(s).join(' ')}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w.replace(/^#/, '')));
}

function renderGrid(ctx, grid) {
  const v = ctx.wsView;
  const items = v.list.filter((s) => matches(s, v.filter));
  if (!v.list.length) {
    grid.replaceChildren(h('p', { class: 'hint empty' }, 'No saved sketches yet. Save the current one, render a still or video, or drop a .json, .png or .zip here.'));
    return;
  }
  if (!items.length) { grid.replaceChildren(h('p', { class: 'hint empty' }, 'Nothing matches that search.')); return; }
  grid.replaceChildren(...items.map((s) => {
    // one card that cannot be drawn must not take the workspace (or the boot) down with it
    try { return card(ctx, s); } catch (e) { return badCard(ctx, s, e); }
  }));
}

function card(ctx, s) {
  const v = ctx.wsView;
  const url = v.urls.get(s.id)?.url;
  const n = v.renderCount.get(s.id) || 0;
  return h('button', {
    type: 'button', class: 'card' + (ctx.doc.id === s.id ? ' current' : ''), 'data-id': s.id,
    'aria-label': `${s.name}, modified ${when(s.modified)}${n ? `, ${n} renders` : ''}`,
    onclick: () => guard(ctx, () => openDetail(ctx, s.id)),
  },
  url ? h('img', { src: url, alt: '', loading: 'lazy' }) : h('span', { class: 'noimg' }),
  h('span', { class: 'cname' }, s.name),
  h('span', { class: 'cmeta' }, short(s.modified), n ? ` · ${n} render${n > 1 ? 's' : ''}` : ''),
  tagsOf(s).length ? h('span', { class: 'ctags' }, tagsOf(s).map((t) => h('span', { class: 'tag' }, t))) : null);
}

/** Placeholder for a stored sketch that cannot be shown: say so, and let the user delete it. */
function badCard(ctx, s, e) {
  console.warn('Reciprocal studio: a stored sketch could not be shown.', e);
  return h('div', { class: 'card bad', 'data-id': String(s?.id) },
    h('span', { class: 'noimg' }),
    h('span', { class: 'cname' }, 'Unreadable sketch'),
    h('button', { type: 'button', class: 'danger', onclick: () => guard(ctx, () => deleteSketch(ctx, s?.id)) }, 'Delete'));
}

// ---- panel section -----------------------------------------------------------------------

export function workspaceSection(ctx) {
  const v = ctx.wsView;
  const note = ctx.ws.persistent ? null : h('p', { class: 'note warn', role: 'status' },
    `Saving is off: browser storage is unavailable here (${ctx.ws.reason}). Sketches and renders last only until the page is closed; export them to keep them.`);
  const docLine = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const usage = h('p', { class: 'hint' });
  const problem = h('p', { class: 'note warn', role: 'alert', hidden: true });
  const nameId = 'ws-name';
  const nameIn = h('input', {
    id: nameId, type: 'text', value: ctx.doc.name, maxlength: 120, autocomplete: 'off',
    onchange: () => guard(ctx, async () => {
      const name = nameIn.value.trim() || 'Untitled';
      ctx.doc.name = name;
      if (ctx.doc.id) { await updateRecord(ctx, ctx.doc.id, { name }); ctx.toast(`Renamed to “${name}”.`); } else writeDraftNow(ctx);
    }),
  });
  const save = h('button', { type: 'button', class: 'primary', onclick: () => guard(ctx, async () => { const r = await saveSketch(ctx); ctx.toast(`Saved “${r.name}”.`); }) }, 'Save');
  const saveNew = h('button', { type: 'button', onclick: () => guard(ctx, async () => { const r = await saveSketch(ctx, { asNew: true }); ctx.toast(`Saved as new sketch “${r.name}”.`); }) }, 'Save as new');
  const exportJson = saveButton(ctx, 'Export .json',
    () => new Blob([JSON.stringify(sketchDoc({ ...ctx.doc, modified: iso() }, ctx.store.state), null, 2)], { type: 'application/json' }),
    () => `${slug(ctx.doc.name)}.json`, null);
  const importBtn = h('button', { type: 'button', onclick: () => pickFiles(ACCEPT, (f) => importFiles(ctx, f)) }, 'Import…');
  const incId = 'ws-inc';
  const inc = h('input', { id: incId, type: 'checkbox', checked: v.includeRenders, onchange: () => { v.includeRenders = inc.checked; } });
  const exportAll = saveButton(ctx, 'Export workspace .zip', () => workspaceBlob(ctx, v.includeRenders),
    () => `reciprocal-workspace-${iso().slice(0, 10)}.zip`, null);
  const search = h('input', {
    type: 'search', placeholder: 'Search name or tag', value: v.filter, 'aria-label': 'Search sketches by name or tag',
    oninput: () => { v.filter = search.value; renderGrid(ctx, grid); },
  });
  const grid = h('div', { class: 'cards', role: 'list' });
  v.mount = { grid, doc: docLine, usage, problem };
  renderGrid(ctx, grid);
  updateStatus(ctx);
  return [
    note,
    h('div', { class: 'ctl ctl-text' }, h('label', { for: nameId }, 'Sketch name'), nameIn),
    docLine,
    h('div', { class: 'row wrap' }, save, saveNew, exportJson),
    h('div', { class: 'row wrap' }, importBtn, exportAll,
      exportAll ? h('label', { class: 'inline', for: incId }, inc, ' include renders') : null),
    ctx.canSave ? null : h('p', { class: 'hint' }, 'Saving files is not available here; sketches stay in this browser.'),
    problem,
    search,
    grid,
    usage,
    h('p', { class: 'hint' }, 'Drop .json, .png or .zip files anywhere on the page to import them.'),
  ];
}

async function workspaceBlob(ctx, includeRenders) {
  const sketches = await listSketches(ctx.ws);
  const all = includeRenders ? await ctx.ws.listRenders() : [];
  const items = [];
  for (const s of sketches) {
    const rs = all.filter((r) => r.sketchId === s.id);
    items.push({
      record: s, thumb: await blobBytes(s.thumb),
      renders: await Promise.all(rs.map(async (r) => ({ record: r, media: await blobBytes(r.blob), thumb: await blobBytes(r.thumb) }))),
    });
  }
  return new Blob([workspaceZip(items, { includeRenders })], { type: 'application/zip' });
}

// ---- sketch detail ---------------------------------------------------------------------------

async function openDetail(ctx, id) {
  const rec = await guard(ctx, () => getSketch(ctx.ws, id));
  if (!rec) return;
  const renders = (await guard(ctx, () => ctx.ws.listRenders(id))) || [];
  const urls = [];
  const url = (b) => { const u = URL.createObjectURL(b); urls.push(u); return u; };
  const viewer = h('div', { class: 'viewer' }, rec.thumb ? h('img', { src: url(rec.thumb), alt: `Thumbnail of ${rec.name}` }) : null);
  const status = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const field = (label, el) => { const fid = 'd-' + label.toLowerCase(); el.id = fid; return h('div', { class: 'ctl ctl-text' }, h('label', { for: fid }, label), el); };
  const name = h('input', { type: 'text', value: rec.name, maxlength: 120 });
  name.addEventListener('change', () => guard(ctx, async () => { await updateRecord(ctx, id, { name: name.value.trim() || 'Untitled' }); if (ctx.doc.id === id) ctx.rebuild(); status.textContent = 'Renamed.'; }));
  const tags = h('input', { type: 'text', value: tagsOf(rec).join(', '), placeholder: 'comma, separated' });
  tags.addEventListener('change', () => guard(ctx, async () => {
    const list = [...new Set(tags.value.split(',').map((t) => t.trim()).filter(Boolean))];
    await updateRecord(ctx, id, { tags: list });
    status.textContent = 'Tags saved.';
  }));
  const notes = h('textarea', { rows: 3, placeholder: 'Notes' });
  notes.value = rec.notes || '';
  notes.addEventListener('change', () => guard(ctx, async () => { await updateRecord(ctx, id, { notes: notes.value }); status.textContent = 'Notes saved.'; }));
  const meta = h('p', { class: 'hint' },
    `Created ${when(rec.created)} · modified ${when(rec.modified)} · schema v${rec.schemaVersion ?? '?'} · engine ${engineText(rec.engine)}`);

  const show = (r) => {
    const src = url(renderMedia(r).blob);
    viewer.replaceChildren(r.kind === 'video'
      ? h('video', { src, controls: true, loop: true, autoplay: true, muted: true, playsInline: true, 'aria-label': describeRender(r) })
      : h('img', { src, alt: describeRender(r) }));
  };
  const list = h('ul', { class: 'renders' });
  const fillRenders = (rs) => {
    list.replaceChildren(...rs.map((r) => {
      try { return renderItem(r); } catch (e) {
        console.warn('Reciprocal studio: a stored render could not be shown.', e);
        const li = h('li', {}, h('span', { class: 'noimg' }), h('div', { class: 'rinfo' }, h('span', {}, 'Unreadable render'),
          h('div', { class: 'row wrap' }, h('button', { type: 'button', class: 'danger', onclick: () => guard(ctx, async () => { await ctx.ws.deleteRender(r?.id); li.remove(); await refreshList(ctx); }) }, 'Delete'))));
        return li;
      }
    }));
  };
  const renderItem = (r) => {
    const li = h('li', {},
      r.thumb ? h('img', { src: url(r.thumb), alt: '' }) : h('span', { class: 'noimg' }),
      h('div', { class: 'rinfo' },
        h('span', {}, describeRender(r)),
        h('span', { class: 'hint' }, `${when(r.created)} · ${mb(r.bytes || r.blob?.size || 0)} · engine ${engineText(r.render?.engine)}`),
        h('div', { class: 'row wrap' },
          h('button', { type: 'button', onclick: () => show(r) }, r.kind === 'video' ? 'Play' : 'View'),
          saveButton(ctx, r.kind === 'video' ? 'Save video' : 'Save PNG', renderMedia(r).blob, renderMedia(r).file, status),
          saveButton(ctx, 'Save bundle .zip', () => bundleBlob(r), bundleName(r), status),
          h('button', {
            type: 'button', title: 'Load the exact state this render was made from',
            onclick: () => { dlg.close(); startNewDoc(ctx, r.state, `Loaded the state of a render of “${rec.name}”`); ctx.app.setTime(r.render?.time ?? 0); },
          }, 'Use its state'),
          h('button', {
            type: 'button', class: 'danger',
            onclick: () => guard(ctx, async () => {
              const gone = await ctx.ws.deleteRender(r.id);
              li.remove();
              await refreshList(ctx);
              ctx.toast('Render deleted.', {
                action: { label: 'Undo', fn: () => guard(ctx, async () => { await ctx.ws.putRender(gone); await refreshList(ctx); if (ctx.detailId === id) { dlg.close(); openDetail(ctx, id); } }) },
              });
            }),
          }, 'Delete'))));
    return li;
  };
  fillRenders(renders);
  const body = [
    viewer, status,
    field('Name', name), field('Tags', tags), field('Notes', notes), meta,
    h('h3', {}, renders.length ? `Renders (${renders.length})` : 'Renders'),
    renders.length ? list : h('p', { class: 'hint' }, 'No renders yet. Open this sketch and use Export to render a still or a loop.'),
  ];
  const actions = [
    h('button', { type: 'button', class: 'primary', onclick: () => { dlg.close(); guard(ctx, () => openSketch(ctx, id)); } }, ctx.doc.id === id ? 'Reopen saved version' : 'Open'),
    h('button', { type: 'button', onclick: () => { dlg.close(); guard(ctx, () => duplicateSketch(ctx, id)); } }, 'Duplicate'),
    saveButton(ctx, 'Export .json', async () => {
      const r = await getSketch(ctx.ws, id);
      return new Blob([JSON.stringify(sketchDoc(r, r.state), null, 2)], { type: 'application/json' });
    }, `${slug(rec.name)}.json`, status),
    h('button', { type: 'button', class: 'danger', onclick: () => { dlg.close(); guard(ctx, () => deleteSketch(ctx, id)); } }, 'Delete'),
  ];
  ctx.detailId = id;
  const dlg = openOverlay({
    title: rec.name, body, actions, wide: true, focus: 'button.primary',
    onClose: () => { urls.forEach((u) => URL.revokeObjectURL(u)); if (ctx.detailId === id) ctx.detailId = null; },
  });
}

// ---- import ------------------------------------------------------------------------------------

async function addImported(ctx, item, kind) {
  const ws = ctx.ws;
  const now = iso();
  let sid = item.sketch.id;
  const existing = sid ? await getSketch(ws, sid) : null;
  let created = null;
  if (!((kind === 'png' || kind === 'bundle') && existing)) {
    let name = item.sketch.name || item.state.name || 'Untitled';
    if (existing) { sid = newId('s'); name = `${name} (copy)`; } else if (!sid) sid = newId('s');
    created = {
      id: sid, name, notes: item.sketch.notes || '', tags: item.sketch.tags || [],
      created: item.sketch.created || now, modified: item.sketch.modified || now,
      schemaVersion: STATE_VERSION, engine: BUILD, state: item.state, thumbTime: 0,
      thumb: item.thumb ? new Blob([item.thumb], { type: 'image/png' }) : await makeThumb(ctx, item.state, item.renders[0]?.render?.time ?? 0),
    };
    await ws.putSketch(created);
  }
  let renders = 0;
  for (const r of item.renders) {
    // parseImport checked r.render: kind and mime come from the media bytes (PNG, WebM or MP4), file is a safe name
    const { kind, mime, file } = r.render;
    let rid = r.render.id;
    if (!rid || (await ws.getRender(rid))) rid = newId('r');
    const blob = new Blob([r.media], { type: mime });
    let thumb = r.thumb ? new Blob([r.thumb], { type: 'image/png' }) : null;
    if (!thumb && kind === 'still') {
      try { thumb = await thumbFrom(await createImageBitmap(blob)); } catch (e) { thumb = null; }
    }
    await ws.putRender({
      id: rid, sketchId: sid, created: r.render.created || now, kind, mime, file,
      blob, thumb, state: r.state, render: { ...r.render, id: rid, sketchId: sid }, engine: r.render.engine || null, bytes: blob.size,
    });
    renders++;
  }
  return { id: sid, created, renders };
}

/** Import File objects (or {name, bytes}). Returns a summary. */
export async function importFiles(ctx, files) {
  let sketches = 0, renders = 0, lastId = null;
  const errors = [];
  for (const f of files) {
    try {
      // (File objects, or {name, bytes} from scripts; note Blob.prototype.bytes is a method in new browsers)
      const bytes = f instanceof Blob ? new Uint8Array(await f.arrayBuffer()) : f.bytes;
      const parsed = parseImport(f.name, bytes);
      for (const item of parsed.items) {
        const r = await addImported(ctx, item, parsed.kind);
        if (r.created) sketches++;
        renders += r.renders;
        lastId = r.id;
      }
    } catch (e) {
      errors.push(e.quota ? e.message : `${f.name}: ${e.message}`);
    }
  }
  await refreshList(ctx);
  if (errors.length) ctx.wsView.problem = errors.join(' ');
  updateStatus(ctx);
  const summary = `Imported ${sketches} sketch${sketches === 1 ? '' : 'es'}${renders ? ` and ${renders} render${renders === 1 ? '' : 's'}` : ''}.`;
  if (sketches + renders === 1 || (sketches === 1 && files.length === 1)) {
    await guard(ctx, () => openSketch(ctx, lastId, { quiet: true }));
    ctx.toast(`${summary} Opened it.`);
  } else ctx.toast(errors.length ? `${summary} ${errors.length} file(s) failed.` : summary, { ms: errors.length ? 6000 : 2600 });
  return { sketches, renders, errors, lastId };
}

function setupDrop(ctx) {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; depth++; document.body.classList.add('dropping'); });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dropping'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dropping');
    const files = [...e.dataTransfer.files];
    if (files.length) importFiles(ctx, files);
  });
}

// ---- scripted access (window.reciprocal.workspace) ------------------------------------------------

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const strip = (r) => { const o = { ...r }; delete o.thumb; delete o.blob; return o; };

export function workspaceAPI(ctx) {
  return {
    status: () => ({ persistent: ctx.ws.persistent, reason: ctx.ws.reason, doc: { ...ctx.doc, savedJSON: undefined }, usage: ctx.wsView.usage }),
    list: async () => (await listSketches(ctx.ws)).map(strip),
    renders: async (id) => (await ctx.ws.listRenders(id)).map(strip),
    save: async ({ asNew = false, name } = {}) => { if (name) ctx.doc.name = sketchMeta({ name }).name; return strip(await saveSketch(ctx, { asNew })); },
    open: async (id) => strip(await openSketch(ctx, id)),
    duplicate: async (id) => strip(await duplicateSketch(ctx, id)),
    remove: async (id) => { const r = await deleteSketch(ctx, id); return { sketch: r.sketch?.id, renders: r.renders.length }; },
    update: async (id, patch) => strip(await updateRecord(ctx, id, patch)),
    import: async (name, base64) => importFiles(ctx, [{ name, bytes: unb64(base64) }]),
    exportSketch: async (id) => { const r = await getSketch(ctx.ws, id); return b64(new TextEncoder().encode(JSON.stringify(sketchDoc(r, r.state)))); },
    exportRender: async (id) => { const r = await ctx.ws.getRender(id); return { file: r.file, media: b64(await blobBytes(r.blob)), bundle: b64(await blobBytes(await bundleBlob(r))) }; },
    exportWorkspace: async ({ includeRenders = false } = {}) => b64(await blobBytes(await workspaceBlob(ctx, includeRenders))),
    /** Resolves once the stored draft holds every change made so far (rejects if it could not be saved). */
    flushDraft: () => flushDraft(ctx),
  };
}

export { b64, unb64 };
