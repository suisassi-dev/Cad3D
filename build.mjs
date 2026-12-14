import * as esbuild from 'esbuild';
import fs from 'fs';
fs.rmSync('dist', { recursive: true, force: true });
await esbuild.build({ entryPoints: ['src/main.js'], bundle: true, format: 'esm', splitting: true, outdir: 'dist', minify: true, target: ['safari16'], sourcemap: false, entryNames: 'app', chunkNames: 'chunk-[hash]', legalComments: 'none', platform: 'browser', external: ['node:*'] });
fs.copyFileSync('node_modules/manifold-3d/manifold.wasm', 'manifold.wasm');
fs.copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs');
// service worker: elenco file da mettere in cache
const files = ['./', 'index.html', 'manifest.webmanifest', 'pdf.worker.min.mjs', 'manifold.wasm', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', ...fs.readdirSync('dist').map(f => 'dist/' + f)];
const ver = Date.now().toString(36);
let sw = fs.readFileSync('src/sw.template.js', 'utf8').replace('__FILES__', JSON.stringify(files)).replace('__VER__', ver);
fs.writeFileSync('sw.js', sw);
console.log('build ok', ver, files.length, 'file');
