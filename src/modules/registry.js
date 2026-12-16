// Module registry. Three kinds of pluggable modules:
//
//   projection — detector pixel (u, v) → q ∈ ℝ³
//     glsl:  vec4 project(vec2 uv, float m)   // returns (q.xyz, mask); m = dispersion factor
//     cpu(uv, m, p) → [qx, qy, qz, mask]       // JS mirror, used by tests / cpuIntensity
//     recip(p) → [decoration]                  // optional, reciprocal-space inset; in the projection
//       frame (beam along +z): {type:'sphere', centre, radius} | {type:'arrow', from, to, label?}
//       | {type:'point', q, label?}. The surface itself is always sampled from cpu().
//
//   structure — lattice amplitude for one component (the motif sum is shared engine code)
//     glsl:  vec2 lattice$$(vec3 ql)            // complex amplitude; $$ = instance suffix
//     cpuLattice(ql, p, d) → [re, im]
//     derive(p, memo) → { name: {type, value} }  // extra CPU-computed uniforms (optional);
//                                                 // memo(key, make) caches pure results — modules keep no state
//     cell(p) → 3×3 row-major matrix A           // fractional → Cartesian (null = Cartesian motif)
//     recip(p, d, view) → content                // optional, reciprocal-space inset (src/physics/recip.js).
//       view = {T, radius, toLab(v), nodes, rods}: component→lab map and budgets; draw what lies
//       within `radius` (lab |q|) of the origin. All vectors in the component frame (ql):
//       content = { labels?: [3 strings], basis?: 3×3 (columns = basis arrows; default A^−T),
//                   nodes?: [{q, hkl?, w?}], rods?: [{q, dir, hkl?, w?}],
//                   reach?: number (beyond this distance from the surface nothing glows),
//                   profile?(dql, node) → [0, 1] (the node's own peak at offset dql) }
//       Without the hook only the basis arrows are drawn.
//
//   colour — two-stage colour mode
//     encode:  vec4 encode(vec2 A[3])            // per sample, linear, averaged over samples
//     display: vec3 display(vec4 s)              // on the averaged buffer; may call tone(I)
//     cpuEncode(A) → [4]
//
// In GLSL, `$name` refers to the module's own uniform `name` (a schema param or a
// derived uniform); the engine declares and uploads them. Params with no `type`
// are numbers (float uniforms); `type: 'color'` → vec3; `type: 'select'` with
// `glsl: 'int'` → int uniform holding the option index (otherwise CPU-side only).
//
// Param schema: {key, label, min, max, step, default, unit?, animatable?, wrap?, integer?, limits?}
//   animatable defaults to true for numbers; wrap: 360 makes A/B morph take the
//   short way round. Every state is checked against these schemas on the way in
//   (src/state-sanitize.js): numbers are clamped to [min, max] (or to
//   limits: [lo, hi] where files and the API may go beyond the slider's range)
//   and rounded if integer: true; selects must be one of their options.

const kinds = { projection: new Map(), structure: new Map(), colour: new Map() };

export function register(mod) {
  if (!kinds[mod.kind]) throw new Error(`unknown module kind ${mod.kind}`);
  if (!mod.id || !mod.label) throw new Error('module needs id and label');
  mod.params = mod.params || [];
  kinds[mod.kind].set(mod.id, mod);
  return mod;
}

export function getModule(kind, id) {
  const m = kinds[kind].get(id);
  if (!m) throw new Error(`no ${kind} module "${id}"`);
  return m;
}

export const hasModule = (kind, id) => kinds[kind].has(id);
export const listModules = (kind) => [...kinds[kind].values()];

/** Default values for a module's params as a plain object. */
export function moduleDefaults(mod) {
  const o = {};
  for (const p of mod.params) o[p.key] = Array.isArray(p.default) ? p.default.slice() : p.default;
  return o;
}

/** Index of a select value (used for int uniforms). */
export function selectIndex(param, value) {
  const i = param.options.findIndex((o) => o[0] === value);
  return i < 0 ? 0 : i;
}
