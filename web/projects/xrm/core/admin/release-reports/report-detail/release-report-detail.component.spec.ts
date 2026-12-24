import { TestBed } from '@angular/core/testing';
import { ReleaseReportService, type ReportItemView } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { ReleaseReportDetailComponent } from './release-report-detail.component';

const REPORT = {
  id: 'r1', apply_ids: [], release: '0.1.2: product/sales/0034-tax, product/sales/0035-discounts', source: 'boot', status: 'ready', items_total: 2, items_open: 1, backup_ref: null, backup_retain_until: null,
  created_at: '2026-10-01T10:00:00Z', ready_at: null, notified_at: null, row_version: 0,
};
const item = (id: string, over: Partial<ReportItemView> = {}): ReportItemView => ({
  id, report_ref: 'r1', kind: 'field_deleted', actionable: true, status: 'open', entity_logicalname: 'contact', field_logicalname: 'rating', record_id: null, object_kind: null, object_ref: null, detail: { archived: 4 },
  has_values: false, changeset_id: null, op_seq: null, decided_by: null, decided_at: null, superseded_by: null, created_at: '2026-10-01T10:00:00Z', row_version: 0, values: null, values_hidden: false, ...over,
});

describe('ReleaseReportDetailComponent', () => {
  async function open(over: Record<string, unknown> = {}, items = [item('i1'), item('i2')]) {
    const service = {
      getReport: vi.fn(() => of(REPORT)), listItems: vi.fn(() => of({ items, total: items.length, page: 1, page_size: 25 })),
      dismiss: vi.fn((one: ReportItemView) => of({ ...one, status: 'dismissed' })), accept: vi.fn(), useMine: vi.fn(), restore: vi.fn(), recordRowVersion: vi.fn(), ...over,
    };
    TestBed.configureTestingModule({ imports: [ReleaseReportDetailComponent], providers: [...pageProviders({ get: () => of({ items: [], fields: [], relationships: [] }), getAllPages: () => of([]) }), { provide: ReleaseReportService, useValue: service }] });
    const fixture = TestBed.createComponent(ReleaseReportDetailComponent);
    fixture.componentRef.setInput('id', 'r1');
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const choose = async (id: string, value: string) => {
      const field = page.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`)!;
      field.value = value;
      field.dispatchEvent(new Event('change'));
      await settle();
      await settle();
    };
    const dismiss = async (at: number) => { page.querySelectorAll<HTMLElement>('[data-testid="dismiss"]')[at]?.click(); await settle(); await settle(); };
    const states = () => [...page.querySelectorAll('attome-report-item .chip')].map(chip => chip.textContent?.trim());
    return { page, choose, dismiss, states, service };
  }

  it('says what the update brought, and lists what waits for a decision', async () => {
    const { page, states, service } = await open();
    expect(page.querySelector('h1')?.textContent).toContain('releaseReport.andMore Tax 1 1');
    for (const part of ['releaseReport.openOf 1 2', 'releaseReport.source.boot', '0.1.2', 'Tax and Discounts']) expect(page.querySelector('[data-testid="report"]')?.textContent).toContain(part);
    expect(service.listItems).toHaveBeenCalledWith('r1', { status: 'open', kind: undefined, entity: undefined }, 1, 25);
    expect(states()).toEqual(['releaseReport.itemStatus.open', 'releaseReport.itemStatus.open']);
  });

  it('narrows by state and kind at once', async () => {
    const { choose, service } = await open();
    await choose('status', '');
    await choose('kind', 'conflict');
    expect(service.listItems).toHaveBeenLastCalledWith('r1', { status: undefined, kind: 'conflict', entity: undefined }, 1, 25);
  });

  it('keeps a decided item where it is, in its new state', async () => {
    const { dismiss, states, service } = await open();
    await dismiss(0);
    expect(states()).toEqual(['releaseReport.itemStatus.dismissed', 'releaseReport.itemStatus.open']);
    expect(service.listItems).toHaveBeenCalledTimes(1);
  });

  it('reads again and says so when somebody else decided first', async () => {
    const { page, dismiss, service } = await open({ dismiss: vi.fn(() => throwError(() => ({ kind: 'conflict', message: 'report_item_decided: already decided', status: 409 }))) });
    await dismiss(0);
    expect(service.listItems).toHaveBeenCalledTimes(2);
    expect(page.querySelector('[data-testid="moved"]')?.textContent).toContain('releaseReport.reloaded');
  });

  it('says that everything is decided, and why a report cannot be shown', async () => {
    expect((await open({}, [])).page.textContent).toContain('releaseReport.allDecided');
    TestBed.resetTestingModule();
    const { page } = await open({ getReport: vi.fn(() => throwError(() => ({ kind: 'not_found', status: 404 }))) });
    expect(page.textContent).toContain('words for the error');
    expect(page.querySelector('attome-report-item')).toBeNull();
  });
});
