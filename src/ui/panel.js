// Control panel, generated from module and state schemas. Rebuilt on
// structural changes (module/type switches, presets, undo); value changes only
// refresh the bound controls.

import { h } from './dom.js';
import { paramControl, numberControl, selectControl, colorControl, toggleControl, button } from './controls.js';
import { listModules, getModule } from '../modules/index.js';
import {
  VIEW_PARAMS, COMPONENT_PARAMS, TRANSFORM_PARAMS, MOTIF_PARAMS, TONE_PARAMS, MOTION_PARAMS, MORPH_PARAMS,
  RENDER_PARAMS, SHAPES, MAX_MOTIF, MAX_COMPONENTS, defaultComponent, defaultElement, snapshotForMorph,
  paramMeta, clone,
} from '../state.js';
import { PRESETS, presetState } from '../presets/presets.js';
import { exportSection } from './export.js';
import { workspaceSection, startNewDoc } from './workspace.js';
import { stateDialog, copyState } from './dialog.js';
import { rgbToHex } from '../util/math.js';
import { sectionNav } from './layout.js';

const find = (schema, key) => schema.find((p) => p.key === key);
const fmt3 = (x) => (Number.isFinite(x) ? String(+x.toPrecision(3)) : '?');

// Which sections are open: the live panel is the authority. A section opens or closes at once (a
// summary click, a section chip, `details.open = …`), but its `toggle` event comes in a later task,
// so a rebuild in between must not wait for it: buildPanel reads the state back from the DOM first.
// ctx.ui.open keeps it for the next build (and the first build's defaults).
function section(ctx, id, title, body, defOpen = false) {
  const open = ctx.ui.open[id] ?? defOpen;
  const d = h('details', { class: 'sec', id: `sec-${id}`, dataset: { sec: id }, open }, h('summary', {}, h('span', {}, title)), h('div', { class: 'sec-body' }, body));
  // a section a rebuild has replaced may still deliver a queued toggle event: it no longer counts
  d.addEventListener('toggle', () => { if (d.isConnected) ctx.ui.open[id] = d.open; });
  return d;
}

/** Record the open state of the sections now in the panel. */
function readOpen(ctx, root) {
  for (const d of root.querySelectorAll(':scope > details.sec[data-sec]')) ctx.ui.open[d.dataset.sec] = d.open;
}

// The view stays still across a rebuild, as the browser's own scroll anchoring keeps it when content
// changes: the first element at the top of the view (under the section chips) keeps its place, even if
// content above it changed height. It is found again by its position in the tree. Nothing is scrolled
// when nothing moved, so a smooth scroll in progress (after a section chip) carries on.
function viewAnchor(root) {
  const top = root.getBoundingClientRect().top + (root.querySelector(':scope > .jump')?.offsetHeight || 0);
  const path = [], ys = [];
  for (let node = root; path.length < 8;) {
    const kids = [...node.children];
    const i = kids.findIndex((c) => c.getBoundingClientRect().bottom > top);
    if (i < 0) break;
    node = kids[i];
    path.push(i);
    ys.push(node.getBoundingClientRect().top);
    if (ys[ys.length - 1] >= top) break; // starts in view: the anchor; else it straddles the top edge: look inside
  }
  return path.length ? { path, ys } : null;
}
function keepView(root, scroll, anchor) {
  if (root.scrollTop !== scroll) root.scrollTop = scroll;
  if (!anchor) return;
  let node = root, k = -1;
  while (k + 1 < anchor.path.length && node.children[anchor.path[k + 1]]) node = node.children[anchor.path[++k]];
  if (k < 0) return;
  const dy = node.getBoundingClientRect().top - anchor.ys[k];
  if (Math.abs(dy) >= 1) root.scrollTop += dy;
}

const group = (title, ...body) => h('div', { class: 'grp', role: 'group', 'aria-label': title }, h('h3', {}, title), body);

