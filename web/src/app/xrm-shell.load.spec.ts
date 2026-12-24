import { describe, expect, it } from 'vitest';

import { recordPage, rendersWithFirstCatalog, startsSignedInApp } from './xrm-shell.load';

describe('recordPage (AA14-T6)', () => {
  it('knows a list and a record by every address they have, and nothing else', () => {
    expect(recordPage('/xrm/entity/account')).toBe('list');
    expect(recordPage('/xrm/entity/account/list')).toBe('list');
    expect(recordPage('/xrm/entity/account/form')).toBe('form');
    expect(recordPage('/xrm/entity/account/01900000-0000-7000-8000-0000000000a1')).toBe('form');
    expect(recordPage('/xrm/service/ticket/form/')).toBe('form');
    expect(recordPage('/xrm/dashboard')).toBeNull();
    expect(recordPage('/xrm/admin/entities')).toBeNull();
    expect(recordPage('/xrm/entity')).toBeNull();
    expect(recordPage('/xrm/login')).toBeNull();
    expect(recordPage('/p/acme/list')).toBeNull();
  });
});

describe('rendersWithFirstCatalog (AA14-T6)', () => {
  it('is true for the dashboard and record lists and forms only', () => {
    expect(rendersWithFirstCatalog('/xrm')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/dashboard?tab=2')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/entity/account/list/')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/entity/account/form?id=1')).toBe(true);
    expect(rendersWithFirstCatalog('/xrm/entity/account?q=x')).toBe(true);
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
