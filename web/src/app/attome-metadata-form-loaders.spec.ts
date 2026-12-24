import { describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';

import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

import { currentEntityCandidates, startCurrentEntityForms } from './attome-metadata-form-loaders';

describe('currentEntityCandidates (AA14-T6)', () => {
  it('lists every tail of a record URL and nothing for other screens', () => {
    expect(currentEntityCandidates('/xrm/entity/account/list')).toEqual(['account']);
    expect(currentEntityCandidates('/xrm/entity/account')).toEqual(['account']);
    expect(currentEntityCandidates('/xrm/bmd/work/package/form/')).toEqual(['bmd_work_package', 'work_package', 'package']);
    expect(currentEntityCandidates('/xrm/service/price-list/list')).toEqual(['service_price_list', 'price_list']);
    expect(currentEntityCandidates('/xrm/dashboard')).toEqual([]);
    expect(currentEntityCandidates('/p/acme/list')).toEqual([]);
  });
});

describe('startCurrentEntityForms (AA14-T6)', () => {
  it('starts only the registered entity named by the URL', () => {
    const ensureLoaded = vi.fn();
    const registry = {
      isRegistered: (name: string) => name === 'account',
      ensureLoaded,
    } as unknown as EntityRouteRegistry;
    startCurrentEntityForms(registry, '/xrm/entity/account/list');
    startCurrentEntityForms(registry, '/xrm/dashboard');
    expect(ensureLoaded.mock.calls).toEqual([['account']]);
  });

  it('asks for the form itself on a form URL only', () => {
    const loadForm = vi.fn();
    const registry = {
      isRegistered: (name: string) => name === 'account',
      ensureLoaded: vi.fn(),
      loadForm,
    } as unknown as EntityRouteRegistry;
    startCurrentEntityForms(registry, '/xrm/entity/account/list');
    startCurrentEntityForms(registry, '/xrm/entity/account/form');
    expect(loadForm.mock.calls).toEqual([['account']]);
  });

  it('asks whether a form URL opens a metadata form, for the registered entity only', () => {
    const ask = vi.fn();
    const registry = {
      isRegistered: (name: string) => name === 'account',
      ensureLoaded: vi.fn(),
      loadForm: vi.fn(),
    } as unknown as EntityRouteRegistry;
    startCurrentEntityForms(registry, '/xrm/entity/account/list', { ask });
    startCurrentEntityForms(registry, '/xrm/crm/account/form', { ask });
    expect(ask.mock.calls).toEqual([['account']]);
  });

  it('asks for the schema of a form URL\'s registered entity only', () => {
    const getSchema = vi.fn(() => of({}));
    const registry = {
      isRegistered: (name: string) => name === 'account',
      ensureLoaded: vi.fn(),
      loadForm: vi.fn(),
    } as unknown as EntityRouteRegistry;
    startCurrentEntityForms(registry, '/xrm/entity/account/list', undefined, { getSchema } as never);
    startCurrentEntityForms(registry, '/xrm/crm/account/form', undefined, { getSchema } as never);
    expect(getSchema.mock.calls).toEqual([['account']]);
  });
});
