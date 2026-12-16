# Reciprocal studio

A browser instrument for making images and loops from diffraction patterns.
Every pixel is a point **q** in reciprocal space, and the shader evaluates the
squared Fourier transform of a structure there analytically:
structure factor × lattice factor. A structure can be a crystal, a quasicrystal
or a single molecule. Three colour channels each carry their own scatterers.
Any number can drift on a slow oscillator, and every loop closes seamlessly.

Everything ships as one self-contained file, `dist/index.html`. It makes no
network requests, so you can open it straight from disk.

## Run it

```sh
npm install            # esbuild, fflate, webm-muxer, the Instrument Sans font files
npm run build          # → dist/index.html (one file: JS, CSS and fonts inlined)
npm run build:pages    # the same, plus a Content-Security-Policy <meta> (the GitHub Pages build)
npm run dev            # rebuild on change
npm test               # build + headless checks (Playwright/Chromium) → tests/results.json, shots/
npm run test:ci        # the CI checks: the existing dist/, no screenshots (run a build first)
node tests/run.mjs --only=physics,amendment   # selected sections: sweep, physics, loops, amendment, security, layout, recip, timings, shots
node tests/layout.mjs --shots=DIR             # the layout checks alone, with phone / tablet screenshots (2×) in DIR
RECIPROCAL_THROTTLE=4 npm run test:ci         # the same checks with every page's CPU slowed 4× (a slow CI runner)
node tools/render.mjs --preset decagonal --size 1080 --fps 30 --samples 32   # offline renderer
```

Open `dist/index.html` in a browser with WebGL2. It boots in this order:

1. Hot-reload data, when hosted.
2. Otherwise the autosaved draft.
3. Otherwise the last-open sketch.
4. Otherwise preset 1, which starts playing unless the system asks for reduced motion.

If the document from steps 1–3 cannot be opened, boot does not stop there: a
draft is set aside under its own key in IndexedDB (`drafts/aside-<date>`, not
deleted), the last-open sketch stays in the workspace but is no longer opened
at boot, preset 1 loads, and the Workspace panel says what happened.

**Controls**

