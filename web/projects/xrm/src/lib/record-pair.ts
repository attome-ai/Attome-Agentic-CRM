import type { FieldSchema } from './types';

/**
 * The field beside an id that says of which type its record is: `entity_name`
 * for a `record_id` that can be a record of any type. Null for every other field.
 */
export function pairOf(field: Pick<FieldSchema, 'options'>): string | null {
  return (field.options as { polymorphic?: { pair?: string } | null } | null)?.polymorphic?.pair ?? null;
}

/** The fields of such pairs, the types and the ids: a person sets the two as one, by picking a record. */
export function pairedFields(fields: readonly FieldSchema[]): ReadonlySet<string> {
  return new Set(fields.flatMap(field => { const pair = pairOf(field); return pair ? [field.name, pair] : []; }));
}