export function buildPanel(ctx, root) {
  const active = document.activeElement;
  const focusPath = active && root.contains(active) ? active.dataset?.path : null;
  const scroll = root.scrollTop, anchor = viewAnchor(root);
  readOpen(ctx, root);
  ctx.refreshers.clear();
  // [id, title, shortcut label, body, open by default]
  const secs = [
    ['presets', 'Presets', 'Presets', presetsBody, true],
    ['workspace', 'Workspace', 'Workspace', workspaceSection, true],
    ['structure', 'Structure', 'Structure', structureBody, true],
    ['projection', 'Projection and view', 'Projection', projectionBody],
    ['colour', 'Colour', 'Colour', colourBody],
    ['motion', 'Motion', 'Motion', motionBody],
    ['export', 'Export', 'Export', exportSection],
  ].map(([id, title, label, body, open]) => ({ id, label, el: section(ctx, id, title, body(ctx), open) }));
  root.replaceChildren(
    sectionNav(ctx, root, secs),
    h('header', { class: 'brand' }, h('h1', {}, 'Reciprocal studio'), h('p', {}, 'Diffraction patterns, computed per pixel, played like an instrument.')),
    ...secs.map((x) => x.el),
  );
  keepView(root, scroll, anchor);
  if (focusPath) root.querySelector(`[data-path="${CSS.escape(focusPath)}"]`)?.focus({ preventScroll: true });
}

// ---- presets ----------------------------------------------------------------
function presetsBody(ctx) {
  const { store, app } = ctx;
  const cur = store.state.name;
  const grid = h('div', { class: 'presets' }, PRESETS.map((p, i) => h('button', {
    type: 'button', class: 'preset', 'aria-pressed': cur === p.name ? 'true' : 'false',
    onclick: () => {
      startNewDoc(ctx, presetState(p.id), `Loaded preset “${p.name}”`);
      app.setTime(0);
      if (!ctx.reducedMotion) app.play();
    },
  }, h('span', { class: 'pname' }, `${i + 1}. ${p.name}`), h('span', { class: 'pdesc' }, p.description))));
  const undo = button('Undo', () => store.undo(), { title: 'Undo (Z)' });
  const redo = button('Redo', () => store.redo(), { title: 'Redo (Shift+Z)' });
  ctx.refreshers.add(() => { undo.disabled = !store.undoStack.length; redo.disabled = !store.redoStack.length; });
  undo.disabled = !store.undoStack.length; redo.disabled = !store.redoStack.length;
  const row = h('div', { class: 'row wrap' },
    undo, redo,
    button('Copy state', () => copyState(ctx)),
    button('Paste state', () => stateDialog(ctx, 'load')),
  );
  return [grid, row];
}

// ---- structure ---------------------------------------------------------------
function structureBody(ctx) {
  const { store, ui } = ctx;
  const s = store.state;
  ui.tab = Math.min(ui.tab, s.components.length - 1);
  const i = ui.tab;
  const c = s.components[i];
  const base = `components.${i}`;
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Components' },
    s.components.map((cc, k) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': k === i ? 'true' : 'false', class: cc.enabled ? '' : 'muted',
      onclick: () => { ui.tab = k; ui.motifSel = 0; ctx.rebuild(); },
    }, `Component ${k + 1}`)),
    s.components.length < MAX_COMPONENTS ? button('Add', () => {
      store.update((st) => { const n = defaultComponent('periodic'); st.components.push(n); });
      ui.tab = store.state.components.length - 1; ctx.rebuild();
    }, { class: 'small', 'aria-label': 'Add component' }) : null,
    s.components.length > 1 ? button('Remove', () => {
      store.update((st) => {
        st.components.splice(i, 1);
        for (const k of Object.keys(st.lfo)) if (k.startsWith(`components.${i}.`)) delete st.lfo[k];
      });
      ui.tab = Math.max(0, i - 1); ctx.rebuild();
    }, { class: 'small', 'aria-label': `Remove component ${i + 1}` }) : null,
  );
  const mod = getModule('structure', c.type);
  const typeMeta = { label: 'Type', options: listModules('structure').map((m) => [m.id, m.label]) };
  const combineMeta = { label: 'Components add', options: [['incoherent', 'Incoherently (Σ|A|²)'], ['coherent', 'Coherently (|ΣA|²)']] };
  return [
    selectControl(ctx, 'combine', combineMeta, { structural: false }),
    tabs,
    h('div', { class: 'row' }, toggleControl(ctx, `${base}.enabled`, 'Enabled', { structural: true }), selectControl(ctx, `${base}.type`, typeMeta)),
    group(mod.id === 'quasi' ? 'Quasicrystal' : mod.id === 'single' ? 'Particle' : 'Lattice',
      mod.params.length ? mod.params.map((p) => paramControl(ctx, `${base}.params.${c.type}.${p.key}`, p, { structural: false }))
        : h('p', { class: 'hint' }, 'No lattice: the image is the continuous transform of the motif.')),
    group('Transform', TRANSFORM_PARAMS.map((p) => numberControl(ctx, `${base}.transform.${p.key}`, p))),
    group('Component', COMPONENT_PARAMS.map((p) => numberControl(ctx, `${base}.${p.key}`, p))),
    motifEditor(ctx, i),
  ];
}

