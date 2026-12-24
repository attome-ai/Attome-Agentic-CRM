import { describe, expect, it } from 'vitest';
import { accessAreas } from './my-access.component';

describe('accessAreas', () => {
  it('shows permission codes as words, by area', () => {
    expect(accessAreas(['sales.quote_approve', 'admin.data_model', 'sales.discount.override'])).toEqual([
      { name: 'Admin', permissions: [{ key: 'admin.data_model', name: 'Data model' }] },
      {
        name: 'Sales',
        permissions: [
          { key: 'sales.discount.override', name: 'Discount override' },
          { key: 'sales.quote_approve', name: 'Quote approve' },
        ],
      },
    ]);
  });
});
