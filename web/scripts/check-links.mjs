#!/usr/bin/env node
// Every link of the app leads to a page. Reads the route tables (with the
// TypeScript parser, so a route counts wherever it is nested) and then every
// address that starts with `/xrm/` in the web app, the server, the packs'
// menus, the guides and the browser tests: a link whose address no route
// answers is listed with its file and line. A record type's own address
// (`/xrm/entity/{type}`, with `/list`, `/form` or a record's id after it) is
// answered by the record router.
//
//   node scripts/check-links.mjs           check
//   node scripts/check-links.mjs --routes  print every address there is

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(web, '..');
const SKIP = new Set(['node_modules', 'dist', 'generated', 'target', 'tests', 'testing', '.angular']);

/** The files under `dir` that `wanted` takes. */
function files(dir, wanted, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, wanted, out);
    else if (wanted(name)) out.push(path);
  }
  return out;
}

const webFiles = [join(web, 'projects'), join(web, 'src')]
  .flatMap(root => files(root, name => /\.(ts|html)$/.test(name) && !name.endsWith('.spec.ts')));

// ── The routes ───────────────────────────────────────────────────────────────

/** Every `const NAME = …` that holds routes, by name, parsed when asked for. */
const tables = new Map();
for (const file of webFiles) {
  if (!file.endsWith('.ts')) continue;
  const text = readFileSync(file, 'utf8');
  if (!/\bRoutes?\b/.test(text)) continue;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  source.forEachChild(node => {
    if (!ts.isVariableStatement(node)) return;
    for (const d of node.declarationList.declarations) {
      if (d.initializer && ts.isIdentifier(d.name) && /\bRoutes?\b/.test(d.type?.getText() ?? '')) tables.set(d.name.text, d.initializer);
    }
  });
}

const addresses = new Set();

function walk(node, base) {
  if (!node) return;
  if (ts.isArrayLiteralExpression(node)) node.elements.forEach(e => walk(e, base));
  else if (ts.isSpreadElement(node) || ts.isParenthesizedExpression(node)) walk(node.expression, base);
  else if (ts.isConditionalExpression(node)) { walk(node.whenTrue, base); walk(node.whenFalse, base); }
  else if (ts.isIdentifier(node)) walk(tables.get(node.text), base);
  else if (ts.isObjectLiteralExpression(node)) route(node, base);
}

function route(node, base) {
  const field = name => node.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer;
  const own = field('path');
  if (!own || !ts.isStringLiteralLike(own)) return;
  const here = own.text ? `${base}/${own.text}` : base;
  const children = field('children');
  const lazy = field('loadChildren')?.getText().match(/m => m\.(\w+)|(\w+)\(\)$/);
  if (children) walk(children, here);
  if (lazy) walk(tables.get(lazy[1] ?? 'xrmShellRoutes'), here);
  if (!own.text.includes('**') && (field('loadComponent') || field('component') || field('redirectTo'))) addresses.add(here || '/');
}

walk(tables.get('routes'), '');
const patterns = [...addresses].map(a => a.split('/').filter(Boolean));

if (process.argv.includes('--routes')) {
  for (const a of [...addresses].sort()) console.log(a);
  process.exit(0);
}

/** Whether a page answers `link`; `:p` in it stands for any one part. */
function answered(link) {
  const parts = link.split(/[?#]/)[0].split('/').filter(Boolean);
  if (parts.length === 1) return true;
  if (parts[1] === 'entity' && (parts.length === 3 || (parts.length === 4 && /^(list|form|:p)$/.test(parts[3])))) return true;
  return patterns.some(p => p.length === parts.length
    && p.every((segment, i) => segment.startsWith(':') || parts[i] === ':p' || segment === parts[i]));
}

// ── The links ────────────────────────────────────────────────────────────────

/** The same text with its comments blanked, every line where it was. */
function code(text) {
  return text
    .replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, all => all.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)\/\/.*$/gm, '$1')
    .replace(/\s\/\/[^'"`\n]*$/gm, '');
}

/** What a text that ends in `/` goes on with: `'/xrm/x/' + id` names one more part. */
const tail = (text, at) => (/^\s*\+/.test(text.slice(at, at + 20)) ? ':p' : '');

const wrong = [];
function check(file, text, at, link) {
  // The start of an address, or an example of one.
  if (link.endsWith('/') || link.includes('…')) return;
  if (answered(link)) return;
  wrong.push(`${relative(repo, file).split(sep).join('/')}:${text.slice(0, at).split('\n').length}  ${link}`);
}

for (const file of webFiles) {
  const text = code(readFileSync(file, 'utf8'));
  for (const m of text.matchAll(/['"`](\/xrm\/[^'"`\s<>]*)['"`]/g)) {
    // An array that goes on after this text is read as a whole below.
    const before = text.slice(0, m.index).trimEnd();
    if (before.endsWith('[') && /^\s*,/.test(text.slice(m.index + m[0].length))) continue;
    check(file, text, m.index, m[1].replace(/\$\{[^}]*\}/g, ':p').replace(/(?<=\/)$/, tail(text, m.index + m[0].length)));
  }
  for (const m of text.matchAll(/\[\s*(['"`]\/xrm[^[\]]*(?:\[[^\]]*\][^[\]]*)*)\]/g)) {
    const parts = [];
    let depth = 0;
    let item = '';
    for (const c of `${m[1]},`) {
      if (c === ',' && !depth) { parts.push(item.trim()); item = ''; continue; }
      if ('([{'.includes(c)) depth++;
      if (')]}'.includes(c)) depth--;
      item += c;
    }
    const real = parts.filter(Boolean);
    if (real.some(p => p.startsWith('...'))) continue;
    check(file, text, m.index, real.map(p => (/^(['"`])([^$]*)\1$/.exec(p)?.[2] ?? ':p')).join('/').replace(/\/{2,}/g, '/'));
  }
}

for (const file of files(join(repo, 'crates'), name => name.endsWith('.rs'))) {
  const whole = readFileSync(file, 'utf8');
  const tests = whole.search(/\n#\[cfg\(test\)\]/);
  const text = code(tests < 0 ? whole : whole.slice(0, tests));
  for (const m of text.matchAll(/"(\/xrm\/[^"\s]*)"/g)) check(file, text, m.index, m[1].replace(/\{[^}]*\}/g, ':p'));
}

for (const root of ['packs', 'changesets']) {
  for (const file of files(join(repo, root), name => name.endsWith('.json'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/"(\/xrm\/[^"\s]*)"/g)) check(file, text, m.index, m[1].replace(/\{[^}]*\}/g, ':p'));
  }
}

for (const file of files(join(repo, 'docs'), name => name.endsWith('.md'))) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/(?<![\w/.])(\/xrm\/[\w\-/:{}<>?=&]*)/g)) check(file, text, m.index, m[1].replace(/\{[^}]*\}|<[^>]*>/g, ':p'));
}

for (const file of ['e2e', join('e2e', 'tests')].flatMap(dir => files(join(repo, dir), name => name.endsWith('.ts')))) {
  const text = code(readFileSync(file, 'utf8'));
  for (const m of text.matchAll(/['"`](\/xrm\/[^'"`\s]*)['"`]/g)) check(file, text, m.index, m[1].replace(/\$\{[^}]*\}/g, ':p').replace(/(?<=\/)$/, tail(text, m.index + m[0].length)));
}

if (wrong.length) {
  console.error(`${wrong.length} link(s) lead to no page:\n${wrong.join('\n')}`);
  process.exit(1);
}
console.log(`links: ok (${addresses.size} addresses)`);
