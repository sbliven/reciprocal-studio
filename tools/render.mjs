#!/usr/bin/env node
// Offline renderer: reproduces any exported sketch (.json), render bundle (.zip),
// still (.png with embedded state) or a preset at higher quality, using the built
// page (dist/index.html) in headless Chromium. Writes PNG frames (each with its
// state embedded), an MP4 (h264, yuv420p, crf 16) via ffmpeg, and state.json /
// render.json sidecars. Frame i of a loop is rendered at t = i·L/F (F = fps·L).
//
//   node tools/render.mjs --preset decagonal --size 1080 --fps 30 --samples 32 --out out/decagonal
//   node tools/render.mjs my-sketch.json --still --time 4 --size 4096 --samples 128
//   node tools/render.mjs bundle.zip          # a video bundle → the same loop, higher quality
//   node tools/render.mjs still.png           # a PNG still → the same still, higher quality
//
// Options: --preset <id|name|index>  --out <dir>  --size <long side px>  --width/--height
//          --fps <n>  --frames <n>  --samples <n>  --still  --time <s>  --no-mp4  --crf <n>
//          --start <i> --count <n> (partial frame range, for splitting long renders)
//          --dry-run (print the settings as JSON and exit without rendering)
// Headless WebGL runs on SwiftShader (CPU) here: it is slow. Keep sizes modest when testing.

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) { a._.push(k); continue; }
    const key = k.slice(2);
    if (['still', 'no-mp4', 'mp4', 'help', 'dry-run'].includes(key)) { a[key] = true; continue; }
    a[key] = argv[++i];
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || (!args.preset && !args._.length && !args.state)) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 18).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(args.help ? 0 : 1);
}

// Numbers: a flag must be a number (else exit with a message); values from the source file
// fall back to the default when they are not. Both are clamped to these ranges.
const RANGES = { size: [2, 8192], width: [2, 8192], height: [2, 8192], fps: [1, 120], frames: [1, 100000], samples: [1, 4096], time: [-1e6, 1e6], start: [0, 100000], count: [1, 100000], crf: [0, 51] };
for (const k of Object.keys(RANGES)) {
  if (args[k] !== undefined && !Number.isFinite(Number(args[k]))) { console.error(`--${k} must be a number, not "${args[k]}".`); process.exit(1); }
}
const fromFile = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Flag > value from the file > default, converted to a number and clamped to RANGES[key]. */
function num(key, fileValue, d) {
  const v = args[key] !== undefined ? Number(args[key]) : fromFile(fileValue) ?? Number(d);
  const [lo, hi] = RANGES[key];
  const x = Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  return key === 'time' ? x : Math.round(x);
}
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const slug = (s) => String(s || 'reciprocal').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'reciprocal';

