// In-page overlay dialogs (alert/prompt/confirm are blocked when hosted).

import { h } from './dom.js';

export function openOverlay({ title, body, actions = [], onClose, wide = false, focus }) {
  const root = document.getElementById('overlay');
  const prevFocus = document.activeElement;
  const close = () => {
    root.hidden = true;
    root.replaceChildren();
    document.removeEventListener('keydown', onKey, true);
    onClose?.();
    prevFocus?.focus?.({ preventScroll: true });
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const closeBtn = h('button', { type: 'button', onclick: close }, 'Close');
  const box = h('div', { class: 'dialog' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('h2', {}, title), h('div', { class: 'dialog-body' }, body), h('div', { class: 'row wrap end' }, actions, closeBtn));
  root.replaceChildren(h('div', { class: 'backdrop', onclick: close }), box);
  root.hidden = false;
  document.addEventListener('keydown', onKey, true);
  ((focus && box.querySelector(focus)) || box.querySelector('textarea, button') || closeBtn).focus({ preventScroll: true });
  return { close, box };
}

/** Copy the state JSON (clipboard call inside the click handler), or open the paste dialog. */
export async function copyState(ctx) {
  const json = JSON.stringify(ctx.store.state, null, 2);
  try {
    await navigator.clipboard.writeText(json);
    ctx.toast('State copied to the clipboard.');
  } catch (e) {
    stateDialog(ctx, 'copy', 'The clipboard is not available here. The text below is selected: copy it with Ctrl+C or Cmd+C.');
  }
}

export function stateDialog(ctx, mode = 'load', note) {
  const json = JSON.stringify(ctx.store.state, null, 2);
  const ta = h('textarea', {
    class: 'json', spellcheck: 'false', 'aria-label': 'State JSON',
    placeholder: 'Paste a state JSON here, then press Load.',
  });
  ta.value = mode === 'copy' ? json : '';
  const msg = h('p', { class: 'hint', role: 'status' }, note || (mode === 'copy' ? 'The current state as JSON.' : 'Paste a state JSON (from Copy state) and load it.'));
  const load = h('button', {
    type: 'button', class: 'primary',
    onclick: () => {
      try {
        const obj = JSON.parse(ta.value);
        if (!obj || typeof obj !== 'object') throw new Error('not an object');
        if (ctx.loadState) ctx.loadState(obj, 'State loaded'); else { ctx.store.replace(obj); ctx.toast('State loaded.'); }
        dlg.close();
      } catch (e) {
        msg.textContent = `Could not load: ${e.message}`;
      }
    },
  }, 'Load');
  const copy = h('button', {
    type: 'button',
    onclick: async () => {
      try { await navigator.clipboard.writeText(ta.value || json); msg.textContent = 'Copied.'; }
      catch (e) { ta.focus(); ta.select(); msg.textContent = 'Copy is blocked here: the text is selected, press Ctrl+C or Cmd+C.'; }
    },
  }, 'Copy');
  const dlg = openOverlay({ title: mode === 'copy' ? 'State JSON' : 'Load state', body: [msg, ta], actions: [copy, load], wide: true });
  if (mode === 'copy') { ta.focus(); ta.select(); }
  return dlg;
}
