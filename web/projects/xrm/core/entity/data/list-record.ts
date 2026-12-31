import type { EntityRecord, LookupMeta } from '@attome/xrm';

/** One row of a list as a record: what the server says about its links stands beside its values. */
export function listRecord(row: Readonly<Record<string, unknown>>): EntityRecord {
  const { __lookups, ...data } = row as Record<string, unknown> & { __lookups?: Record<string, LookupMeta> };
  return {
    id: String(data['id'] ?? ''),
    entity_id: '',
    data,
    lookups: __lookups,
    created_at: String(data['created_at'] ?? ''),
    updated_at: String(data['modified_at'] ?? data['updated_at'] ?? data['created_at'] ?? ''),
    row_version: Number(data['row_version']) || 0,
  };
}
