// Shader assembly. The render shader is built from:
//   common header + projection module + colour encode + one block per
//   component (structure module GLSL instantiated with its own uniforms) + main.
// The display shader is: tone-mapping header + colour display + main.
// Module GLSL refers to its params as `$name`; we rename them to real uniforms
// and declare them here, so module files stay small.

import { selectIndex, getModule } from '../modules/index.js';
import { MAX_MOTIF } from '../state.js';

const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
#define PI 3.141592653589793
#define TAU 6.283185307179586
out vec4 fragColor;

vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
// Accurate sine/cosine (|error| < 1e-7) for geometry. Built-in sin/cos are only
// ~2e-4 accurate on some rasterisers (SwiftShader measured 1.9e-4), which shifts
// q by ~1e-3 at |q| = 6. Phase sums keep the fast built-ins.
float sinA(float x) {
  x -= TAU * floor(x / TAU + 0.5);                                   // [-π, π]
  x = x > 0.5 * PI ? PI - x : (x < -0.5 * PI ? -PI - x : x);        // [-π/2, π/2]
  float x2 = x * x;
  return x * (1.0 + x2 * (-1.0 / 6.0 + x2 * (1.0 / 120.0 + x2 * (-1.0 / 5040.0 + x2 * (1.0 / 362880.0 + x2 * (-1.0 / 39916800.0))))));
}
float cosA(float x) { return sinA(x + 0.5 * PI); }
float sinc(float x) { return abs(x) < 1e-3 ? 1.0 - x * x / 6.0 : sinA(x) / x; }

// Normalised 1D Laue amplitude (1/N) Σ_{n<N} e^{2πi n h}, written in ε = h − round(h).
// corner = 1: crystal occupies n = 0…N−1 (phase e^{iπ(N−1)ε}); corner = 0: centred.
vec2 laue1(float h, float N, float corner) {
  N = max(N, 1.0);
  float e = h - floor(h + 0.5);
  float r = abs(e) < 1e-4 ? 1.0 - PI * PI * (N * N - 1.0) * e * e / 6.0
                          : sin(PI * N * e) / (N * sin(PI * e));
  float ph = corner * PI * (N - 1.0) * e;
  return r * vec2(cos(ph), sin(ph));
}

// Form factors, x = 2π|q|·size. shape: 0 point, 1 gauss, 2 sphere, 3 shell.
float formFactor(float shape, float size, float qq) {
  if (shape < 0.5) return 1.0;
  float x = TAU * sqrt(qq) * size;
  if (shape < 1.5) return exp(-0.5 * x * x);
  if (shape < 2.5) {
    if (x < 0.5) { float x2 = x * x; return 1.0 - x2 / 10.0 + x2 * x2 / 280.0 - x2 * x2 * x2 / 15120.0; }
    return 3.0 * (sin(x) - x * cos(x)) / (x * x * x);
  }
  if (x < 1e-2) return 1.0 - x * x / 6.0;
  return sin(x) / x;
}
`;

function glslType(p) {
  if (p.type === 'color') return 'vec3';
  if (p.type === 'select') return p.glsl === 'int' ? 'int' : null;
  if (p.type === 'bool') return 'int';
  return 'float';
}

/** Declarations + renamed GLSL for a module instance. */
function instantiate(mod, src, prefix, suffix, derivedTypes = {}) {
  const decl = [];
  for (const p of mod.params) {
    const t = glslType(p);
    if (t) decl.push(`uniform ${t} ${prefix}${p.key};`);
  }
  for (const [name, type] of Object.entries(derivedTypes)) {
    if (type !== 'cpu') decl.push(`uniform ${type} ${prefix}${name};`);
  }
  const body = src.replace(/\$\$/g, suffix).replace(/\$([A-Za-z_]\w*)/g, (_, n) => prefix + n);
  return decl.join('\n') + '\n' + body;
}

/** Uniform values for a module instance's params. */
export function moduleUniforms(mod, params, prefix, out) {
  for (const p of mod.params) {
    const t = glslType(p);
    if (!t) continue;
    let v = params[p.key];
    if (p.type === 'select') v = selectIndex(p, v);
    else if (p.type === 'bool') v = v ? 1 : 0;
    out[prefix + p.key] = v;
  }
}

function componentBlock(c, i) {
  const mod = c.mod;
  const dtypes = Object.fromEntries(Object.entries(c.derived || {}).map(([k, v]) => [k, v.type]));
  const P = `u_s${i}_`;
  return `
