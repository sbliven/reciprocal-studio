// Build: bundle src/main.js (JS) and src/ui/style.css (CSS, fonts inlined as
// data URLs) with esbuild, then inline both into index.html → dist/index.html.
// `node build.mjs --watch` rebuilds on change.

import * as esbuild from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');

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

const jsOpts = {
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true, format: 'iife', target: 'es2020', minify: true, write: false,
  legalComments: 'none', logLevel: 'warning',
  define: { __BUILD__: JSON.stringify(stamp) },
};
const cssOpts = {
  entryPoints: [path.join(root, 'src/ui/style.css')],
  bundle: true, minify: true, write: false, loader: { '.woff2': 'dataurl', '.woff': 'dataurl' },
  logLevel: 'warning',
};

async function emit(js, css) {
  let html = await readFile(path.join(root, 'index.html'), 'utf8');
  const safeJs = js.replace(/<\/script/gi, '<\\/script');
  html = html.replace(/<link[^>]*data-inline[^>]*>/, () => `<style>${css}</style>`);
  html = html.replace(/<script[^>]*data-inline[^>]*><\/script>/, () => `<script>${safeJs}</script>`);
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist/index.html'), html);
  return html.length;
}

async function buildOnce() {
  const t0 = Date.now();
  const [j, c] = await Promise.all([esbuild.build(jsOpts), esbuild.build(cssOpts)]);
  const size = await emit(j.outputFiles[0].text, c.outputFiles[0].text);
  console.log(`dist/index.html ${(size / 1024).toFixed(1)} KiB in ${Date.now() - t0} ms — engine ${stamp.version}${stamp.git ? '+' + stamp.git : ''} ${stamp.date}`);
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
