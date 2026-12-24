import { TestBed } from '@angular/core/testing';
import { ReleaseReportService, type ReportItemView } from '@attome/xrm/core/admin/data';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { ReportItemComponent } from './report-item.component';

const view = (over: Partial<ReportItemView> = {}): ReportItemView => ({
  id: 'i1', report_ref: 'r1', kind: 'conflict', actionable: true, status: 'open', entity_logicalname: 'contact', field_logicalname: 'rating', record_id: 'rec1',
  object_kind: null, object_ref: null, detail: {}, has_values: true, changeset_id: null, op_seq: null, decided_by: null, decided_at: null, superseded_by: null,
  created_at: '2026-10-01T10:00:00Z', row_version: 2, values: { theirs: 'Gold', ours: 'Silver', key: null }, values_hidden: false, ...over,
});

describe('ReportItemComponent', () => {
  async function open(item: ReportItemView, over: Record<string, unknown> = {}) {
    const service = {
      accept: vi.fn(() => of({ ...view(), status: 'accepted', row_version: 3 })), dismiss: vi.fn(() => of({ ...view(), status: 'dismissed', row_version: 3 })),
      useMine: vi.fn(() => of({ ...view(), status: 'used_mine', row_version: 3 })), recordRowVersion: vi.fn(() => of(9)), restore: vi.fn(), ...over,
    };
    TestBed.configureTestingModule({ imports: [ReportItemComponent], providers: [...pageProviders({ get: () => of({ fields: [], relationships: [] }) }), { provide: ReleaseReportService, useValue: service }] });
    const fixture = TestBed.createComponent(ReportItemComponent);
    fixture.componentRef.setInput('item', item);
    const changed = vi.fn();
    const stale = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    fixture.componentInstance.stale.subscribe(stale);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const at = (id: string) => page.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    return { page, at, click: async (id: string) => { at(id)?.click(); await settle(); }, service, changed, stale };
  }

  it('shows both values, the record by its name, and what can be decided', async () => {
    const { at } = await open(view());
    for (const part of ['name of rec1', 'Gold', 'Silver']) expect(at('facts')?.textContent).toContain(part);
    expect(['keep', 'take', 'dismiss', 'restore'].map(id => !!at(id))).toEqual([true, true, true, false]);
  });

  it('offers no new value that may not be read', async () => {
    const { at } = await open(view({ values: null, values_hidden: true }));
    expect(at('no-values')?.textContent).toContain('releaseReport.valuesHidden');
    expect([!!at('keep'), !!at('take')]).toEqual([true, false]);
  });

  it('keeps the own value and hands the decided item on, with its values', async () => {
    const { click, service, changed } = await open(view());
    await click('keep');
    expect(service.accept).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1', row_version: 2 }));
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ status: 'accepted', values: view().values }));
  });

  it('writes the new value only over the version of the record that was on the screen', async () => {
    const { click, service } = await open(view());
    await click('take');
    expect(service.recordRowVersion).toHaveBeenCalledExactlyOnceWith('contact', 'rec1');
    expect(service.useMine).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1' }), 9);
    TestBed.resetTestingModule();
    expect((await open(view(), { recordRowVersion: () => NEVER })).at('take')?.disabled).toBe(true);
  });

  it('asks the page to read again when somebody else was faster', async () => {
    const { click, at, stale } = await open(view(), { dismiss: vi.fn(() => throwError(() => ({ kind: 'version_conflict', status: 409, message: '' }))) });
    await click('dismiss');
    expect(stale).toHaveBeenCalled();
    expect(at('item-error')?.textContent).toContain('words for the error');
  });

  it('brings archived values back and says how many', async () => {
    const restore = vi.fn(() => of({ restore: { restored: 2, skipped_filled: 1, skipped_not_convertible: 0, missing_records: 0, remaining: 0 }, remaining: 4, item: { ...view({ kind: 'field_deleted' }), status: 'restored' } }));
    const { page, click, at } = await open(view({ kind: 'field_deleted', record_id: null, has_values: false, values: null }), { restore });
    expect(at('keep')).toBeNull();
    await click('restore');
    expect(restore).toHaveBeenCalledWith('i1');
    expect(page.querySelector('[role="status"]')?.textContent).toContain('releaseReport.results.restored 2 1 0 0 releaseReport.results.remaining 4 4');
  });

  it('has nothing to press once it is decided', async () => {
    expect((await open(view({ status: 'accepted' }))).page.querySelector('button')).toBeNull();
  });
});
