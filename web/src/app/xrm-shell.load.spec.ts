import { describe, expect, it } from 'vitest';

import { opensRecords, rendersWithFirstCatalog, startsSignedInApp } from './xrm-shell.load';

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

describe('rendersWithFirstCatalog (AA14-T6)', () => {
  it('is true for the dashboard and record lists and forms only', () => {
    expect(rendersWithFirstCatalog('/xrm')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/dashboard?tab=2')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/entity/account/list/')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/entity/account/form?id=1')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/entity/account/form/x')).toBe(false);
    expect(rendersWithFirstCatalog('/xrm/admin/entities')).toBe(false);
  });
});

describe('startsSignedInApp (AA14-T6)', () => {
  it('is true for signed-in xrm screens and false for sign-in and the website', () => {
    expect(startsSignedInApp('/xrm')).toBe(true);
    expect(startsSignedInApp('/xrm/dashboard')).toBe(true);
    expect(startsSignedInApp('/xrm/entity/account/list')).toBe(true);
    expect(startsSignedInApp('/xrm/login')).toBe(false);
    expect(startsSignedInApp('/xrm/auth/callback')).toBe(false);
    expect(startsSignedInApp('/xrmish')).toBe(false);
    expect(startsSignedInApp('/')).toBe(false);
    expect(startsSignedInApp('/pricing')).toBe(false);
  });
});
