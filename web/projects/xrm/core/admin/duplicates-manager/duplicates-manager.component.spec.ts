import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { DuplicatesManagerComponent } from './duplicates-manager.component';

const BASE = '/api/v1/admin/data';
const PAIR = {
  id: 'd-1', entity_logicalname: 'contact', record_a: 'r-1', record_b: 'r-2', score: 0.94, auto_merge_eligible: false, status: 'open', detected_at: '2026-12-20T08:00:00Z', row_version: 3,
};
const RULE = {
  id: 'm-1', entity_logicalname: 'contact', name: 'Same phone', is_active: true, fields: [{ field: 'phone', comparator: 'phone', weight: 1, min_similarity: null }], threshold: 0.8,
  on_save: 'warn', last_scan_at: null, row_version: 1,
};

describe('DuplicatesManagerComponent (M13, A15-T10)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(address: Record<string, string> = {}) {
    const answers: Record<string, unknown> = {
      [`${BASE}/duplicates`]: { items: [PAIR], total: 120, page: 1, page_size: 50 }, [`${BASE}/match-rules`]: { items: [RULE], total: 1 },
      [`${BASE}/duplicates/stats`]: [{ entity: 'contact', open: 120, merged: 4, dismissed: 2 }],
    };
    const api = {
      get: vi.fn((path: string, _query?: Record<string, unknown>) => of(answers[path] ?? { items: [], fields: [], relationships: [] })),
      getAllPages: vi.fn(() => of([])),
      post: vi.fn((..._: unknown[]) => of<unknown>({ pairs: 0, sampled: 200, examples: [] })),
    };
    TestBed.configureTestingModule({ providers: pageProviders(api) });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(DuplicatesManagerComponent);
    for (const [name, value] of Object.entries(address)) fixture.componentRef.setInput(name, value);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const submit = async (form: string): Promise<void> => { page.querySelector(form)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    return { api, fixture, navigate, page, click, submit, settle };
  }

  // regression: only the first 200 pairs could ever be reached.
  it('reaches every pair, a page at a time, of the record type in the address', async () => {
    const { api, page, click } = await open({ type: 'contact' });
    expect(api.get).toHaveBeenCalledWith(`${BASE}/duplicates`, { page: '1', page_size: '50', status: 'open', entity: 'contact' });
    expect(page.querySelector('[data-duplicates-tab="pairs"]')?.textContent).toContain('120');
    expect(page.querySelector('[data-testid="duplicate-pairs"] tbody')?.textContent).toContain('94%');
    await click('base-pager button[aria-label="ui.nextPage"]');
    expect(api.get).toHaveBeenCalledWith(`${BASE}/duplicates`, { page: '2', page_size: '50', status: 'open', entity: 'contact' });
  });

  it('keeps the record type and the tab in the address', async () => {
    const { fixture, navigate, page, click } = await open();
    fixture.debugElement.query(By.directive(TypePickerComponent)).componentInstance.value.set('account');
    await fixture.whenStable();
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { type: 'account' }, queryParamsHandling: 'merge' }));
    await click('[data-duplicates-tab="rules"]');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { tab: 'rules' } }));
    expect(page.querySelector('[data-testid="duplicate-rules"]')).toBeNull();
  });

  it('says that two records are not a match, and lists the pairs again', async () => {
    const { api, page, click, submit } = await open();
    await click('[data-pair-dismiss]');
    await submit('form#duplicate-dismiss');
    expect(api.post).toHaveBeenCalledExactlyOnceWith(`${BASE}/duplicates/d-1/dismiss`, { row_version: 3, note: null });
    expect(page.querySelector('[role="status"]')?.textContent).toContain('duplicatesManager.dismissed');
    expect(api.get.mock.calls.filter(([path]) => path === `${BASE}/duplicates`)).toHaveLength(2);
  });

  it('lets a rule be tried before it can be saved', async () => {
    const { api, fixture, navigate, page, click, submit } = await open({ type: 'contact', tab: 'rules' });
    await click('[data-rule-new]');
    fixture.debugElement.query(By.directive(FieldPickerComponent)).componentInstance.value.set('email');
    await fixture.whenStable();
    const save = () => page.querySelector<HTMLButtonElement>('[data-rule-save]')!;
    expect(save().disabled).toBe(true);
    api.post.mockReturnValueOnce(throwError(() => apiErrorOf(422, { error: 'validation', message: '…' }, null)));
    await click('[data-rule-preview]');
    expect(page.querySelector('form#duplicate-rule [role="alert"]')?.textContent).toContain('words for the error');
    await click('[data-rule-preview]');
    expect(save().disabled).toBe(false);
    await submit('form#duplicate-rule');
    expect(api.post).toHaveBeenLastCalledWith(`${BASE}/match-rules`, {
      entity: 'contact', name: 'contact', fields: [{ field: 'email', comparator: 'normalized', weight: 1, min_similarity: null }], threshold: 0.8, on_save: 'warn',
    });
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { tab: 'rules' } }));
  });
});
