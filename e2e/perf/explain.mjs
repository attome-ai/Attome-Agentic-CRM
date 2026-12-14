// AA14-T6: names what each screen waited on. Reads the Web Vitals results
// (perf/results.json, each screen's files fetched before its LCP) and the
// production build's esbuild metafile (`ng build --stats-json` writes
// a stats.json under web/dist), and prints, per script a screen
// fetched, its size, the source modules that make up most of it, and the
// chunks it imports statically (fetched with it) and dynamically (later).
// `node perf/explain.mjs [results.json] [stats.json]`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const resultsPath = process.argv[2] ?? join(here, 'results.json');
/** The build's metafile under `dir` (`browser-stats.json` from the application builder), at most three folders down. */
const findStats = (dir, depth = 0) => {
  if (!existsSync(dir) || depth > 3) return undefined;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isFile() && (e.name === 'browser-stats.json' || e.name === 'stats.json')) return p;
    if (e.isDirectory()) {
      const found = findStats(p, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
};
const statsPath = process.argv[3] ?? findStats(join(here, '../../web/dist')) ?? 'web/dist/**/stats.json';
if (!existsSync(resultsPath) || !existsSync(statsPath)) {
  console.log(`explain: needs ${resultsPath} and ${statsPath}`);
  process.exit(0);
}
const results = JSON.parse(readFileSync(resultsPath, 'utf8'));
const stats = JSON.parse(readFileSync(statsPath, 'utf8'));

// Output chunks by file name; the metafile keys carry the output folder.
const chunks = new Map();
for (const [path, out] of Object.entries(stats.outputs ?? {})) {
  if (path.endsWith('.js')) chunks.set(basename(path), out);
}

/** A module path, short: the package for node_modules, the project path otherwise. */
const short = p => {
  const nm = p.lastIndexOf('node_modules/');
  if (nm >= 0) {
    const rest = p.slice(nm + 'node_modules/'.length).split('/');
    return rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
  }
  return p.replace(/^.*?(projects\/|src\/)/, '$1');
};

/** The biggest groups of a chunk's inputs (by package or folder), with their bytes. */
const makeup = out => {
  const groups = new Map();
  for (const [p, i] of Object.entries(out.inputs ?? {})) {
    const s = short(p);
    const key = s.startsWith('projects/') || s.startsWith('src/') ? s.split('/').slice(0, 4).join('/') : s;
    groups.set(key, (groups.get(key) ?? 0) + (i.bytesInOutput ?? 0));
  }
  return [...groups].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, b]) => `${k} ${Math.round(b / 1024)}k`);
};

const imports = (out, kind) =>
  (out.imports ?? []).filter(i => i.kind === kind && i.path.endsWith('.js')).map(i => basename(i.path));

for (const [screen, r] of Object.entries(results)) {
  console.log(`\n== ${screen}: LCP ${r.lcp} ms, first paint ${r.trace?.first_contentful_paint} ms, LCP element ${r.trace?.lcp_element}`);
  const scripts = (r.trace?.resources ?? []).filter(x => x.name.endsWith('.js')).sort((a, b) => a.start - b.start);
  for (const s of scripts) {
    const name = basename(s.name);
    const out = chunks.get(name);
    const head = `${String(Math.round(s.start)).padStart(6)}-${String(Math.round(s.end)).padStart(5)} ms ${name}`;
    if (!out) {
      console.log(`${head}  (not in the metafile)`);
      continue;
    }
    console.log(`${head}  ${Math.round(out.bytes / 1024)}k raw${out.entryPoint ? `, entry ${short(out.entryPoint)}` : ''}`);
    console.log(`      made of: ${makeup(out).join(', ')}`);
    if (out.bytes > 100 * 1024) {
      const files = Object.entries(out.inputs ?? {})
        .sort((x, y) => (y[1].bytesInOutput ?? 0) - (x[1].bytesInOutput ?? 0))
        .slice(0, 25)
        .map(([p, i]) => `${short(p)} ${Math.round((i.bytesInOutput ?? 0) / 1024)}k`);
      console.log(`      biggest files: ${files.join(', ')}`);
    }
    const st = imports(out, 'import-statement');
    const dy = imports(out, 'dynamic-import');
    if (st.length) console.log(`      static:  ${st.join(' ')}`);
    if (dy.length) console.log(`      dynamic: ${dy.length} chunks`);
  }
  // The API calls and other non-script fetches before LCP, in order: a list
  // that waits on its schema, then its views, then its records shows here as
  // a staircase.
  const calls = (r.trace?.resources ?? [])
    .filter(x => !x.name.endsWith('.js') && !x.name.endsWith('.css') && !/\.(woff2?|png|svg|ico)$/.test(x.name))
    .sort((a, b) => a.start - b.start);
  for (const c of calls) {
    let where = c.name;
    try {
      const url = new URL(c.name);
      where = `${url.pathname}${url.search}`;
    } catch {
      // A name that is not a URL (an empty or data: entry): print it as it is.
    }
    console.log(`${String(Math.round(c.start)).padStart(6)}-${String(Math.round(c.end)).padStart(5)} ms ${c.kind} ${where.slice(0, 160)}`);
  }
  for (const c of r.trace?.lcp_candidates ?? []) console.log(`  LCP candidate at ${c.at} ms: ${c.element}`);
  // Where the main thread went: each frame over 50 ms and its longest scripts,
  // named by chunk (and its entry point) where the metafile knows it.
  for (const f of r.trace?.long_frames ?? []) {
    console.log(`  long frame ${f.start}-${f.start + f.duration} ms (${f.duration} ms, ${f.blocking} blocking)`);
    for (const x of f.scripts) {
      const out = chunks.get(basename(x.source.split(' ')[0]));
      const entry = out ? `, ${out.entryPoint ? `entry ${short(out.entryPoint)}` : makeup(out).slice(0, 2).join(', ')}` : '';
      console.log(`      ${x.duration} ms ${x.invoker} ${x.source}${entry}`);
    }
  }
}
