import { describe, expect, it, vi } from 'vitest';

import { EntityRouteRegistry } from './entity-route-registry.service';

class AccountForm {}
class LeadForm {}

describe('EntityRouteRegistry forms (AA14-T6)', () => {
  it('returns a directly registered form and null when there is none', () => {
    const r = new EntityRouteRegistry();
    r.register('lead', { formComponent: LeadForm });
    expect(r.formComponent('lead')).toBe(LeadForm);
    expect(r.formComponent('nothing')).toBeNull();
  });

  it('imports a lazy form once, on loadForm, and reads undefined until then', async () => {
    const r = new EntityRouteRegistry();
    const load = vi.fn(async () => AccountForm);
    r.register('account', { loadFormComponent: load });
    expect(r.formComponent('account')).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    r.loadForm('account');
    r.loadForm('account');
    await Promise.resolve();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(r.formComponent('account')).toBe(AccountForm);
  });

  it('reads a failed import as no form and reports it', async () => {
    const r = new EntityRouteRegistry();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    r.register('account', { loadFormComponent: () => Promise.reject(new Error('offline')) });
    r.loadForm('account');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.formComponent('account')).toBeNull();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('starts a form asked for before its registration when the registration arrives', async () => {
    const r = new EntityRouteRegistry();
    const load = vi.fn(async () => AccountForm);
    r.loadForm('account');
    expect(load).not.toHaveBeenCalled();
    r.register('account', { loadFormComponent: load });
    await Promise.resolve();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(r.formComponent('account')).toBe(AccountForm);
  });
});
