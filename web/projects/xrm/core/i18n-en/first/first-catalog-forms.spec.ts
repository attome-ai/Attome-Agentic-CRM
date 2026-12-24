import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { xrmEnRest } from '@attome/xrm/core/i18n-en/rest';
import { xrmEnFirst } from './en.first.catalog';

function xrmRoot(): string {
  let dir = process.cwd();
  while (!existsSync(join(dir, 'web', 'projects', 'xrm'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no web/projects/xrm above ${process.cwd()}`);
    dir = parent;
  }
  return join(dir, 'web', 'projects', 'xrm');
}

/** Whether `file` belongs to a record form; other pages call the panels they add something with a form too, and wait for the whole catalog. */
const ofRecordForm = (file: string): boolean => readFileSync(file.replace(/\.html$/, '.ts'), 'utf8').includes('extends EngineFormBase');

/** An entity form's own files: its form folders and its registration. */
function formFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) formFiles(p, out);
    else if (/\.(ts|html)$/.test(e.name) && !e.name.endsWith('.spec.ts')) {
      const n = p.replace(/\\/g, '/');
      if (/\/(forms?|registration)\//.test(n) || (/-form\.component\.(ts|html)$/.test(n) && ofRecordForm(p))) out.push(p);
    }
  }
  return out;
}

describe('the first English catalog (AA14-T6)', () => {
  it('holds every namespace an entity form names, since forms render with it alone', () => {
    const rest = new Set(Object.keys(xrmEnRest).filter(ns => !(ns in xrmEnFirst)));
    const root = xrmRoot();
    const misses: string[] = [];
    for (const file of formFiles(root)) {
      // The metadata designer's entity editor is an admin screen, not a record form.
      if (file.replace(/\\/g, '/').includes('/core/admin/entity-metadata/')) continue;
      const source = readFileSync(file, 'utf8');
      for (const m of source.matchAll(/['"`]([a-zA-Z_]\w*)\.[\w.${}]*['"`]/g)) {
        if (rest.has(m[1])) misses.push(`${m[1]} (${file.slice(root.length + 1)})`);
      }
    }
    expect([...new Set(misses)]).toEqual([]);
  });
});
