#!/usr/bin/env node
/**
 * Caps the size of individual lazy chunks (D-314).
 *
 * Angular's own budgets cannot express this. `initial` covers only the eager
 * bundle, and `any` applies to every emitted file — including `main`, which at
 * ~391 kB is far larger than any lazy chunk. So the `any` cap has to sit above
 * `main` to let the build pass, which leaves it useless as a lazy-chunk gate:
 * after D-314 took the biggest lazy chunk from 448.64 kB down to 183.77 kB,
 * that chunk could grow all the way back to 448 kB without tripping the 500 kB
 * `any` budget. There is no "lazy chunk" budget type to use instead.
 *
 * This is that gate. It reads the built output rather than a stats file, so it
 * needs nothing beyond `npm run build` having run.
 *
 *   node scripts/chunk-budget.mjs                 # check against MAX_LAZY_CHUNK
 *   node scripts/chunk-budget.mjs --list          # print every chunk, largest first
 *
 * Raising MAX_LAZY_CHUNK is a deliberate act: check first whether a
 * cross-entry-point import re-collapsed the split (see D-314's rule that a
 * `@attome/xrm` entry point imports a sibling's `/data` entry point, never its
 * component barrel) — that is what produced the 448 kB chunk in the first
 * place, and it looks exactly like ordinary growth in this report. A barrel
 * whose routes each need one page of it is the other cause: give the largest
 * pages an entry point of their own.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const BROWSER_DIR = 'dist/attome-website/browser';

// The largest chunk of our own code is what the record form and the record
// list share; the cap leaves it room to grow, and stays well under the 448 kB
// that D-314 took apart.
const MAX_LAZY_CHUNK = 360 * 1024;

/**
 * What is larger on purpose: a library that comes in one piece and is loaded
 * only where it is used, or a language. Each has a cap of its own and is known
 * by what only it holds, as the names of the files change with every build.
 */
const LARGE = [
  { what: 'barcodes (bwip-js)', cap: 1000 * 1024, is: (text) => text.includes('bwipp') },
  { what: 'charts (ECharts)', cap: 800 * 1024, is: (text) => text.includes('_echarts_instance_') },
  {
    what: 'the Arabic texts',
    cap: 680 * 1024,
    is: (text) => (text.match(/[\u0600-\u06ff]/g)?.length ?? 0) > text.length / 4,
  },
];

const kb = (n) => `${(n / 1024).toFixed(2)} kB`;

let files;
try {
  files = await readdir(BROWSER_DIR);
} catch {
  console.error(`chunk-budget: ${BROWSER_DIR} not found — run \`npm run build\` first.`);
  process.exit(2);
}

// `main-*.js` is the eager entry point, governed by the `initial` budget in
// angular.json; polyfills likewise. Everything else `.js` is a lazy chunk.
const lazy = [];
for (const name of files) {
  if (!name.endsWith('.js')) continue;
  if (/^(main|polyfills)-/.test(name)) continue;
  const { size } = await stat(join(BROWSER_DIR, name));
  lazy.push({ name, size });
}
lazy.sort((a, b) => b.size - a.size);

// Only what is over the cap is read, to see whether it is one of the known ones.
for (const chunk of lazy.filter((c) => c.size > MAX_LAZY_CHUNK)) {
  const text = await readFile(join(BROWSER_DIR, chunk.name), 'utf8');
  chunk.known = LARGE.find((large) => large.is(text));
}

if (process.argv.includes('--list')) {
  for (const c of lazy) console.log(`${kb(c.size).padStart(10)}  ${c.name}${c.known ? `  ${c.known.what}` : ''}`);
  process.exit(0);
}

const capOf = (chunk) => chunk.known?.cap ?? MAX_LAZY_CHUNK;
const over = lazy.filter((c) => c.size > capOf(c));
if (over.length) {
  console.error(`chunk-budget: ${over.length} lazy chunk(s) exceed their cap:`);
  for (const c of over) {
    console.error(`  ${c.name}  ${kb(c.size)} (cap ${kb(capOf(c))}${c.known ? `, ${c.known.what}` : ''})`);
  }
  console.error(
    '\nBefore raising a cap, check whether a cross-entry-point import re-collapsed\n' +
    "the @attome/xrm split (D-314): a sibling's component barrel imported for a service\n" +
    'pulls that whole entry point in. `node scripts/chunk-budget.mjs --list` shows the\n' +
    'full picture.',
  );
  process.exit(1);
}

const own = lazy.filter((c) => !c.known);
console.log(
  `chunk-budget: ${lazy.length} lazy chunks, largest of our own ${kb(own[0]?.size ?? 0)} ` +
  `(cap ${kb(MAX_LAZY_CHUNK)}); ${lazy.length - own.length} known large ones within theirs.`,
);
