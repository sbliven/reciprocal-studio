# Reciprocal studio — v1 build spec

An interactive diffraction-art instrument. Read [`PLAN.md`](PLAN.md) for the artistic
intent. This file is the technical contract for v1.

## Goals, in priority order

1. **Correct, smooth, fast.** Analytic per-pixel evaluation on the GPU; every
   parameter varies continuously; 60 fps at ~1024² on a laptop GPU for 1–3
   components × ≤16 motif elements.
2. **Easy to extend.** A new projection, structure type or colour mode is one
   small module registered in one place; UI is generated from its parameter
   schema; shader is assembled from module GLSL snippets.
3. **Pleasant to play with.** Drag, scrub, animate, morph, export.

## Deliverables (all in the repository root)

- `src/` — ES modules (no framework). Suggested layout:
  - `src/main.js` (boot), `src/state.js` (schema, defaults, get/set by path,
    undo/redo), `src/engine/` (WebGL2 setup, shader assembly, passes,
    accumulation), `src/modules/projections/*.js`,
    `src/modules/structures/*.js`, `src/modules/colour/*.js`,
    `src/modules/registry.js`, `src/ui/` (panel builder, real-space inset,
    LFO editor, presets, export), `src/presets/*.json` or one `presets.js`,
    `src/physics/cpu.js` (CPU reference implementation, used by tests and by
    quasicrystal peak generation).
- `index.html` (dev shell) + `build.mjs` using **esbuild** (npm) to bundle into
  **one self-contained file** `dist/index.html` (all JS/CSS inline, no module
  imports at runtime). It must work opened from `file://` and as a hosted page.
  `package.json` scripts: `build`, `dev` (rebuild on change is enough), `test`,
  `render`.
- `tools/render.mjs` — offline renderer (see below).
- `tests/` — headless Playwright checks (see Verification).
- `README.md` — how to run, architecture, **"How to add a module"** with a
  worked example, state schema, known physics approximations.
- `shots/` — screenshots of every preset from your verification run.

Do **not** publish anything to claude.ai; the orchestrator does that.

## Physics model

Conventions: crystallographic, no 2π in reciprocal vectors. Real-space length
unit is arbitrary (default a = 1). Phase = 2π q·r.

### Pixel → q (projection)

1. Canvas pixel → detector coords (u, v) through view zoom, pan, in-plane
   rotation. Default view shows q ∈ [−6, 6] across the short side.
2. Projection module maps (u, v) [and channel index c] → q ∈ ℝ³.
3. Global "beam" rotation (yaw, pitch) applied to q.

Projection modules for v1:

- **section** — curved section with curvature κ (slider through 0, negative
  allowed). Azimuthal-equidistant mapping: s = |(u,v)|, φ = atan2(v,u),
  q = ( S(κ,s)·(cos φ, sin φ), −C(κ,s) ) + offset, where
  S = sin(κs)/κ and C = 2 sin²(κs/2)/κ, with Taylor forms for |κs| small so
  κ = 0 is exactly a plane. Offset is a 3D vector (translate the sphere).
  This one module covers "planar section" and "scaled/translated Ewald sphere".
- **ewald** — physical Ewald sphere on a flat detector: wavelength λ
  (k = 1/λ), detector distance D, beam centre (u0, v0).
  d = normalize(u−u0, v−v0, D), q = k(d − ẑ).
- **shell** — sphere |q| = R centred at origin, pixel via inverse
  stereographic projection (scale param). Animating R sweeps shells through
  reciprocal space.
- **polar** — x → φ ∈ [−π, π), y → |q| on the in-plane section. Option
  `log` (y → log|q|), making it log-polar.

**Chromatic dispersion** (global param δ, default 0): channel c ∈ {0,1,2}
(R,G,B) uses a scale factor (1 + δ·(c−1)) applied in the projection
(magnification for section/shell/polar, wavelength for ewald). When δ = 0
compute q once and share it across channels.

### Structures (per component; up to 3 components)

Each component has: `type`, lattice parameters, transform, crystal size /
peak shape, and a motif. Component transform T = R(rotZ, tiltX, tiltY) ·
Aff(scaleX, scaleY, shear); local q_l = Tᵀ q. Component origin offset o
(real space) multiplies amplitude by exp(2πi q·o) (matters in coherent mode).

Motif element: `{pos:[x,y,z] (fractional for periodic; Cartesian for
quasi/single), w, color:[r,g,b] in 0..1, shape, size}`. Shapes and form
factors (x = 2π|q|·size):
`point` 1; `gauss` exp(−2π²size²|q|²); `sphere` 3(sin x − x cos x)/x³;
`shell` sin x / x. Use series near x = 0.

