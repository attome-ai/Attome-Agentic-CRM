import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { migrationAr, migrationEn } from '../migration.i18n';
import { FAULTS, PROBLEMS } from './import-words';

const engine = resolve(process.cwd(), '../crates/engine');
const rust = (file: string): string => readFileSync(resolve(engine, file), 'utf-8').split('#[cfg(test)]')[0];
const codes = (files: string[], pattern: RegExp): string[] => [...new Set(files.flatMap(file => [...rust(file).matchAll(pattern)].map(match => match[1])))].sort();

describe('the words for what the server says about an import', () => {
  it('has words for every reason an import can stop', () => {
    const sent = codes(
      ['attome-document/src/import_reader.rs', 'attome-document/src/import_stage.rs', 'attome-document/src/import_jobs.rs', 'attome-records/src/import_apply.rs'],
      /"code": "([a-z_]+)"/g,
    );
    expect(sent).toEqual([...FAULTS].sort());
    for (const { imports } of [migrationEn, migrationAr]) expect(Object.keys(imports.fault).sort()).toEqual([...FAULTS, 'other'].sort());
  });

  it('has words for what can be wrong with a row', () => {
    const sent = [
      ...codes(['attome-records/src/import_validate.rs'], /RowError::new\([^"]*?"([a-z_]+)"\)/g),
      ...codes(['attome-records/src/import_apply.rs'], /AppError::\w+[^\n]*=> (?:\{\s*)?"([a-z_]+)"/g),
    ];
    expect(sent.length).toBeGreaterThan(12);
    // JSON only programs write; "not possible in this field" says enough.
    expect(sent.filter(code => !PROBLEMS.includes(code) && code !== 'invalid_json')).toEqual([]);
    for (const { imports } of [migrationEn, migrationAr]) expect(Object.keys(imports.problem).sort()).toEqual([...PROBLEMS].sort());
  });
});
