// App core: owns the store, renderer, clock and draw loop, and builds the
// public window.reciprocal API. UI modules talk to this object.

import { Renderer } from './engine/renderer.js';
import { buildFrame, createMemo } from './engine/frame.js';
import { evaluate, isAnimated, clone, normalizeState, STATE_VERSION } from './state.js';
import { BUILD } from './build-info.js';
import { listModules } from './modules/index.js';
import { cpuIntensity, cpuPixel, projectUV } from './physics/cpu.js';
import { pixelToUV } from './engine/frame.js';
import { PRESETS, presetState } from './presets/presets.js';

export class App {
  constructor({ canvas, store }) {
    this.canvas = canvas;
    this.store = store;
    this.renderer = new Renderer(canvas);
    this.memo = createMemo();
    this.time = 0;
    this.playing = false;
    this.interacting = false;
    this.dirty = true;
    this.rafId = 0;
    this.lastNow = 0;
    this.frame = null;
    this.error = null;
    this.evaluated = null;
    this.listeners = { time: new Set(), error: new Set(), frame: new Set(), eval: new Set() };
    this.fps = { frames: 0, t0: 0, value: 0 };
    this.lastDrawMs = 0;
    this.recording = null; // set by export while recording a loop in real time
    this.suspended = false; // true while a frame-exact export owns the GPU
    store.subscribe(() => this.invalidate());
  }

  on(ev, fn) { this.listeners[ev].add(fn); return () => this.listeners[ev].delete(fn); }
  emit(ev, x) { for (const fn of this.listeners[ev]) fn(x); }

  get loop() { return Math.max(this.store.state.motion.loop, 1e-3); }

  invalidate() { this.dirty = true; this.request(); }
  request() { if (!this.rafId) this.rafId = requestAnimationFrame((t) => this.tick(t)); }
  /** Draw at once instead of at the next frame: a canvas resize clears it, and the frame painted next would be blank. */
  drawNow() {
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
    this.dirty = true;
    this.tick(performance.now());
  }

  setTime(t) {
    const L = this.loop;
    this.time = ((t % L) + L) % L;
    this.emit('time', this.time);
    if (isAnimated(this.store.state)) this.invalidate();
  }
  play() { this.playing = true; this.lastNow = 0; this.request(); this.emit('time', this.time); }
  pause() { this.playing = false; this.invalidate(); this.emit('time', this.time); }
  toggle() { this.playing ? this.pause() : this.play(); }

  /** Pause interactive drawing (offscreen exports keep the GPU to themselves). */
  suspend(v) {
    this.suspended = !!v;
    if (!v) this.invalidate();
  }

  setInteracting(v) {
    if (this.interacting === v) return;
    this.interacting = v;
    this.invalidate();
  }

  /** The image is a pure function of (state, t, render settings); this builds its frame. */
  frameAt(t, state = this.store.state) { return buildFrame(evaluate(state, t), this.memo); }

  tick(now) {
    this.rafId = 0;
    if (this.suspended) return;
    const st = this.store.state;
    const r = st.render;
    if (this.playing) {
      const dt = this.lastNow ? Math.min((now - this.lastNow) / 1000, 0.1) : 0;
      this.lastNow = now;
      if (!this.recording) this.setTime(this.time + dt * st.motion.speed);
      else this.setTime(this.recording.timeAt(now));
    }
    const animatedNow = this.playing && isAnimated(st);
    try {
      if (this.recording) this.dirty = true;
      if (this.dirty) {
        const t0 = performance.now();
        this.evaluated = evaluate(st, this.time);
        this.frame = buildFrame(this.evaluated, this.memo);
        this.renderer.setFrame(this.frame);
        this.emit('eval', this.evaluated);
        this.renderer.reset();
        this.dirty = false;
        if (this.error) { this.error = null; this.emit('error', null); }
        this.lastPrepMs = performance.now() - t0;
      }
      const scale = this.interacting ? r.dragScale : animatedNow || this.recording ? r.playScale : 1;
      const moving = this.interacting || animatedNow || this.recording;
      const cap = moving ? Math.max(1, Math.round(this.recording ? this.recording.samples : r.playSamples)) : Math.max(1, Math.round(r.cap));
      if (this.renderer.samples < cap || (moving && this.renderer.samples === 0)) {
        const t0 = performance.now();
        const want = moving ? cap : 1;
        this.renderer.accumulate(scale, want);
        this.lastDrawMs = performance.now() - t0;
        this.countFps(now);
        this.emit('frame', this.renderer.samples);
        if (this.recording) this.recording.frameDrawn();
      }
    } catch (e) {
      this.dirty = false;
      this.error = e;
      console.error(e.message, e.source ? '\n' + e.source.slice(0, 4000) : '');
      this.emit('error', e);
    }
    const more = this.playing || (!this.error && this.renderer.samples < Math.max(1, Math.round(r.cap)));
    if (more) this.request();
  }