Channel amplitude: F_c(q) = Σ_j w_j · color_j[c] · f_j(q) · exp(2πi q·r_j).

Types:

- **periodic** — lattice from (a, b, c, α, β, γ) in standard setting
  (a ∥ x, b in xy-plane). h = Aᵀ q_l (continuous Miller coords). Lattice
  factor per axis i with N_i cells:
  - `laue`: complex sum Σ_{n<N} e^{2πi n h_i}
    = e^{iπ(N−1)h_i} sin(πN h_i)/sin(π h_i), normalised by N_i. Guard
    near integer h_i. N_i = 1 gives no constraint along that axis (rods).
    Default N = (12, 12, 1): a 2D crystal, so curved sections and Ewald
    spheres always intersect rods.
  - `gauss`: amplitude exp(−|B·(h − round(h))|² / (4σ²)) over axes with
    N_i > 1 (soft spots, width σ in q units).
- **single** — no lattice factor (continuous molecular transform). Motif
  positions are Cartesian.
- **quasi** — n-fold cut-and-project (n ∈ {5, 7, 8, 10, 12, …}). CPU builds a
  peak list: star vectors e_k = (cos 2πk/n, sin 2πk/n) for k < m
  (m = n if n odd, n/2 if even); perpendicular star e⊥_k using index
  multiplier s (5,10 → 2; 8 → 3; 12 → 5; otherwise the smallest s > 1
  coprime to n with s ≠ n−1). Enumerate integer n_k ∈ [−M, M] (M ≤ 4,
  bound the loop count), k∥ = Σ n_k e_k / scale, k⊥ = Σ n_k e⊥_k,
  weight = exp(−w²|k⊥|²). Dedupe equal k∥, keep |k∥| < q_max, keep the top
  K ≤ 512 by weight, upload as a float texture. Shader: lattice amplitude
  = sqrt(Σ_p weight_p · exp(−|q_l,xy − k_p|²/(2σ²))); along z, periodic with
  spacing c and N_c as for periodic (default N_c = 1). Rebuild the peak list
  only when n, M, w, scale change. Document this as an approximation.

Combination across components: `incoherent` I_c = Σ |A_c|²;
`coherent` I_c = |Σ A_c|², where A_c = F_c × lattice amplitude. Gaussian and
quasi lattice amplitudes have zero phase (approximation; document).

### Colour modes (two-stage)

Each colour module supplies two GLSL functions:

- `vec4 encode(vec2 A[3])` — runs per sample in the render pass; output is
  linear and safe to average across jittered samples.
- `vec3 display(vec4 s)` — runs in the display pass on the averaged buffer:
  tone mapping and palette.

Shared tone mapping: exposure, `log` (log(1+gI)/log(1+g)) or `gamma`, black
level, saturation, background colour.

v1 modes:

- **channels** — encode (|A_R|², |A_G|², |A_B|², 0). Display: tone-map each,
  then mix through a 3×3 palette (channel → display colour; default identity,
  presets supply others), additive over background.
- **ink** — same encode; display subtractive on a paper colour: each channel
  absorbs its own ink colour (CMY default), like printing.
- **phase** — classic: total amplitude A = Σ_c A_c; encode (|A|², |A|²cos φ,
  |A|² sin φ, 0); display hue = atan2, value = tone(I).
- **interference** — encode (ΣI, Re A_R A_G*, Re A_G A_B*, Re A_B A_R*);
  display maps the normalised correlations to colour (positive/negative pairs
  get distinct colours) with brightness from ΣI.

### Rendering

- WebGL2, render pass into a float target (RGBA32F with
  EXT_color_buffer_float; fall back to RGBA16F), display pass to canvas.
- Shader assembled from: common header + selected projection + structure
  code for the component types in use + colour encode. Recompile only when
  module selection or component types change; everything else is uniforms.
  Cache compiled programs by key.
- **Progressive anti-aliasing**: when nothing changes, accumulate jittered
  sub-pixel samples additively up to a cap (default 32), then stop drawing.
  While animating or dragging, one sample per pixel at a render scale
  (default 0.5 while dragging, 1 while playing; settable).
- Canvas fills its pane, DPR-aware, square by default (option: fill).

## Real-space inset

Toggleable overlay in a canvas corner: draws the selected component's cell
(lattice vectors, a few repeated cells) with motif elements as coloured
discs sized by `size`, drawn with Canvas2D. Elements are draggable (updates
fractional positions; projected along z). For quasi, draw the motif only.

## Motion

