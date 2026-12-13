// Renderer: program cache, progressive accumulation (running mean of jittered
// samples in a float ping-pong target), display pass, tiled offscreen stills,
// raw float readback and the q-probe used by the physics tests.

import {
  createContext, compileProgram, VERT, fullscreenTriangle, makeTarget, freeTarget,
  makeByteTarget, makeTexture, setUniform,
} from './gl.js';
import { renderShaderSource, displayShaderSource, frameUniforms } from './shader.js';
import { jitter } from '../util/math.js';

// Yield to the event loop between chunks of offscreen work. MessageChannel is a
// macrotask that is not throttled in background tabs (rAF would stall there).
let chan = null;
const waiters = [];
const yieldTask = () => new Promise((r) => {
  if (typeof MessageChannel === 'undefined') { setTimeout(r, 0); return; }
  if (!chan) { chan = new MessageChannel(); chan.port1.onmessage = () => waiters.shift()?.(); }
  waiters.push(r);
  chan.port2.postMessage(0);
});

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const { gl, fmt, canReadFloat } = createContext(canvas);
    this.gl = gl;
    this.fmt = fmt;
    this.canReadFloat = canReadFloat;
    this.vao = fullscreenTriangle(gl);
    this.programs = new Map();
    this.dataTextures = new Map();
    this.target = null; // interactive accumulation target
    this.active = null; // {frame, uniforms} of the interactive view
    this.lastError = null;
    this.stats = { compiles: 0, compileMs: 0 };
  }

  // ---- programs -----------------------------------------------------------
  program(key, makeSource, label) {
    let p = this.programs.get(key);
    if (p) return p;
    const t0 = performance.now();
    p = compileProgram(this.gl, VERT, makeSource(), label);
    this.stats.compiles++;
    this.stats.compileMs += performance.now() - t0;
    this.programs.set(key, p);
    return p;
  }
  renderProgram(frame, probe = false) {
    return this.program(`render|${frame.key}|${probe ? 'probe' : 'img'}`, () => renderShaderSource(frame, probe), `render ${frame.key}`);
  }
  displayProgram(frame) {
    return this.program(`display|${frame.colour.mod.id}`, () => displayShaderSource(frame.colour.mod.id), `display ${frame.colour.mod.id}`);
  }

  /**
   * A render job: a frame plus its uniform values. Offscreen renders own their
   * job, so the interactive loop can keep drawing between their yields.
   */
  job(frame) {
    this.renderProgram(frame);
    this.displayProgram(frame);
    return { frame, uniforms: frameUniforms(frame) };
  }
  /** Make the frame current for the interactive view (compiles if needed). */
  setFrame(frame) { this.active = this.job(frame); }
  get frame() { return this.active?.frame ?? null; }

  // ---- uniform upload -------------------------------------------------------
  bindUniforms(p, extra = {}, job = this.active) {
    const gl = this.gl;
    gl.useProgram(p.prog);
    const { values, samplers } = job.uniforms;
    for (const [name, u] of p.uniforms) {
      if (u.type === gl.SAMPLER_2D) {
        if (name === 'uPrev' || name === 'uAcc' || name === 'uProbe') continue;
        const d = samplers[name];
        if (!d) continue;
        gl.activeTexture(gl.TEXTURE0 + u.unit);
        gl.bindTexture(gl.TEXTURE_2D, this.dataTexture(name, d));
        gl.uniform1i(u.loc, u.unit);
        continue;
      }
      const v = name in extra ? extra[name] : values[name];
      if (v !== undefined) setUniform(gl, u, v);
    }
  }

  dataTexture(name, d) {
    const gl = this.gl;
    let e = this.dataTextures.get(name);
    if (e && e.key === d.key && e.w === d.width && e.h === d.height) return e.tex;
    if (e) gl.deleteTexture(e.tex);
    const tex = makeTexture(gl, d.width, d.height, gl.RGBA32F, gl.RGBA, gl.FLOAT, d.data);
    this.dataTextures.set(name, { key: d.key, w: d.width, h: d.height, tex });
    return tex;
  }

  // ---- passes ----------------------------------------------------------------
  /** One jittered sample into target t (running mean). full = full image size, off = tile offset. */
  samplePass(t, full, off = [0, 0], n = t.n, job = this.active) {
    const gl = this.gl;
    const p = this.renderProgram(job.frame);
    const src = t.cur, dst = 1 - t.cur;
    this.bindUniforms(p, {
      uRes: full, uTileOff: off, uJitter: jitter(n, job.frame.seed), uBlend: 1 / (n + 1),
    }, job);
    const up = p.uniforms.get('uPrev');
    if (up) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex[src]);
      gl.uniform1i(up.loc, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo[dst]);
    gl.viewport(0, 0, t.w, t.h);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // unbind the source texture so it is never sampled while being a target
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    t.cur = dst;
    t.n = n + 1;
  }

  /** Display pass from target t into fbo (null = canvas) of size dw × dh. */
  displayPass(t, fbo, dw, dh, off = [0, 0], job = this.active) {
    const gl = this.gl;
    const p = this.displayProgram(job.frame);
    this.bindUniforms(p, { uSrcRes: [t.w, t.h], uDstRes: [dw, dh], uTileOff: off }, job);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex[t.cur]);
    gl.uniform1i(p.uniforms.get('uAcc').loc, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, dw, dh);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  // ---- interactive -------------------------------------------------------------
  ensureTarget(w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (this.target && this.target.w === w && this.target.h === h) return this.target;
    freeTarget(this.gl, this.target);
    this.target = makeTarget(this.gl, this.fmt, w, h);
    return this.target;
  }
  reset() { if (this.target) this.target.n = 0; }
  get samples() { return this.target ? this.target.n : 0; }

  /** Accumulate `count` samples at render scale and show on the canvas. */
  accumulate(scale, count) {
    const c = this.canvas;
    const t = this.ensureTarget(c.width * scale, c.height * scale);
    for (let i = 0; i < count; i++) this.samplePass(t, [t.w, t.h]);
    this.displayPass(t, null, c.width, c.height);
  }

  // ---- offscreen -----------------------------------------------------------------
  /**
   * Tiled offscreen render with full accumulation. Returns ImageData-like
   * {width, height, data: Uint8ClampedArray} in top-down row order.
   */
  async renderImage(frame, { width, height, samples = 32, tile = 512, onProgress, signal } = {}) {
    const gl = this.gl;
    const job = this.job(frame);
    const out = new Uint8ClampedArray(width * height * 4);
    const tw = Math.min(tile, width), th = Math.min(tile, height);
    const acc = makeTarget(gl, this.fmt, tw, th);
    const bt = makeByteTarget(gl, tw, th);
    const buf = new Uint8Array(tw * th * 4);
    const tilesX = Math.ceil(width / tw), tilesY = Math.ceil(height / th);
    let done = 0;
    try {
      for (let ty = 0; ty < tilesY; ty++) {
        for (let tx = 0; tx < tilesX; tx++) {
          const ox = tx * tw, oy = ty * th; // GL coords, y up
          acc.n = 0;
          for (let s = 0; s < samples; s++) {
            this.samplePass(acc, [width, height], [ox, oy], acc.n, job);
            if ((s & 7) === 7) { await yieldTask(); if (signal?.aborted) throw new Error('Cancelled.'); }
          }
          this.displayPass(acc, bt.fbo, tw, th, [ox, oy], job);
          gl.bindFramebuffer(gl.FRAMEBUFFER, bt.fbo);
          gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          const cw = Math.min(tw, width - ox), ch = Math.min(th, height - oy);
          for (let y = 0; y < ch; y++) {
            const dstRow = height - 1 - (oy + y);
            out.set(buf.subarray(y * tw * 4, (y * tw + cw) * 4), (dstRow * width + ox) * 4);
          }
          done++;
          if (onProgress) onProgress(done / (tilesX * tilesY));
          await yieldTask();
          if (signal?.aborted) throw new Error('Cancelled.');
        }
      }
    } finally {
      freeTarget(gl, acc);
      gl.deleteTexture(bt.tex);
      gl.deleteFramebuffer(bt.fbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    return { width, height, data: out };
  }

  /** Raw averaged encode buffer (Float32, bottom-up rows, 4 floats/pixel). */
  renderRaw(frame, { width, height, samples = 1 }) {
    const gl = this.gl;
    const job = this.job(frame);
    const acc = makeTarget(gl, this.fmt, width, height);
    for (let s = 0; s < samples; s++) this.samplePass(acc, [width, height], [0, 0], acc.n, job);
    const out = new Float32Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, acc.fbo[acc.cur]);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    freeTarget(gl, acc);
    return out;
  }

  /** Evaluate the encode vector at explicit lab-frame q values (no projection). */
  probe(frame, qs) {
    const gl = this.gl;
    const job = { frame, uniforms: frameUniforms(frame) };
    job.uniforms.values.uDisp = 0;
    const n = qs.length;
    const p = this.renderProgram(frame, true);
    const qd = new Float32Array(n * 4);
    qs.forEach((q, i) => qd.set([q[0], q[1], q[2], 0], i * 4));
    const qt = makeTexture(gl, n, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, qd);
    const acc = makeTarget(gl, this.fmt, n, 1);
    this.bindUniforms(p, { uDisp: 0 }, job);
    const u = p.uniforms.get('uProbe');
    gl.activeTexture(gl.TEXTURE0 + u.unit);
    gl.bindTexture(gl.TEXTURE_2D, qt);
    gl.uniform1i(u.loc, u.unit);
    gl.bindFramebuffer(gl.FRAMEBUFFER, acc.fbo[0]);
    gl.viewport(0, 0, n, 1);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Float32Array(n * 4);
    gl.readPixels(0, 0, n, 1, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteTexture(qt);
    freeTarget(gl, acc);
    return out;
  }
}
