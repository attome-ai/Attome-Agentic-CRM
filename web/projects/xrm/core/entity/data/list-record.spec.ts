import { describe, expect, it } from 'vitest';
import { listRecord } from './list-record';

describe('a row of a list as a record', () => {
  it('keeps what the server says about its links beside its values', () => {
    const record = listRecord({ id: 'r1', name: 'Acme', row_version: '7', __lookups: { owner_ref: { exists: true, is_active: true, name: 'Sara' } } });
    expect(record).toMatchObject({ id: 'r1', row_version: 7, data: { name: 'Acme' }, lookups: { owner_ref: { name: 'Sara' } } });
    expect(record.data).not.toHaveProperty('__lookups');
  });

  // regression: the day a record was changed was read from a column that records do not have.
  it('knows when it was last changed', () => {
    const created_at = '2026-12-01T08:00:00Z';
    expect(listRecord({ id: 'r1', created_at }).updated_at).toBe(created_at);
    expect(listRecord({ id: 'r1', created_at, modified_at: '2026-12-24T08:00:00Z' }).updated_at).toBe('2026-12-24T08:00:00Z');
  });
});
