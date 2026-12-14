import { describe, expect, it } from 'vitest';

import { opensRecords } from './xrm-shell.load';

describe('opensRecords (AA14-T6)', () => {
  it('is true for a record list or form and false elsewhere', () => {
    expect(opensRecords('/xrm/entity/account/list')).toBe(true);
    expect(opensRecords('/xrm/entity/account/form')).toBe(true);
    expect(opensRecords('/xrm/service/ticket/form/')).toBe(true);
    expect(opensRecords('/xrm/dashboard')).toBe(false);
    expect(opensRecords('/xrm/admin/entities')).toBe(false);
    expect(opensRecords('/xrm/login')).toBe(false);
    expect(opensRecords('/p/acme/list')).toBe(false);
  });
});
