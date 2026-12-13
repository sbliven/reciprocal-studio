// Thin WebGL2 helpers: compile/link with readable errors, float render targets,
// data textures, uniform introspection and typed setters.

import { toGL } from '../util/math.js';

export function createContext(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is not available in this browser.');
  const cbf = gl.getExtension('EXT_color_buffer_float');
  const cbh = cbf ? null : gl.getExtension('EXT_color_buffer_half_float');
  let fmt;
  if (cbf) fmt = { internal: gl.RGBA32F, type: gl.FLOAT, name: 'RGBA32F' };
  else if (cbh) fmt = { internal: gl.RGBA16F, type: gl.HALF_FLOAT, name: 'RGBA16F' };
  else fmt = { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE, name: 'RGBA8 (no float targets: banding likely)' };
  gl.getExtension('OES_texture_float_linear');
  return { gl, fmt, canReadFloat: !!cbf };
}

function numbered(src) {
  return src.split('\n').map((l, i) => `${String(i + 1).padStart(4)} ${l}`).join('\n');
}

export function compileProgram(gl, vsSrc, fsSrc, label = 'program') {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      const err = new Error(`${label}: shader compile failed\n${log}`);
      err.source = numbered(src);
      throw err;
    }
    return s;
  };
  const vs = sh(gl.VERTEX_SHADER, vsSrc);
  const fs = sh(gl.FRAGMENT_SHADER, fsSrc);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const err = new Error(`${label}: link failed\n${gl.getProgramInfoLog(p)}`);
    gl.deleteProgram(p);
    throw err;
  }
  return { prog: p, uniforms: introspect(gl, p), label };
}

function introspect(gl, p) {
  const out = new Map();
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  let unit = 1; // unit 0 is reserved for the accumulation / previous-sample texture
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    const u = { loc: gl.getUniformLocation(p, info.name), type: info.type, size: info.size };
    if (info.type === gl.SAMPLER_2D) u.unit = name === 'uPrev' || name === 'uAcc' ? 0 : unit++;
    out.set(name, u);
  }
  return out;
}

export const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

export function fullscreenTriangle(gl) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return vao;
}

export function makeTexture(gl, w, h, internal, format, type, data = null) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
  return t;
}

/** Ping-pong pair of float render targets (running mean of samples). */
export function makeTarget(gl, fmt, w, h) {
  const tex = [], fbo = [];
  for (let i = 0; i < 2; i++) {
    tex.push(makeTexture(gl, w, h, fmt.internal, gl.RGBA, fmt.type));
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex[i], 0);
    fbo.push(f);
  }
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`float render target incomplete (0x${status.toString(16)})`);
  return { w, h, tex, fbo, cur: 0, n: 0 };
}

export function freeTarget(gl, t) {
  if (!t) return;
  t.tex.forEach((x) => gl.deleteTexture(x));
  t.fbo.forEach((x) => gl.deleteFramebuffer(x));
}

/** RGBA8 target for display-pass readback (stills). */
export function makeByteTarget(gl, w, h) {
  const tex = makeTexture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { w, h, tex, fbo };
}

/** Set one uniform from a JS value, dispatching on the GL-reported type. */
export function setUniform(gl, u, value) {
  const L = u.loc;
  switch (u.type) {
    case gl.FLOAT: return u.size > 1 ? gl.uniform1fv(L, value) : gl.uniform1f(L, value);
    case gl.INT: case gl.BOOL: return u.size > 1 ? gl.uniform1iv(L, value) : gl.uniform1i(L, value);
    case gl.FLOAT_VEC2: return gl.uniform2fv(L, value);
    case gl.FLOAT_VEC3: return gl.uniform3fv(L, value);
    case gl.FLOAT_VEC4: return gl.uniform4fv(L, value);
    case gl.FLOAT_MAT3: return gl.uniformMatrix3fv(L, false, toGL(value)); // value is row-major
  }
}
