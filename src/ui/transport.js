// Transport bar under the image: play/pause, time scrub, readouts.

import { h } from './dom.js';

const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/></svg>';

export function buildTransport(ctx, root) {
  const { app, store } = ctx;
  const play = h('button', { type: 'button', class: 'play', onclick: () => app.toggle() });
  const scrub = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0, 'aria-label': 'Time in loop', class: 'scrub' });
  const time = h('span', { class: 'time', 'aria-live': 'off' });
  const stat = h('span', { class: 'stat' });
  let scrubbing = false;
  scrub.addEventListener('input', () => app.setTime((+scrub.value / 1000) * app.loop));
  scrub.addEventListener('pointerdown', () => {
    scrubbing = true;
    app.setInteracting(true);
    const up = () => { scrubbing = false; app.setInteracting(false); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointerup', up);
  });
  root.replaceChildren(play, scrub, time, stat);

  let pending = false;
  const update = () => {
    pending = false;
    const pl = app.playing;
    if (play.dataset.state !== String(pl)) {
      play.innerHTML = pl ? ICON_PAUSE : ICON_PLAY;
      play.setAttribute('aria-label', pl ? 'Pause (space)' : 'Play (space)');
      play.dataset.state = String(pl);
    }
    if (!scrubbing) scrub.value = Math.round((app.time / app.loop) * 1000);
    time.textContent = `${app.time.toFixed(1)} / ${app.loop.toFixed(1)} s`;
    const fps = app.fps.value;
    const n = app.renderer.samples;
    const cap = store.state.render.cap;
    stat.textContent = app.error ? 'shader error' : app.playing && fps ? `${fps.toFixed(0)} fps` : `${Math.min(n, cap)}/${cap} samples`;
  };
  const req = () => { if (!pending) { pending = true; requestAnimationFrame(update); } };
  app.on('time', req);
  app.on('frame', req);
  store.subscribe(req);
  update();
  return { update };
}