- Global time t ∈ [0, loop) seconds, loop length L (default 20 s), play/pause,
  scrub bar, speed.
- **LFO on any numeric param**: a small toggle next to each slider opens
  amp, cycles-per-loop (integer → seamless loops), phase, wave
  (sine/triangle). value(t) = base + amp · wave(2π·cycles·t/L + phase).
- **A/B morph**: store snapshot A and B; morph slider interpolates every
  numeric param (angles the short way); morph itself animatable.
- Undo/redo of edits (not of animation).

## UI

- Layout: the image is the picture (≈ 65% width on desktop); a scrollable
  control panel at the right with collapsible sections: Presets, Structure
  (component tabs: type, lattice, transform, motif table with colour
  pickers), Projection, Colour, Motion, Export. Below the image on narrow
  screens (works at 400 px wide and ~700 px beside a chat).
- Panel is generated from module parameter schemas:
  `{key, label, min, max, step, default, unit?, animatable?: true}`.
  Sliders show values and accept typed input; double-click resets.
- Mouse: drag on image pans, wheel zooms, shift-drag rotates view.
  Keys: space play/pause, Z undo, shift-Z redo.
- Visual design: dark studio — near-black ground (#0e0e10), warm off-white
  text, one accent colour; same in light and dark viewer themes
  (respect `data-theme` on the root without changing the palette). One
  Google font with system fallback, body 15–16 px, no monospace eyebrows,
  no emoji, sentence-case labels. 44 px touch targets on controls where
  feasible, visible focus. Start paused under prefers-reduced-motion.
- `<title>Reciprocal studio</title>` followed immediately by
  `<meta name="claude:search" content="...">` (2–4 plain sentences on what
  the page is and does) and a width=device-width viewport meta.

## State, presets, export

- One JSON state object (document the schema in README), `version` field.
  Saved to localStorage (try/catch; page must work without it). Also
  register `window.claude?.hot?.snapshot(() => state)` and boot with
  `window.claude?.hot?.ready ? window.claude.hot.ready(start)
  : start(window.claude?.hot?.data ?? {})`.
- Copy state JSON (button; clipboard call inside the click handler, catch
  refusal) and paste/load state JSON (textarea dialog built into the page —
  `alert/prompt/confirm` are blocked when hosted).
- **Presets** (8 or so), each beautiful on load and with gentle LFOs so
  pressing play yields a seamless loop. Include at least:
  1. two-species square crystal, species in R and B, slow rotation;
  2. honeycomb with γ drifting 60°→120° (hex → square → hex);
  3. Ewald sphere bloom: λ oscillating on a 2D crystal (rods);
  4. chromatic dispersion "rainbow Laue" on the ewald projection;
  5. 10-fold quasicrystal with a coloured motif;
  6. single six-ring "molecule" tumbling in 3D (single particle);
  7. twisted bilayer: two components, twist angle slowly increasing (moiré);
  8. shell projection sweeping R through a cubic 3D crystal (N = (6,6,6)).
  Load on boot: preset 1, playing (paused if reduced motion).
- **Export**: PNG still at a chosen size (default 2048², up to 4096², rendered
  offscreen with full accumulation), WebM recording of one loop via
  `canvas.captureStream` + `MediaRecorder` at a chosen fps.
  Saving files: when hosted on claude.ai, `const d = await
  window.claude?.use?.("downloads")` (may be `null`: hide save buttons then,
  but still show the PNG in an overlay so it can be right-click saved);
  call `await d.save({filename, data: blob})` inside the click handler and
  handle rejection codes (`declined`, `rate_limited`, `unavailable`, …).
  When not hosted (`window.claude` absent), use an `<a download>`.
- **Public API** on `window.reciprocal`: `getState()`, `setState(obj)`,
  `setTime(t)`, `play()`, `pause()`, `renderStill({width, height, time,
  samples}) → Promise<dataURL>`, `listModules()`, `cpuIntensity(q)` (CPU
  reference). Used by tests, the offline renderer, and scripted experiments.

## Offline renderer — `tools/render.mjs`

Node + Playwright (Chromium is pre-installed: `require('playwright')` works,
`chromium.launch()` needs no options; do not run `playwright install`; may
need `--enable-unsafe-swiftshader` / `--use-angle=swiftshader` for headless
WebGL). Loads `dist/index.html`, applies a state JSON (file or preset name),
renders either one still or N frames over one loop via `renderStill` with
deterministic time, writes PNGs, optionally `--mp4` via ffmpeg
(`/usr/bin/ffmpeg`, yuv420p, crf ~16). CLI flags: `--state`, `--preset`,
`--size`, `--frames`, `--fps`, `--samples`, `--out`, `--mp4`.

## Verification (do this before reporting done)

- `npm run build` succeeds; `dist/index.html` has no external script imports
  other than an optional Google Fonts stylesheet.
- Headless test loads `dist/index.html`: no console errors; every preset ×
  every colour mode × every projection compiles and renders a non-blank
  image (check pixel statistics).
- **Physics checks** via `cpuIntensity` vs. GPU readback at chosen q, and
  against known answers:
  - one atom per square cell: peaks at integer (h, k), equal intensity
    (with `point` shape);
  - two identical atoms at (0,0,0) and (½,½,0): (h+k) odd peaks vanish;
  - channel independence: atom at (0,0,0) coloured pure R, atom at
    (½,½,0) pure B → |F_R|² = |F_B|² = 1 at every integer (h,k) (no
    extinctions within a channel), while Re(A_R A_B*) = (−1)^(h+k) in the
    interference encoding;
  - section with κ = 0 equals the plane q_z = 0; ewald with λ → small
    approaches the plane.
- Screenshot each preset (deviceScaleFactor 1) into `shots/` at t = 0 and at
  t = L/2. Look at them and fix anything ugly or broken.
- Note real frame timings you can measure (software WebGL in this container
  is slow; say so rather than guessing GPU speed).

Report: what was built, test results with numbers, deviations from this spec
and why, known issues, and paths to the screenshots.

---

## Amendment A — saving, workspace, reproducibility

Added after the first build started. Where it conflicts with the sections
above, this amendment wins. The main output is screen loops (video); prints
come later.

### Principles

- **Stateless code.** A frame is a pure function `render(state, t,
  renderSettings)`. Modules hold no mutable state; the app's only state is the
  current document plus the workspace store. No unseeded randomness (any seed
  lives in the state). Time is always explicit, never the wall clock inside
  the renderer.
- **Every artefact is reproducible.** Every saved sketch, still and video
  carries the full state, the schema version, the engine version (build
  stamp: package version + git short hash if available + build date) and the
  render settings used (size, fps, samples, loop length, frame count).

### Browsable workspace (browser-local)

- A "Workspace" panel: a browsable grid of saved sketches with thumbnail,
  name, created/modified dates, notes and tags; search by name/tag.
  Actions: open, save, save as new, duplicate, rename, edit notes, delete
  (with an in-page undo toast, never `confirm()`), export.
- Storage: **IndexedDB** for sketch records and blobs (thumbnails, rendered
  stills and videos); localStorage only for small preferences and the
  last-open sketch id. Everything in try/catch: if storage is missing or
  throws, run in memory and show a small visible note that saving is off.
  Handle quota errors with a clear message; show storage used.
- The working document autosaves (debounced) as a draft so a reload never
  loses work.
- Renders are attached to the sketch they came from, each with its own exact
  state snapshot and render settings, playable/viewable in the workspace,
  individually deletable.

### Moving between devices (downloads and imports)

- Export a sketch as `.json` (state + metadata).
- Export a render as a `.zip` bundle: the video or still, `state.json`,
  `render.json`, thumbnail. Use **fflate** (npm, bundled inline).
- PNG stills embed the state JSON in an iTXt chunk (`reciprocal-state`), so
  a PNG alone can restore its sketch.
- Export the whole workspace as one `.zip` (option to include renders).
- Import via file picker and drag-and-drop: `.json`, `.png` (embedded
  state), `.zip` (render bundle or workspace). Merge by id; never silently
  overwrite — imported duplicates get a new id and a "(copy)" name.
- Saving files: hosted → `claude.use("downloads")` (png, webm, mp4, json and
  zip are allowed extensions); not hosted → `<a download>`. Keep copy/paste
  of state JSON.

### Reproduction and loops

- State schema is versioned with migration functions; old saves must keep
  loading. Add a test that a v1 state fixture still loads after migrations.
- **Frame-exact video in the browser**: render frame i at t = i·L/F for
  i = 0…F−1 (F = fps·L) so the loop is seamless, and encode with
  **WebCodecs `VideoEncoder` + a WebM muxer** (e.g. `webm-muxer` from npm,
  bundled). Fall back to real-time `MediaRecorder` capture only where
  WebCodecs is missing, and label that output as not frame-exact.
- `tools/render.mjs` accepts any exported `.json`, `.zip` or `.png` (as well
  as presets) and reproduces it at higher quality, writing PNG frames and an
  MP4 (h264, yuv420p, crf ~16) plus the same `state.json`/`render.json`
  sidecars.

### Version control

Do not run git commands; the director manages the repository.
