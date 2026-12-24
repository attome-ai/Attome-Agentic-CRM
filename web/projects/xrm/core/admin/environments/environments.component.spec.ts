import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { type ChangesetPlan, EnvironmentsComponent, type LedgerRow, blockedBy, planLines } from './environments.component';

const row = (id: string, status: string, approval_ref: string | null): LedgerRow => ({
  id, ref: `product/sales/${id}`, title: `Change ${id}`, layer: 'product', scope: 'sales', phase: 'expand', status, source: 'admin', approval_ref, backup_ref: null,
  error_message: status === 'failed' ? 'a field is missing' : null, created_at: '2026-11-02T08:00:00Z', finished_at: null,
});
const op = (seq: number, action: string, extra = {}) =>
  ({ seq, op: 'add_field', phase: 'expand', target: { entity: 'account', field: 'tax_no' }, action, risky: false, ...extra });
const PLAN: ChangesetPlan = {
  applicable: false,
  changesets: [{
    changeset_id: 'c1', ref: 'product/sales/0034-tax', status: 'blocked', blocked: ['module_off: module "sales" is switched off on this deployment'],
    phases: [{ phase: 'expand', status: 'planned', applicable: true, operations: [op(1, 'create'), op(2, 'retire', { undo_leaves: 'the privilege stays' }), op(3, 'noop')] }],
  }],
};

describe('EnvironmentsComponent (A22-T5)', () => {
  async function open(tab?: string) {
    const get = vi.fn((_url: string, query: Record<string, string>) => {
      const items = query['status'] === 'queued' ? [row('q1', 'queued', 'a1'), row('q2', 'queued', null)] : [row('h1', 'failed', null)];
      return of({ items, total: items.length, page: 1, page_size: 25 });
    });
    const post = vi.fn((_url: string, _body: unknown) => of(PLAN));
    TestBed.configureTestingModule({ imports: [EnvironmentsComponent], providers: pageProviders({ get, post }) });
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(EnvironmentsComponent);
    fixture.componentRef.setInput('tab', tab);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const rows = (id: string) => [...page.querySelectorAll(`[data-testid="${id}"] tbody tr`)].map(line => line.textContent ?? '');
    return { page, rows, settle, get, post, go };
  }

  it('lists what changed here, by its name, with what went wrong', async () => {
    const { rows, get } = await open();
    expect(get).toHaveBeenCalledWith('/api/v1/admin/metadata/changesets/ledger', { page: '1', page_size: '25' });
    for (const part of ['Change h1', 'product/sales/h1', 'Sales', 'environmentsPage.states.failed', 'a field is missing']) expect(rows('ledger')[0]).toContain(part);
  });

  it('shows only what waits for an approval on the second tab', async () => {
    const { page, rows, get, go } = await open('waiting');
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/metadata/changesets/ledger', { page: '1', page_size: '25', status: 'queued' });
    expect(rows('ledger')).toHaveLength(1);
    page.querySelector<HTMLElement>('[data-testid="tab-compare"]')?.click();
    expect(go).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { tab: 'compare' } }));
  });

  it('says what chosen files would change here, and what stops them', async () => {
    const { page, rows, settle, get, post } = await open('compare');
    expect(get).not.toHaveBeenCalled();
    const choose = async (text: string) => {
      const field = page.querySelector<HTMLInputElement>('[data-testid="files"]')!;
      Object.defineProperty(field, 'files', { configurable: true, value: [{ name: 'a.json', text: async () => text }] });
      field.dispatchEvent(new Event('change'));
      await settle();
      await settle();
    };
    await choose('not json');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('environmentsPage.notJson');
    expect(post).not.toHaveBeenCalled();
    await choose('{"name":"tax"}');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/metadata/changesets/plan', { changesets: [{ name: 'tax' }] });
    expect(page.querySelector('[data-testid="plan-summary"]')?.getAttribute('data-tone')).toBe('danger');
    expect(page.querySelector('[data-testid="plan-blocked"]')?.textContent).toMatch(/module "sales" is switched off/);
    expect(rows('plan')).toHaveLength(2);
    for (const part of ['Tax no', 'account', 'environmentsPage.actions.retire', 'the privilege stays']) expect(rows('plan')[1]).toContain(part);
  });

  it('reads the code of a refusal, and leaves out what stays as it is', () => {
    expect([blockedBy('platform_floor: needs 2.0'), blockedBy('Something else')]).toEqual(['platform_floor', '']);
    expect(planLines(PLAN, name => name).map(line => line.action)).toEqual(['create', 'retire']);
  });
});
