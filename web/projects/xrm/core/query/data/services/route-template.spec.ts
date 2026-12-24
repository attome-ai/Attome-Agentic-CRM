import { describe, expect, it } from 'vitest';
import { resolveRouteTemplate } from './route-template';

describe('resolveRouteTemplate', () => {
  it('fills in several columns and encodes their values', () => {
    expect(resolveRouteTemplate('/xrm/entity/{{entity}}/form?id={{record_id}}', { entity: 'sales/order', record_id: 'abc 123' }))
      .toBe('/xrm/entity/sales%2Forder/form?id=abc%20123');
  });

  it('leads nowhere when the row has no such value', () => {
    expect(resolveRouteTemplate('/records/{{missing_id}}', { id: 'record-1' })).toBeNull();
    expect(resolveRouteTemplate('/records/{{not a name}}', { id: 'record-1' })).toBeNull();
  });

  it('still takes {id}, as the first views were written', () => {
    expect(resolveRouteTemplate('/records/{id}', { id: 'record-1' })).toBe('/records/record-1');
    expect(resolveRouteTemplate('/records/{id}', {})).toBeNull();
  });

  it('never leads outside the app', () => {
    expect(resolveRouteTemplate('https://example.com/{{id}}', { id: 'record-1' })).toBeNull();
  });
});
