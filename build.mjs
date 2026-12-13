// Build: bundle src/main.js (JS) and src/ui/style.css (CSS, fonts inlined as
// data URLs) with esbuild, then inline both into index.html → dist/index.html.
// `node build.mjs --watch` rebuilds on change.
// `node build.mjs --csp` (npm run build:pages) also adds a Content-Security-Policy
// <meta> that allows only the inline script (by its sha256 hash). It is used for
// GitHub Pages; the default build has none, because a host such as claude.ai may
// inject scripts of its own into the page.

import * as esbuild from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');
const csp = process.argv.includes('--csp');

// Build stamp: package version + git short hash (read from .git files if present;
// no git command is run) + build date. Recorded in every saved artefact.
async function buildStamp() {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  let git = null;
  try {
    const head = (await readFile(path.join(root, '.git/HEAD'), 'utf8')).trim();
    const sha = head.startsWith('ref:') ? (await readFile(path.join(root, '.git', head.slice(5).trim()), 'utf8')).trim() : head;
    if (/^[0-9a-f]{7,}$/.test(sha)) git = sha.slice(0, 7);
  } catch (e) { /* not a git checkout, or packed refs */ }
  return { name: pkg.name, version: pkg.version, git, date: new Date().toISOString() };
}
const stamp = await buildStamp();

// Licence notices kept at the top of the inline script and stylesheet (full texts: THIRD_PARTY_NOTICES.md).
async function notices() {
  const lic = (pkg) => readFile(path.join(root, 'node_modules', pkg, 'LICENSE'), 'utf8');
  const [fflate, muxer] = await Promise.all([lic('fflate'), lic('webm-muxer')]);
  const copyright = (t) => t.match(/^Copyright .*$/m)[0];
  const mit = fflate.slice(fflate.indexOf('Permission is hereby granted')).trim();
  return {
    js: `/*! Reciprocal studio ${stamp.version}. Includes fflate (${copyright(fflate)}) and webm-muxer (${copyright(muxer)}), both under the MIT License:\n${mit}\nFull third-party notices: THIRD_PARTY_NOTICES.md */`,
    css: '/*! Instrument Sans: Copyright 2022 The Instrument Sans Project Authors, SIL Open Font License 1.1 (https://openfontlicense.org). Full notice: THIRD_PARTY_NOTICES.md */',
  };
}
const banner = await notices();

// The policy for --csp: nothing loads from the network; only the inline script runs.
const policy = (scriptHash) => [
  "default-src 'none'", `script-src '${scriptHash}'`, "style-src 'unsafe-inline'", 'img-src blob: data:', 'media-src blob:',
  'font-src data:', 'connect-src blob: data:', 'worker-src blob:', "base-uri 'none'", "form-action 'none'",
].join('; ');

const jsOpts = {
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true, format: 'iife', target: 'es2020', minify: true, write: false,
  legalComments: 'eof', banner: { js: banner.js }, logLevel: 'warning',
  define: { __BUILD__: JSON.stringify(stamp) },
};
const cssOpts = {
  entryPoints: [path.join(root, 'src/ui/style.css')],
  bundle: true, minify: true, write: false, loader: { '.woff2': 'dataurl', '.woff': 'dataurl' },
  legalComments: 'eof', banner: { css: banner.css }, logLevel: 'warning',
};

async function emit(js, css) {
  let html = await readFile(path.join(root, 'index.html'), 'utf8');
  const safeJs = js.replace(/<\/script/gi, '<\\/script');
  html = html.replace(/<link[^>]*data-inline[^>]*>/, () => `<style>${css}</style>`);
  html = html.replace(/<script[^>]*data-inline[^>]*><\/script>/, () => `<script>${safeJs}</script>`);
  if (csp) {
    const hash = 'sha256-' + createHash('sha256').update(safeJs, 'utf8').digest('base64');
    const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(hash)}">`;
    if (!html.includes('<meta charset="utf-8">')) throw new Error('index.html: no <meta charset="utf-8"> to put the CSP after');
    html = html.replace('<meta charset="utf-8">', (m) => `${m}\n${meta}`);
  }
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist/index.html'), html);
  return html.length;
}

async function buildOnce() {
  const t0 = Date.now();
  const [j, c] = await Promise.all([esbuild.build(jsOpts), esbuild.build(cssOpts)]);
  const size = await emit(j.outputFiles[0].text, c.outputFiles[0].text);
  console.log(`dist/index.html ${(size / 1024).toFixed(1)} KiB in ${Date.now() - t0} ms — engine ${stamp.version}${stamp.git ? '+' + stamp.git : ''} ${stamp.date}${csp ? ' — with CSP' : ''}`);
}

if (watch) {
  let js = '', css = '';
  const done = (kind) => ({
    name: 'emit-' + kind,
    setup(b) {
      b.onEnd(async (r) => {
        if (r.errors.length) return;
        if (kind === 'js') js = r.outputFiles[0].text; else css = r.outputFiles[0].text;
        if (js && css) console.log(`rebuilt ${(await emit(js, css)) / 1024 | 0} KiB`);
      });
    },
  });
  const cj = await esbuild.context({ ...jsOpts, plugins: [done('js')] });
  const cc = await esbuild.context({ ...cssOpts, plugins: [done('css')] });
  await Promise.all([cj.watch(), cc.watch()]);
  // index.html itself is not watched by esbuild; poll it
  let last = '';
  setInterval(async () => {
    const h = await readFile(path.join(root, 'index.html'), 'utf8');
    if (last && h !== last && js && css) await emit(js, css);
    last = h;
  }, 1000);
  console.log('watching src/ and index.html …');
} else {
  await buildOnce();
}