function motifEditor(ctx, i) {
  const { store, ui } = ctx;
  const c = store.state.components[i];
  const frac = getModule('structure', c.type).motif === 'fractional';
  ui.motifSel = Math.min(ui.motifSel, c.motif.length - 1);
  const j = ui.motifSel;
  const base = `components.${i}.motif.${j}`;
  const chips = h('div', { class: 'chips', role: 'tablist', 'aria-label': 'Motif elements' },
    c.motif.map((e, k) => h('button', {
      type: 'button', role: 'tab', class: 'chip', 'aria-selected': k === j ? 'true' : 'false',
      'aria-label': `Element ${k + 1}`, onclick: () => { ui.motifSel = k; ctx.rebuild(); },
    }, h('span', { class: 'sw', style: { background: rgbToHex(e.color) } }), String(k + 1))),
  );
  const tools = h('div', { class: 'row wrap' },
    c.motif.length < MAX_MOTIF ? button('Add element', () => {
      store.update((st) => {
        const m = st.components[i].motif;
        const src = m[j];
        m.push(defaultElement({ ...clone(src), x: src.x + (frac ? 0.25 : 0.3), y: src.y + (frac ? 0.25 : 0) }));
      });
      ui.motifSel = store.state.components[i].motif.length - 1; ctx.rebuild();
    }, { class: 'small' }) : null,
    c.motif.length > 1 ? button('Remove element', () => {
      store.update((st) => {
        st.components[i].motif.splice(j, 1);
        // drop oscillators that pointed at removed / shifted elements
        for (const k of Object.keys(st.lfo)) if (k.startsWith(`components.${i}.motif.`)) {
          const jj = +k.split('.')[3];
          if (jj === j) delete st.lfo[k];
          else if (jj > j) { st.lfo[k.replace(`motif.${jj}.`, `motif.${jj - 1}.`)] = st.lfo[k]; delete st.lfo[k]; }
        }
      });
      ui.motifSel = Math.max(0, j - 1); ctx.rebuild();
    }, { class: 'small' }) : null,
  );
  const posMeta = (key) => {
    const m = { ...find(MOTIF_PARAMS, key) };
    if (frac) { m.min = -1; m.max = 2; m.label = `${key} (fractional)`; }
    else m.label = `${key} (Cartesian)`;
    return m;
  };
  return group('Motif',
    chips, tools,
    h('div', { class: 'row' },
      selectControl(ctx, `${base}.shape`, { label: 'Shape', options: SHAPES }, { structural: false }),
      colorControl(ctx, `${base}.color`, { label: 'Colour (R, G, B channels)' })),
    ['x', 'y', 'z'].map((k) => numberControl(ctx, `${base}.${k}`, posMeta(k))),
    numberControl(ctx, `${base}.w`, find(MOTIF_PARAMS, 'w')),
    numberControl(ctx, `${base}.size`, find(MOTIF_PARAMS, 'size')),
  );
}

// ---- projection ----------------------------------------------------------------
function projectionBody(ctx) {
  const s = ctx.store.state;
  const mod = getModule('projection', s.projection.type);
  const v = (k) => numberControl(ctx, `view.${k}`, find(VIEW_PARAMS, k));
  return [
    selectControl(ctx, 'projection.type', { label: 'Projection', options: listModules('projection').map((m) => [m.id, m.label]) }),
    mod.params.map((p) => paramControl(ctx, `projection.params.${mod.id}.${p.key}`, p, { structural: false })),
    group('Beam', v('dispersion'), v('yaw'), v('pitch'), v('beamStop')),
    group('View', v('zoom'), v('panX'), v('panY'), v('rot'),
      h('div', { class: 'row' },
        selectControl(ctx, 'view.aspect', { label: 'Image shape', options: [['square', 'Square'], ['fill', 'Fill the pane']] }, { structural: false }),
        toggleControl(ctx, 'view.inset', 'Real-space inset')),
      button('Reset view', () => ctx.store.update((st) => {
        for (const k of ['zoom', 'panX', 'panY', 'rot']) st.view[k] = find(VIEW_PARAMS, k).default;
      }, { structural: false }))),
  ];
}

