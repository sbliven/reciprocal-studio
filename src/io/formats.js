// File formats for moving work between devices. Pure functions on bytes, shared
// by the browser and tools/render.mjs (Node).
//
//   sketch .json   {format: 'reciprocal-sketch', schemaVersion, engine, sketch: {…meta}, state}
//   still .png     PNG + iTXt "reciprocal-state" = {format: 'reciprocal-png', schemaVersion, engine, render, state}
//   render .zip    <media file>, state.json, render.json, thumb.png
//   workspace .zip workspace.json + thumbs/<id>.png [+ renders/<id>/{<media>, state.json, render.json, thumb.png}]
//
// Every artefact records state + schema version + engine build stamp + render settings.

import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { BUILD } from '../build-info.js';
import { STATE_VERSION, normalizeState } from '../state.js';
import { addITXt, readText, isPNG } from './png.js';

export const PNG_KEY = 'reciprocal-state';
const json = (o) => strToU8(JSON.stringify(o, null, 2));
const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export function sketchMeta(s = {}) {
  return {
    id: s.id ?? null, name: s.name ?? 'Untitled', notes: s.notes ?? '', tags: Array.isArray(s.tags) ? s.tags : [],
    created: s.created ?? null, modified: s.modified ?? null,
  };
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

export function renderBundle({ media, file, state, render, thumb }) {
  const files = { [file]: [media, { level: 0 }], 'state.json': json(state), 'render.json': json(render) };
  if (thumb) files['thumb.png'] = [thumb, { level: 0 }];
  return zipSync(files);
}

/**
 * Whole workspace. sketches: [{record, thumb?: Uint8Array, renders: [{record, media?: Uint8Array, thumb?}]}]
 */
export function workspaceZip(sketches, { includeRenders = false } = {}) {
  const files = {};
  const index = sketches.map(({ record, thumb, renders = [] }) => {
    const entry = { sketch: sketchMeta(record), state: record.state, thumb: null, renders: [] };
    if (thumb) { entry.thumb = `thumbs/${record.id}.png`; files[entry.thumb] = [thumb, { level: 0 }]; }
    if (includeRenders) {
      for (const r of renders) {
        if (!r.media) continue;
        const dir = `renders/${r.record.id}/`;
        files[dir + r.record.render.file] = [r.media, { level: 0 }];
        files[dir + 'state.json'] = json(r.record.state);
        files[dir + 'render.json'] = json(r.record.render);
        if (r.thumb) files[dir + 'thumb.png'] = [r.thumb, { level: 0 }];
        entry.renders.push({ id: r.record.id, dir, file: r.record.render.file });
      }
    }
    return entry;
  });
  files['workspace.json'] = json({
    format: 'reciprocal-workspace', formatVersion: 1, schemaVersion: STATE_VERSION, engine: BUILD,
    exported: new Date().toISOString(), includeRenders, sketches: index,
  });
  return zipSync(files);
}

function bundleItem(files, prefix = '') {
  const st = files[prefix + 'state.json'], rj = files[prefix + 'render.json'];
  if (!st || !rj) return null;
  const render = JSON.parse(strFromU8(rj));
  const state = normalizeState(JSON.parse(strFromU8(st)));
  const media = files[prefix + render.file];
  return {
    sketch: sketchMeta({ id: render.sketchId, name: render.sketchName || state.name }), state,
    renders: media ? [{ render, state, media, thumb: files[prefix + 'thumb.png'] || null }] : [],
  };
}

/**
 * Parse an imported file into sketches to add to the workspace:
 * {kind, items: [{sketch: meta, state, thumb?, renders: [{render, state, media, thumb?}]}]}
 */
export function parseImport(name, bytes) {
  if (isPNG(bytes)) {
    const txt = readText(bytes, PNG_KEY);
    if (!txt) throw new Error(`${name}: this PNG has no embedded Reciprocal state.`);
    const p = JSON.parse(txt);
    const state = normalizeState(p.state);
    const render = p.render || { kind: 'still', file: name, mime: 'image/png' };
    return {
      kind: 'png',
      items: [{
        sketch: sketchMeta({ id: render.sketchId, name: render.sketchName || state.name }), state,
        renders: [{ render: { ...render, file: render.file || name }, state, media: bytes, thumb: null }],
      }],
    };
  }
  if (isZip(bytes)) {
    const files = unzipSync(bytes);
    if (files['workspace.json']) {
      const ws = JSON.parse(strFromU8(files['workspace.json']));
      if (ws.format !== 'reciprocal-workspace') throw new Error(`${name}: unknown workspace format.`);
      const items = ws.sketches.map((e) => ({
        sketch: sketchMeta(e.sketch), state: normalizeState(e.state), thumb: e.thumb ? files[e.thumb] || null : null,
        renders: (e.renders || []).map((r) => bundleItem(files, r.dir)?.renders[0]).filter(Boolean),
      }));
      return { kind: 'workspace', items };
    }
    const item = bundleItem(files);
    if (!item) throw new Error(`${name}: zip has neither workspace.json nor state.json + render.json.`);
    return { kind: 'bundle', items: [item] };
  }
  let obj;
  try { obj = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { throw new Error(`${name}: not JSON, PNG or ZIP.`); }
  if (obj.format === 'reciprocal-sketch') return { kind: 'sketch', items: [{ sketch: sketchMeta(obj.sketch), state: normalizeState(obj.state), renders: [] }] };
  if (obj.format === 'reciprocal-render') throw new Error(`${name}: render.json holds settings only; import the render .zip or the PNG instead.`);
  if (obj.format === 'reciprocal-workspace') throw new Error(`${name}: import the workspace .zip, not workspace.json alone.`);
  if (obj.format === 'reciprocal-png') return { kind: 'sketch', items: [{ sketch: sketchMeta({ name: obj.state?.name }), state: normalizeState(obj.state), renders: [] }] };
  if (obj.components || obj.version || obj.projection) {
    const state = normalizeState(obj);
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
