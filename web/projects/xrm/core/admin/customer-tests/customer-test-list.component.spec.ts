import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { CustomerTestListComponent } from './customer-test-list.component';
import type { CustomerTest } from './customer-test.model';

const test = (id: string, part: Partial<CustomerTest> = {}): CustomerTest => ({
  id, name: `Test ${id}`, description: null, definition: {}, blocking: false, is_active: true, row_version: 1, created_at: '2026-10-18T08:00:00Z', updated_at: '2026-10-18T08:00:00Z',
  created_by: null, last_passed: null, last_run_at: null, live_safe: false, ...part,
});
const TESTS = [
  test('1', { blocking: true, live_safe: true, last_passed: false, last_run_at: '2026-10-18T09:00:00Z' }),
  test('2'),
  test('3', { definition: { checklist: ['Open a lead'] } as unknown as CustomerTest['definition'], last_passed: true, last_run_at: '2026-10-18T09:00:00Z' }),
  test('4', { flaky_since: '2026-11-01T00:00:00Z', last_passed: true, last_run_at: '2026-10-18T09:00:00Z' }),
  test('5', { is_active: false }),
];
const FAILED = { test_id: '1', name: 'Test 1', run_id: 'r', passed: false, failures: ['account a.name is x, expected y'] };

describe('CustomerTestListComponent (Z15-T15)', () => {
  async function render() {
    const getAllPages = vi.fn((_: string) => of(TESTS));
    const post = vi.fn((path: string, _: unknown) => of(path.endsWith('/run-all') ? { passed: 2, failed: 1, results: [FAILED, { ...FAILED, test_id: '2', run_id: 'r2', passed: true, failures: [] }] } : path.endsWith('/from-record') ? test('9') : FAILED));
    TestBed.configureTestingModule({ imports: [CustomerTestListComponent], providers: pageProviders({ getAllPages, post, get: vi.fn(() => of({ items: [], total: 0 })) }) });
    const fixture = TestBed.createComponent(CustomerTestListComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    return { fixture, root, press, settle, getAllPages, post };
  }

  it('says when each test runs and how it last ended', async () => {
    const { root } = await render();
    expect([...root.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].slice(1, 3).map(cell => cell.textContent?.trim()))).toEqual([
      ['customerTestsPage.when.publish and customerTestsPage.when.night', 'Failed'],
      ['customerTestsPage.when.asked', 'customerTestsPage.notRun'],
      ['customerTestsPage.when.byHand', 'Passed'],
      ['customerTestsPage.when.asked', 'customerTestsPage.flaky'],
      ['customerTestsPage.when.asked', 'customerTestsPage.off'],
    ]);
    // Neither a person's test nor one that is off is run from here.
    expect([...root.querySelectorAll('[data-run]')].map(button => button.getAttribute('data-run'))).toEqual(['1', '2', '4']);
  });

  it('runs one test and shows what was not as expected', async () => {
    const { root, press, post, getAllPages } = await render();
    await press('[data-run="1"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/customer-tests/1/run', null);
    expect(root.querySelector('[data-testid="test-result"]')?.textContent).toContain('a.name is x');
    expect(getAllPages).toHaveBeenCalledTimes(2);
  });

  it('runs all of them and tells about those that failed', async () => {
    const { root, press } = await render();
    await press('[data-testid="run-all"]');
    expect(root.querySelector('[data-testid="ran-all"]')?.textContent).toContain('customerTestsPage.summary 2 1');
    expect(root.querySelectorAll('[data-testid="test-result"]')).toHaveLength(1);
  });

  it('makes a test from a record that is chosen by name, and opens it', async () => {
    const { fixture, press, settle, post } = await render();
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await press('[data-testid="test-from-record"]');
    (fixture.componentInstance as unknown as { from: { set(at: object): void } }).from.set({ entity: 'contact', id: 'c1' });
    await settle();
    await press('[data-testid="from-record-go"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/customer-tests/from-record', { entity: 'contact', record_id: 'c1' });
    expect(go).toHaveBeenCalledWith([], { queryParams: { id: '9' }, replaceUrl: false });
  });

  it('opens a test at its own address', async () => {
    const { fixture, root, settle } = await render();
    fixture.componentRef.setInput('id', 'new');
    await settle();
    expect(root.querySelector('h1')?.textContent).toContain('customerTestsPage.newOne');
  });
});
