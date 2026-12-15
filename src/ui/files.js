// Getting files out of and into the page. Hosted (window.claude present): the
// host's "downloads" capability; otherwise an <a download>. Imports come from a
// file picker or drag-and-drop.

import { h } from './dom.js';

const SAVE_ERRORS = {
  declined: 'Saving was declined.',
  rate_limited: 'Too many saves in a short time; try again in a moment.',
  unavailable: 'Saving files is not available here.',
};

export async function initDownloads(ctx) {
  ctx.hosted = typeof window.claude !== 'undefined' && window.claude !== null;
  ctx.downloads = null;
  if (ctx.hosted) {
    try { ctx.downloads = (await window.claude?.use?.('downloads')) ?? null; } catch (e) { ctx.downloads = null; }
  }
  ctx.canSave = !ctx.hosted || !!ctx.downloads;
  ctx.rebuild?.();
}

/** Save a Blob as a file. Call from inside a click handler. Resolves to a status message. */
export async function saveBlob(ctx, blob, filename) {
  if (!ctx.hosted) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename, style: { display: 'none' } });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return `Saved ${filename}.`;
  }
  if (!ctx.downloads) throw new Error(SAVE_ERRORS.unavailable);
  try {
    await ctx.downloads.save({ filename, data: blob });
    return `Saved ${filename}.`;
  } catch (e) {
    const code = e?.code || e?.name || e?.message || String(e);
    throw new Error(SAVE_ERRORS[code] || `Save failed (${code}).`);
  }
}

/** A button that saves a blob (or the blob returned by an async producer). Null when saving is impossible. */
export function saveButton(ctx, label, produce, filename, status, attrs = {}) {
  if (!ctx.canSave) return null;
  return h('button', {
    type: 'button', ...attrs,
    onclick: async () => {
      if (status) status.textContent = 'Saving…';
      try {
        const blob = typeof produce === 'function' ? await produce() : produce;
        const name = typeof filename === 'function' ? filename() : filename;
        const msg = await saveBlob(ctx, blob, name);
        if (status) status.textContent = msg; else ctx.toast(msg);
      } catch (e) {
        if (status) status.textContent = e.message; else ctx.toast(e.message);
      }
    },
  }, label);
}

export const slug = (s) => (String(s || 'reciprocal').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'reciprocal');

export function pickFiles(accept, onFiles) {
  const input = h('input', { type: 'file', accept, multiple: true, style: { display: 'none' } });
  input.addEventListener('change', () => { const f = [...input.files]; input.remove(); if (f.length) onFiles(f); });
  document.body.append(input);
  input.click();
}

export async function blobBytes(b) { return b ? new Uint8Array(await b.arrayBuffer()) : null; }

export function canvasBlob(canvas, type = 'image/png') {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the image.'))), type));
}
