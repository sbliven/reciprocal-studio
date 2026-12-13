# Reciprocal — art from diffraction

Working title for a series of images and slow videos made by moving things in
real space and watching what happens in reciprocal space.

## Core idea

A diffraction pattern is the squared Fourier transform of a structure, seen
through a projection (a detector). Every stage of that chain is a creative
control:

```
 structure (real space)  ──FT──▶  amplitudes F(q) per colour channel
        ▲                                   │
  lattice, motif, colour,                   ▼
  affine transform, disorder      projection: detector pixel → q
                                            │
                                            ▼
                                  tone map + colour mixing → image
```

The interesting art lives in *continuous* change: a lattice angle drifting from
60° to 90°, an Ewald sphere slowly shrinking, one colour channel rotating while
the others hold still. Small real-space moves cause large, coherent
reciprocal-space motion — peaks sweep, swap intensity, extinctions open and
close.

## Design decisions

| Decision | Choice | Why |
|---|---|---|
| Medium | Browser, WebGL2 fragment shaders | Per-pixel analytic evaluation of F(q) is fast on any GPU; works at 60 fps; viewable as a published page in the Claude app (this session runs in the cloud, so a Python GUI would be invisible to you). |
| Maths | Analytic structure factors, not FFT | Lets every parameter vary continuously, any projection (curved Ewald spheres, unwrapped polar) is just a different q per pixel, no grid artefacts. FFT mode for painted images comes later. |
| Code | Plain ES modules + esbuild bundling into one HTML file | Modules make it easy to extend; one file runs locally *and* as a published artifact. |
| Extensibility | Registries of projections, structure types and colour modes, each a JS object with a parameter schema + a GLSL snippet | Adding an idea = adding one small file; the UI is generated from the schema. |
| Video | Built-in WebM recording + an offline Playwright→ffmpeg renderer | Interactive for exploring, deterministic high-res frames for finished pieces. |

## Phase 0 — the instrument (now)

Interactive tool, "Reciprocal studio", v1:

- **Structures**: periodic crystal (finite-crystal Laue function with fringes,
  or soft Gaussian spots), single particle (continuous molecular transform),
  n-fold quasicrystal (cut-and-project peak list, 5/8/10/12-fold).
  Up to 3 superposed components, added coherently or incoherently → moiré,
  twisted bilayers, domains.
- **Motif**: up to 16 elements per component — position, weight, size, and an
  RGB colour. Each colour channel gets its own structure factor
  F_R, F_G, F_B (the "three separate channels" idea).
- **Affine controls**: lattice parameters a, b, c, α, β, γ, 3D orientation,
  extra 2D affine (scale, shear).
- **Projections**: planar section, Ewald sphere on a flat detector,
  free sphere (radius and centre detached from physics), polar unwrap,
  log-polar, stereographic shell. *Chromatic dispersion*: each colour channel
  sees a slightly different projection (e.g. its own wavelength).
- **Colour modes**: independent RGB channels with a palette mixing matrix,
  classic phase→hue, channel-interference (colour shows relative phase between
  channels), subtractive "ink on paper".
- **Motion**: every numeric slider can carry an LFO; A/B snapshot morphing;
  loop length setting for seamless loops.
- Real-space inset with draggable motif elements; presets; PNG/WebM export;
  state as copyable JSON; offline renderer for high-res frames and MP4.

## Phase 1 — sketchbook

One experiment per question, each saved as a preset + a short loop + a note on
what was surprising.

1. **Affine drift.** Rotate, shear and rescale the cell. Which paths make the
   most legible motion? (γ 60°→120° through 90°: hexagonal → square →
   hexagonal; symmetry breaking makes spots split.)
2. **Colour as structure.** Assign sub-lattices to R, G, B. Where do channels
   coincide (white spots) and where do systematic extinctions leave pure
   colour? Move one channel's atoms only.
3. **Projection play.** Shrink and translate the Ewald sphere; polar and
   log-polar unwraps turn rotations into translations; chromatic dispersion
   produces rainbow-fringed Laue patterns.
4. **Order spectrum.** Periodic → incommensurately modulated → quasiperiodic →
   single particle, as one continuous sequence.
5. **Superposition.** Two lattices with a slowly increasing twist angle.

## Phase 2 — new instruments (as ideas emerge)

- Painted / uploaded unit cell (density image) with per-channel FFT.
- Incommensurate modulation waves (satellite peaks that slide continuously).
- Diffuse scattering from disorder: thermal motion, stacking faults,
  short-range order — soft clouds between the sharp spots.
- 3D quasicrystals (icosahedral), with slices through 6D.
- Near-field optics: Talbot carpets from the same unit cells.
- Patterson maps (back to real space from |F|²), and phase-retrieval
  iterations (HIO) as an animation of a structure "being found".
- Inverse mode: paint in Fourier space, watch real space respond.

## Phase 3 — production

- Seamless loops at 4K, curated palettes, print-resolution stills
  (subtractive palettes for paper).
- A small gallery page of the series.
- Optional Python/NumPy port of the maths for print-scale offline renders and
  for checking the physics.

## Open questions for you

- Main output: screen loops, prints, or both? (Changes the colour work.)
- Should this live in a GitHub repo? The cloud container is temporary; the
  published page persists, but the source does not unless pushed.
- Keep extending in JavaScript, or do you want a Python side for offline work?
