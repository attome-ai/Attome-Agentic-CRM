#!/usr/bin/env node
// AA14-T6: writes `<file>.br` beside each text file of the production build,
// at Brotli's highest quality (11). The server sends it to a browser that
// accepts `br` (`attome-server`'s `web.rs`), so the app's code crosses the
// network about a fifth smaller than at the streaming compressor's level,
// which cannot afford quality 11 per request. `index.html` is left out: the
// server puts a fresh CSP nonce in it on every response. Runs as `postbuild`;
// a file too small to gain is skipped.
//
//   node scripts/precompress.mjs [dir]   default: dist/attome-website/browser

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = process.argv[2] ?? join(web, 'dist', 'attome-website', 'browser');
const TEXT = new Set(['.js', '.mjs', '.css', '.json', '.svg', '.wasm', '.webmanifest', '.txt']);
const MIN_BYTES = 1024;
const PARALLEL = 4;
const compress = promisify(brotliCompress);

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (TEXT.has(extname(name)) && name !== 'index.html') yield path;
  }
}

if (!existsSync(root)) {
  console.log(`precompress: no build at ${root}; nothing to do`);
  process.exit(0);
}

const queue = [...files(root)];
let raw = 0;
let packed = 0;
let written = 0;
async function worker() {
  for (let path = queue.shift(); path; path = queue.shift()) {
    const bytes = readFileSync(path);
    if (bytes.length < MIN_BYTES) continue;
    const out = await compress(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      },
    });
    if (out.length >= bytes.length) continue;
    writeFileSync(`${path}.br`, out);
    raw += bytes.length;
    packed += out.length;
    written += 1;
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));
console.log(`precompress: ${written} files, ${Math.round(raw / 1024)} KB to ${Math.round(packed / 1024)} KB brotli`);
