// File formats for moving work between devices. Pure functions on bytes, shared
// by the browser and tools/render.mjs (Node).
//
//   sketch .json   {format: 'reciprocal-sketch', schemaVersion, engine, sketch: {…meta}, state}
//   still .png     PNG + iTXt "reciprocal-state" = {format: 'reciprocal-png', schemaVersion, engine, render, state}
//   render .zip    <media file>, state.json, render.json, thumb.png
//   workspace .zip workspace.json + thumbs/<id>.png [+ renders/<id>/{<media>, state.json, render.json, thumb.png}]
//
// Every artefact records state + schema version + engine build stamp + render settings.
//
// Imported files are untrusted: states go through normalizeState (the schema
// sanitiser), metadata is rebuilt field by field, a render's media type comes
// from its bytes (PNG, WebM or MP4, nothing else) and never from the file, file
// names are reduced to safe base names, zips are unpacked only for expected
// entry names and within size limits, and PNGs larger than MAX_PNG_SIDE (read
// from the header) are refused before anything decodes them.

import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { BUILD } from '../build-info.js';
import { STATE_VERSION, normalizeState } from '../state.js';
import { MAX_NAME, text, toNumber } from '../state-sanitize.js';
import { addITXt, readText, isPNG, pngSize } from './png.js';

export const PNG_KEY = 'reciprocal-state';
const json = (o) => strToU8(JSON.stringify(o, null, 2));
const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const obj = (o) => (isObj(o) ? o : {});

// ---- untrusted metadata ---------------------------------------------------------------

/** Sketch and render ids are short tokens (they become zip paths). Anything else → null. */
export const safeId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);

/** A base name without directories or odd characters, with the given extension. */
export function safeFileName(name, ext) {
  const base = (typeof name === 'string' ? name.split(/[\\/]/).pop() : '')
    .replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9._ ()-]+/g, '-').replace(/^[.\s-]+/, '').slice(0, 100);
  return `${base || 'render'}.${ext}`;
}

