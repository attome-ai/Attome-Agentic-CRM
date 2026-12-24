import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { MenuService, type RuntimeModule } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { ModuleManagementComponent, dependantsOf, missingFor } from './module-management.component';

const MODULES: RuntimeModule[] = [
  { name: 'core', enabled: true, depends_on: [] }, { name: 'project', enabled: true, depends_on: [], active_users_30d: 4 },
  { name: 'service', enabled: true, depends_on: ['project'] }, { name: 'state', enabled: false, depends_on: [] }, { name: 'grc', enabled: false, depends_on: ['state', 'project'] },
];
const ADDRESS = '/api/v1/admin/license/modules';

describe('modules that stand on others', () => {
  it('knows who needs a module, and what one brings along', () => {
    expect(dependantsOf('project', MODULES)).toEqual(['service']);
    expect(missingFor('grc', MODULES)).toEqual(['state', 'grc']);
    expect(missingFor('service', MODULES)).toEqual([]);
    // Two that need each other do not send it round for ever.
    expect(missingFor('a', [{ name: 'a', enabled: false, depends_on: ['b'] }, { name: 'b', enabled: false, depends_on: ['a'] }])).toEqual(['b', 'a']);
  });
});

describe('ModuleManagementComponent', () => {
  async function open(enabled = true, yes = true) {
    const put = vi.fn((_url: string, _body: unknown) => of({ enabled, modules: MODULES }));
    const confirm = vi.fn(async (_question: { title: string }) => yes);
    const load = vi.fn();
    TestBed.configureTestingModule({
      imports: [ModuleManagementComponent],
      providers: [...pageProviders({ get: () => of({ enabled, modules: MODULES }), put }), { provide: DialogService, useValue: { confirm } }, { provide: MenuService, useValue: { load } }],
    });
    const fixture = TestBed.createComponent(ModuleManagementComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const at = (name: string) => page.querySelector<HTMLInputElement>(`[data-switch="${name}"]`);
    return { page, at, click: async (selector: string) => { page.querySelector<HTMLElement>(selector)?.click(); await settle(); await settle(); }, put, confirm, load };
  }

  it('lists the modules, the core without a switch and a needed one with a locked switch', async () => {
    const { page, at } = await open();
    expect(page.querySelector('[data-testid="modules"]')?.textContent).toContain('modulesPage.neededBy Service');
    expect([at('core'), at('project')?.disabled, at('service')?.disabled, at('service')?.checked, at('state')?.checked]).toEqual([null, true, false, true, false]);
  });

  it('asks before it switches one off, sends the ones that stay on, and renews the menu', async () => {
    const { page, click, put, confirm, load } = await open();
    await click('[data-switch="service"]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('modulesPage.offTitle Service'), variant: 'danger' }));
    expect(put).toHaveBeenCalledExactlyOnceWith(ADDRESS, { enabled: true, modules: ['core', 'project'] });
    expect(load).toHaveBeenCalled();
    expect(page.querySelector('[role="status"]')?.textContent).toContain('modulesPage.isOff Service');
  });

  it('leaves everything as it was when the answer is no', async () => {
    const { click, at, put } = await open(true, false);
    await click('[data-switch="service"]');
    expect(put).not.toHaveBeenCalled();
    expect(at('service')?.checked).toBe(true);
  });

  it('switches on what a module needs with it', async () => {
    const { click, put, confirm } = await open();
    await click('[data-switch="grc"]');
    expect(confirm.mock.calls[0][0].title).toContain('modulesPage.withTitle');
    expect(put).toHaveBeenCalledWith(ADDRESS, { enabled: true, modules: ['core', 'project', 'service', 'state', 'grc'] });
  });

  it('switches everything off and on again without losing which ones were on', async () => {
    const off = await open();
    await off.click('[data-testid="all-off"]');
    expect(off.put).toHaveBeenCalledWith(ADDRESS, { enabled: false, modules: ['core', 'project', 'service'] });
    TestBed.resetTestingModule();
    const back = await open(false);
    expect(back.at('service')?.disabled).toBe(true);
    await back.click('[data-testid="all-back"]');
    expect(back.put).toHaveBeenCalledWith(ADDRESS, { enabled: true, modules: ['core', 'project', 'service'] });
  });

  it('says why the server refused', async () => {
    const { page, click, put } = await open();
    put.mockReturnValue(throwError(() => ({ kind: 'validation', status: 422 })));
    await click('[data-switch="service"]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });
});