// ---- colour ---------------------------------------------------------------------
function colourBody(ctx) {
  const s = ctx.store.state;
  const mod = getModule('colour', s.colour.mode);
  const t = (k) => paramControl(ctx, `colour.tone.${k}`, find(TONE_PARAMS, k), { structural: k === 'curve' });
  return [
    selectControl(ctx, 'colour.mode', { label: 'Colour mode', options: listModules('colour').map((m) => [m.id, m.label]) }),
    mod.params.map((p) => paramControl(ctx, `colour.params.${mod.id}.${p.key}`, p, { structural: false })),
    group('Tone', t('curve'), t('exposure'), s.colour.tone.curve === 'gamma' ? t('gamma') : t('gain'), t('black'), t('saturation'), t('bg')),
  ];
}

// ---- motion -----------------------------------------------------------------------
export function describePath(path) {
  const k = path.split('.');
  const meta = paramMeta(path);
  const lab = meta ? meta.label : k[k.length - 1];
  if (k[0] === 'components') {
    if (k[2] === 'motif') return `Component ${+k[1] + 1}, element ${+k[3] + 1}: ${k[4]}`;
    return `Component ${+k[1] + 1}: ${lab}`;
  }
  if (k[0] === 'projection') { try { return `${getModule('projection', k[2]).label}: ${lab}`; } catch (e) { return path; } }
  if (k[0] === 'colour' && k[1] === 'params') { try { return `${getModule('colour', k[2]).label}: ${lab}`; } catch (e) { return path; } }
  return lab;
}

function motionBody(ctx) {
  const { store } = ctx;
  const s = store.state;
  const m = s.morph;
  const lfos = Object.entries(s.lfo);
  const setSnap = (which) => store.update((st) => { st.morph[which] = snapshotForMorph(st); }, { structural: true });
  return [
    MOTION_PARAMS.map((p) => numberControl(ctx, `motion.${p.key}`, p)),
    group('Oscillators',
      lfos.length ? h('ul', { class: 'lfo-list' }, lfos.map(([path, l]) => h('li', {},
        h('span', {}, describePath(path), h('span', { class: 'dim' }, ` · ±${fmt3(l.amp)}, ${fmt3(l.cycles)}×`)),
        button('Remove', () => store.update((st) => { delete st.lfo[path]; }), { class: 'small', 'aria-label': `Remove oscillator on ${describePath(path)}` }))))
        : h('p', { class: 'hint' }, 'Press ∿ next to any slider to give it an oscillator. Whole cycles per loop make seamless loops.'),
      lfos.length ? button('Remove all oscillators', () => store.update((st) => { st.lfo = {}; }), { class: 'small' }) : null),
    group('A/B morph',
      h('div', { class: 'row wrap' },
        button(m.A ? 'Replace A with current' : 'Store current as A', () => setSnap('A')),
        button(m.B ? 'Replace B with current' : 'Store current as B', () => setSnap('B')),
        m.A && m.B ? button('Swap', () => store.update((st) => { [st.morph.A, st.morph.B] = [st.morph.B, st.morph.A]; })) : null,
        m.A || m.B ? button('Clear', () => store.update((st) => { st.morph = { active: false, t: 0, A: null, B: null }; })) : null),
      m.A && m.B ? toggleControl(ctx, 'morph.active', 'Morph active (shows A↔B instead of the current settings)') : h('p', { class: 'hint' }, 'Store two snapshots, then morph between them; every number is interpolated, angles the short way.'),
      numberControl(ctx, 'morph.t', find(MORPH_PARAMS, 't'))),
    group('Rendering', RENDER_PARAMS.map((p) => numberControl(ctx, `render.${p.key}`, p))),
  ];
}