/** What a render's media bytes are, from their magic numbers: still PNG, or WebM / MP4 video. */
export function sniffMedia(b) {
  if (isPNG(b)) return { kind: 'still', mime: 'image/png', ext: 'png' };
  if (b && b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: 'video', mime: 'video/webm', ext: 'webm' };
  if (b && b.length > 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return { kind: 'video', mime: 'video/mp4', ext: 'mp4' }; // 'ftyp'
  return null;
}

/** Largest PNG side accepted from a file. Checked from the IHDR header, before any decode. */
export const MAX_PNG_SIDE = 16384;
/** Why a PNG's declared size is not acceptable (a message), or null if it is. */
function pngProblem(b) {
  const s = pngSize(b);
  if (!s || !s.width || !s.height) return 'has no valid PNG header';
  if (s.width > MAX_PNG_SIDE || s.height > MAX_PNG_SIDE) return `declares ${s.width} × ${s.height} px; the limit is ${MAX_PNG_SIDE} px on each side`;
  return null;
}
/** A thumbnail is kept only if it is a PNG of an acceptable size; otherwise it is dropped (a new one is made). */
const okThumb = (b) => (isPNG(b) && !pngProblem(b) ? b : null);

export function sketchMeta(s = {}) {
  const o = obj(s);
  return {
    id: safeId(o.id), name: text(o.name, 'Untitled', MAX_NAME), notes: text(o.notes, '', 20000),
    tags: Array.isArray(o.tags) ? o.tags.filter((t) => typeof t === 'string').slice(0, 64).map((t) => t.slice(0, 100)) : [],
    created: text(o.created, null, 40), modified: text(o.modified, null, 40),
  };
}

const engineStamp = (e) => (isObj(e) ? { name: text(e.name, null, 64), version: text(e.version, null, 64), git: text(e.git, null, 64), date: text(e.date, null, 64) } : null);
const num = (v, lo, hi, int = false) => {
  const x = toNumber(v);
  if (!Number.isFinite(x)) return null;
  const y = Math.min(hi, Math.max(lo, x));
  return int ? Math.round(y) : y;
};

/**
 * render.json of an imported render, rebuilt from known fields. kind, mime and
 * the file extension come from `media` (sniffMedia of the bytes), never from the file.
 */
export function renderInfo(r, media, fallbackName) {
  const o = obj(r);
  const out = {
    format: 'reciprocal-render', formatVersion: 1, schemaVersion: num(o.schemaVersion, 1, 1e6, true), engine: engineStamp(o.engine),
    id: safeId(o.id), sketchId: safeId(o.sketchId), sketchName: text(o.sketchName, null, MAX_NAME), created: text(o.created, null, 40),
    kind: media.kind, file: safeFileName(text(o.file, '', 200) || fallbackName, media.ext), mime: media.mime,
    width: num(o.width, 1, 16384, true), height: num(o.height, 1, 16384, true), samples: num(o.samples, 1, 4096, true), loop: num(o.loop, 1e-3, 1e4),
  };
  if (media.kind === 'video') {
    Object.assign(out, {
      fps: num(o.fps, 1, 240), frames: num(o.frames, 1, 1e6, true), timing: text(o.timing, null, 100), codec: text(o.codec, null, 16),
      bitrateMbps: num(o.bitrateMbps, 0, 1000), frameExact: o.frameExact === true, method: text(o.method, null, 40),
    });
  } else out.time = num(o.time, -1e6, 1e6) ?? 0;
  if (typeof o.note === 'string') out.note = o.note.slice(0, 300);
  return out;
}

const parseJSON = (bytes, what) => {
  let v;
  try { v = JSON.parse(typeof bytes === 'string' ? bytes : strFromU8(bytes)); } catch (e) { throw new Error(`${what} is not valid JSON.`); }
  if (!isObj(v)) throw new Error(`${what} is not a JSON object.`);
  return v;
};

// ---- zips -------------------------------------------------------------------------------

const MB = 1 << 20;
/** Unpacked-size limits for imported zips (per entry by kind, and in total). */
export const ZIP_LIMITS = { json: 16 * MB, workspace: 64 * MB, thumb: 4 * MB, media: 512 * MB, total: 768 * MB, entries: 10000 };
const ID = '[A-Za-z0-9_-]{1,64}';
const DIR = `(?:renders/${ID}/)?`;
const RENDER_DIR = new RegExp(`^renders/${ID}/$`);
const ENTRY_KINDS = [
  ['workspace', /^workspace\.json$/],
  ['json', new RegExp(`^${DIR}(?:state|render)\\.json$`)],
  ['thumb', new RegExp(`^(?:thumbs/${ID}\\.png|${DIR}thumb\\.png)$`)],
  ['media', new RegExp(`^${DIR}(?!\\.)[^/\\\\\\x00-\\x1f]{1,200}\\.(?:png|webm|mp4)$`, 'i')],
];

const entryKind = (name) => ENTRY_KINDS.find(([, re]) => re.test(name))?.[0];

/**
 * Unzip only the entries a bundle or workspace zip can hold, within ZIP_LIMITS.
 * A first pass reads the zip's directory only, so sizes are checked before anything is unpacked.
 */
export function readZip(name, bytes) {
  let total = 0, count = 0;
  const mb = (n) => `${Math.ceil(n / MB)} MB`;
  unzipSync(bytes, {
    filter(f) {
      const kind = entryKind(f.name);
      if (!kind) return false;
      if (++count > ZIP_LIMITS.entries) throw new Error(`${name}: too many files in the zip (the limit is ${ZIP_LIMITS.entries}).`);
      if (f.originalSize > ZIP_LIMITS[kind]) throw new Error(`${name}: ${f.name} unpacks to ${mb(f.originalSize)}; the limit is ${mb(ZIP_LIMITS[kind])}.`);
      total += f.originalSize;
      if (total > ZIP_LIMITS.total) throw new Error(`${name}: the zip unpacks to more than ${mb(ZIP_LIMITS.total)}, the limit.`);
      return false;
    },
  });
  return unzipSync(bytes, { filter: (f) => !!entryKind(f.name) });
}

export function sketchDoc(sketch, state) {
  return {
    format: 'reciprocal-sketch', formatVersion: 1, schemaVersion: STATE_VERSION, engine: BUILD,
    exported: new Date().toISOString(), sketch: sketchMeta(sketch), state,
  };
}

/** render.json content. kind: 'still' | 'video'. */
export function renderMeta(r) {
  return {
    format: 'reciprocal-render', formatVersion: 1, schemaVersion: STATE_VERSION, engine: BUILD,
    id: r.id ?? null, sketchId: r.sketchId ?? null, sketchName: r.sketchName ?? null,
    created: r.created ?? new Date().toISOString(),
    kind: r.kind, file: r.file, mime: r.mime,
    width: r.width, height: r.height, samples: r.samples, loop: r.loop,
    ...(r.kind === 'video'
      ? {
        fps: r.fps, frames: r.frames, timing: 't_i = i * loop / frames, i = 0..frames-1',
        codec: r.codec, bitrateMbps: r.mbps, frameExact: !!r.frameExact, method: r.method,
      }
      : { time: r.time }),
    ...(r.extra || {}),
  };
}

export function pngWithState(png, state, render) {
  const payload = { format: 'reciprocal-png', schemaVersion: STATE_VERSION, engine: BUILD, render, state };
  return addITXt(png, PNG_KEY, JSON.stringify(payload));
}

/** Media file name of a stored render (records written by older builds are not trusted either). */
export const mediaFileName = (render, kind) => safeFileName(render?.file, kind === 'video' ? (render?.mime === 'video/mp4' ? 'mp4' : 'webm') : 'png');

export function renderBundle({ media, file, state, render, thumb }) {
  file = mediaFileName({ ...render, file }, render.kind);
  const files = { [file]: [media, { level: 0 }], 'state.json': json(state), 'render.json': json({ ...render, file }) };
  if (thumb) files['thumb.png'] = [thumb, { level: 0 }];
  return zipSync(files);
}

/**
 * Whole workspace. sketches: [{record, thumb?: Uint8Array, renders: [{record, media?: Uint8Array, thumb?}]}]
 */
export function workspaceZip(sketches, { includeRenders = false } = {}) {
  const files = {};
  const index = sketches.map(({ record, thumb, renders = [] }, i) => {
    const entry = { sketch: sketchMeta(record), state: record.state, thumb: null, renders: [] };
    if (thumb) { entry.thumb = `thumbs/${safeId(record.id) || `sketch-${i}`}.png`; files[entry.thumb] = [thumb, { level: 0 }]; }
    if (includeRenders) {
      renders.forEach((r, j) => {
        if (!r.media) return;
        const id = safeId(r.record.id) || `render-${i}-${j}`;
        const dir = `renders/${id}/`;
        const file = mediaFileName(r.record.render, r.record.kind);
        files[dir + file] = [r.media, { level: 0 }];
        files[dir + 'state.json'] = json(r.record.state);
        files[dir + 'render.json'] = json({ ...r.record.render, file });
        if (r.thumb) files[dir + 'thumb.png'] = [r.thumb, { level: 0 }];
        entry.renders.push({ id, dir, file });
      });
    }
    return entry;
  });
  files['workspace.json'] = json({
    format: 'reciprocal-workspace', formatVersion: 1, schemaVersion: STATE_VERSION, engine: BUILD,
    exported: new Date().toISOString(), includeRenders, sketches: index,
  });
  return zipSync(files);
}

function bundleItem(name, files, prefix = '') {
  const st = files[prefix + 'state.json'], rj = files[prefix + 'render.json'];
  if (!st || !rj) return null;
  const raw = parseJSON(rj, `${name}: ${prefix}render.json`);
  const state = normalizeState(parseJSON(st, `${name}: ${prefix}state.json`));
  const media = typeof raw.file === 'string' && !raw.file.includes('/') ? files[prefix + raw.file] : null;
  const sketch = sketchMeta({ id: raw.sketchId, name: text(raw.sketchName, '', MAX_NAME) || state.name });
  if (!media) return { sketch, state, renders: [] };
  const type = sniffMedia(media);
  if (!type || (raw.kind !== undefined && raw.kind !== type.kind)) {
    throw new Error(`${name}: ${prefix}${raw.file} is not a PNG still or a WebM/MP4 video of the kind its render.json declares.`);
  }
  const big = type.kind === 'still' && pngProblem(media);
  if (big) throw new Error(`${name}: ${prefix}${raw.file} ${big}.`);
  return { sketch, state, renders: [{ render: renderInfo(raw, type, raw.file), state, media, thumb: okThumb(files[prefix + 'thumb.png']) }] };
}

/**
 * Parse an imported file into sketches to add to the workspace:
 * {kind, items: [{sketch: meta, state, thumb?, renders: [{render, state, media, thumb?}]}]}
 * Throws with a message for the user if the file is not usable.
 */
export function parseImport(name, bytes) {
  if (isPNG(bytes)) {
    const big = pngProblem(bytes);
    if (big) throw new Error(`${name}: this PNG ${big}.`);
    const txt = readText(bytes, PNG_KEY);
    if (!txt) throw new Error(`${name}: this PNG has no embedded Reciprocal state.`);
    const p = parseJSON(txt, `${name}: the embedded state`);
    const state = normalizeState(p.state);
    const render = renderInfo(p.render, sniffMedia(bytes), name);
    return {
      kind: 'png',
      items: [{
        sketch: sketchMeta({ id: render.sketchId, name: render.sketchName || state.name }), state,
        renders: [{ render, state, media: bytes, thumb: null }],
      }],
    };
  }
  if (isZip(bytes)) {
    const files = readZip(name, bytes);
    if (files['workspace.json']) {
      const ws = parseJSON(files['workspace.json'], `${name}: workspace.json`);
      if (ws.format !== 'reciprocal-workspace' || !Array.isArray(ws.sketches)) throw new Error(`${name}: unknown workspace format.`);
      if (ws.sketches.length > 1000) throw new Error(`${name}: more than 1000 sketches in one workspace.`);
      const items = ws.sketches.map((e0) => {
        const e = obj(e0);
        const thumb = typeof e.thumb === 'string' ? okThumb(files[e.thumb]) : null;
        const renders = (Array.isArray(e.renders) ? e.renders : [])
          .map((r) => (typeof r?.dir === 'string' && RENDER_DIR.test(r.dir) ? bundleItem(name, files, r.dir)?.renders[0] : null))
          .filter(Boolean);
        return { sketch: sketchMeta(e.sketch), state: normalizeState(e.state), thumb, renders };
      });
      return { kind: 'workspace', items };
    }
    const item = bundleItem(name, files);
    if (!item) throw new Error(`${name}: zip has neither workspace.json nor state.json + render.json.`);
    return { kind: 'bundle', items: [item] };
  }
  let o;
  try { o = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { throw new Error(`${name}: not JSON, PNG or ZIP.`); }
  if (!isObj(o)) throw new Error(`${name}: not a Reciprocal sketch or state.`);
  if (o.format === 'reciprocal-sketch') return { kind: 'sketch', items: [{ sketch: sketchMeta(o.sketch), state: normalizeState(o.state), renders: [] }] };
  if (o.format === 'reciprocal-render') throw new Error(`${name}: render.json holds settings only; import the render .zip or the PNG instead.`);
  if (o.format === 'reciprocal-workspace') throw new Error(`${name}: import the workspace .zip, not workspace.json alone.`);
  if (o.format === 'reciprocal-png') { const state = normalizeState(o.state); return { kind: 'sketch', items: [{ sketch: sketchMeta({ name: state.name }), state, renders: [] }] }; }
  if (o.components || o.version || o.projection) {
    const state = normalizeState(o);
    return { kind: 'state', items: [{ sketch: sketchMeta({ name: state.name }), state, renders: [] }] };
  }
  throw new Error(`${name}: not a Reciprocal sketch or state.`);
}

/** For tools: extract {state, render} to reproduce from any supported file. */
export function reproductionSource(name, bytes) {
  const r = parseImport(name, bytes);
  const it = r.items[0];
  const rend = it.renders[0];
  return { kind: r.kind, state: rend ? rend.state : it.state, render: rend ? rend.render : null, name: it.sketch.name, count: r.items.length };
}
