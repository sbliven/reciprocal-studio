// Engine build stamp, injected by build.mjs (esbuild `define`). Recorded in every
// saved sketch, still and video so artefacts can be traced to the code that made them.
/* global __BUILD__ */
export const BUILD = typeof __BUILD__ !== 'undefined' ? __BUILD__ : { name: 'reciprocal-studio', version: 'dev', git: null, date: null };
export const ENGINE = `${BUILD.version}${BUILD.git ? '+' + BUILD.git : ''}${BUILD.date ? ' (' + BUILD.date + ')' : ''}`;
