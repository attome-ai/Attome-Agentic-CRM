import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { FieldProfile } from '@attome/xrm/core/admin/data';
import { DashboardChartComponent } from '@attome/xrm/dashboard/chart';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { FieldProfileComponent } from './field-profile.component';

const profile = (more: Partial<FieldProfile> = {}): FieldProfile => ({
  field: 'amount', rows: 100, null_pct: 0, nulls: 0, blanks: 20, distinct_count: 3, distinct_is_lower_bound: false, masked: false, top_values: [{ value: '100', count: 60 }, { value: '250', count: 20 }], ...more,
});

describe('FieldProfileComponent (L6-T7)', () => {
  async function show(held: FieldProfile, type = 'number') {
    const api = { get: vi.fn(() => of({ name: 'Deal', plural_name: 'Deals', fields: [{ name: held.field, display_name: 'Amount', field_type: type, options: null }], relationships: [] })) };
    TestBed.configureTestingModule({ providers: pageProviders(api) });
    const fixture = TestBed.createComponent(FieldProfileComponent);
    fixture.componentRef.setInput('entity', 'deal');
    fixture.componentRef.setInput('profile', held);
    const root: HTMLElement = fixture.nativeElement;
    for (let turn = 0; turn < 3; turn++) { await fixture.whenStable(); fixture.detectChanges(); }
    const text = (selector: string) => (root.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return { fixture, root, text };
  }

  it('shows the common values with their share of the records that have one', async () => {
    const { root } = await show(profile());
    expect([...root.querySelectorAll('[data-testid="catalog-values"] tbody tr')].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim())).toEqual(['1006075%', '2502025%']);
  });

  it('draws how numbers are spread', async () => {
    const number = { min: 0, max: 1000, mean: 250.456, median: 100, percentiles: { p5: 0, p25: 0, p75: 0, p95: 0 }, histogram: { from: 0, bucket_width: 500, counts: [70, 10] }, outliers: 2 };
    const { fixture, text } = await show(profile({ number }));
    expect(text('[data-range]')).toBe('dataCatalog.rangedataCatalog.fact.min0dataCatalog.fact.median100dataCatalog.fact.mean250.46dataCatalog.fact.max1,000dataCatalog.fact.outliers2');
    const chart = fixture.debugElement.query(By.directive(DashboardChartComponent)).componentInstance as DashboardChartComponent;
    expect(chart.categories().map(one => one.label)).toEqual(['dataCatalog.between 0 500', 'dataCatalog.between 500 1,000']);
    expect(chart.series()[0].points.map(point => point?.value)).toEqual([70, 10]);
  });

  it('shows the form of protected values and says why', async () => {
    const { text } = await show(profile({ masked: true, top_values: [{ value: 'AAA-999', count: 80 }] }), 'text');
    expect(text('[data-masked]')).toBe('dataCatalog.masked');
    expect(text('[data-testid="catalog-values"] tbody tr')).toBe('AAA-99980100%');
  });

  it('leaves out values that are all different', async () => {
    const { root } = await show(profile({ top_values: [{ value: 'Sara', count: 1 }, { value: 'Omar', count: 1 }] }), 'text');
    expect(root.querySelector('[data-testid="catalog-values"]')).toBeNull();
  });

  it('says how texts are written where they are not all plain Latin ones', async () => {
    const patterns = {
      values: 80, top_shapes: [{ shape: '99-999', count: 60, share_pct: 75 }, { shape: 'A', count: 20, share_pct: 25 }],
      arabic: { script: { arabic: 30, latin: 50, mixed: 0 }, digits: { eastern: 4, western: 60 }, with_diacritics: 0, dates: { hijri: 0, gregorian: 0 } },
    };
    const { text, root } = await show(profile({ patterns }), 'text');
    expect(text('[data-writing] dl')).toBe('dataCatalog.script.latindataCatalog.inRecords 50 50dataCatalog.script.arabicdataCatalog.inRecords 30 30dataCatalog.script.digitsdataCatalog.inRecords 4 499-99975%A25%');
    TestBed.resetTestingModule();
    const plain = { ...patterns, top_shapes: [{ shape: 'AAA', count: 80, share_pct: 100 }], arabic: { ...patterns.arabic, script: { arabic: 0, latin: 80, mixed: 0 }, digits: { eastern: 0, western: 0 } } };
    expect((await show(profile({ patterns: plain }), 'text')).root.querySelector('[data-writing]')).toBeNull();
    expect(root).toBeTruthy();
  });
});
