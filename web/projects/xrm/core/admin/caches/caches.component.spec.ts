import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { CacheAdminService } from '../data/services/cache-admin.service';
import { CachesComponent } from './caches.component';

describe('CachesComponent (Z3-T10)', () => {
  async function render(purge = vi.fn(() => of(undefined))) {
    const items = [
      { name: 'attome-model:cooked', node: 'node-a', entries: 40, hits: 3, misses: 1, evictions: 2, hit_rate: 0.75 },
      { name: 'attome-auth:session', node: 'node-a', entries: 0, hits: 0, misses: 0, evictions: 0, hit_rate: null },
    ];
    const list = vi.fn(() => of({ items, total: 2, page: 1, page_size: 200 }));
    TestBed.configureTestingModule({ imports: [CachesComponent], providers: [...pageProviders({}), { provide: CacheAdminService, useValue: { list, purge } }] });
    const fixture = TestBed.createComponent(CachesComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    return { root, press, settle, list, purge };
  }

  it('says how often a cache could be used, and nothing before its first use', async () => {
    const { root } = await render();
    const rows = [...root.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent?.trim()).slice(0, 4));
    expect(rows).toEqual([['attome-auth:session', '0', '—', '0'], ['attome-model:cooked', '40', '75%', '2']]);
    expect(root.textContent).toContain('cachesAdmin.node node-a');
  });

  it('empties one entry or the whole cache, only once confirmed', async () => {
    const { root, press, purge, list } = await render();
    await press('[data-empty="attome-model:cooked"]');
    expect(purge).not.toHaveBeenCalled();
    const key = root.querySelector<HTMLInputElement>('[data-testid="cache-key"]')!;
    key.value = 'account';
    key.dispatchEvent(new Event('input'));
    await press('[data-testid="empty-cache-go"]');
    expect(purge).toHaveBeenCalledWith('attome-model:cooked', 'account');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('cachesAdmin.purgedKey attome-model:cooked');
    expect(list).toHaveBeenCalledTimes(2);

    await press('[data-empty="attome-auth:session"]');
    await press('[data-testid="empty-cache-go"]');
    expect(purge).toHaveBeenLastCalledWith('attome-auth:session', null);
  });

  it('says so in the dialog when it could not be emptied', async () => {
    const { root, press } = await render(vi.fn(() => throwError(() => apiErrorOf(503, { error: 'unavailable', message: 'x' }, null))));
    await press('[data-empty="attome-model:cooked"]');
    await press('[data-testid="empty-cache-go"]');
    expect(root.querySelector('dialog [role="alert"]')?.textContent).toContain('words for the error');
  });
});