// ---- component ${i}: ${mod.id}
uniform mat3 uT_${i};
uniform vec3 uOrigin_${i};
uniform float uGain_${i};
uniform vec4 uMotifP_${i}[${MAX_MOTIF}];
uniform vec4 uMotifW_${i}[${MAX_MOTIF}];
uniform int uMotifN_${i};
${instantiate(mod, mod.glsl, P, `_${i}`, dtypes)}
void comp_${i}(vec3 q, out vec3 re, out vec3 im) {
  vec3 ql = uT_${i} * q;
  float qq = dot(ql, ql);
  vec3 fr = vec3(0.0), fi = vec3(0.0);
  for (int j = 0; j < ${MAX_MOTIF}; j++) {
    if (j >= uMotifN_${i}) break;
    vec4 P = uMotifP_${i}[j];
    vec4 W = uMotifW_${i}[j];
    float f = formFactor(W.w, P.w, qq);
    float ph = TAU * dot(ql, P.xyz);
    fr += W.rgb * (f * cos(ph));
    fi += W.rgb * (f * sin(ph));
  }
  vec2 L = lattice_${i}(ql);
  float po = TAU * dot(q, uOrigin_${i});
  vec2 g = uGain_${i} * cmul(L, vec2(cos(po), sin(po)));
  re = fr * g.x - fi * g.y;
  im = fr * g.y + fi * g.x;
}`;
}

function componentCall(i) {
  return `
  comp_${i}(q0, re, im);
  A[0] = vec2(re.x, im.x); A[1] = vec2(re.y, im.y); A[2] = vec2(re.z, im.z);
  if (uDisp != 0.0) {
    comp_${i}(q1, re, im); A[1] = vec2(re.y, im.y);
    comp_${i}(q2, re, im); A[2] = vec2(re.z, im.z);
  }
  if (uCoherent == 1) { S[0] += A[0]; S[1] += A[1]; S[2] += A[2]; } else { acc += encode(A); }`;
}

/** Render (sample) shader for a frame. probe = true: q comes from a texture (tests). */
export function renderShaderSource(frame, probe = false) {
  const proj = frame.projection.mod;
  const col = frame.colour.mod;
  const parts = [HEADER];
  parts.push(`
uniform vec2 uRes;       // full image size in render pixels
uniform vec2 uTileOff;   // tile offset in render pixels
uniform vec2 uJitter;    // sub-pixel jitter of this sample
uniform vec4 uView;      // (half-extent of short side, pan x, pan y, rotation)
uniform vec2 uRot;       // (cos, sin) of the view rotation, computed in double precision
uniform mat3 uBeam;
uniform float uDisp;
uniform float uBeamStop;
uniform int uCoherent;
uniform sampler2D uPrev;
uniform float uBlend;
uniform sampler2D uProbe;
`);
  parts.push('// ---- projection: ' + proj.id + '\n' + instantiate(proj, proj.glsl, 'u_p_', ''));
  parts.push('// ---- colour encode: ' + col.id + '\n' + instantiate(col, col.encode, 'u_c_', ''));
  frame.comps.forEach((c, i) => parts.push(componentBlock(c, i)));
  parts.push(`
vec4 sampleQ(vec3 q0, vec3 q1, vec3 q2) {
  vec4 acc = vec4(0.0);
  vec2 S[3]; S[0] = vec2(0.0); S[1] = vec2(0.0); S[2] = vec2(0.0);
  vec2 A[3]; vec3 re, im;
  ${frame.comps.map((_, i) => componentCall(i)).join('\n')}
  if (uCoherent == 1) acc = encode(S);
  return acc;
}`);
  if (probe) {
    parts.push(`
void main() {
  vec3 q = texelFetch(uProbe, ivec2(gl_FragCoord.xy), 0).xyz;
  fragColor = sampleQ(q, q, q);
}`);
  } else {
    parts.push(`
vec4 renderSample(vec2 uv) {
  vec4 p1 = project(uv, 1.0);
  vec3 q1 = uBeam * p1.xyz;
  vec3 q0 = q1, q2 = q1;
  if (uDisp != 0.0) {
    q0 = uBeam * project(uv, 1.0 - uDisp).xyz;
    q2 = uBeam * project(uv, 1.0 + uDisp).xyz;
  }
  float f = p1.w;
  if (uBeamStop > 0.0) f *= smoothstep(0.5 * uBeamStop, uBeamStop, length(q1));
  if (f <= 0.0) return vec4(0.0);
  return sampleQ(q0, q1, q2) * f;
}
void main() {
  vec2 pix = gl_FragCoord.xy + uTileOff + uJitter;
  vec2 p = (pix - 0.5 * uRes) / (0.5 * min(uRes.x, uRes.y));
  vec2 uv = uView.yz + mat2(uRot.x, uRot.y, -uRot.y, uRot.x) * (p * uView.x);
  vec4 smp = renderSample(uv);
  if (uBlend >= 1.0) { fragColor = smp; return; }
  vec4 prev = texelFetch(uPrev, ivec2(gl_FragCoord.xy), 0);
  fragColor = prev + (smp - prev) * uBlend;   // running mean
}`);
  }
  return parts.join('\n');
}

export function displayShaderSource(colourId) {
  const col = getModule('colour', colourId);
  return `${HEADER}
