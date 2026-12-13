// Presets: partial states merged over defaults (see normalizeState).
// Each has gentle LFOs with integer cycles per loop, so play → seamless loop.

import { normalizeState } from '../state.js';

const el = (x, y, z, color, o = {}) => ({ x, y, z, color, w: 1, size: 0.06, shape: 'gauss', ...o });
const lfo = (amp, cycles = 1, phase = 0, wave = 'sine') => ({ amp, cycles, phase, wave });
const H = Math.PI / 2;

export const PRESETS = [
  {
    id: 'two-species',
    name: 'Two species',
    description: 'Square crystal: species A mostly red, species B mostly blue, sharing a little green. The lattice turns slowly.',
    state: {
      components: [{
        type: 'periodic',
        params: { periodic: { Na: 10, Nb: 10, Nc: 1 } },
        motif: [
          el(0, 0, 0, [1, 0.32, 0], { size: 0.03 }),
          el(0.5, 0.5, 0, [0, 0.32, 1], { size: 0.075, w: 1.1 }),
        ],
      }],
      colour: {
        mode: 'channels',
        tone: { curve: 'log', exposure: 0.45, gain: 300, saturation: 1.1 },
        params: { channels: { pR: [1.0, 0.46, 0.16], pG: [0.55, 0.95, 0.75], pB: [0.24, 0.5, 1.0] } },
      },
      view: { zoom: 1.3 },
      lfo: { 'components.0.transform.rotZ': lfo(45, 1, 0, 'saw') },
    },
  },
  {
    id: 'honeycomb-drift',
    name: 'Honeycomb drift',
    description: 'Honeycomb whose cell angle γ drifts 60° → 90° → 120°: hexagonal, square, hexagonal again. Its two sublattices lean red and blue.',
    state: {
      components: [{
        type: 'periodic',
        params: { periodic: { gamma: 90, Na: 8, Nb: 8, Nc: 1 } },
        motif: [
          el(1 / 3, 0.5, 0, [1, 0.7, 0], { size: 0.04 }),
          el(2 / 3, 0.5, 0, [0, 0.7, 1], { size: 0.04 }),
        ],
      }],
      colour: {
        mode: 'channels',
        tone: { curve: 'log', gain: 80, exposure: 0.4, saturation: 1.2 },
        params: { channels: { pR: [0.95, 0.3, 0.1], pG: [0.3, 0.85, 0.6], pB: [0.18, 0.32, 1] } },
      },
      view: { zoom: 1.2 },
      lfo: {
        'components.0.params.periodic.gamma': lfo(30, 1, -H),
        'components.0.motif.0.y': lfo(1 / 6, 1, -H),
        'components.0.motif.1.y': lfo(-1 / 6, 1, -H),
      },
    },
  },
  {
    id: 'ewald-bloom',
    name: 'Ewald bloom',
    description: 'A buckled 2D crystal (rods) on a flat detector. As the wavelength breathes, the sphere bends and the spots bloom outward, changing colour with height.',
    state: {
      projection: { type: 'ewald', params: { ewald: { lambda: 0.18, D: 0.75 } } },
      components: [{
        type: 'periodic',
        params: { periodic: { gamma: 120, Na: 14, Nb: 14, Nc: 1, peak: 'gauss', sigma: 0.06 } },
        motif: [
          el(1 / 3, 2 / 3, 0.3, [1, 0.3, 0], { size: 0.03 }),
          el(1 / 3, 2 / 3, -0.3, [1, 0.3, 0], { size: 0.03 }),
          el(2 / 3, 1 / 3, 0.12, [0, 0.3, 1], { size: 0.03 }),
          el(2 / 3, 1 / 3, -0.12, [0, 0.3, 1], { size: 0.03 }),
        ],
      }],
      colour: {
        mode: 'channels', tone: { gain: 50, exposure: 0.22, saturation: 1.2 },
        params: { channels: { pR: [1, 0.66, 0.16], pG: [0.85, 0.12, 0.6], pB: [0.1, 0.68, 1] } },
      },
      lfo: { 'projection.params.ewald.lambda': lfo(0.12, 1, -H) },
    },
  },
  {
    id: 'rainbow-laue',
    name: 'Rainbow Laue',
    description: 'A tilted cubic crystal on the Ewald sphere with chromatic dispersion: each colour channel has its own wavelength and picks its own reflections.',
    state: {
      projection: { type: 'ewald', params: { ewald: { lambda: 0.12, D: 1 } } },
      view: { dispersion: 0.1 },
      components: [{
        type: 'periodic',
        transform: { tiltX: 18, tiltY: 27 },
        params: { periodic: { Na: 8, Nb: 8, Nc: 8, peak: 'gauss', sigma: 0.055 } },
        motif: [el(0, 0, 0, [1, 1, 1], { size: 0.04 })],
      }],
      colour: {
        mode: 'channels', tone: { gain: 120 },
        params: { channels: { pR: [1, 0.3, 0.22], pG: [0.35, 1, 0.45], pB: [0.3, 0.45, 1] } },
      },
      lfo: { 'components.0.transform.tiltY': lfo(6, 1, H), 'components.0.transform.tiltX': lfo(4, 2) },
    },
  },
  {
    id: 'decagonal',
    name: 'Decagonal',
    description: 'A 10-fold quasicrystal. Its three atoms, each a different mix of colours, circle their sites and keep recolouring the peaks.',
    state: {
      components: [{
        type: 'quasi',
        params: { quasi: { n: 10, M: 4, w: 1.1, scale: 0.6, sigma: 0.065, K: 512, qmax: 10 } },
        motif: [0, 1, 2].map((k) => el(0.14 * Math.cos((2 * Math.PI * k) / 3), 0.14 * Math.sin((2 * Math.PI * k) / 3), 0,
          [[1, 0.55, 0.1], [0.1, 0.55, 1], [0.75, 0.15, 0.85]][k], { size: 0.03 })),
      }],
      colour: {
        mode: 'channels', tone: { gain: 60, exposure: 0.5, saturation: 1.25 },
        params: { channels: { pR: [1, 0.42, 0.14], pG: [0.4, 1, 0.62], pB: [0.26, 0.4, 1] } },
      },
      view: { zoom: 0.85 },
      // each atom circles its own site (radius 0.1) at twice its angular index, so the
      // triangle keeps changing shape but never collapses: the colours keep moving
      lfo: Object.fromEntries([0, 1, 2].flatMap((k) => [
        [`components.0.motif.${k}.x`, lfo(0.1, 1, H + (4 * Math.PI * k) / 3)],
        [`components.0.motif.${k}.y`, lfo(0.1, 1, (4 * Math.PI * k) / 3)],
      ])),
    },
  },
  {
    id: 'ring-tumble',
    name: 'Ring tumble',
    description: 'A single six-membered ring with one heavier substituent, tumbling in 3D: its continuous molecular transform, phase shown as hue.',
    state: {
      components: [{
        type: 'single',
        motif: [0, 1, 2, 3, 4, 5].map((k) => el(0.7 * Math.cos((k * Math.PI) / 3), 0.7 * Math.sin((k * Math.PI) / 3), 0, [1, 1, 1], { size: 0.1 }))
          .concat([1, 2, 3, 4, 5].map((k) => el(1.24 * Math.cos((k * Math.PI) / 3), 1.24 * Math.sin((k * Math.PI) / 3), 0, [1, 1, 1], { size: 0.13, w: 0.3 })))
          .concat([el(1.36, 0, 0, [1, 1, 1], { size: 0.1, w: 1.6 })]),
      }],
      colour: { mode: 'phase', tone: { gain: 40, exposure: 0.012 }, params: { phase: { chroma: 0.95 } } },
      view: { zoom: 1.5 },
      lfo: {
        'components.0.transform.tiltX': lfo(55, 1, H),
        'components.0.transform.tiltY': lfo(40, 2, H),
        'colour.params.phase.hueShift': lfo(0.5, 1, 0, 'saw'),
      },
    },
  },
  {
    id: 'twisted-bilayer',
    name: 'Twisted bilayer',
    description: 'Two hexagonal layers added coherently on a gently curved section; the twist angle slowly opens and closes, and their fringes beat (moiré).',
    state: {
      combine: 'coherent',
      projection: { type: 'section', params: { section: { kappa: 0.06 } } },
      components: [
        {
          type: 'periodic',
          params: { periodic: { gamma: 120, Na: 16, Nb: 16, Nc: 1, peak: 'gauss', sigma: 0.09 } },
          motif: [el(0, 0, 0, [1, 0.55, 0.08], { size: 0.02 })],
        },
        {
          type: 'periodic',
          originZ: 0.34,
          transform: { rotZ: 5 },
          params: { periodic: { gamma: 120, Na: 16, Nb: 16, Nc: 1, peak: 'gauss', sigma: 0.09 } },
          motif: [el(0, 0, 0, [0.08, 0.55, 1], { size: 0.02 })],
        },
      ],
      colour: {
        mode: 'channels', tone: { gain: 12, exposure: 0.5, saturation: 1.1 },
        params: { channels: { pR: [1, 0.42, 0.14], pG: [0.45, 1, 0.65], pB: [0.22, 0.45, 1] } },
      },
      view: { zoom: 0.6 },
      lfo: { 'components.1.transform.rotZ': lfo(3, 1, -H, 'triangle') },
    },
  },
  {
    id: 'shell-sweep',
    name: 'Shell sweep',
    description: 'A spherical shell sweeps outward through a small cubic crystal. The FCC face atoms sit in R, G and B, so reflections separate by colour.',
    state: {
      projection: { type: 'shell', params: { shell: { R: 2.8, scale: 4 } } },
      components: [{
        type: 'periodic',
        params: { periodic: { Na: 6, Nb: 6, Nc: 6 } },
        motif: [
          el(0, 0, 0, [1, 1, 1], { size: 0.03 }),
          el(0.5, 0.5, 0, [1, 0, 0], { size: 0.03 }),
          el(0.5, 0, 0.5, [0, 1, 0], { size: 0.03 }),
          el(0, 0.5, 0.5, [0, 0, 1], { size: 0.03 }),
        ],
      }],
      colour: {
        mode: 'channels', tone: { gain: 60, exposure: 0.9, saturation: 1.1 },
        params: { channels: { pR: [1, 0.38, 0.2], pG: [0.4, 1, 0.55], pB: [0.3, 0.48, 1] } },
      },
      lfo: { 'projection.params.shell.R': lfo(1.3, 1, -H) },
    },
  },
];

export function presetState(id) {
  const p = typeof id === 'number' ? PRESETS[id] : PRESETS.find((x) => x.id === id || x.name === id);
  if (!p) throw new Error(`no preset "${id}"`);
  return normalizeState({ ...p.state, name: p.name });
}