const dist = join(ROOT, 'dist', 'index.html');
if (!existsSync(dist)) { console.error('dist/index.html is missing: run `npm run build` first.'); process.exit(1); }

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(pathToFileURL(dist).href);
  await page.waitForFunction(() => window.reciprocal && window.reciprocal.info().samples > 0, null, { timeout: 120000 });
  await page.evaluate(() => window.reciprocal.pause());

  // ---- source -----------------------------------------------------------------------------
  let src;
  const input = args._[0] || args.state;
  if (input) {
    const bytes = readFileSync(resolve(input));
    src = await page.evaluate(([n, b]) => window.reciprocal.readArtefact(n, b), [basename(input), bytes.toString('base64')]);
    src.file = resolve(input);
  } else {
    const p = /^\d+$/.test(args.preset) ? Number(args.preset) : args.preset;
    const state = await page.evaluate((id) => window.reciprocal.presetState(id), p);
    src = { kind: 'preset', state, render: null, name: state.name, file: null };
  }
  // The same sanitiser as every other entry path (setState normalises), run by the page's own code.
  const state = await page.evaluate((s) => { window.reciprocal.setState(s, { record: false }); return window.reciprocal.getState(); }, src.state);
  const prev = src.render || {};
  const engine = await page.evaluate(() => window.reciprocal.engine);
  const loop = Math.max(state.motion.loop, 1e-3);
  const still = !!args.still || (prev.kind === 'still' && args.fps === undefined && args.frames === undefined);

  // ---- settings: explicit flags > the source's render settings > the sketch's output settings ----
  const o = still ? state.output.still : state.output.video;
  const pw = fromFile(prev.width), ph = fromFile(prev.height);
  const aspect = pw > 0 && ph > 0 ? pw / ph : 1;
  const long = num('size', Math.max(pw || 0, ph || 0) || undefined, o.size);
  let width = num('width', undefined, aspect >= 1 ? long : long * aspect);
  let height = num('height', undefined, aspect >= 1 ? long / aspect : long);
  if (!still) { width = even(width); height = even(height); }
  const samples = num('samples', undefined, Math.max(32, 2 * (fromFile(prev.samples) || o.samples || 8)));
  const fps = num('fps', prev.fps, state.output.video.fps);
  const frames = still ? 1 : num('frames', undefined, Math.max(1, Math.round(fps * loop)));
  const time = num('time', still ? prev.time : undefined, 0);
  const start = Math.min(num('start', undefined, 0), frames - 1);
  const count = Math.min(frames - start, num('count', undefined, frames));
  if (args['dry-run']) {
    console.log(JSON.stringify({ kind: src.kind, still, width, height, samples, fps, frames, time, start, count, loop, state }));
    await browser.close();
    process.exit(0);
  }
  const name = slug(prev.sketchName || src.name || state.name);
  const out = resolve(args.out || join('out', `${name}-${still ? 'still' : 'loop'}-${width}x${height}`));
  mkdirSync(join(out, still ? '.' : 'frames'), { recursive: true });

  console.log(`${src.kind}${src.file ? ' ' + src.file : ''} → ${out}`);
  console.log(`${still ? `still at t=${time}` : `${frames} frames at ${fps} fps, t_i = i·${loop}/${frames}`}, ${width}×${height}, ${samples} samples/px (SwiftShader: slow)`);

  // ---- render --------------------------------------------------------------------------------
  const t0 = Date.now();
  const files = [];
  for (let k = 0; k < count; k++) {
    const i = start + k;
    const t = still ? time : (i * loop) / frames;
    const url = await page.evaluate((o2) => window.reciprocal.renderPNG(o2), { width, height, time: t, samples, state });
    const file = still ? join(out, `${name}-t${t.toFixed(2)}-${width}x${height}.png`) : join(out, 'frames', `frame_${String(i).padStart(5, '0')}.png`);
    writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
    files.push(file);
    const el = (Date.now() - t0) / 1000;
    if (!still) process.stdout.write(`\rframe ${i + 1}/${frames}  ${el.toFixed(0)} s, ~${((el / (k + 1)) * (count - k - 1)).toFixed(0)} s left   `);
  }
  if (!still) process.stdout.write('\n');
  if (errors.length) { console.error('page errors:', errors); code = 2; }

  // ---- MP4 -----------------------------------------------------------------------------------
  const crf = num('crf', undefined, 16);
  let mp4 = null;
  if (!still && !args['no-mp4'] && start === 0 && count === frames) {
    mp4 = join(out, `${name}.mp4`);
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(out, 'frames', 'frame_%05d.png'),
      '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
    if (r.error || r.status !== 0) { console.error(`ffmpeg failed${r.error ? ': ' + r.error.message : ''}; PNG frames are in ${out}/frames`); mp4 = null; code = code || 3; }
  }

  // ---- sidecars --------------------------------------------------------------------------------
  const render = {
    format: 'reciprocal-render', formatVersion: 1, schemaVersion: state.version, engine,
    created: new Date().toISOString(), tool: 'tools/render.mjs',
    source: { kind: src.kind, file: src.file ? basename(src.file) : null, render: src.render || null },
    kind: still ? 'still' : 'video', width, height, samples, loop,
    ...(still
      ? { time, file: basename(files[0]), mime: 'image/png' }
      : {
        fps, frames, timing: 't_i = i * loop / frames, i = 0..frames-1', frameExact: true, method: 'offline-png-frames',
        frameFiles: 'frames/frame_%05d.png', range: [start, start + count],
        file: mp4 ? basename(mp4) : null, mime: mp4 ? 'video/mp4' : null,
        codec: mp4 ? 'h264' : null, ffmpeg: mp4 ? { codec: 'libx264', pix_fmt: 'yuv420p', crf, preset: 'slow' } : null,
      }),
    seconds: (Date.now() - t0) / 1000,
  };
  writeFileSync(join(out, 'state.json'), JSON.stringify(state, null, 2));
  writeFileSync(join(out, 'render.json'), JSON.stringify(render, null, 2));
  console.log(`done in ${render.seconds.toFixed(1)} s: ${still ? files[0] : `${files.length} frames${mp4 ? ' + ' + mp4 : ''}`}, state.json, render.json`);
} catch (e) {
  console.error(e.stack || e.message);
  code = 1;
} finally {
  await browser.close();
}
process.exit(code);
