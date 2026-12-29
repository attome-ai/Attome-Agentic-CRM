import { describe, expect, it } from 'vitest';
import { pairOf, pairedFields } from './record-pair';
import type { FieldSchema } from './types';

const field = (name: string, options: unknown = null) => ({ name, options }) as FieldSchema;

describe('a record of any type, held in two fields', () => {
  it('is known by the options of its id', () => {
    const about = field('record_id', { polymorphic: { pair: 'entity_name', any: true } });
    expect([about, field('entity_name'), field('stage', { choices: ['new'] })].map(pairOf)).toEqual(['entity_name', null, null]);
    expect([...pairedFields([field('subject'), field('entity_name'), about])]).toEqual(['record_id', 'entity_name']);
  });
});