  countFps(now) {
    const f = this.fps;
    if (!f.t0) f.t0 = now;
    f.frames++;
    if (now - f.t0 > 1000) { f.value = (f.frames * 1000) / (now - f.t0); f.frames = 0; f.t0 = now; }
  }

  // ---- offscreen ----------------------------------------------------------
  async renderStillImage({ width = 1024, height = width, time = this.time, samples = 32, state, onProgress } = {}) {
    const frame = this.frameAt(time, state ? normalizeState(state) : this.store.state);
    return this.renderer.renderImage(frame, { width, height, samples, onProgress });
  }

  async renderStillCanvas(opts) {
    const img = await this.renderStillImage(opts);
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
    return c;
  }

  // ---- public API (window.reciprocal) -----------------------------------------
  api() {
    const app = this;
    const describe = (kind) => listModules(kind).map((m) => ({ id: m.id, label: m.label, params: clone(m.params) }));
    return {
      version: STATE_VERSION,
      engine: BUILD,
      getState: () => clone(app.store.state),
      setState: (obj, { record = true } = {}) => { app.store.replace(obj, { record }); },
      setTime: (t) => app.setTime(t),
      getTime: () => app.time,
      play: () => app.play(),
      pause: () => app.pause(),
      isPlaying: () => app.playing,
      renderStill: async ({ width = 1024, height = width, time = app.time, samples = 32, state } = {}) => {
        const c = await app.renderStillCanvas({ width, height, time, samples, state });
        return c.toDataURL('image/png');
      },
      listModules: () => ({ projections: describe('projection'), structures: describe('structure'), colour: describe('colour') }),
      cpuIntensity: (q, { time = app.time } = {}) => cpuIntensity(app.frameAt(time), q),
      // extras for tests and scripted experiments
      presets: () => PRESETS.map((p) => ({ id: p.id, name: p.name, description: p.description })),
      loadPreset: (id, { play } = {}) => {
        app.store.replace(presetState(id));
        app.setTime(0);
        if (play === true) app.play(); else if (play === false) app.pause();
      },
      presetState: (id) => presetState(id),
      cpuPixel: (px, py, W, H, { time = app.time } = {}) => cpuPixel(app.frameAt(time), px, py, W, H),
      pixelToUV: (px, py, W, H, { time = app.time } = {}) => pixelToUV(app.frameAt(time), px, py, W, H),
      cpuProject: (uv, { time = app.time } = {}) => projectUV(app.frameAt(time), uv),
      gpuProbe: (qs, { time = app.time } = {}) => Array.from(app.renderer.probe(app.frameAt(time), qs)),
      renderRaw: ({ width = 64, height = width, samples = 1, time = app.time } = {}) =>
        Array.from(app.renderer.renderRaw(app.frameAt(time), { width, height, samples })),
      info: () => ({
        format: app.renderer.fmt.name, samples: app.renderer.samples, fps: app.fps.value,
        lastDrawMs: app.lastDrawMs, compiles: app.renderer.stats.compiles, compileMs: app.renderer.stats.compileMs,
        canvas: [app.canvas.width, app.canvas.height], error: app.error ? app.error.message : null,
      }),
      /** Time n single-sample passes at the given size (ms per pass, after a gl.finish). */
      benchmark: ({ width = 512, height = width, passes = 10, time = app.time } = {}) => {
        const frame = app.frameAt(time);
        app.renderer.renderRaw(frame, { width: 8, height: 8, samples: 1 }); // warm-up/compile
        const t0 = performance.now();
        app.renderer.renderRaw(frame, { width, height, samples: passes });
        return (performance.now() - t0) / passes;
      },
    };
  }
}