uniform sampler2D uAcc;
uniform vec2 uSrcRes;
uniform vec2 uDstRes;
uniform vec2 uTileOff;
uniform float uExposure;
uniform float uToneGain;
uniform float uGamma;
uniform float uBlack;
uniform float uSat;
uniform int uCurve;
uniform vec3 uBg;

// Shared tone mapping: exposure, log (log(1+gI)/log(1+g)) or gamma, black level.
float tone(float I) {
  float x = max(I, 0.0) * uExposure;
  float y = uCurve == 0 ? log(1.0 + uToneGain * x) / log(1.0 + uToneGain) : pow(x, uGamma);
  return max(y - uBlack, 0.0) / max(1.0 - uBlack, 1e-3);
}

// ---- colour display: ${col.id}
${instantiate(col, col.display, 'u_c_', '')}

vec4 fetchAcc(vec2 pos) {
  if (uSrcRes == uDstRes) return texelFetch(uAcc, ivec2(pos), 0);
  vec2 f = pos * uSrcRes / uDstRes - 0.5;
  vec2 i0 = floor(f);
  vec2 t = f - i0;
  ivec2 mx = ivec2(uSrcRes) - 1;
  ivec2 a = clamp(ivec2(i0), ivec2(0), mx), b = clamp(ivec2(i0) + 1, ivec2(0), mx);
  vec4 s00 = texelFetch(uAcc, a, 0), s10 = texelFetch(uAcc, ivec2(b.x, a.y), 0);
  vec4 s01 = texelFetch(uAcc, ivec2(a.x, b.y), 0), s11 = texelFetch(uAcc, b, 0);
  return mix(mix(s00, s10, t.x), mix(s01, s11, t.x), t.y);
}

vec3 softClip(vec3 c) {
  vec3 k = 0.85 + 0.15 * tanh((c - 0.85) / 0.15);
  return mix(c, k, step(0.85, c));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 s = fetchAcc(gl_FragCoord.xy);
  if (any(isnan(s)) || any(isinf(s))) s = vec4(0.0);
  vec3 c = display(s);
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uSat);
  c = softClip(max(c, 0.0));
  vec2 d = gl_FragCoord.xy + uTileOff;
  c += (hash12(d) + hash12(d + 17.31) - 1.0) / 255.0;   // triangular dither
  fragColor = vec4(c, 1.0);
}`;
}

/** All uniform values for a frame, by uniform name (shared by both programs). */
export function frameUniforms(frame) {
  const u = {};
  u.uView = [frame.view.scale, frame.view.pan[0], frame.view.pan[1], frame.view.rot];
  u.uRot = [Math.cos(frame.view.rot), Math.sin(frame.view.rot)];
  u.uBeam = frame.beam;
  u.uDisp = frame.dispersion;
  u.uBeamStop = frame.beamStop;
  u.uCoherent = frame.coherent ? 1 : 0;
  moduleUniforms(frame.projection.mod, frame.projection.params, 'u_p_', u);
  moduleUniforms(frame.colour.mod, frame.colour.params, 'u_c_', u);
  const samplers = {};
  frame.comps.forEach((c, i) => {
    u[`uT_${i}`] = c.Tt;
    u[`uOrigin_${i}`] = c.origin;
    u[`uGain_${i}`] = c.gain;
    u[`uMotifP_${i}`] = c.motifP;
    u[`uMotifW_${i}`] = c.motifW;
    u[`uMotifN_${i}`] = c.n;
    moduleUniforms(c.mod, c.params, `u_s${i}_`, u);
    for (const [name, d] of Object.entries(c.derived || {})) {
      if (d.type === 'cpu') continue;
      if (d.type === 'sampler2D') samplers[`u_s${i}_${name}`] = d.value;
      else u[`u_s${i}_${name}`] = d.value;
    }
  });
  const t = frame.tone;
  u.uExposure = t.exposure;
  u.uToneGain = Math.max(t.gain, 1.0001);
  u.uGamma = t.gamma;
  u.uBlack = t.black;
  u.uSat = t.saturation;
  u.uCurve = t.curve === 'gamma' ? 1 : 0;
  u.uBg = t.bg;
  return { values: u, samplers };
}
