import { describe, expect, it, vi } from 'vitest';

import { VERTICAL_ENTITY_MODULES, prefetchVerticalForm } from './vertical-entity-modules';

describe('VERTICAL_ENTITY_MODULES (AA14-T6)', () => {
  it('names each entity once', () => {
    const names = VERTICAL_ENTITY_MODULES.flatMap(m => m.entities);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('prefetchVerticalForm (AA14-T6)', () => {
  it('starts the vertical module, then only the named entity form', async () => {
    const crm = VERTICAL_ENTITY_MODULES.find(m => m.entities.includes('account'))!;
    const account = vi.fn(() => Promise.resolve(class {}));
    const contact = vi.fn(() => Promise.resolve(class {}));
    const load = vi.spyOn(crm, 'load').mockResolvedValue({
      [crm.register]: (r: { register: (name: string, o: { loadFormComponent: () => Promise<unknown> }) => void }) => {
        r.register('account', { loadFormComponent: account });
        r.register('contact', { loadFormComponent: contact });
      },
    });
    prefetchVerticalForm(['crm_account', 'account']);
    await vi.waitFor(() => expect(account).toHaveBeenCalledTimes(1));
    expect(contact).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
    load.mockRestore();
  });

  it('starts nothing for an entity no vertical registers', () => {
    const loads = VERTICAL_ENTITY_MODULES.map(m => vi.spyOn(m, 'load'));
    prefetchVerticalForm(['user_account']);
    for (const load of loads) expect(load).not.toHaveBeenCalled();
    for (const load of loads) load.mockRestore();
  });
});
