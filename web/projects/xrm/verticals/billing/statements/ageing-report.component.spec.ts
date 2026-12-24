import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AgeingRow, AgeingTotals } from '../data/billing.service';
import { AgeingReportComponent, invoicesBehind } from './ageing-report.component';
import { pageProviders } from '../../../testing/page-providers';

const ROWS: AgeingRow[] = [
  {
    account_id: 'a1', account_name: 'Gulf Trading', currency: 'KWD',
    current: '10.5', days_1_30: '0', days_31_60: '2.125', days_61_90: '0', over_90: '0', total: '12.625',
  },
  {
    account_id: 'a2', account_name: 'Riyadh Supplies', currency: 'SAR',
    current: '115', days_1_30: '230', days_31_60: '0', days_61_90: '0', over_90: '460', total: '805',
  },
];
const TOTALS: AgeingTotals[] = [
  { currency: 'SAR', current: '115', days_1_30: '230', days_31_60: '0', days_61_90: '0', over_90: '460', total: '805' },
];

describe('AgeingReportComponent (F4-T16)', () => {
  function create(rows: AgeingRow[] = ROWS) {
    const get = vi.fn((url: string) =>
      of(url.includes('/totals')
        ? { items: rows.length ? TOTALS : [], total: 1, page: 1, page_size: 1 }
        : { items: rows, total: rows.length, page: 1, page_size: 50 }));
    const current = signal('en');
    TestBed.configureTestingModule({
      imports: [AgeingReportComponent],
      providers: [
        ...pageProviders({ get }),
        {
          provide: LangService,
          useValue: { translate: (k: string) => k, current, isRtl: computed(() => current() === 'ar'), intlLocale: () => 'en-GB' },
        },
      ],
    });
    const fixture = TestBed.createComponent(AgeingReportComponent);
    fixture.componentInstance.asOf.set('2026-10-31');
    fixture.detectChanges();
    return { fixture, get, el: fixture.nativeElement as HTMLElement };
  }

  it('writes a KWD amount with three decimals and leaves out what is not owed', () => {
    const { el } = create();
    const cells = Array.from(el.querySelectorAll('tr[data-account="a1"] td.num')).map(c => c.textContent?.trim());
    expect(cells).toEqual(['KWD\u00a010.500', '—', 'KWD\u00a02.125', '—', '—', 'KWD\u00a012.625']);
  });

  it('shows the totals per currency and links each account to its statement', () => {
    const { el, get } = create();
    expect(get.mock.calls.some(([url]) => url.startsWith('/api/v1/billing/ageing?as_of=2026-10-31'))).toBe(true);
    expect(el.querySelector('tr[data-totals="SAR"]')).not.toBeNull();
    const link = el.querySelector('tr[data-account="a2"] th a');
    expect(link?.getAttribute('href')).toBe('/xrm/billing/accounts/a2/statement');
  });

  it('opens the invoices behind an amount', () => {
    const { el } = create();
    const link = el.querySelectorAll('tr[data-account="a2"] td.num')[1].querySelector('a');
    const address = new URL(link!.getAttribute('href')!, 'http://x');
    expect(address.pathname).toBe('/xrm/entity/invoice/list');
    expect(JSON.parse(address.searchParams.get('filters')!)).toEqual([
      { field: 'account_ref', operator: 'eq', value: 'a2' },
      { field: 'due_date', operator: 'between', value: '2026-10-01', valueTo: '2026-10-30' },
      { field: 'open_total', operator: 'gt', value: 0 },
    ]);
  });

  it('puts every day past due into exactly one group', () => {
    const due = (bucket: Parameters<typeof invoicesBehind>[2]) => JSON.parse(invoicesBehind('2026-10-31', null, bucket))[0];
    expect(due('current')).toMatchObject({ operator: 'after', value: '2026-10-31' });
    expect(due('days_31_60')).toMatchObject({ value: '2026-09-01', valueTo: '2026-09-30' });
    expect(due('days_61_90')).toMatchObject({ value: '2026-08-02', valueTo: '2026-08-31' });
    expect(due('over_90')).toMatchObject({ operator: 'before', value: '2026-08-01' });
  });

  it('says so when nothing is owed', () => {
    expect(create([]).el.textContent).toContain('billingAgeing.empty');
  });
});
