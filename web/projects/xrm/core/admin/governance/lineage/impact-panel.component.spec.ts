import { TestBed } from '@angular/core/testing';
import { MenuService } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { ImpactPanelComponent } from './impact-panel.component';
import type { ImpactReport } from './lineage.service';

const NONE: ImpactReport = { affected: [], breaking: [], hidden: 0 };
const sales = { kind: 'dashboard', ref: 'b-1', name: 'Sales' };
const affected = (from_kind: string, from_ref: string, from_label: string, depth: number, more: object = {}) => ({ from_kind, from_ref, from_label, part_of: null, depth, attribute_level: true, ...more });

describe('ImpactPanelComponent (L5-T7)', () => {
  async function show(answer: unknown, attribute: string | null = 'email') {
    const api = { get: vi.fn((_path: string, _query?: unknown) => answer as object) };
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: MenuService, useValue: { offers: () => true } }] });
    const fixture = TestBed.createComponent(ImpactPanelComponent);
    for (const [key, value] of Object.entries({ entity: 'contact', attribute, change: 'delete' })) fixture.componentRef.setInput(key, value);
    const page: HTMLElement = fixture.nativeElement;
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const lines = (selector: string) => [...page.querySelectorAll(`${selector} li`)].map(line => (line.textContent ?? '').replace(/\s+/g, ' ').trim());
    return { api, page, lines, settle };
  }

  it('names what would stop working first, then all that uses it, a dashboard once', async () => {
    const { api, page, lines } = await show(of({
      affected: [affected('dashboard', 'w-1', 'By city', 2, { part_of: sales }), affected('dashboard', 'w-2', 'New', 1, { part_of: sales }), affected('metric', 'm-1', 'Reach', 1), affected('query', 'q-1', 'All contacts', 1, { attribute_level: false })],
      breaking: [{ from_kind: 'dashboard', from_ref: 'w-1', from_label: 'By city', part_of: sales }, { from_kind: 'dashboard', from_ref: 'w-2', from_label: 'New', part_of: sales }],
      hidden: 2,
    }));
    expect(api.get).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/lineage/impact', { entity: 'contact', attribute: 'email', change: 'delete', locale: 'en-GB' });
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('lineage.impact.breaking 1 1');
    expect(lines('[data-impact-breaking]')).toEqual(['Sales Dashboard']);
    expect(lines('[data-impact-affected]')).toEqual(['All contacts lineage.impact.wholeTypeQuery', 'Reach lineage.impact.directMetric', 'Sales lineage.impact.directDashboard']);
    expect(page.querySelector('[data-impact-hidden]')?.textContent).toContain('lineage.hidden 2 2');
  });

  it('shows the first ten of many, and all when asked', async () => {
    const { page, lines, settle } = await show(of({ ...NONE, affected: Array.from({ length: 14 }, (_, i) => affected('view', `v-${i}`, `View ${i}`, 1)) }));
    expect(lines('[data-impact-affected]')).toHaveLength(10);
    page.querySelector<HTMLElement>('[data-impact-all]')!.click();
    await settle();
    expect(lines('[data-impact-affected]')).toHaveLength(14);
    expect(page.querySelector('[data-impact-all]')).toBeNull();
  });

  it('says when nothing uses it, and when it could not find out', async () => {
    const { page } = await show(of(NONE));
    expect(page.querySelector('[data-impact-none]')).not.toBeNull();
    expect(page.querySelector('[data-impact-breaking]')).toBeNull();
    TestBed.resetTestingModule();
    const failed = await show(throwError(() => ({ kind: 'unknown', message: 'x' })));
    expect(failed.page.textContent).toContain('words for the error');
    expect(failed.page.querySelector('[data-impact-none]')).toBeNull();
  });
});
