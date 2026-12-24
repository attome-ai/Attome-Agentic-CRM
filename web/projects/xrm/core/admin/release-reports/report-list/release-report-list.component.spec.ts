import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { ReleaseReportListComponent } from './release-report-list.component';

const BASE = '/api/v1/admin/metadata/release-reports';
const report = (id: string, items_open: number, items_total: number, status = 'ready') => ({
  id, release: `0.1.2: product/customer-service/0034-${id}`, source: 'boot', status, items_open, items_total, created_at: '2026-10-01T10:00:00Z',
});

describe('ReleaseReportListComponent', () => {
  async function open(refused = false) {
    const get = vi.fn((url: string, _query?: unknown) => url.endsWith('/summary') ? of({ open_items: 3, by_kind: { conflict: 2, field_deleted: 1, required_empty: 0 }, last_release_at: null, building: 0 })
      : refused ? throwError(() => new Error('no')) : of({ items: [report('tax', 3, 5), report('names', 0, 2), report('new', 0, 0, 'building')], total: 3, page: 1, page_size: 25 }));
    TestBed.configureTestingModule({ imports: [ReleaseReportListComponent], providers: pageProviders({ get }) });
    const fixture = TestBed.createComponent(ReleaseReportListComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    return { page: fixture.nativeElement as HTMLElement, settle, get };
  }

  it('lists the updates by what they brought, with what still waits', async () => {
    const { page, get } = await open();
    expect(get).toHaveBeenCalledWith(BASE, { page: '1', page_size: '25', with_items: 'true' });
    const rows = [...page.querySelectorAll('[data-testid="reports"] tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['Tax', 'Customer service · 0.1.2', '3']) expect(rows[0]).toContain(part);
    expect(rows[1]).toContain('releaseReport.decidedAll');
    expect(rows[2]).toContain('releaseReport.building');
    expect(page.querySelector('tbody a')?.getAttribute('href')).toBe('/xrm/admin/release-reports/tax');
  });

  it('says how much waits, and of what kind', async () => {
    const { page } = await open();
    expect(page.querySelector('[data-testid="summary"]')?.textContent).toMatch(/releaseReport\.openItems 3 3.*releaseReport\.kinds\.conflict: 2 · releaseReport\.kinds\.field_deleted: 1/);
  });

  it('shows the updates with nothing to look at only when asked', async () => {
    const { page, settle, get } = await open();
    page.querySelector<HTMLInputElement>('[data-testid="all"]')?.click();
    await settle();
    expect(get).toHaveBeenLastCalledWith(BASE, { page: '1', page_size: '25' });
  });

  it('says why the list cannot be read', async () => {
    expect((await open(true)).page.textContent).toContain('words for the error');
  });
});