| Action | How |
| --- | --- |
| Pan | Drag the image. |
| Rotate | Shift-drag, or twist two fingers. |
| Zoom | Mouse wheel, or pinch (about the fingers' midpoint). |
| Move a motif element | Drag it in the real-space inset. |
| Orbit the reciprocal-space inset | Drag it; wheel zooms; B / S / I (or the buttons) for the beam, side and iso views. |
| Turn the selected crystal in 3D | Shift-drag the reciprocal-space inset, or switch on Rotate (R) and drag. One undo step per drag. |
| Enlarge the reciprocal-space inset | Tap or Enter; tap again or Escape to return. |
| Play / pause | Space. |
| Undo / redo | Z, Shift+Z (or Ctrl/Cmd+Y). |
| Add an oscillator (LFO) to a numeric control | Click its ∿ button. |
| Morph between two states | Motion → A/B morph: store A and B, then move or animate the slider. |
| Import | Drop `.json`, `.png` or `.zip` files anywhere on the page. |
| Resize the image (narrow screens) | Drag the grip above the panel, or focus it and use the arrow keys; double-tap or double-click it (or Enter) for compact / large. |

**Narrow screens.** In portrait up to 860 px wide (phones, tablets, a pane
beside a chat) the image and the transport stay pinned at the top and only the
panel scrolls beneath them. The grip between them sets the image pane to
25–75 % of the height; the size is kept in localStorage. A row of chips at the
top of the panel jumps to each section. Landscape phones (up to 500 px high)
show the image and the panel side by side. Wider screens keep the two-column
layout.

**Reciprocal-space inset** (bottom right; the real-space inset is bottom
left). It draws lab-frame reciprocal space in 3D: the a\*, b\*, c\* arrows
of every enabled component (the selected one bold), the nearby lattice nodes
or rods, the projection surface for exactly the region the main view shows
(three tinted patches when dispersion ≠ 0), the beam, and a glow wherever a
node or rod meets the surface, with the shader's own peak widths. The
readout gives the beam direction as a zone axis of the selected component and
its orientation angles. Its camera starts in an isometric view; the beam view
looks down the beam with u, v as on the detector. Whether it is shown is a
browser preference (View → Reciprocal-space inset), not part of the sketch.
Neither inset is ever part of an exported PNG or WebM.

## Deployment

`.github/workflows/pages.yml` runs on every pull request and every push to
`main`. It runs `npm ci`, installs ffmpeg and Playwright's Chromium, builds
`dist/index.html` with `npm run build:pages` and runs `npm run test:ci` on it. If a check fails,
`tests/results.json` is uploaded as an artifact. Playwright is installed in
the workflow only, at the version in `PLAYWRIGHT_VERSION`; keep that in step
with your local Playwright.

On a push to `main`, or a manual run on `main` (Actions → CI and Pages → Run
workflow), the tested `dist/` is then deployed to GitHub Pages:
<https://sbliven.github.io/reciprocal-studio/>. The page is one file with no
absolute paths, so it works from that sub-path as it is.

**Content-Security-Policy.** The Pages build has a CSP `<meta>`:
`default-src 'none'`, the inline script allowed by its sha256 hash only,
inline styles, `blob:`/`data:` for images, `data:` for fonts and `blob:` for video. The
page loads nothing from the network, and a script injected into the page itself
does not run. The policy does not reach a `blob:` document opened in a new tab
(for example a render's View, opened from its context menu): such a document
gets no policy from this `<meta>`. The real barrier there is the media typing:
an imported render's type comes from its bytes (PNG, WebM or MP4 only), and
`renderMedia` gives every stored render a Blob typed from its kind, so a
`blob:` URL from the app is always an image or a video, never HTML.
The default build (`npm run build`) has no CSP, because a host such as
claude.ai may inject scripts of its own into the page. The tests check that the
hash matches and that no violation occurs.

**One-time setup.** The repository owner must set Settings → Pages → Build and
deployment → Source to **GitHub Actions**. The workflow's `GITHUB_TOKEN` cannot
enable Pages itself, so the deploy job fails until this is done.

The workflow needs no secrets. Jobs get read-only access to the repository;
only the deploy job may write to Pages (`pages: write`, `id-token: write`).
Every action is pinned to a commit SHA.

## Scripting API (`window.reciprocal`)

| Function | What it does |
| --- | --- |
| `getState()` / `setState(obj)` | Read or replace the whole state. `setState` normalises and migrates. |
| `setTime(t)` / `getTime()` | Move to time t or read it. |
| `play()` / `pause()` / `isPlaying()` | Control playback. |
| `renderStill({width, height, time, samples, state?})` | PNG data URL. |
| `renderPNG({…})` | The same PNG with its state and render settings embedded. |
| `encodeLoop({width, height, fps, samples, mbps, codec, frames?, state?})` | Frame-exact WebM as base64. |
| `listModules()` | The registered modules and their parameter schemas. |
| `cpuIntensity(q)` | The CPU reference value at q. |
| `presets()` / `loadPreset(id)` / `presetState(id)` | List, load or read the presets. |
| `readArtefact(name, base64)` | Parses any exported `.json`, `.png` or `.zip`. |
| `workspace` | `list`, `save`, `open`, `duplicate`, `remove`, `update`, `renders`, `import`, `exportSketch`, `exportRender`, `exportWorkspace`, `status`, `flushDraft` (resolves once the stored draft holds every change so far). |

These also exist for the tests: `cpuPixel`, `cpuProject`, `gpuProbe`,
`renderRaw`, `benchmark`, `info`, `engine`, `version` (the schema version),
`recipScene` (the reciprocal-space inset's scene for a state and time) and
`recipInset` (its visibility, camera and redraw counters).

## Architecture

```
index.html                 page shell (build inlines CSS + JS)
build.mjs                  esbuild bundle → dist/index.html; build stamp (version, git hash if .git exists, date)
src/main.js                boot: workspace + draft, store, app, UI, keyboard, window.reciprocal
src/app.js                 App: store, renderer, clock, draw loop, public API
src/state.js               state schema v2, migrations, defaults, normalise, LFO/morph evaluation, undo Store
src/state-sanitize.js      rebuilds any incoming state from the schemas (types, ranges, lengths, oscillators)
src/build-info.js          engine build stamp (injected at build time)
src/modules/registry.js    module interface (projection / structure / colour)
src/modules/index.js       the one place modules are registered
src/modules/projections/   section, ewald, shell, polar
src/modules/structures/    periodic, single, quasi
src/modules/colour/        channels, ink, phase, interference
src/engine/frame.js        state(t) → frame: resolved modules, matrices, derived data (pure, memoised by value)
src/engine/shader.js       GLSL assembly: header + projection + per-component blocks + colour encode/display
src/engine/renderer.js     WebGL2: program cache, jittered running-mean accumulation, display pass,
                           tiled offscreen renders, raw float readback, q-probe (tests)
src/engine/gl.js           context, float targets (RGBA32F → RGBA16F fallback), uniforms
src/physics/cpu.js         CPU reference of the whole per-pixel pipeline (tests, cpuIntensity)
src/physics/quasi.js       cut-and-project peak enumeration, selection, grid binning
src/physics/recip.js       reciprocal-space inset geometry: bases, zone axis, Euler angles, surface
                           patches, node/rod–surface intersections (pure, no DOM)
src/io/png.js              PNG chunk tools: iTXt write/read (browser + Node)
src/io/formats.js          sketch .json, render.json, render bundle .zip, workspace .zip, import parser (fflate)
src/io/video.js            frame-exact WebCodecs VideoEncoder + webm-muxer
src/store/workspace.js     IndexedDB stores (sketches, renders, drafts) with an in-memory fallback
src/presets/presets.js     8 presets
src/ui/*                   panel (generated from schemas), controls, inset, recip-inset, viewport, transport,
                           layout (narrow screens: pane split, section chips), workspace browser,
                           export, dialogs, files (downloads / picker)
tools/render.mjs           offline renderer (Playwright + ffmpeg)
tests/run.mjs, tests/amendment.mjs, tests/security.mjs, tests/layout.mjs, tests/recip.mjs,
tests/fixtures/state-v1.json
docs/PLAN.md, docs/SPEC.md the original plan and v1 spec
THIRD_PARTY_NOTICES.md     licences of the bundled fflate, webm-muxer and Instrument Sans
```

### Per-pixel pipeline (one sample)

1. **Pixel to detector.** The pixel plus its jitter maps to the detector
   coordinate (u, v) through zoom, pan and rotation.
2. **Detector to q.** The projection module turns (u, v) into **q**. For
   colour channel c it is called with the dispersion factor
   m_c = 1 + δ(c−1). When δ = 0 it is evaluated only once.
3. **Beam direction.** **q** is rotated by R_beam = R_y(yaw)·R_x(pitch).
4. **Each component.**
   - Move **q** into the component frame: **q**_l = Tᵀ**q**, where
     T = R_z·R_x·R_y·Aff.
   - Sum the motif per channel: F_c = Σ_j w_j·color_j·f_j(|**q**_l|)·e^{2πi **q**_l·**r**_j}.
   - Multiply by the lattice amplitude from the structure module.
   - Multiply by the origin phase e^{2πi **q**·**o**}.
5. **Combine components.**
   - Incoherent: Σ encode(A_i).
   - Coherent: encode(Σ A_i).
6. **Encode.** The colour module encodes the three complex channel amplitudes
   into a vec4 that is linear in the products A·A*.
7. **Accumulate.** Encoded samples go into a float running mean:
   out = prev + (sample − prev)/(n+1).
8. **Display.** The colour module's display function tone-maps the averaged
   buffer. Then saturation, a soft clip and dither are applied.

Because encode is second order, averaging it over jittered samples
anti-aliases correctly. While nothing changes, the image refines progressively
up to the sample cap.

**Stateless by construction.**

- A frame is `render(state, t, settings)`:
  `buildFrame(evaluate(state, t))` followed by the GPU passes.
- Modules are plain objects with no mutable state. Expensive derived data
  (quasicrystal peak lists) goes through a `memo(key, make)` cache owned by the
  caller and keyed by parameter values.
- The only randomness is the Halton jitter sequence. Its offset is
  `state.seed`.
- Time is always an argument. Only the live preview advances it from the
  display clock.
- A test renders the same (state, t) before and after unrelated renders and
  checks that the output is bit-identical.

## How to add a module (worked example)

Each module is one file plus one line in `src/modules/index.js`. Adding one
automatically gives you:

- panel controls with ∿ oscillators, double-click reset and A/B morphing;
- GLSL uniforms (declared and uploaded for you);
- state defaults, normalisation and undo;
- a place in the test sweep (every preset × colour mode × projection).

The example is a **cylindrical section**: a cylinder of radius R around the
q_y axis, touching the plane q_z = 0 along q_x = 0, unrolled onto the detector.
Create `src/modules/projections/cylinder.js`:

```js
export default {
  kind: 'projection',
  id: 'cylinder',
  label: 'Cylinder (unrolled)',
  params: [
    { key: 'R', label: 'Cylinder radius', min: 0.5, max: 50, step: 0.01, default: 4 },
  ],
  // $R is this module's uniform; the engine declares and uploads it.
  // Header helpers: PI, TAU, sinA/cosA (accurate), sinc, cmul.
  glsl: /* glsl */ `
vec4 project(vec2 uv, float m) {
  vec2 w = uv * m;                       // dispersion = magnification
  float a = w.x / $R;                    // angle around the axis
  return vec4($R * sinA(a), w.y, $R * (cosA(a) - 1.0), 1.0);   // (q, mask)
}`,
  // CPU mirror: used by cpuIntensity(), the GPU-vs-CPU tests and tools
  cpu(uv, m, p) {
    const w = [uv[0] * m, uv[1] * m];
    const a = w[0] / p.R;
    return [p.R * Math.sin(a), w[1], p.R * (Math.cos(a) - 1), 1];
  },
};
```

Then register it in `src/modules/index.js`:

```js
import cylinder from './projections/cylinder.js';
[section, ewald, shell, polar, cylinder, /* … */].forEach(register);
```

Run `npm run build`. "Cylinder (unrolled)" now appears in the projection list,
and its radius has an oscillator. I checked this exact file in a scratch copy:
it builds, renders non-blank under every preset, and matches its CPU mirror
per pixel.

The other two kinds follow the same pattern:

- A **structure** module provides `glsl: vec2 lattice$$(vec3 ql)`, which
  returns the complex lattice amplitude (`$$` is replaced by the instance
  suffix, because up to three components can share a module). It also
  provides `cpuLattice(ql, p, d)` and optionally:
  - `cell(p)`: a 3×3 matrix that makes motif coordinates fractional;
  - `derive(p, memo)`: extra uniforms or data textures computed on the CPU.
- A **colour** module provides `encode(vec2 A[3]) → vec4`, which must be linear
  in A·A* products so that averaging stays valid. It also provides
  `display(vec4) → vec3` and `cpuEncode`.

Two optional hooks feed the reciprocal-space inset. Without them a new module
still appears there (its surface is sampled from `cpu`, its basis arrows from
`cell`):

- projection `recip(p)`: decorations in the projection frame, e.g. Ewald's
  `{type: 'sphere', centre: [0, 0, -k], radius: k}` and the k₀ arrow.
- structure `recip(p, d, view)`: the nodes and rods within `view.radius`, as
  `{labels, basis, nodes: [{q, hkl}], rods: [{q, dir, hkl}], reach, profile}`.
  `periodic` and `quasi` implement it; `single` draws only its axes.

`src/modules/registry.js` documents the full interface.

## State schema (version 2)

One JSON object. Copy and paste it from the Presets panel, or use
`window.reciprocal.getState()` / `setState()`.

```js
{
  version: 2,                 // schema version (see migrations below)
  name: 'Two species',
  seed: 0,                    // offsets the sub-pixel jitter sequence (the only randomness)
  view: { zoom, panX, panY, rot /*deg*/, yaw, pitch /*beam, deg*/, dispersion /*δ per channel*/,
          beamStop /*|q| radius*/, aspect: 'square'|'fill', inset: bool },
  projection: { type: 'section'|'ewald'|'shell'|'polar'|…, params: { section: {kappa, offX, offY, offZ},
                ewald: {lambda, D, u0, v0}, shell: {R, scale}, polar: {rMin, rMax, span, qz, log} } },
  combine: 'incoherent'|'coherent',
  components: [               // 1–3
    { enabled, type: 'periodic'|'single'|'quasi', gain, originX, originY, originZ,
      transform: { rotZ, tiltX, tiltY /*deg*/, scaleX, scaleY, shear },
      params: { periodic: {a, b, c, alpha, beta, gamma, Na, Nb, Nc, peak: 'laue'|'gauss', sigma, origin: 'corner'|'centre'},
                single: {}, quasi: {n, M, w, scale, qmax, K, sigma, c, Nc} },
      motif: [ { x, y, z /*fractional for periodic, Cartesian otherwise*/, w, size,
                 shape: 'point'|'gauss'|'sphere'|'shell', color: [r, g, b] /*channel weights*/ } ]  // ≤ 16
    } ],
  colour: { mode: 'channels'|'ink'|'phase'|'interference',
            tone: { curve: 'log'|'gamma', exposure, gain, gamma, black, saturation, bg: [r,g,b] },
            params: { channels: {pR, pG, pB}, ink: {paper, inkR, inkG, inkB, density},
                      phase: {hueShift, chroma}, interference: {rgPos, rgNeg, gbPos, gbNeg, brPos, brNeg, neutral} } },
  motion: { loop /*L, seconds*/, speed /*live playback only*/, playing },
  lfo: { '<state path>': { amp, cycles /*integer → seamless*/, phase /*rad*/, wave: 'sine'|'triangle'|'saw', off? } },
  morph: { active, t, A: {…snapshot}|null, B: {…}|null },
  render: { cap /*samples when still*/, dragScale, playScale, playSamples },
  output: { still: { size, samples }, video: { size, fps, samples, mbps, codec: 'vp9'|'vp8' } }
}
```

**Evaluation at time t.**

1. Morph: if active, `morph.t` (which can carry its own LFO) interpolates every
   morphed section between A and B. Angles take the short way round; log-scale
   parameters interpolate geometrically.
2. LFOs: each one adds amp·wave(2π·cycles·t/L + phase) to the value at its path.
3. Clamping: results are clamped to the schema range, except for wrapping
   parameters such as hue.

Integer cycles make every oscillator periodic in L, so every loop closes.

**Migrations.**

- `STATE_VERSION` and `MIGRATIONS` live in `src/state.js`. `MIGRATIONS[v]`
  turns a version-v object into version v+1, and `normalizeState()` runs them
  in order before the sanitiser fills in the defaults.

**Sanitising.** Every state that enters the app (imports, the paste dialog,
drafts, hot-reload data, workspace records, `setState`, morph snapshots) goes
through `normalizeState()`, which rebuilds it from the schemas in
`src/state-sanitize.js`:

- only known keys are kept, so `__proto__` and other unknown keys are dropped;
- numbers are coerced, non-finite values fall back to the default, and values
  are clamped to the parameter's range (a schema can widen it with `limits`)
  and rounded where the schema says `integer`;
- selects must be one of their options, colours are three numbers in [0, 1],
  names are at most 120 characters, components ≤ 3 and motif elements ≤ 16;
- an oscillator must point at an existing animatable number, with a finite
  amplitude and phase, whole cycles in 0–16 and a known wave;
- export settings must be one of the values the Export panel offers.

Module parameters are checked against the module's own schema, so a new module
is validated without further work.
- v1 → v2 added `seed` and `output`.
- To add v3: bump `STATE_VERSION`, add `MIGRATIONS[2]`, and keep
  `tests/fixtures/state-v1.json` loading. The test renders the fixture and
  compares it with the render it produced under v1.

## Workspace, files and reproducibility

**Workspace panel.** A grid of saved sketches, each showing a thumbnail, name,
date, render count and tags. It has:

- search by name or tag;
- Save, Save as new, rename (name field), Export `.json`, Import…;
- Export workspace `.zip`, optionally including renders.

Clicking a card opens a sketch dialog with:

- name, tags, notes, the created/modified dates, schema version and engine stamp;
- Open, Duplicate, Export `.json` and Delete;
- the sketch's renders. Each render can be played or viewed, saved as its file
  or as a bundle `.zip`, used as the current state ("Use its state"), or
  deleted.

All deletes are undone from an in-page toast; the page never uses `confirm()`.

**Storage.**

- IndexedDB database `reciprocal-studio` holds three stores:
  - `sketches`: records plus a thumbnail Blob;
  - `renders`: the media Blob, a thumbnail, the exact state snapshot and
    render.json, indexed by `sketchId`;
  - `drafts`.
- The working document autosaves as a draft. Edits such as a slider drag
  write it 0.7 s after the last change. Actions that replace the document
  (open, import, preset, paste, `setState`, undo/redo, save, rename, delete)
  write it at once. A pending write is also made when the page is hidden.
  `workspace.flushDraft()` resolves once the stored draft holds every change;
  the tests wait on it, never on a fixed delay.
- localStorage holds only `reciprocal-studio/lastSketch`, the narrow
  layout's image pane size (`reciprocal-studio/paneSize`) and whether the
  reciprocal-space inset is shown (`reciprocal-studio/recipInset`).
- If IndexedDB is missing or throws, the same code runs in memory and the
  panel shows "Saving is off…". Quota errors produce a plain message. The
  panel shows storage use (`navigator.storage.estimate`).

**Formats.** Every artefact carries:

- the full state;
- `schemaVersion`;
- `engine`: `{name, version, git, date}`;
- its render settings.

| File | Contents |
| --- | --- |
| sketch `.json` | `{format: 'reciprocal-sketch', schemaVersion, engine, sketch: {id, name, notes, tags, created, modified}, state}` |
| still `.png` | The image plus an uncompressed iTXt chunk with keyword `reciprocal-state`. It holds `{format: 'reciprocal-png', schemaVersion, engine, render, state}`, so a PNG alone restores its sketch. |
| render `.zip` | The media file, `state.json`, `render.json` and `thumb.png`. `render.json` has id, sketchId, kind, width, height, samples, loop, and either time (still) or fps, frames, timing, codec, bitrate, frameExact and method (video). |
| workspace `.zip` | `workspace.json` (sketch metadata and states), `thumbs/<id>.png`, and optionally `renders/<id>/…` bundles. |

**Imports** come from the file picker or from drag-and-drop anywhere on the
page, and accept `.json` (sketch or bare state), `.png` with embedded state, or
`.zip` (a render bundle or a workspace).

- Imported files are not trusted. States are sanitised (see above), metadata
  is rebuilt field by field, and a render's media type comes from its bytes
  (PNG, WebM or MP4; anything else is rejected), never from the file. File
  names are reduced to safe base names. Zips are unpacked only for the entry
  names a bundle or workspace can hold, and only after their declared sizes
  pass the limits in `ZIP_LIMITS` (`src/io/formats.js`: 16 MB per JSON file,
  64 MB for `workspace.json`, 512 MB per media file, 768 MB in all). A PNG
  whose header declares more than 16384 px on either side (`MAX_PNG_SIDE`) is
  refused before anything decodes it; an oversized thumbnail is dropped and
  made again.
- Sketch records read back from browser storage are not trusted either (an
  older build, or storage edited by hand): their name, notes, tags and dates
  are rebuilt with `sketchMeta` before display, and a card or render that still
  cannot be drawn is shown as an "Unreadable" placeholder with a Delete button
  instead of stopping the workspace.
- Merging is by id and never overwrites. An id that already exists is
  imported under a new id with " (copy)" added to the name.
- A PNG or bundle whose sketch already exists is attached to that sketch as a
  new render.
- Importing a single sketch opens it.

**Saving files.**

- When hosted, files go through `window.claude.use("downloads").save()`, called
  inside the click handler. Rejections are explained to the user. If the
  capability is `null`, the save buttons are hidden and images stay
  right-click-saveable.
- When not hosted, files go through `<a download>`.
- Copy/paste of the state JSON stays in the Presets panel.

**Frame-exact video.**

- Frame i of a loop is rendered offscreen at t = i·L/F, for i = 0…F−1, with
  F = round(fps·L). Frame F would equal frame 0.
- Frames are encoded with WebCodecs `VideoEncoder` (VP9 or VP8) and muxed into
  WebM with webm-muxer.
- The interactive view pauses during the encode, which can be cancelled.
- Where WebCodecs is missing, the button becomes "Record loop in real time".
  It uses MediaRecorder on the canvas, and both the UI and `render.json`
  (`frameExact: false`) label the result as not frame-exact.
- `motion.speed` affects live playback only. A video always spans one loop L.

**Offline renderer.** `node tools/render.mjs <file.json|bundle.zip|still.png>`
or `--preset <id>`.

- It loads `dist/index.html` in headless Chromium and parses the input with the
  page's own code.
- It renders PNG frames, each with its state embedded, at
  t_i = i·L/F (or a single still at the stored time).
- It encodes an MP4 with ffmpeg (`libx264 -pix_fmt yuv420p -crf 16`) and writes
  `state.json` and `render.json` sidecars.
- Defaults come from the source: the size, fps and frame count are kept, and
  samples become max(32, 2× the original). Flags override them: `--size`,
  `--fps`, `--frames`, `--samples`, `--still`, `--time`, `--start/--count`,
  `--crf`, `--no-mp4`, `--out`.

## Physics and approximations

**Conventions.**

- Crystallographic: phase = 2π **q**·**r**, with no 2π in reciprocal vectors.
- Lengths are in arbitrary units, with a = 1 by default.
- The default view spans q ∈ [−6, 6] on the short side.

**Kinematic (first Born) scattering**, with no dynamical diffraction,
absorption, Debye–Waller, Lorentz or polarisation factors. Intensities are
|A|² per channel. Coherent mode adds component amplitudes; incoherent mode
adds intensities.

**Form factors** are smooth analytic shapes, not tabulated atomic scattering
factors, and are evaluated at |**q**_l| in the component frame. With
x = 2π|q|·size:

| Shape | f(x) |
| --- | --- |
| point | 1 |
| gauss | exp(−x²/2) |
| sphere | 3(sin x − x cos x)/x³ |
| shell | sin x / x |

**Periodic lattices: the finite crystal's Laue function.**

- The amplitude is L(h) = e^{iπ(N−1)ε} sin(πNε)/(N sin πε), with ε = h − round(h).
- It is evaluated per axis, with h = Aᵀ**q**_l, and normalised so that peaks have amplitude 1.
- The "centre" origin drops the e^{iπ(N−1)ε} phase.
- Non-integer N interpolates the same formula smoothly. It is not a physical
  crystal, but it keeps N animatable.
- The optional "gauss" peak shape replaces Laue peaks with
  exp(−|B·Δh|²/4σ²), where B = A^{-T}.

**Quasicrystals (approximation).**

- Peaks come from cut-and-project: k∥ = Σ nᵢ eᵢ, k⊥ = Σ nᵢ e_{s·i}, for
  |nᵢ| ≤ M, n ≤ 18, with at most 2·10⁶ index combinations. `enumeratePeaks`
  enforces this itself, whatever n and M it is given: M is lowered until the
  count fits. For odd n ≥ 15 even M = 1 does not fit (3ⁿ combinations), so it
  keeps the combinations with the fewest non-zero indices that fit; that set is
  invariant under a 2π/n rotation, so the pattern keeps its n-fold symmetry.
- Weights are exp(−w²|k⊥|²). The top K (≤ 512) peaks with |q| < qmax are kept.
- Each peak is drawn as a Gaussian of width σ, giving the lattice amplitude
  sqrt(Σ w_p e^{−|q−k_p|²/2σ²}) with zero phase. Real quasicrystal amplitudes
  carry phases, and these are not modelled.
- Peaks are binned into a grid texture, with a 4σ cutoff and at most 256
  peaks per cell.
- The perpendicular multiplier s is 2 for n = 5, **3 for n = 10**, 3 for
  n = 8 and 5 for n = 12. The spec ([docs/SPEC.md](docs/SPEC.md)) suggested s = 2 for n = 10. I checked
  numerically that s = 2 gives 2449 inconsistent duplicate peaks and breaks the
  10-fold symmetry, while s = 3 gives none.

**Projections.**

- **section** is an azimuthal-equidistant map onto a sphere of curvature κ
  through the origin. κ = 0 is exactly the plane q_z = 0.
- **ewald** is a flat detector:
  - q = k(d − ẑ), with k = 1/λ and D the camera constant λL. Changing λ bends
    the sphere without rescaling the pattern.
  - q_z uses a cancellation-free form.
  - The tests check the sphere sagitta q_z = −λ|q|²/2 and first-order
    convergence to the plane as λ → 0.
- **shell** is |**q**| = R, unrolled by inverse stereographic projection.
- **polar** unwraps the in-plane section to (φ, |q|) or (φ, log|q|).

**Chromatic dispersion** scales q per channel by 1 + δ(c−1). On the ewald
projection it changes the wavelength per channel at a fixed detector distance.

**Numerics.**

- Everything runs in float32.
- Geometry uses accurate polynomial sin/cos. SwiftShader's built-ins are only
  1.9·10⁻⁴ accurate, which moved q by about 10⁻³ and showed up as 1% GPU/CPU
  disagreement on sharp peaks. Phase sums keep the fast built-ins.

## Verification

`npm test` writes `tests/results.json` and the screenshots in `shots/`. Last
full run: **76/76 checks passed** (43 original, 15 security, 8 layout, 10
reciprocal-space inset), with no console errors. The same 76/76 pass against the
CSP build (`npm run build:pages`), with no CSP violations, and with every page's
CPU slowed 4× (`RECIPROCAL_THROTTLE=4`): no check waits a fixed time or depends
on how fast the runner delivers input.

- **Build:** one self-contained file of 267 KiB, with no external scripts.
- **Sweep:** 8 presets × 4 colour modes × 4 projections = 128 combinations.
  All compile and render non-blank; the lowest luminance std is 5.9.
- **Physics** (GPU readback compared with exact answers and with the CPU reference):
  - One atom per square cell: all 121 (h,k) peaks have I = 1.000. Half-integer
    points are 0.
  - Atoms at (0,0,0) and (½,½,0): odd peaks have I = 0 and even peaks I = 4.
  - R/B channel independence: |F_R|² = |F_B|² = 1 to within 0, and
    Re(A_R A_B*) = (−1)^(h+k) exactly.
  - Section with κ = 0: identical to the plane, with relL1 3e-4.
  - Ewald: q_z/(−λq²/2) = 0.9998–1.0000 for λ ≤ 0.002. The image error is ∝ λ, falling
    to 1.7 % at λ = 1e-4.
  - GPU vs CPU per pixel: relL1 between 1.7e-4 and 5.8e-4 for every projection,
    for dispersion, coherent sums, quasicrystals, form factors and every colour mode.
  - The n = 10 quasicrystal is 10-fold symmetric to 3e-8.
- **Loops:** t = 0 and t = L are identical for every preset (difference 0).
  t = L/2 differs from t = 0 by 0.73–2.4 (relative L1).
- **Amendment A:**
  - The v1 fixture migrates and renders bit-identically to a hand-upgraded v2
    state. It is within 0.19 % of the v1 engine's render; the gap comes from
    the trig-accuracy fix.
  - Stateless: bit-identical re-renders.
  - PNG iTXt: round-trips, all CRCs valid.
  - Sketch, bundle and workspace exports and imports, with the merge rules.
  - Delete followed by Undo from the toast.
  - The draft survives a reload. Replacing the document writes it at once;
    an edit is debounced, and `flushDraft()` writes it now.
  - The in-memory fallback note appears.
  - The WebCodecs fallback label appears.
  - The browser WebM decodes to exactly fps·L VP9 frames.
  - `tools/render.mjs` from `.json`, `.zip` and `.png`: its PNG frames are
    pixel-identical (max difference 0) to the page at t = i·L/F, and its MP4 is
    h264 yuv420p with the right frame count.
- **Security** (`tests/security.mjs`, one check per review finding):
  - Render media are typed from their bytes; HTML posing as a still is
    rejected, and a legacy `text/html` record is served as `image/png`.
  - Malformed states from every entry path are sanitised and survive a reload;
    a draft that cannot be opened is set aside and preset 1 loads with a notice.
  - `__proto__` / `constructor` payloads do not pollute `Object.prototype`.
  - A 64 MB zip bomb and 3 × 300 MB declared entries fail quickly; a 2 kB PNG
    declaring 100000 × 100000 px is refused from its header.
  - A stored sketch whose name, tags and dates are objects boots, shows as
    "Untitled" and can be deleted.
  - n = 27 is clamped to 18; n = 17 finishes in about 1 s and stays 17-fold symmetric.
  - `tools/render.mjs` rejects non-numeric flags and clamps sizes, fps, frames
    and samples.
  - The CSP hash matches the inline script.
- **Layout** (`tests/layout.mjs`: Chromium emulating an iPhone 13, a Pixel 7,
  an iPad in portrait, an iPhone 13 in landscape and a 700 × 900 desktop pane):
  - The page itself never scrolls; the panel does, and with the panel scrolled
    to the bottom the canvas is still fully in view.
  - Dragging the grip resizes the pane; the canvas holds an image in every frame
    of the drag and re-renders at the new size; the size survives a reload; the
    arrow keys, a double-tap and a double-click work.
  - Every section chip opens its section and brings it into view.
  - A two-finger pinch (CDP touch events) zooms 2× about the fingers' midpoint,
    a twist rotates the view, and one undo reverts each gesture.
  - The landscape phone has the image and the panel side by side, the inset
    scales and toggles, and the 1280 × 800 desktop layout is unchanged.
- **Reciprocal-space inset** (`tests/recip.mjs`):
  - The lab basis (T·A)^−T is dual to T·A to 7e-16 for oblique cells, tilts
    and shear, and `cpuIntensity` peaks (I = 1) on its integer combinations.
  - Section with κ = 0: all 45 rod crossings of a 2D crystal and all 19
    highlighted nodes of a tilted 3D crystal map back to pixels where
    `cpuPixel` has its Bragg peaks; the 126 nodes off the plane are dark there.
  - Ewald: every highlighted node has an excitation error below the Laue
    width, none near the sphere is missed, and at λ = 0.001 (100) is on the
    nearly flat sphere while (001) is not.
  - The surface patch equals `cpuProject` exactly at every grid point, for
    every projection and each dispersion channel, and its corners are the
    visible corners of the main view.
  - Zone axis [0 0 1] untilted; [0 1 0] / [1 0 0] after 90° tilts or a 90° yaw.
    Euler angles round-trip for 500 random rotations and stay continuous
    through gimbal lock.
  - Dragging orbits the camera without changing the state; a rotate-crystal
    drag changes only the orientation (oscillators kept), one undo restores
    it exactly and redo replays it. Tap / Escape / B / S / I work.
  - `renderStill` is identical with the insets shown and hidden; the
    visibility is a localStorage preference that survives a reload; no
    console errors or CSP violations.
- **Timings:** these are from SwiftShader, which is software WebGL on 4 CPU
  cores; a GPU would be much faster.
  - One sample pass: 3–4 ms at 256², 11–21 ms at 512².
  - Interactive playback: about 19 fps on a 718² canvas.
  - Still export of 1024², 8 samples: 1.4 s.
  - Frame-exact video of 480², 30 frames, 1 sample: 1.3 s.
  - Encode at 256²: 45 ms per frame.

## Deviations from the spec and known issues

**Deviations.**

- The quasicrystal multiplier is s = 3 for n = 10 (explained above).
- The ewald `D` is a camera constant.
- On boot, the autosaved draft wins over preset 1, as Amendment A requires.
  Preset 1 loads on a fresh profile.
- Video exports are WebM (VP9 or VP8) from the browser. MP4 (h264) comes from
  `tools/render.mjs`.
- A "saw" LFO wave was added, for hue rotations and other wrapping parameters.

**Known issues.**

- Headless timings are from software rendering.
- The real-time MediaRecorder fallback can only be exercised in browsers
  without WebCodecs. The tests check its labelling only.
- Thumbnails render at 192 px with 8 samples on the main thread, so a save
  briefly pauses the view.
- Safari has WebCodecs but, as far as I know, no VP8/VP9 encoder. Frame-exact
  WebM export there reports that clearly instead of falling back; MP4 would
  need an MP4 muxer. Use `tools/render.mjs` for an exact file. This is
  untested here: only headless Chromium was available.
- The real-space inset's visibility is still sketch state (`view.inset`, kept
  for compatibility), while the reciprocal-space inset's is a browser preference.
- The reciprocal-space inset frames at most about four basis lengths around the
  origin; a larger surface fades out at that radius (the wheel zooms out). Its
  glows use each node's own peak profile, so a node is lit only by its own peak,
  not by a neighbour's side lobe.

## Licences

Reciprocal studio is under the BSD 3-Clause licence (`LICENSE`).
`dist/index.html` bundles fflate and webm-muxer (MIT) and the Instrument Sans
font (SIL Open Font License 1.1). Their licence texts are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); the build keeps their
copyright lines and the MIT notice at the top of the inline script, and the
font notice at the top of the inline stylesheet.
