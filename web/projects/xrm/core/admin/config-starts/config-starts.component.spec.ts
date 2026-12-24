import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { SecretsAdminService } from '../data/services/secrets-admin.service';
import { ConfigStartsComponent } from './config-starts.component';

const start = (id: string, started_at: string) => ({ id, node_name: 'host:7865', started_at, app_version: 'v2', fingerprint: `${id.repeat(12)}rest` });

describe('ConfigStartsComponent (Z1-T14)', () => {
  async function render(items = [{ path: 'app.port', before: 7865, after: null as unknown }]) {
    const svc = {
      starts: vi.fn((page: number) => of({ items: page === 1 ? [start('c', '2026-10-20T10:00:00Z'), start('b', '2026-10-19T10:00:00Z')] : [start('a', '2026-10-18T10:00:00Z')], total: 26, page, page_size: 25 })),
      diff: vi.fn(() => of({ items, total: items.length, page: 1, page_size: 50 })),
    };
    TestBed.configureTestingModule({ imports: [ConfigStartsComponent], providers: [...pageProviders({}), { provide: SecretsAdminService, useValue: svc }] });
    const fixture = TestBed.createComponent(ConfigStartsComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    return { root, press, svc };
  }

  it('compares two starts, also from different pages, the earlier one first', async () => {
    const { root, press, svc } = await render();
    expect(root.querySelector<HTMLButtonElement>('[data-testid="compare-starts"]')?.disabled).toBe(true);
    await press('[data-pick="b"]');
    await press('[data-testid="pager-next"]');
    await press('[data-pick="a"]');
    await press('[data-testid="compare-starts"]');
    expect(svc.diff).toHaveBeenCalledWith('a', 'b');
    expect([...root.querySelectorAll('[data-testid="changed-settings"] tbody td')].map(cell => cell.textContent?.trim())).toEqual(['app.port', '7865', 'configStarts.notSet']);
  });

  it('says so when both ran with the same settings, and forgets the answer with another choice', async () => {
    const { root, press } = await render([]);
    await press('[data-pick="c"]');
    await press('[data-pick="b"]');
    await press('[data-testid="compare-starts"]');
    expect(root.textContent).toContain('configStarts.noChanges');
    await press('[data-pick="b"]');
    expect(root.textContent).not.toContain('configStarts.noChanges');
  });
});
